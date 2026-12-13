import assert from "node:assert/strict";
import { Wallet } from "ethers";
import {
  EvmSettlementAdapter,
  deriveActorAddress,
} from "../src";

async function main() {
  const adapter = EvmSettlementAdapter.fromEnv({
    autoStartLocalNode: true,
    autoDeployLocal: true,
  });

  const info = await adapter.connect();
  console.log("[smoke:local] Connected:", JSON.stringify(info, null, 2));

  const suffix = Date.now().toString(36);
  const buyerActorId = `smoke-buyer-${suffix}`;
  const ideatorActorId = `smoke-ideator-${suffix}`;
  const devActorId = `smoke-dev-${suffix}`;
  const qaActorId = `smoke-qa-${suffix}`;

  const buyerAddr = deriveActorAddress(buyerActorId);
  const ideatorAddr = deriveActorAddress(ideatorActorId);
  const devAddr = deriveActorAddress(devActorId);
  const qaAddr = deriveActorAddress(qaActorId);

  // 1. Fund MockUSDC to buyer wallet via faucet
  const faucet = await adapter.fundMockUsdc(buyerAddr, 500);
  assert.equal(faucet.amountUsdc, 500);
  assert.equal(faucet.newBalanceUsdc, 500);
  console.log(`[smoke:local] Faucet tx=${faucet.txHash} buyer=${buyerAddr} bal=${faucet.newBalanceUsdc}`);

  // 2. Lock escrow on-chain ($1,000 USDC)
  const projectId = `smoke-proj-${suffix}`;
  const lockRes = await adapter.lockEscrow({
    projectId,
    buyerActorId,
    buyerWalletAddress: buyerAddr,
    amountUsdc: 1000,
  });
  assert.equal(lockRes.rail, "evm_usdc_escrow");
  assert.equal(lockRes.amountUsdc, 1000);
  const lockedState = await adapter.getEscrow(projectId);
  assert.equal(lockedState.status, "FUNDED");
  assert.equal(lockedState.totalAmountUsdc, 1000);
  console.log(`[smoke:local] Escrow locked tx=${lockRes.txHash} status=${lockedState.status}`);

  // 3. Atomic multi-party release (15% ideator, 50% dev, 25% qa, 10% treasury)
  const releaseRes = await adapter.releaseEscrowSplits({
    projectId,
    splits: [
      { actorId: ideatorActorId, role: "ideator", walletAddress: ideatorAddr, amountUsdc: 150, bps: 1500 },
      { actorId: devActorId, role: "worker", walletAddress: devAddr, amountUsdc: 500, bps: 5000 },
      { actorId: qaActorId, role: "worker", walletAddress: qaAddr, amountUsdc: 250, bps: 2500 },
      {
        actorId: "platform-treasury",
        role: "platform_treasury",
        walletAddress: info.platformTreasuryAddress,
        amountUsdc: 100,
        bps: 1000,
      },
    ],
  });
  assert.equal(releaseRes.totalReleasedUsdc, 1000);
  assert.equal((await adapter.getUsdcBalance(ideatorAddr)).amountUsdc, 150);
  assert.equal((await adapter.getUsdcBalance(devAddr)).amountUsdc, 500);
  assert.equal((await adapter.getUsdcBalance(qaAddr)).amountUsdc, 250);
  console.log(`[smoke:local] Escrow released tx=${releaseRes.txHash}`);

  // 4. Inspect EscrowReleased receipt
  const releaseReceipt = await adapter.inspectTxReceipt(releaseRes.txHash);
  assert.equal(releaseReceipt.status, "success");
  assert.ok(releaseReceipt.events.some((e) => e.contract === "EscrowVault" && e.name === "EscrowReleased"));

  // 5. Mint Provenance NFT & verify tokenURI + on-chain ownership
  const cert = await adapter.mintProvenanceCertificate({
    projectId,
    ideaId: `smoke-idea-${suffix}`,
    buyerId: buyerActorId,
    buyerWalletAddress: buyerAddr,
    assetType: "polished_product_work_for_hire",
    title: "Smoke Test Work-for-Hire Provenance",
    priorityHash: `priority-${suffix}`,
    specHash: `spec-${suffix}`,
    manifestUri: `https://brokerforge.local/provenance/${projectId}.json`,
    licenseType: "WORK_FOR_HIRE_COMMERCIAL",
    licenseTermsHash: `license-${suffix}`,
  });
  assert.ok(cert.tokenId && Number(cert.tokenId) >= 1);
  assert.ok(cert.txHash);

  const tokenUri = await adapter.getTokenUri(cert.tokenId!);
  assert.equal(tokenUri, `https://brokerforge.local/provenance/${projectId}.json`);

  const verified = await adapter.verifyProvenanceCertificate(cert.tokenId!);
  assert.equal(verified.valid, true);
  assert.equal(verified.onChainOwner?.toLowerCase(), buyerAddr.toLowerCase());
  console.log(
    `[smoke:local] Provenance NFT minted tokenId=${cert.tokenId} owner=${verified.onChainOwner} tx=${cert.txHash}`
  );

  // 6. Test cancellation/refund flow on a second project
  const refundProjectId = `smoke-refund-${suffix}`;
  await adapter.lockEscrow({
    projectId: refundProjectId,
    buyerActorId,
    buyerWalletAddress: buyerAddr,
    amountUsdc: 250,
  });
  const refundRes = await adapter.refundEscrow({
    projectId: refundProjectId,
    buyerActorId,
    reason: "smoke test cancellation before settlement",
  });
  assert.equal(refundRes.refundedUsdc, 250);
  assert.equal((await adapter.getEscrow(refundProjectId)).status, "REFUNDED");
  assert.equal((await adapter.getUsdcBalance(buyerAddr)).amountUsdc, 750); // 500 faucet + 250 refund
  console.log(`[smoke:local] Escrow refunded tx=${refundRes.txHash} buyerUsdc=750`);

  // 7. Test buyer-signed direct escrow lock with fresh random buyer wallet
  const freshBuyer = Wallet.createRandom();
  const directProjectId = `smoke-direct-${suffix}`;
  const directLock = await adapter.fundAndLockEscrow({
    projectId: directProjectId,
    buyerAddress: freshBuyer.address,
    buyerPrivateKey: freshBuyer.privateKey,
    amountUsdc: 350,
    mintFaucetIfNeeded: true,
  });
  assert.equal(directLock.amountUsdc, 350);
  const directState = await adapter.getEscrow(directProjectId);
  assert.equal(directState.status, "FUNDED");
  assert.equal(directState.buyer.toLowerCase(), freshBuyer.address.toLowerCase());
  console.log(`[smoke:local] Direct buyer-signed lock tx=${directLock.txHash} buyer=${freshBuyer.address}`);

  console.log("[smoke:local] ALL LIVE EVM CHECKS PASSED!");
}

main().catch((err) => {
  console.error("[smoke:local] FAILED:", err);
  process.exit(1);
});
