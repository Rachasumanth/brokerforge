import crypto from 'node:crypto';
import {
  ActorPublic,
  CreditsLedgerEntry,
  FungibleTask,
  LicenseType,
  Project,
  ProvenanceAssetType,
  ProvenanceCertificate,
  ProvenanceVerificationResult,
  SettlementRail,
  SettlementSplit,
  VaultIdea,
} from '@brokerforge/shared';
import {
  computeSha256Hex,
  ledgerRepo,
  mapProvenanceCertificate,
  projectsRepo,
  provenanceRepo,
  query,
  tasksRepo,
} from '@brokerforge/db';
import {
  ConnectionInfo,
  EvmSettlementAdapter,
  SettlementAdapter,
  deriveActorAddress,
} from '@brokerforge/contracts';
import { getConfig } from '../config.js';
import { HttpError, isUuid } from '../errors.js';

export interface EvmHealthStatus {
  enabled: boolean;
  connected: boolean;
  rail: SettlementRail;
  network?: string;
  chainId?: number;
  rpcUrl?: string;
  contracts?: ConnectionInfo['contracts'];
  error?: string;
}

let cachedAdapter: SettlementAdapter | null = null;

function getEvmAdapterInstance(): SettlementAdapter {
  if (!cachedAdapter) {
    cachedAdapter = EvmSettlementAdapter.fromEnv({
      autoStartLocalNode: false,
      autoDeployLocal: true,
    });
  }
  return cachedAdapter;
}

function resetCachedAdapter(): void {
  cachedAdapter = null;
}

