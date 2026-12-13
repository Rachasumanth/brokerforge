export type SupportedNetworkName = "localhost" | "baseSepolia" | "hardhat" | string;

export type ProvenanceAssetTypeString =
  | "raw_idea_vault_lock"
  | "polished_product_work_for_hire";

export type EscrowStatusString = "NONE" | "FUNDED" | "RELEASED" | "REFUNDED";

export type PaymentAssetString = "USDC" | "NATIVE_ETH";

export type SettlementRailString = "offchain_credits" | "evm_usdc_escrow";

export type LicenseTypeString = "EXCLUSIVE_VAULT_LOCK" | "WORK_FOR_HIRE_COMMERCIAL";

export type SharedLedgerEntryType =
  | "subscription_topup"
  | "credits_grant"
  | "idea_unlock_spend"
  | "conditional_bounty_payout"
  | "task_bounty_payout"
  | "escrow_lock"
  | "escrow_release"
  | "escrow_refund"
  | "platform_fee";

export interface ContractAddresses {
  mockUsdc: string;
  escrowVault: string;
  provenanceRegistry: string;
}

export interface DeploymentManifestRecord {
  network: string;
  chainId: number;
  rpcUrl: string;
  deployedAt: string;
  deployerAddress: string;
  brokerSignerAddress: string;
  platformTreasuryAddress: string;
  contracts: {
    MockUSDC: string;
    EscrowVault: string;
    ProvenanceRegistry: string;
  };
  constructorArgs?: {
    MockUSDC?: unknown[];
    EscrowVault?: [string, string, string];
    ProvenanceRegistry?: [string];
  };
  txHashes?: {
    MockUSDC: string | null;
    EscrowVault: string | null;
    ProvenanceRegistry: string | null;
  };
}

export interface SettlementAdapterConfig {
  rpcUrl?: string;
  network?: SupportedNetworkName;
  chainId?: number;
  brokerPrivateKey?: string;
  platformTreasuryAddress?: string;
  contracts?: Partial<ContractAddresses>;
  autoDeployLocal?: boolean;
  autoStartLocalNode?: boolean;
  envContractsPath?: string;
}

export interface ConnectionInfo {
  network: string;
  chainId: number;
  rpcUrl: string;
  brokerSignerAddress: string;
  platformTreasuryAddress: string;
  contracts: ContractAddresses;
}

export interface UsdcBalanceResult {
  address: string;
  raw: bigint;
  formatted: string;
  amountUsdc: number;
}

export interface FaucetResult {
  txHash: string;
  blockNumber: number;
  recipient: string;
  amountUsdc: number;
  newBalanceUsdc: number;
}

export interface FundEscrowParams {
  projectId: string;
  buyerAddress?: string;
  buyerPrivateKey?: string;
  amountUsdc: number;
  mintFaucetIfNeeded?: boolean;
}

export interface WorkerBpsSplitInput {
  recipient: string;
  bps: number;
}

export interface WorkerAmountSplitInput {
  recipient: string;
  amountUsdc: number;
}

export interface ReleaseEscrowParams {
  projectId: string;
  ideatorAddress?: string;
  ideatorBps?: number;
  ideatorAmountUsdc?: number;
  workers?: WorkerBpsSplitInput[];
  workerAmounts?: WorkerAmountSplitInput[];
  treasuryBps?: number;
  treasuryAmountUsdc?: number;
}

export interface EscrowStateView {
  projectId: string;
  projectIdBytes32: string;
  buyer: string;
  asset: PaymentAssetString;
  totalAmountRaw: bigint;
  totalAmountUsdc: number;
  fundedAt: number;
  settledAt: number;
  status: EscrowStatusString;
}

export interface MintProvenanceParams {
  buyerAddress: string;
  projectId: string;
  assetType: ProvenanceAssetTypeString;
  specHash: string;
  manifestUri: string;
  licenseTermsHash: string;
}

