import crypto from 'node:crypto';
import {
  ActorPublic,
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
import { isUuid } from '../errors.js';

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
  const totalUsdc = Number(
    (project.escrowAmountUsdc > 0 ? project.escrowAmountUsdc : project.budgetUsd || 100).toFixed(6)
  );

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

  let usedRail: SettlementRail = 'offchain_credits';
  let lockTxHash = computeSha256Hex(`offchain:lock:${project.id}:${Date.now()}`);
  let releaseTxHash = computeSha256Hex(`offchain:release:${project.id}:${Date.now()}`);
  let mintTxHash = computeSha256Hex(`offchain:mint:${project.id}:${Date.now()}`);
  let tokenId: string | null = null;
  let chainId: number | null = null;
  let contractAddress: string | null = null;
  let contractAddresses: ConnectionInfo['contracts'] | null = null;

  if (config.evmEnabled && !forceOffchain) {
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
        lockTxHash = project.escrowTxHash || lockTxHash;
      } else {
        throw new Error(`On-chain escrow already finalized (${existingEscrow.status})`);
      }

      const releaseRes = await adapter.releaseEscrowSplits({
        projectId: project.id,
        splits,
      });
      releaseTxHash = releaseRes.txHash;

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
      const msg = err instanceof Error ? err.message : String(err);
      // Fallback cleanly ONLY if RPC / deployment is unavailable; rethrow contract/domain state errors
      if (
        msg.includes('ECONNREFUSED') ||
        msg.includes('could not detect network') ||
        msg.includes('not deployed') ||
        msg.includes('fetch failed')
      ) {
        usedRail = 'offchain_credits';
      } else {
        throw err;
      }
    }
  }

  // Record off-chain buyer escrow debit mirror cleanly (for both EVM & off-chain rails)
  const existingBuyerEscrowRes = await query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM credits_ledger
     WHERE actor_id = $1 AND entry_type = 'escrow_lock' AND reference_type = 'project' AND reference_id = $2`,
    [buyer.id, project.id]
  );
  if (Number(existingBuyerEscrowRes.rows[0]?.c ?? 0) === 0) {
    const buyerUsdc = await ledgerRepo.getBalance(buyer.id, 'USDC');
    if (buyerUsdc >= totalUsdc) {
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
