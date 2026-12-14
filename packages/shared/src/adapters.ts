import { z } from 'zod';
import {
  LedgerCurrency,
  LedgerEntryType,
  ProvenanceAssetType,
  SettlementRail,
} from './enums.js';
import {
  CreditsLedgerEntry,
  LicenseType,
  ProvenanceCertificate,
} from './entities.js';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMImageAttachment {
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface LLMGenerateRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  model?: string;
  attachments?: LLMImageAttachment[];
}

export interface LLMGenerateResponse {
  text: string;
  providerId: string;
  model: string;
  latencyMs: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface LLMStructuredRequest<T> extends LLMGenerateRequest {
  schema: z.ZodType<T>;
  schemaName: string;
}

export interface LLMStructuredResponse<T> extends LLMGenerateResponse {
  data: T;
}

export interface LLMProviderHealth {
  providerId: string;
  healthy: boolean;
  configuredKeys: number;
  activeKeyIndex: number;
  successCount: number;
  failureCount: number;
  lastError: string | null;
  avgLatencyMs: number | null;
}

export interface LLMProvider {
  readonly id: string;
  readonly name: string;
  generateText(request: LLMGenerateRequest): Promise<LLMGenerateResponse>;
  generateStructuredJSON<T>(request: LLMStructuredRequest<T>): Promise<LLMStructuredResponse<T>>;
  embedText?(text: string): Promise<number[]>;
  healthCheck(): Promise<LLMProviderHealth>;
}

export interface LLMRouterInterface {
  registerProvider(provider: LLMProvider): void;
  routeAndGenerate(request: LLMGenerateRequest): Promise<LLMGenerateResponse>;
  routeAndGenerateStructured<T>(request: LLMStructuredRequest<T>): Promise<LLMStructuredResponse<T>>;
  getProviderHealth(): Promise<LLMProviderHealth[]>;
}

export interface LedgerMutationInput {
  actorId: string;
  entryType: LedgerEntryType;
  currency: LedgerCurrency;
  amount: number;
  referenceType?: string | null;
  referenceId?: string | null;
  txHash?: string | null;
  note: string;
}

export interface LockEscrowInput {
  projectId: string;
  buyerActorId: string;
  buyerWalletAddress?: string | null;
  amountUsdc: number;
}

export interface EscrowLockResult {
  projectId: string;
  rail: SettlementRail;
  amountUsdc: number;
  txHash: string;
  contractAddress: string | null;
  chainId: number | null;
}

export interface SettlementSplit {
  actorId: string;
  role: 'ideator' | 'worker' | 'platform_treasury';
  walletAddress?: string | null;
  amountUsdc: number;
  bps: number;
}

export interface ReleaseEscrowInput {
  projectId: string;
  splits: SettlementSplit[];
}

export interface EscrowReleaseResult {
  projectId: string;
  rail: SettlementRail;
  totalReleasedUsdc: number;
  txHash: string;
  splits: SettlementSplit[];
}

export interface RefundEscrowInput {
  projectId: string;
  buyerActorId: string;
  reason: string;
}

export interface EscrowRefundResult {
  projectId: string;
  rail: SettlementRail;
  refundedUsdc: number;
  txHash: string;
}

export interface MintProvenanceInput {
  projectId: string | null;
  ideaId: string | null;
  buyerId: string;
  buyerWalletAddress?: string | null;
  assetType: ProvenanceAssetType;
  title: string;
  priorityHash: string;
  specHash: string;
  manifestUri: string;
  licenseType: LicenseType;
  licenseTermsHash: string;
}

export interface ProvenanceVerificationResult {
  valid: boolean;
  certificate: ProvenanceCertificate | null;
  onChainOwner: string | null;
  reason?: string;
}

export interface SettlementProvider {
  readonly rail: SettlementRail;
  getBalance(actorId: string, currency: LedgerCurrency): Promise<number>;
  creditAccount(input: LedgerMutationInput): Promise<CreditsLedgerEntry>;
  debitAccount(input: LedgerMutationInput): Promise<CreditsLedgerEntry>;
  lockEscrow(input: LockEscrowInput): Promise<EscrowLockResult>;
  releaseEscrowSplits(input: ReleaseEscrowInput): Promise<EscrowReleaseResult>;
  refundEscrow(input: RefundEscrowInput): Promise<EscrowRefundResult>;
  mintProvenanceCertificate(input: MintProvenanceInput): Promise<ProvenanceCertificate>;
  verifyProvenanceCertificate(tokenOrCertId: string): Promise<ProvenanceVerificationResult>;
}

export interface StoragePutResult {
  key: string;
  uri: string;
  sha256: string;
  bytes: number;
}

export interface StorageProvider {
  putObject(key: string, data: Buffer | string, contentType?: string): Promise<StoragePutResult>;
  getObject(uriOrKey: string): Promise<Buffer>;
  putJsonManifest(key: string, payload: unknown): Promise<StoragePutResult>;
  computeSha256(data: Buffer | string): string;
}

export interface SandboxCheckInput {
  runId: string;
  language: 'typescript' | 'javascript' | 'python' | 'markdown' | 'json';
  files: Record<string, string>;
  testCommand?: string;
  timeoutMs?: number;
}

export interface SandboxArtifactTestInput {
  taskId: string;
  submissionId: string;
  deliverableArtifact: Record<string, unknown>;
  acceptanceCriteria: string[];
}

export interface SandboxCheckResult {
  runId: string;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  logs: string[];
  summary: string;
}

export interface SandboxProvider {
  runCheck(input: SandboxCheckInput): Promise<SandboxCheckResult>;
  executeArtifactTest(input: SandboxArtifactTestInput): Promise<SandboxCheckResult>;
  getRunLogs(runId: string): Promise<string[]>;
}