export interface MintedProvenanceResult {
  tokenId: string;
  txHash: string;
  blockNumber: number;
  chainId: number;
  contractAddress: string;
  buyerAddress: string;
  projectId: string;
  projectIdBytes32: string;
  assetType: ProvenanceAssetTypeString;
  specHash: string;
  manifestUri: string;
  licenseTermsHash: string;
  issuedAt: string;
}

export interface OnChainProvenanceRecord {
  tokenId: string;
  owner: string;
  originalBuyer: string;
  projectIdBytes32: string;
  assetType: ProvenanceAssetTypeString;
  specHash: string;
  manifestUri: string;
  licenseTermsHash: string;
  issuedAt: string;
  tokenUri: string;
}

export interface ParsedReceiptEvent {
  contract: "MockUSDC" | "EscrowVault" | "ProvenanceRegistry";
  name: string;
  args: Record<string, unknown>;
}

export interface InspectedTransaction {
  txHash: string;
  status: "success" | "reverted";
  blockNumber: number;
  from: string;
  to: string | null;
  gasUsed: string;
  events: ParsedReceiptEvent[];
}

// Structural compatibility types aligned with @brokerforge/shared SettlementProvider
export interface SharedLedgerMutationInput {
  actorId: string;
  entryType: SharedLedgerEntryType;
  currency: "CREDITS" | "USDC";
  amount: number;
  referenceType?: string | null;
  referenceId?: string | null;
  txHash?: string | null;
  note: string;
}

export interface SharedCreditsLedgerEntry {
  id: string;
  actorId: string;
  entryType: SharedLedgerEntryType;
  currency: "CREDITS" | "USDC";
  deltaAmount: number;
  balanceAfter: number;
  referenceType: string | null;
  referenceId: string | null;
  txHash: string | null;
  note: string;
  createdAt: string;
}

export interface SharedLockEscrowInput {
  projectId: string;
  buyerActorId: string;
  buyerWalletAddress?: string | null;
  amountUsdc: number;
}

export interface SharedEscrowLockResult {
  projectId: string;
  rail: SettlementRailString;
  amountUsdc: number;
  txHash: string;
  contractAddress: string | null;
  chainId: number | null;
}

export interface SharedSettlementSplit {
  actorId: string;
  role: "ideator" | "worker" | "platform_treasury";
  walletAddress?: string | null;
  amountUsdc: number;
  bps: number;
}

export interface SharedReleaseEscrowInput {
  projectId: string;
  splits: SharedSettlementSplit[];
}

export interface SharedEscrowReleaseResult {
  projectId: string;
  rail: SettlementRailString;
  totalReleasedUsdc: number;
  txHash: string;
  splits: SharedSettlementSplit[];
}

export interface SharedRefundEscrowInput {
  projectId: string;
  buyerActorId: string;
  reason: string;
}

export interface SharedEscrowRefundResult {
  projectId: string;
  rail: SettlementRailString;
  refundedUsdc: number;
  txHash: string;
}

export interface SharedMintProvenanceInput {
  projectId: string | null;
  ideaId: string | null;
  buyerId: string;
  buyerWalletAddress?: string | null;
  assetType: ProvenanceAssetTypeString;
  title: string;
  priorityHash: string;
  specHash: string;
  manifestUri: string;
  licenseType: LicenseTypeString;
  licenseTermsHash: string;
}

export interface SharedProvenanceCertificate {
  id: string;
  projectId: string | null;
  ideaId: string | null;
  buyerId: string;
  assetType: ProvenanceAssetTypeString;
  title: string;
  priorityHash: string;
  specHash: string;
  manifestUri: string;
  licenseTermsHash: string;
  licenseType: LicenseTypeString;
  tokenId: string | null;
  chainId: number | null;
  contractAddress: string | null;
  txHash: string | null;
  issuedAt: string;
}

export interface SharedProvenanceVerificationResult {
  valid: boolean;
  certificate: SharedProvenanceCertificate | null;
  onChainOwner: string | null;
  reason?: string;
}