function toEvmUnavailableError(err: unknown, context: string): HttpError {
  if (err instanceof HttpError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  resetCachedAdapter();
  return new HttpError(503, 'EVM_UNAVAILABLE', `${context}: ${msg}`);
}

export async function getEvmHealthStatus(): Promise<EvmHealthStatus> {
  const { evmEnabled } = getConfig();
  if (!evmEnabled) {
    return {
      enabled: false,
      connected: false,
      rail: 'offchain_credits',
    };
  }

  try {
    const probe = EvmSettlementAdapter.fromEnv({
      autoStartLocalNode: false,
      autoDeployLocal: false,
    });
    const info = await probe.connect();
    return {
      enabled: true,
      connected: true,
      rail: 'evm_usdc_escrow',
      network: info.network,
      chainId: info.chainId,
      rpcUrl: info.rpcUrl,
      contracts: info.contracts,
    };
  } catch (err) {
    return {
      enabled: true,
      connected: false,
      rail: 'offchain_credits',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fundLocalHardhatUsdc(input: {
  actor: ActorPublic;
  amountUsdc: number;
}): Promise<{
  entry: CreditsLedgerEntry;
  txHash: string;
  walletAddress: string;
  onChainBalanceUsdc: number;
}> {
  const { evmEnabled } = getConfig();
  if (!evmEnabled) {
    throw new HttpError(
      403,
      'FAUCET_LOCAL_ONLY',
      'Local MockUSDC faucet is only enabled when EVM is active on Hardhat chainId 31337'
    );
  }

  let conn: ConnectionInfo;
  const adapter = getEvmAdapterInstance();
  try {
    conn = await adapter.connect();
  } catch (err) {
    throw toEvmUnavailableError(err, 'Unable to connect to Hardhat EVM RPC for faucet');
  }

  if (conn.chainId !== 31337) {
    throw new HttpError(
      403,
      'FAUCET_LOCAL_ONLY',
      `MockUSDC faucet is strictly restricted to local Hardhat chainId 31337 (connected chainId=${conn.chainId})`
    );
  }

  const walletAddress = input.actor.walletAddress || deriveActorAddress(input.actor.id);
  let faucetRes: { txHash: string; newBalanceUsdc: number };
  try {
    const res = await adapter.fundMockUsdc(walletAddress, input.amountUsdc);
    faucetRes = { txHash: res.txHash, newBalanceUsdc: res.newBalanceUsdc };
  } catch (err) {
    throw toEvmUnavailableError(err, 'MockUSDC faucet contract call failed');
  }

  const entry = await ledgerRepo.recordEntry({
    actorId: input.actor.id,
    entryType: 'credits_grant',
    currency: 'USDC',
    deltaAmount: input.amountUsdc,
    referenceType: 'hardhat_faucet',
    referenceId: walletAddress,
    txHash: faucetRes.txHash,
    note: `Local Hardhat MockUSDC faucet grant (+${input.amountUsdc} USDC)`,
  });

  return {
    entry,
    txHash: faucetRes.txHash,
    walletAddress,
    onChainBalanceUsdc: faucetRes.newBalanceUsdc,
  };
}

export async function lockProjectEscrow(input: {
  project: Project;
  buyer: ActorPublic;
  amountUsdc: number;
}): Promise<{
  project: Project;
  lockTxHash: string;
  rail: SettlementRail;
  amountUsdc: number;
  contractAddresses: ConnectionInfo['contracts'] | null;
}> {
  const { project, buyer } = input;
  const config = getConfig();
  const totalUsdc = Number(Math.max(1, input.amountUsdc).toFixed(6));

  const existingBuyerEscrowRes = await query<{ c: string; tx_hash: string | null }>(
    `SELECT COUNT(*)::text AS c, MAX(tx_hash) AS tx_hash
     FROM credits_ledger
     WHERE actor_id = $1 AND entry_type = 'escrow_lock' AND reference_type = 'project' AND reference_id = $2`,
    [buyer.id, project.id]
  );
  const alreadyLockedInLedger = Number(existingBuyerEscrowRes.rows[0]?.c ?? 0) > 0;
  const existingLedgerTxHash = existingBuyerEscrowRes.rows[0]?.tx_hash ?? null;

  if (!alreadyLockedInLedger) {
    const buyerUsdc = await ledgerRepo.getBalance(buyer.id, 'USDC');
    if (buyerUsdc < totalUsdc) {
      throw new HttpError(
        402,
        'INSUFFICIENT_USDC_BALANCE',
        `Insufficient USDC balance (${buyerUsdc} USDC) to lock ${totalUsdc} USDC escrow for project "${project.title}".`
      );
    }
  }

  let usedRail: SettlementRail = 'offchain_credits';
  let lockTxHash: string;
  let contractAddresses: ConnectionInfo['contracts'] | null = null;

  if (config.evmEnabled) {
    const adapter = getEvmAdapterInstance();
    try {
      const conn = await adapter.connect();
      contractAddresses = conn.contracts;

      const existingEscrow = await adapter.getEscrow(project.id);
      if (existingEscrow.status === 'NONE') {
        const lockRes = await adapter.lockEscrow({
          projectId: project.id,
          buyerActorId: buyer.id,
          buyerWalletAddress: buyer.walletAddress,
          amountUsdc: totalUsdc,
        });
        lockTxHash = lockRes.txHash;
      } else if (existingEscrow.status === 'FUNDED') {
        lockTxHash = project.escrowTxHash || existingLedgerTxHash || '';
        if (!lockTxHash) {
          throw new HttpError(
            503,
            'EVM_UNAVAILABLE',
            `Escrow for project ${project.id} is FUNDED on-chain without recorded lock txHash`
          );
        }
      } else {
        throw new HttpError(
          409,
          'ESCROW_ALREADY_FINALIZED',
          `On-chain escrow already finalized (${existingEscrow.status})`
        );
      }
      usedRail = 'evm_usdc_escrow';
    } catch (err) {
      throw toEvmUnavailableError(err, 'EVM escrow lock unavailable');
    }
  } else {
    usedRail = 'offchain_credits';
    lockTxHash =
      project.escrowTxHash ||
      existingLedgerTxHash ||
      computeSha256Hex(`offchain:lock:${project.id}:${Date.now()}`);
  }

  if (!alreadyLockedInLedger) {
    await ledgerRepo.recordEntry({
      actorId: buyer.id,
      entryType: 'escrow_lock',
      currency: 'USDC',
      deltaAmount: -totalUsdc,
      referenceType: 'project',
      referenceId: project.id,
      txHash: lockTxHash,
      note: `${usedRail === 'evm_usdc_escrow' ? 'EVM' : 'Off-chain'} escrow lock for ${project.title}`,
    });
  }

  const updatedProject = await projectsRepo.updateStatus(project.id, {
    escrowTxHash: lockTxHash,
    settlementRail: usedRail,
    escrowAmountUsdc: totalUsdc,
  });

  return {
    project: updatedProject,
    lockTxHash,
    rail: usedRail,
    amountUsdc: totalUsdc,
    contractAddresses,
  };
}

export function computeSettlementSplits(input: {
  project: Project;
  idea: VaultIdea | null;
  tasks: FungibleTask[];
  actorsById: Map<string, ActorPublic>;
  treasuryActorId: string;
}): SettlementSplit[] {
  const { project, idea, tasks, actorsById, treasuryActorId } = input;
  const totalUsdc = Number(
    (project.escrowAmountUsdc > 0 ? project.escrowAmountUsdc : project.budgetUsd).toFixed(6)
  );
  const treasuryWallet =
    actorsById.get(treasuryActorId)?.walletAddress || deriveActorAddress(treasuryActorId);

  if (project.desiredAsset === 'raw_idea') {
    if (idea) {
      const ideatorWallet =
        actorsById.get(idea.ideatorId)?.walletAddress || deriveActorAddress(idea.ideatorId);
      const ideatorBps = 8500;
      const treasuryBps = 1500;
      const ideatorUsdc = Number(((totalUsdc * ideatorBps) / 10_000).toFixed(6));
      const treasuryUsdc = Number((totalUsdc - ideatorUsdc).toFixed(6));
      return [
        {
          actorId: idea.ideatorId,
          role: 'ideator',
          walletAddress: ideatorWallet,
          amountUsdc: ideatorUsdc,
          bps: ideatorBps,
        },
        {
          actorId: treasuryActorId,
          role: 'platform_treasury',
          walletAddress: treasuryWallet,
          amountUsdc: treasuryUsdc,
          bps: treasuryBps,
        },
      ];
    }

    return [
      {
        actorId: treasuryActorId,
        role: 'platform_treasury',
        walletAddress: treasuryWallet,
        amountUsdc: totalUsdc,
        bps: 10_000,
      },
    ];
  }

  // polished_product splits: 15% ideator (if idea), 10% platform fee, 75% worker pool (or 90% if no idea)
  const ideatorBps = idea ? 1500 : 0;
  const baseTreasuryBps = 1000;
  const workerPoolBps = 10_000 - ideatorBps - baseTreasuryBps;

  const humanWorkerTasks = tasks.filter(
    (t) => t.status !== 'cancelled' && t.claimedByActorId !== null
  );
  const totalAllTasksBounty = tasks
    .filter((t) => t.status !== 'cancelled')
    .reduce((acc, t) => acc + Math.max(0, t.bountyUsdc), 0);

  const workerBountyByActor = new Map<string, number>();
  for (const t of humanWorkerTasks) {
    if (!t.claimedByActorId) continue;
    const prev = workerBountyByActor.get(t.claimedByActorId) ?? 0;
    workerBountyByActor.set(t.claimedByActorId, prev + Math.max(1, t.bountyUsdc));
  }

  const splits: SettlementSplit[] = [];
  let allocatedBps = 0;

  if (idea && ideatorBps > 0) {
    const ideatorWallet =
      actorsById.get(idea.ideatorId)?.walletAddress || deriveActorAddress(idea.ideatorId);
    splits.push({
      actorId: idea.ideatorId,
      role: 'ideator',
      walletAddress: ideatorWallet,
      amountUsdc: Number(((totalUsdc * ideatorBps) / 10_000).toFixed(6)),
      bps: ideatorBps,
    });
    allocatedBps += ideatorBps;
  }

  const denominator =
    totalAllTasksBounty > 0
      ? totalAllTasksBounty
      : Array.from(workerBountyByActor.values()).reduce((a, b) => a + b, 0);

  if (workerBountyByActor.size > 0 && denominator > 0) {
    for (const [workerActorId, workerBounty] of workerBountyByActor.entries()) {
      const shareBps = Math.floor((workerPoolBps * workerBounty) / denominator);
      if (shareBps <= 0) continue;
      const workerWallet =
        actorsById.get(workerActorId)?.walletAddress || deriveActorAddress(workerActorId);
      splits.push({
        actorId: workerActorId,
        role: 'worker',
        walletAddress: workerWallet,
        amountUsdc: Number(((totalUsdc * shareBps) / 10_000).toFixed(6)),
        bps: shareBps,
      });
      allocatedBps += shareBps;
    }
  }

  const treasuryBps = 10_000 - allocatedBps;
  const allocatedUsdc = splits.reduce((acc, s) => acc + s.amountUsdc, 0);
  const treasuryUsdc = Number(Math.max(0, totalUsdc - allocatedUsdc).toFixed(6));

  splits.push({
    actorId: treasuryActorId,
    role: 'platform_treasury',
    walletAddress: treasuryWallet,
    amountUsdc: treasuryUsdc,
    bps: treasuryBps,
  });

  return splits;
}

export interface SettleProjectOutput {
  project: Project;
  provenance: ProvenanceCertificate;
  rail: SettlementRail;
  lockTxHash: string;
  releaseTxHash: string;
  mintTxHash: string;
  splits: SettlementSplit[];
  onChainTokenId: string | null;
  contractAddresses: ConnectionInfo['contracts'] | null;
}

export async function settleProject(input: {
  project: Project;
  buyer: ActorPublic;
  idea: VaultIdea | null;
  tasks: FungibleTask[];
  actorsById: Map<string, ActorPublic>;
  forceOffchain?: boolean;
}): Promise<SettleProjectOutput> {
  const { project, buyer, idea, tasks, actorsById, forceOffchain } = input;
  const config = getConfig();

  if (forceOffchain && config.evmEnabled) {
    throw new HttpError(
      400,
      'FORCE_OFFCHAIN_FORBIDDEN',
      'forceOffchain is disallowed when EVM settlement is enabled'
    );
  }

  const totalUsdc = Number(
    (project.escrowAmountUsdc > 0 ? project.escrowAmountUsdc : project.budgetUsd || 100).toFixed(6)
  );

  const existingBuyerEscrowRes = await query<{ c: string; tx_hash: string | null }>(
    `SELECT COUNT(*)::text AS c, MAX(tx_hash) AS tx_hash
     FROM credits_ledger
     WHERE actor_id = $1 AND entry_type = 'escrow_lock' AND reference_type = 'project' AND reference_id = $2`,
    [buyer.id, project.id]
  );
  const alreadyLockedInLedger = Number(existingBuyerEscrowRes.rows[0]?.c ?? 0) > 0;
  const existingLedgerTxHash = existingBuyerEscrowRes.rows[0]?.tx_hash ?? null;

  if (!alreadyLockedInLedger) {
    const buyerUsdc = await ledgerRepo.getBalance(buyer.id, 'USDC');
    if (buyerUsdc < totalUsdc) {
      throw new HttpError(
        402,
        'INSUFFICIENT_USDC_BALANCE',
        `Insufficient USDC balance (${buyerUsdc} USDC) to settle ${totalUsdc} USDC escrow for project "${project.title}".`
      );
    }
  }

  const splits = computeSettlementSplits({
    project,
    idea,
    tasks,
    actorsById,
    treasuryActorId: config.treasuryActorId,
  });

  const assetType: ProvenanceAssetType =
    project.desiredAsset === 'raw_idea'
      ? 'raw_idea_vault_lock'
      : 'polished_product_work_for_hire';
  const licenseType: LicenseType =
    project.desiredAsset === 'raw_idea' ? 'EXCLUSIVE_VAULT_LOCK' : 'WORK_FOR_HIRE_COMMERCIAL';

  const specHash =
    project.specsHash ||
    computeSha256Hex(
      JSON.stringify({
        projectId: project.id,
        title: project.title,
        domain: project.domain,
        desiredAsset: project.desiredAsset,
        taskIds: tasks.map((t) => t.id),
      })
    );
  const priorityHash = idea?.priorityHash || specHash;
  const manifestPayload = {
    projectId: project.id,
    ideaId: idea?.id ?? null,
    buyerId: buyer.id,
    assetType,
    licenseType,
    specHash,
    priorityHash,
    deliverableTaskCount: tasks.length,
    settledAt: new Date().toISOString(),
  };
  const manifestDigest = computeSha256Hex(JSON.stringify(manifestPayload));
  const manifestUri = `brokerforge://provenance/${project.id}/${manifestDigest.slice(2, 18)}.json`;
  const licenseTermsHash = computeSha256Hex(
    `${licenseType}:${assetType}:${project.id}:${buyer.id}`
  );

  let usedRail: SettlementRail;
  let lockTxHash: string;
  let releaseTxHash: string;
  let mintTxHash: string;
  let tokenId: string | null = null;
  let chainId: number | null = null;
  let contractAddress: string | null = null;
  let contractAddresses: ConnectionInfo['contracts'] | null = null;

  if (config.evmEnabled) {
    try {
      const adapter = getEvmAdapterInstance();
      const conn = await adapter.connect();
      contractAddresses = conn.contracts;

      const existingEscrow = await adapter.getEscrow(project.id);
      if (existingEscrow.status === 'NONE') {
        const lockRes = await adapter.lockEscrow({
          projectId: project.id,
          buyerActorId: buyer.id,
          buyerWalletAddress: buyer.walletAddress,
          amountUsdc: totalUsdc,
        });
        lockTxHash = lockRes.txHash;
      } else if (existingEscrow.status === 'FUNDED') {
        lockTxHash = project.escrowTxHash || existingLedgerTxHash || '';
      } else {
        throw new HttpError(
          409,
          'ESCROW_ALREADY_FINALIZED',
          `On-chain escrow already finalized (${existingEscrow.status})`
        );
      }

      const releaseRes = await adapter.releaseEscrowSplits({
        projectId: project.id,
        splits,
      });
      releaseTxHash = releaseRes.txHash;
      if (!lockTxHash) {
        lockTxHash = releaseTxHash;
      }

      const certRes = await adapter.mintProvenanceCertificate({
        projectId: project.id,
        ideaId: idea?.id ?? null,
        buyerId: buyer.id,
        buyerWalletAddress: buyer.walletAddress,
        assetType,
        title: project.title,
        priorityHash,
        specHash,
        manifestUri,
        licenseType,
        licenseTermsHash,
      });

      usedRail = 'evm_usdc_escrow';
      mintTxHash = certRes.txHash || releaseTxHash;
      tokenId = certRes.tokenId;
      chainId = certRes.chainId;
      contractAddress = certRes.contractAddress;
    } catch (err) {
      throw toEvmUnavailableError(err, 'EVM settlement failed');
    }
  } else {
    usedRail = 'offchain_credits';
    lockTxHash =
      project.escrowTxHash ||
      existingLedgerTxHash ||
      computeSha256Hex(`offchain:lock:${project.id}:${Date.now()}`);
    releaseTxHash = computeSha256Hex(`offchain:release:${project.id}:${Date.now()}`);
    mintTxHash = computeSha256Hex(`offchain:mint:${project.id}:${Date.now()}`);
  }

  // Record buyer escrow debit mirror cleanly if not already locked during /commission
  if (!alreadyLockedInLedger) {
    await ledgerRepo.recordEntry({
      actorId: buyer.id,
      entryType: 'escrow_lock',
      currency: 'USDC',
      deltaAmount: -totalUsdc,
      referenceType: 'project',
      referenceId: project.id,
      txHash: lockTxHash,
      note: `${usedRail === 'evm_usdc_escrow' ? 'EVM' : 'Off-chain'} escrow lock for ${project.title}`,
    });
  }

  // Credit split recipients in off-chain ledger audit log (avoid duplicating task-approval payouts)
  const projectTaskIds = tasks.map((t) => t.id);
  for (const s of splits) {
    if (s.amountUsdc <= 0) continue;
    const entryType =
      s.role === 'platform_treasury'
        ? 'platform_fee'
        : s.role === 'ideator'
          ? 'escrow_release'
          : 'task_bounty_payout';

    const existingForRef = await query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM credits_ledger
       WHERE actor_id = $1 AND reference_type = 'project_settlement' AND reference_id = $2`,
      [s.actorId, project.id]
    );
    if (Number(existingForRef.rows[0]?.c ?? 0) > 0) continue;

    let deltaToRecord = s.amountUsdc;
    if (s.role === 'worker' && projectTaskIds.length > 0) {
      const paidAtApprovalRes = await query<{ total: string }>(
        `SELECT COALESCE(SUM(delta_amount), 0)::text AS total
         FROM credits_ledger
         WHERE actor_id = $1
           AND currency = 'USDC'
           AND entry_type = 'task_bounty_payout'
           AND reference_type = 'task_bounty_approval'
           AND reference_id = ANY($2::text[])`,
        [s.actorId, projectTaskIds]
      );
      const alreadyPaid = Number(paidAtApprovalRes.rows[0]?.total ?? 0);
      deltaToRecord = Number(Math.max(0, s.amountUsdc - alreadyPaid).toFixed(6));
    }

    if (deltaToRecord > 0) {
      await ledgerRepo.recordEntry({
        actorId: s.actorId,
        entryType,
        currency: 'USDC',
        deltaAmount: deltaToRecord,
        referenceType: 'project_settlement',
        referenceId: project.id,
        txHash: releaseTxHash,
        note: `Settlement release (${s.role}, ${s.bps} bps) for ${project.title}`,
      });
    }
  }

  for (const task of tasks) {
    if (task.status !== 'settled' && task.status !== 'cancelled') {
      await tasksRepo.markApprovedAndSettled(task.id, true);
    }
  }

  if (project.desiredAsset === 'raw_idea' && idea) {
    await query(
      `UPDATE vault_ideas
       SET bounty_status = 'vault_locked_exclusive',
           exclusive_buyer_id = $2,
           blind_match_lock = TRUE,
           updated_at = NOW()
       WHERE id = $1`,
      [idea.id, buyer.id]
    );
  }

  const provenance = await provenanceRepo.create({
    projectId: project.id,
    ideaId: idea?.id ?? null,
    buyerId: buyer.id,
    assetType,
    title: project.title,
    priorityHash,
    specHash,
    manifestUri,
    licenseTermsHash,
    licenseType,
    tokenId,
    chainId,
    contractAddress,
    txHash: mintTxHash,
  });

  const updatedProject = await projectsRepo.updateStatus(project.id, {
    status: 'settled',
    escrowTxHash: lockTxHash,
    settlementRail: usedRail,
    escrowAmountUsdc: totalUsdc,
  });

  return {
    project: updatedProject,
    provenance,
    rail: usedRail,
    lockTxHash,
    releaseTxHash,
    mintTxHash,
    splits,
    onChainTokenId: tokenId,
    contractAddresses,
  };
}

export async function lookupAndVerifyProvenance(idOrProjectOrToken: string): Promise<{
  certificate: ProvenanceCertificate;
  onChainVerification: ProvenanceVerificationResult | null;
} | null> {
  let cert: ProvenanceCertificate | null = null;
  if (isUuid(idOrProjectOrToken)) {
    cert = await provenanceRepo.getById(idOrProjectOrToken);
    if (!cert) {
      const byProject = await query(
        'SELECT * FROM provenance_certificates WHERE project_id = $1 ORDER BY issued_at DESC LIMIT 1',
        [idOrProjectOrToken]
      );
      if (byProject.rows[0]) {
        cert = mapProvenanceCertificate(byProject.rows[0]);
      }
    }
  }
  if (!cert) {
    const byToken = await query(
      'SELECT * FROM provenance_certificates WHERE token_id = $1 ORDER BY issued_at DESC LIMIT 1',
      [idOrProjectOrToken]
    );
    if (byToken.rows[0]) {
      cert = mapProvenanceCertificate(byToken.rows[0]);
    }
  }
  if (!cert) return null;

  let onChainVerification: ProvenanceVerificationResult | null = null;
  if (cert.tokenId && getConfig().evmEnabled) {
    try {
      const adapter = getEvmAdapterInstance();
      await adapter.connect();
      const verified = await adapter.verifyProvenanceCertificate(cert.tokenId);
      onChainVerification = {
        valid: verified.valid,
        certificate: cert,
        onChainOwner: verified.onChainOwner,
        reason: verified.reason,
      };
    } catch (err) {
      onChainVerification = {
        valid: false,
        certificate: cert,
        onChainOwner: null,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    certificate: cert,
    onChainVerification,
  };
}

export function generateRandomNonceHex(): string {
  return crypto.randomBytes(16).toString('hex');
}
