import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as dotenv from "dotenv";
import {
  Contract,
  ContractFactory,
  Interface,
  JsonRpcProvider,
  NonceManager,
  Wallet,
  formatUnits,
  getAddress,
  id as keccakId,
  isAddress,
  parseEther,
  parseUnits,
} from "ethers";
import { EscrowVaultArtifact, MockUSDCArtifact, ProvenanceRegistryArtifact } from "./generated/artifacts";
import type {
  ConnectionInfo,
  ContractAddresses,
  DeploymentManifestRecord,
  EscrowStateView,
  EscrowStatusString,
  FaucetResult,
  FundEscrowParams,
  InspectedTransaction,
  MintProvenanceParams,
  MintedProvenanceResult,
  OnChainProvenanceRecord,
  ParsedReceiptEvent,
  PaymentAssetString,
  ProvenanceAssetTypeString,
  ReleaseEscrowParams,
  SettlementAdapterConfig,
  SharedCreditsLedgerEntry,
  SharedEscrowLockResult,
  SharedEscrowRefundResult,
  SharedEscrowReleaseResult,
  SharedLedgerMutationInput,
  SharedLockEscrowInput,
  SharedMintProvenanceInput,
  SharedProvenanceCertificate,
  SharedProvenanceVerificationResult,
  SharedRefundEscrowInput,
  SharedReleaseEscrowInput,
  UsdcBalanceResult,
} from "./types";

// Hardhat's well-known deterministic local dev accounts (ONLY used on localhost chainId 31337)
const HARDHAT_DEV_ACCOUNT_0_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const HARDHAT_DEV_ACCOUNT_1_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const ESCROW_STATUS_LABELS: EscrowStatusString[] = ["NONE", "FUNDED", "RELEASED", "REFUNDED"];
const PAYMENT_ASSET_LABELS: PaymentAssetString[] = ["USDC", "NATIVE_ETH"];

function findRepoRoot(startDir: string): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (
      fs.existsSync(path.join(current, "package.json")) &&
      fs.existsSync(path.join(current, "packages"))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir, "../..");
}

function getPackageRoot(): string {
  // Works from both src/ and dist/
  return path.resolve(__dirname, "..");
}

function loadEnvFiles(envContractsPath?: string): void {
  const pkgRoot = getPackageRoot();
  const repoRoot = findRepoRoot(pkgRoot);

  const candidates = [
    path.join(repoRoot, ".env"),
    path.join(pkgRoot, ".env"),
    envContractsPath ? path.resolve(envContractsPath) : path.join(repoRoot, ".env.contracts"),
  ];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false });
    }
  }
}

export function loadDeploymentManifest(networkName = "localhost"): DeploymentManifestRecord | null {
  const pkgRoot = getPackageRoot();
  const manifestPath = path.join(pkgRoot, "deployments", `${networkName}.json`);
  if (!fs.existsSync(manifestPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(manifestPath, "utf8")) as DeploymentManifestRecord;
  } catch {
    return null;
  }
}

export function toProjectBytes32(projectIdOrHex: string): string {
  if (/^0x[0-9a-fA-F]{64}$/.test(projectIdOrHex)) {
    return projectIdOrHex;
  }
  return keccakId(projectIdOrHex);
}

export function toBytes32Hash(valueOrHex: string): string {
  if (/^0x[0-9a-fA-F]{64}$/.test(valueOrHex)) {
    return valueOrHex;
  }
  return keccakId(valueOrHex);
}

export function deriveActorAddress(actorIdOrAddress: string): string {
  if (isAddress(actorIdOrAddress)) {
    return getAddress(actorIdOrAddress);
  }
  const digest = keccakId(`brokerforge:actor:${actorIdOrAddress}`);
  return getAddress(`0x${digest.slice(26)}`);
}

export function parseUsdc(amountUsdc: number | string): bigint {
  const normalized = typeof amountUsdc === "number" ? amountUsdc.toFixed(6) : amountUsdc;
  return parseUnits(normalized, 6);
}

export function formatUsdc(raw: bigint): number {
  return Number(formatUnits(raw, 6));
}

function normalizeSerialize(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(normalizeSerialize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (!/^\d+$/.test(k)) {
        out[k] = normalizeSerialize(v);
      }
    }
    return out;
  }
  return value;
}

export class SettlementAdapter {
  public readonly rail = "evm_usdc_escrow" as const;

  private readonly config: SettlementAdapterConfig;
  private provider: JsonRpcProvider | null = null;
  private brokerWallet: Wallet | null = null;
  private brokerSigner: NonceManager | null = null;
  private addresses: ContractAddresses | null = null;
  private chainId: number | null = null;
  private networkName: string;
  private rpcUrl: string;
  private platformTreasuryAddress: string | null = null;
  private txMutex: Promise<unknown> = Promise.resolve();

  constructor(config: SettlementAdapterConfig = {}) {
    loadEnvFiles(config.envContractsPath);
    this.config = config;
    this.networkName =
      config.network ||
      process.env.EVM_NETWORK ||
      (process.env.BASE_SEPOLIA_RPC_URL && process.env.EVM_NETWORK === "baseSepolia"
        ? "baseSepolia"
        : "localhost");
    this.rpcUrl =
      config.rpcUrl ||
      (this.networkName === "baseSepolia"
        ? process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org"
        : process.env.EVM_RPC_URL || process.env.HARDHAT_RPC_URL || "http://127.0.0.1:8545");
  }

  static fromEnv(overrides: SettlementAdapterConfig = {}): SettlementAdapter {
    loadEnvFiles(overrides.envContractsPath);
    return new SettlementAdapter(overrides);
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.txMutex.then(async () => {
      try {
        return await fn();
      } catch (err) {
        this.brokerSigner?.reset();
        throw err;
      }
    }, async () => {
      try {
        return await fn();
      } catch (err) {
        this.brokerSigner?.reset();
        throw err;
      }
    });
    this.txMutex = next.catch(() => undefined);
    return next;
  }

  private createRpcProvider(): JsonRpcProvider {
    return new JsonRpcProvider(this.rpcUrl, undefined, {
      cacheTimeout: -1,
    });
  }

  private resolvePrivateKey(chainId: number): string {
    const explicit =
      this.config.brokerPrivateKey ||
      process.env.BROKER_SIGNER_PRIVATE_KEY ||
      process.env.DEPLOYER_PRIVATE_KEY;

    if (explicit && explicit.trim().length > 0) {
      const trimmed = explicit.trim();
      return trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
    }

    if (chainId === 31337) {
      return HARDHAT_DEV_ACCOUNT_0_PK;
    }

    throw new Error(
      `Missing BROKER_SIGNER_PRIVATE_KEY or DEPLOYER_PRIVATE_KEY for chainId=${chainId}. ` +
        `Refusing to fall back to Hardhat dev keys on non-local networks.`
    );
  }

  private async isRpcReachable(): Promise<boolean> {
    try {
      const p = this.createRpcProvider();
      await p.getBlockNumber();
      p.destroy();
      return true;
    } catch {
      return false;
    }
  }

  async ensureLocalNodeRunning(): Promise<void> {
    if (await this.isRpcReachable()) return;

    const pkgRoot = getPackageRoot();
    const localUpScript = path.join(pkgRoot, "scripts", "local-up.mjs");
    if (!fs.existsSync(localUpScript)) {
      throw new Error(`RPC ${this.rpcUrl} unreachable and local-up script missing at ${localUpScript}`);
    }

    const res = spawnSync(process.execPath, [localUpScript], {
      cwd: pkgRoot,
      stdio: "inherit",
      env: { ...process.env, EVM_RPC_URL: this.rpcUrl, HARDHAT_RPC_URL: this.rpcUrl },
    });

    if (res.status !== 0) {
      throw new Error(`Failed to start local Hardhat EVM node via ${localUpScript} (code=${res.status})`);
    }
  }

  async connect(): Promise<ConnectionInfo> {
    if (this.config.autoStartLocalNode && this.networkName === "localhost") {
      await this.ensureLocalNodeRunning();
    }

    if (!this.provider) {
      this.provider = this.createRpcProvider();
    }

    const network = await this.provider.getNetwork();
    this.chainId = Number(network.chainId);

    const pk = this.resolvePrivateKey(this.chainId);
    this.brokerWallet = new Wallet(pk, this.provider);
    this.brokerSigner = new NonceManager(this.brokerWallet);

    const manifest = loadDeploymentManifest(this.networkName);
    const mockUsdc =
      this.config.contracts?.mockUsdc ||
      process.env.MOCK_USDC_ADDRESS ||
      manifest?.contracts.MockUSDC ||
      "";
    const escrowVault =
      this.config.contracts?.escrowVault ||
      process.env.ESCROW_VAULT_ADDRESS ||
      manifest?.contracts.EscrowVault ||
      "";
    const provenanceRegistry =
      this.config.contracts?.provenanceRegistry ||
      process.env.PROVENANCE_REGISTRY_ADDRESS ||
      manifest?.contracts.ProvenanceRegistry ||
      "";

    this.platformTreasuryAddress =
      this.config.platformTreasuryAddress ||
      process.env.PLATFORM_TREASURY_ADDRESS ||
      manifest?.platformTreasuryAddress ||
      (this.chainId === 31337 ? HARDHAT_DEV_ACCOUNT_1_ADDRESS : this.brokerWallet.address);

    const hasAll = Boolean(mockUsdc && escrowVault && provenanceRegistry);
    let contractsLive = false;
    if (hasAll) {
      const codes = await Promise.all([
        this.provider.getCode(mockUsdc),
        this.provider.getCode(escrowVault),
        this.provider.getCode(provenanceRegistry),
      ]);
      contractsLive = codes.every((c) => c && c !== "0x");
    }

    if (!contractsLive) {
      if (this.config.autoDeployLocal && this.chainId === 31337) {
        await this.deployLocalContracts();
      } else {
        throw new Error(
          `BrokerForge contracts are not deployed on ${this.networkName} (${this.rpcUrl}). ` +
            `Run \`npm --workspace=@brokerforge/contracts run local:up\` or pass autoDeployLocal: true.`
        );
      }
    } else {
      this.addresses = {
        mockUsdc,
        escrowVault,
        provenanceRegistry,
      };
    }

    return this.getConnectionInfo();
  }

  async deployLocalContracts(): Promise<ConnectionInfo> {
    if (!this.provider) {
      this.provider = this.createRpcProvider();
    }
    const network = await this.provider.getNetwork();
    this.chainId = Number(network.chainId);
    if (!this.brokerWallet || !this.brokerSigner) {
      this.brokerWallet = new Wallet(this.resolvePrivateKey(this.chainId), this.provider);
      this.brokerSigner = new NonceManager(this.brokerWallet);
    }

    const deployer = this.brokerSigner;
    const deployerAddress = this.brokerWallet.address;
    const treasury =
      this.platformTreasuryAddress ||
      this.config.platformTreasuryAddress ||
      process.env.PLATFORM_TREASURY_ADDRESS ||
      (this.chainId === 31337 ? HARDHAT_DEV_ACCOUNT_1_ADDRESS : deployerAddress);

    return this.runSerialized(async () => {
      const usdcFactory = new ContractFactory(
        MockUSDCArtifact.abi,
        MockUSDCArtifact.bytecode,
        deployer
      );
      const usdc = await usdcFactory.deploy();
      await usdc.waitForDeployment();
      const usdcAddress = await usdc.getAddress();

      const vaultFactory = new ContractFactory(
        EscrowVaultArtifact.abi,
        EscrowVaultArtifact.bytecode,
        deployer
      );
      const vault = await vaultFactory.deploy(usdcAddress, deployerAddress, treasury);
      await vault.waitForDeployment();
      const vaultAddress = await vault.getAddress();

      const provFactory = new ContractFactory(
        ProvenanceRegistryArtifact.abi,
        ProvenanceRegistryArtifact.bytecode,
        deployer
      );
      const provenance = await provFactory.deploy(deployerAddress);
      await provenance.waitForDeployment();
      const provenanceAddress = await provenance.getAddress();

      this.addresses = {
        mockUsdc: usdcAddress,
        escrowVault: vaultAddress,
        provenanceRegistry: provenanceAddress,
      };
      this.platformTreasuryAddress = treasury;

      const pkgRoot = getPackageRoot();
      const repoRoot = findRepoRoot(pkgRoot);
      const deploymentsDir = path.join(pkgRoot, "deployments");
      fs.mkdirSync(deploymentsDir, { recursive: true });

      const manifest: DeploymentManifestRecord = {
        network: this.networkName,
        chainId: this.chainId!,
        rpcUrl: this.rpcUrl,
        deployedAt: new Date().toISOString(),
        deployerAddress,
        brokerSignerAddress: deployerAddress,
        platformTreasuryAddress: treasury,
        contracts: {
          MockUSDC: usdcAddress,
          EscrowVault: vaultAddress,
          ProvenanceRegistry: provenanceAddress,
        },
        constructorArgs: {
          MockUSDC: [],
          EscrowVault: [usdcAddress, deployerAddress, treasury],
          ProvenanceRegistry: [deployerAddress],
        },
        txHashes: {
          MockUSDC: usdc.deploymentTransaction()?.hash || null,
          EscrowVault: vault.deploymentTransaction()?.hash || null,
          ProvenanceRegistry: provenance.deploymentTransaction()?.hash || null,
        },
      };

      fs.writeFileSync(
        path.join(deploymentsDir, `${this.networkName}.json`),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8"
      );

      const envContractsPath = this.config.envContractsPath
        ? path.resolve(this.config.envContractsPath)
        : path.join(repoRoot, ".env.contracts");
      const envLines = [
        `# Auto-generated by SettlementAdapter (${manifest.deployedAt})`,
        `EVM_NETWORK=${manifest.network}`,
        `EVM_CHAIN_ID=${manifest.chainId}`,
        `EVM_RPC_URL=${this.rpcUrl}`,
        `HARDHAT_RPC_URL=${this.rpcUrl}`,
        `MOCK_USDC_ADDRESS=${usdcAddress}`,
        `ESCROW_VAULT_ADDRESS=${vaultAddress}`,
        `PROVENANCE_REGISTRY_ADDRESS=${provenanceAddress}`,
        `BROKER_SIGNER_ADDRESS=${deployerAddress}`,
        `PLATFORM_TREASURY_ADDRESS=${treasury}`,
        `DEPLOYER_ADDRESS=${deployerAddress}`,
        "",
      ];
      fs.writeFileSync(envContractsPath, envLines.join("\n"), "utf8");

      return this.getConnectionInfo();
    });
  }

  private async ensureConnected(): Promise<{
    provider: JsonRpcProvider;
    signer: NonceManager;
    signerAddress: string;
    addresses: ContractAddresses;
    chainId: number;
    treasury: string;
  }> {
    if (
      !this.provider ||
      !this.brokerSigner ||
      !this.brokerWallet ||
      !this.addresses ||
      this.chainId === null
    ) {
      await this.connect();
    }
    return {
      provider: this.provider!,
      signer: this.brokerSigner!,
      signerAddress: this.brokerWallet!.address,
      addresses: this.addresses!,
      chainId: this.chainId!,
      treasury: this.platformTreasuryAddress || this.brokerWallet!.address,
    };
  }

  getConnectionInfo(): ConnectionInfo {
    if (!this.addresses || !this.brokerWallet || this.chainId === null) {
      throw new Error("SettlementAdapter is not connected. Call connect() first.");
    }
    return {
      network: this.networkName,
      chainId: this.chainId,
      rpcUrl: this.rpcUrl,
      brokerSignerAddress: this.brokerWallet.address,
      platformTreasuryAddress: this.platformTreasuryAddress || this.brokerWallet.address,
      contracts: { ...this.addresses },
    };
  }

  private getUsdcContract(
    signerOrProvider: NonceManager | Wallet | JsonRpcProvider,
    address: string
  ): Contract {
    return new Contract(address, MockUSDCArtifact.abi, signerOrProvider);
  }

  private getVaultContract(
    signerOrProvider: NonceManager | Wallet | JsonRpcProvider,
    address: string
  ): Contract {
    return new Contract(address, EscrowVaultArtifact.abi, signerOrProvider);
  }

  private getProvenanceContract(
    signerOrProvider: NonceManager | Wallet | JsonRpcProvider,
    address: string
  ): Contract {
    return new Contract(address, ProvenanceRegistryArtifact.abi, signerOrProvider);
  }

  async getUsdcBalance(address: string): Promise<UsdcBalanceResult> {
    const { provider, addresses } = await this.ensureConnected();
    const usdc = this.getUsdcContract(provider, addresses.mockUsdc);
    const raw: bigint = await usdc.balanceOf(address);
    return {
      address,
      raw,
      formatted: formatUnits(raw, 6),
      amountUsdc: formatUsdc(raw),
    };
  }

  async fundMockUsdc(recipientAddress: string, amountUsdc: number): Promise<FaucetResult> {
    const { signer, addresses } = await this.ensureConnected();
    if (amountUsdc <= 0) {
      throw new Error(`amountUsdc must be positive, received ${amountUsdc}`);
    }
    const rawAmount = parseUsdc(amountUsdc);

    return this.runSerialized(async () => {
      const usdc = this.getUsdcContract(signer, addresses.mockUsdc);
      const maxFaucet: bigint = await usdc.MAX_FAUCET_AMOUNT();
      const tx =
        rawAmount <= maxFaucet
          ? await usdc.faucet(recipientAddress, rawAmount)
          : await usdc.mint(recipientAddress, rawAmount);
      const receipt = await tx.wait();
      const balanceAfter: bigint = await usdc.balanceOf(recipientAddress);

      return {
        txHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        recipient: recipientAddress,
        amountUsdc,
        newBalanceUsdc: formatUsdc(balanceAfter),
      };
    });
  }

  async fundAndLockEscrow(params: FundEscrowParams): Promise<SharedEscrowLockResult> {
    const { provider, signer, signerAddress, addresses, chainId } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(params.projectId);
    const amountRaw = parseUsdc(params.amountUsdc);
    if (amountRaw <= 0n) {
      throw new Error(`amountUsdc must be > 0, received ${params.amountUsdc}`);
    }

    const buyerAddress = params.buyerAddress || signerAddress;
    const mintIfNeeded = params.mintFaucetIfNeeded !== false;

    return this.runSerialized(async () => {
      if (params.buyerPrivateKey) {
        const buyerWallet = new NonceManager(new Wallet(params.buyerPrivateKey, provider));
        const buyerWalletAddr = await buyerWallet.getAddress();
        if (chainId === 31337) {
          const ethBal = await provider.getBalance(buyerWalletAddr);
          if (ethBal < parseEther("0.05")) {
            const gasTx = await signer.sendTransaction({
              to: buyerWalletAddr,
              value: parseEther("0.2"),
            });
            await gasTx.wait();
          }
        }

        const buyerUsdc = this.getUsdcContract(buyerWallet, addresses.mockUsdc);
        const currentBal: bigint = await buyerUsdc.balanceOf(buyerWalletAddr);
        if (currentBal < amountRaw && mintIfNeeded) {
          const shortfall = amountRaw - currentBal;
          const maxFaucet: bigint = await buyerUsdc.MAX_FAUCET_AMOUNT();
          const faucetTx =
            shortfall <= maxFaucet
              ? await buyerUsdc.faucet(buyerWalletAddr, shortfall)
              : await this.getUsdcContract(signer, addresses.mockUsdc).mint(
                  buyerWalletAddr,
                  shortfall
                );
          await faucetTx.wait();
        }

        const approveTx = await buyerUsdc.approve(addresses.escrowVault, amountRaw);
        await approveTx.wait();

        const buyerVault = this.getVaultContract(buyerWallet, addresses.escrowVault);
        const lockTx = await buyerVault.fundEscrowUSDC(projectBytes32, amountRaw);
        const receipt = await lockTx.wait();

        return {
          projectId: params.projectId,
          rail: this.rail,
          amountUsdc: params.amountUsdc,
          txHash: receipt.hash,
          contractAddress: addresses.escrowVault,
          chainId,
        };
      }

      // Broker-relayed lock for buyerAddress (buyer remains the refund beneficiary)
      const brokerUsdc = this.getUsdcContract(signer, addresses.mockUsdc);
      const brokerBal: bigint = await brokerUsdc.balanceOf(signerAddress);
      if (brokerBal < amountRaw && mintIfNeeded) {
        const shortfall = amountRaw - brokerBal;
        const maxFaucet: bigint = await brokerUsdc.MAX_FAUCET_AMOUNT();
        const faucetTx =
          shortfall <= maxFaucet
            ? await brokerUsdc.faucet(signerAddress, shortfall)
            : await brokerUsdc.mint(signerAddress, shortfall);
        await faucetTx.wait();
      }

      const approveTx = await brokerUsdc.approve(addresses.escrowVault, amountRaw);
      await approveTx.wait();

      const vault = this.getVaultContract(signer, addresses.escrowVault);
      const lockTx = await vault.fundEscrowUSDCFor(projectBytes32, buyerAddress, amountRaw);
      const receipt = await lockTx.wait();

      return {
        projectId: params.projectId,
        rail: this.rail,
        amountUsdc: params.amountUsdc,
        txHash: receipt.hash,
        contractAddress: addresses.escrowVault,
        chainId,
      };
    });
  }

  async lockEscrowNative(
    projectId: string,
    amountEth: string | number,
    buyerPrivateKey?: string
  ): Promise<{ txHash: string; blockNumber: number; projectIdBytes32: string; amountEth: string }> {
    const { provider, signer, addresses } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(projectId);
    const value = parseEther(String(amountEth));

    return this.runSerialized(async () => {
      const caller = buyerPrivateKey ? new Wallet(buyerPrivateKey, provider) : signer;
      const vault = this.getVaultContract(caller, addresses.escrowVault);
      const tx = await vault.fundEscrowNative(projectBytes32, { value });
      const receipt = await tx.wait();
      return {
        txHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        projectIdBytes32: projectBytes32,
        amountEth: String(amountEth),
      };
    });
  }

  async getEscrow(projectId: string): Promise<EscrowStateView> {
    const { provider, addresses } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(projectId);
    const vault = this.getVaultContract(provider, addresses.escrowVault);
    const record = await vault.getEscrow(projectBytes32);
    const statusIdx = Number(record.status);
    const assetIdx = Number(record.asset);
    const totalAmountRaw: bigint = BigInt(record.totalAmount);

    return {
      projectId,
      projectIdBytes32: projectBytes32,
      buyer: record.buyer,
      asset: PAYMENT_ASSET_LABELS[assetIdx] || "USDC",
      totalAmountRaw,
      totalAmountUsdc:
        assetIdx === 0 ? formatUsdc(totalAmountRaw) : Number(formatUnits(totalAmountRaw, 18)),
      fundedAt: Number(record.fundedAt),
      settledAt: Number(record.settledAt),
      status: ESCROW_STATUS_LABELS[statusIdx] || "NONE",
    };
  }

  async releaseEscrow(params: ReleaseEscrowParams): Promise<{
    txHash: string;
    blockNumber: number;
    projectId: string;
    totalReleasedUsdc: number;
  }> {
    const { signer, addresses, treasury } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(params.projectId);
    const escrowState = await this.getEscrow(params.projectId);
    if (escrowState.status !== "FUNDED") {
      throw new Error(
        `Cannot release escrow for project "${params.projectId}": status is ${escrowState.status}`
      );
    }

    const ideatorAddr = params.ideatorAddress || treasury;

    return this.runSerialized(async () => {
      const vault = this.getVaultContract(signer, addresses.escrowVault);

      if (params.workerAmounts !== undefined || params.ideatorAmountUsdc !== undefined) {
        const ideatorRaw = parseUsdc(params.ideatorAmountUsdc ?? 0);
        const treasuryRaw = parseUsdc(params.treasuryAmountUsdc ?? 0);
        const workerInputs = (params.workerAmounts || []).map((w) => ({
          recipient: w.recipient,
          amount: parseUsdc(w.amountUsdc),
        }));

        const tx = await vault.releaseEscrowByAmounts(
          projectBytes32,
          ideatorAddr,
          ideatorRaw,
          workerInputs,
          treasuryRaw
        );
        const receipt = await tx.wait();
        return {
          txHash: receipt.hash,
          blockNumber: Number(receipt.blockNumber),
          projectId: params.projectId,
          totalReleasedUsdc: escrowState.totalAmountUsdc,
        };
      }

      const ideatorBps = params.ideatorBps ?? 0;
      const treasuryBps = params.treasuryBps ?? 0;
      const workerBps = (params.workers || []).map((w) => ({
        recipient: w.recipient,
        bps: w.bps,
      }));

      const tx = await vault.releaseEscrowByBps(
        projectBytes32,
        ideatorAddr,
        ideatorBps,
        workerBps,
        treasuryBps
      );
      const receipt = await tx.wait();
      return {
        txHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        projectId: params.projectId,
        totalReleasedUsdc: escrowState.totalAmountUsdc,
      };
    });
  }

  async refundEscrowByProject(params: {
    projectId: string;
    reason: string;
  }): Promise<SharedEscrowRefundResult> {
    const { signer, addresses } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(params.projectId);
    const escrowState = await this.getEscrow(params.projectId);
    if (escrowState.status !== "FUNDED") {
      throw new Error(
        `Cannot refund escrow for project "${params.projectId}": status is ${escrowState.status}`
      );
    }

    return this.runSerialized(async () => {
      const vault = this.getVaultContract(signer, addresses.escrowVault);
      const tx = await vault.refundEscrow(projectBytes32, params.reason);
      const receipt = await tx.wait();
      return {
        projectId: params.projectId,
        rail: this.rail,
        refundedUsdc: escrowState.totalAmountUsdc,
        txHash: receipt.hash,
      };
    });
  }

  async mintProvenance(params: MintProvenanceParams): Promise<MintedProvenanceResult> {
    const { signer, addresses, chainId } = await this.ensureConnected();
    const projectBytes32 = toProjectBytes32(params.projectId);
    const specHashBytes32 = toBytes32Hash(params.specHash);
    const licenseHashBytes32 = toBytes32Hash(params.licenseTermsHash);
    const assetTypeEnum = params.assetType === "raw_idea_vault_lock" ? 0 : 1;

    return this.runSerialized(async () => {
      const registry = this.getProvenanceContract(signer, addresses.provenanceRegistry);
      const tx = await registry.mintCertificate(
        params.buyerAddress,
        projectBytes32,
        assetTypeEnum,
        specHashBytes32,
        params.manifestUri,
        licenseHashBytes32
      );
      const receipt = await tx.wait();

      let tokenId = "0";
      let issuedAtSec = Math.floor(Date.now() / 1000);
      const iface = new Interface(ProvenanceRegistryArtifact.abi);
      for (const log of receipt.logs) {
        try {
          const parsed = iface.parseLog(log);
          if (parsed && parsed.name === "ProvenanceMinted") {
            tokenId = parsed.args.tokenId.toString();
            issuedAtSec = Number(parsed.args.issuedAt);
            break;
          }
        } catch {
          // ignore non-matching logs
        }
      }

      if (tokenId === "0") {
        const [foundId] = await registry.getCertificateByProject(projectBytes32, assetTypeEnum);
        tokenId = foundId.toString();
      }

      return {
        tokenId,
        txHash: receipt.hash,
        blockNumber: Number(receipt.blockNumber),
        chainId,
        contractAddress: addresses.provenanceRegistry,
        buyerAddress: params.buyerAddress,
        projectId: params.projectId,
        projectIdBytes32: projectBytes32,
        assetType: params.assetType,
        specHash: specHashBytes32,
        manifestUri: params.manifestUri,
        licenseTermsHash: licenseHashBytes32,
        issuedAt: new Date(issuedAtSec * 1000).toISOString(),
      };
    });
  }

  async getTokenUri(tokenId: string | number | bigint): Promise<string> {
    const { provider, addresses } = await this.ensureConnected();
    const registry = this.getProvenanceContract(provider, addresses.provenanceRegistry);
    return registry.tokenURI(BigInt(tokenId));
  }

  async getProvenance(tokenId: string | number | bigint): Promise<OnChainProvenanceRecord> {
    const { provider, addresses } = await this.ensureConnected();
    const registry = this.getProvenanceContract(provider, addresses.provenanceRegistry);
    const id = BigInt(tokenId);
    const [cert, owner, uri] = await Promise.all([
      registry.getCertificate(id),
      registry.ownerOf(id),
      registry.tokenURI(id),
    ]);

    const assetType: ProvenanceAssetTypeString =
      Number(cert.assetType) === 0 ? "raw_idea_vault_lock" : "polished_product_work_for_hire";

    return {
      tokenId: id.toString(),
      owner,
      originalBuyer: cert.originalBuyer,
      projectIdBytes32: cert.projectId,
      assetType,
      specHash: cert.specHash,
      manifestUri: cert.manifestUri,
      licenseTermsHash: cert.licenseTermsHash,
      issuedAt: new Date(Number(cert.issuedAt) * 1000).toISOString(),
      tokenUri: uri,
    };
  }

  async getProvenanceByProject(
    projectId: string,
    assetType: ProvenanceAssetTypeString
  ): Promise<OnChainProvenanceRecord> {
    const { provider, addresses } = await this.ensureConnected();
    const registry = this.getProvenanceContract(provider, addresses.provenanceRegistry);
    const projectBytes32 = toProjectBytes32(projectId);
    const assetEnum = assetType === "raw_idea_vault_lock" ? 0 : 1;
    const [tokenId] = await registry.getCertificateByProject(projectBytes32, assetEnum);
    return this.getProvenance(tokenId);
  }

  async inspectTxReceipt(txHash: string): Promise<InspectedTransaction> {
    const { provider, addresses } = await this.ensureConnected();
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) {
      throw new Error(`Transaction receipt not found for ${txHash}`);
    }

    const interfaces: Array<{
      label: ParsedReceiptEvent["contract"];
      address: string;
      iface: Interface;
    }> = [
      { label: "MockUSDC", address: addresses.mockUsdc.toLowerCase(), iface: new Interface(MockUSDCArtifact.abi) },
      { label: "EscrowVault", address: addresses.escrowVault.toLowerCase(), iface: new Interface(EscrowVaultArtifact.abi) },
      {
        label: "ProvenanceRegistry",
        address: addresses.provenanceRegistry.toLowerCase(),
        iface: new Interface(ProvenanceRegistryArtifact.abi),
      },
    ];

    const events: ParsedReceiptEvent[] = [];
    for (const log of receipt.logs) {
      const match = interfaces.find((entry) => entry.address === log.address.toLowerCase());
      if (!match) continue;
      try {
        const parsed = match.iface.parseLog(log);
        if (parsed) {
          events.push({
            contract: match.label,
            name: parsed.name,
            args: normalizeSerialize(parsed.args.toObject(true)) as Record<string, unknown>,
          });
        }
      } catch {
        // skip unparsed log
      }
    }

    return {
      txHash: receipt.hash,
      status: receipt.status === 1 ? "success" : "reverted",
      blockNumber: Number(receipt.blockNumber),
      from: receipt.from,
      to: receipt.to,
      gasUsed: receipt.gasUsed.toString(),
      events,
    };
  }

  // =========================================================================
  // SettlementProvider-compatible high-level methods (mirrors @brokerforge/shared)
  // =========================================================================

  async getBalance(actorId: string, currency: "CREDITS" | "USDC"): Promise<number> {
    if (currency === "CREDITS") {
      return 0;
    }
    const addr = deriveActorAddress(actorId);
    const bal = await this.getUsdcBalance(addr);
    return bal.amountUsdc;
  }

  async creditAccount(input: SharedLedgerMutationInput): Promise<SharedCreditsLedgerEntry> {
    if (input.currency !== "USDC") {
      throw new Error("EvmSettlementAdapter only credits on-chain USDC accounts.");
    }
    const recipient = deriveActorAddress(input.actorId);
    const faucetRes = await this.fundMockUsdc(recipient, input.amount);
    return {
      id: crypto.randomUUID(),
      actorId: input.actorId,
      entryType: input.entryType,
      currency: "USDC",
      deltaAmount: input.amount,
      balanceAfter: faucetRes.newBalanceUsdc,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      txHash: faucetRes.txHash,
      note: input.note,
      createdAt: new Date().toISOString(),
    };
  }

  async debitAccount(_input: SharedLedgerMutationInput): Promise<SharedCreditsLedgerEntry> {
    throw new Error(
      "Direct debitAccount is off-chain; use lockEscrow / releaseEscrowSplits for on-chain USDC transfers."
    );
  }

  async lockEscrow(input: SharedLockEscrowInput): Promise<SharedEscrowLockResult> {
    const buyerAddress = input.buyerWalletAddress
      ? deriveActorAddress(input.buyerWalletAddress)
      : deriveActorAddress(input.buyerActorId);
    return this.fundAndLockEscrow({
      projectId: input.projectId,
      buyerAddress,
      amountUsdc: input.amountUsdc,
      mintFaucetIfNeeded: true,
    });
  }

  async releaseEscrowSplits(input: SharedReleaseEscrowInput): Promise<SharedEscrowReleaseResult> {
    const { treasury } = await this.ensureConnected();
    const escrowState = await this.getEscrow(input.projectId);
    if (escrowState.status !== "FUNDED") {
      throw new Error(`Project "${input.projectId}" escrow is not FUNDED (${escrowState.status})`);
    }

    const ideatorSplit = input.splits.find((s) => s.role === "ideator");
    const treasurySplit = input.splits.find((s) => s.role === "platform_treasury");
    const workerSplits = input.splits.filter((s) => s.role === "worker");

    const ideatorAddress = ideatorSplit
      ? ideatorSplit.walletAddress || deriveActorAddress(ideatorSplit.actorId)
      : treasury;

    const totalBps = input.splits.reduce((acc, s) => acc + (s.bps || 0), 0);
    const totalAmountRaw = input.splits.reduce((acc, s) => acc + parseUsdc(s.amountUsdc), 0n);

    let releaseRes: { txHash: string; totalReleasedUsdc: number };
    if (totalBps === 10_000) {
      releaseRes = await this.releaseEscrow({
        projectId: input.projectId,
        ideatorAddress,
        ideatorBps: ideatorSplit?.bps ?? 0,
        workers: workerSplits.map((w) => ({
          recipient: w.walletAddress || deriveActorAddress(w.actorId),
          bps: w.bps,
        })),
        treasuryBps: treasurySplit?.bps ?? 0,
      });
    } else if (totalAmountRaw === escrowState.totalAmountRaw) {
      releaseRes = await this.releaseEscrow({
        projectId: input.projectId,
        ideatorAddress,
        ideatorAmountUsdc: ideatorSplit?.amountUsdc ?? 0,
        workerAmounts: workerSplits.map((w) => ({
          recipient: w.walletAddress || deriveActorAddress(w.actorId),
          amountUsdc: w.amountUsdc,
        })),
        treasuryAmountUsdc: treasurySplit?.amountUsdc ?? 0,
      });
    } else {
      throw new Error(
        `Splits must either sum to 10,000 bps (got ${totalBps}) or match locked USDC ${escrowState.totalAmountUsdc} (got ${formatUsdc(totalAmountRaw)})`
      );
    }

    return {
      projectId: input.projectId,
      rail: this.rail,
      totalReleasedUsdc: releaseRes.totalReleasedUsdc,
      txHash: releaseRes.txHash,
      splits: input.splits,
    };
  }

  async refundEscrow(input: SharedRefundEscrowInput): Promise<SharedEscrowRefundResult> {
    return this.refundEscrowByProject({
      projectId: input.projectId,
      reason: input.reason,
    });
  }

  async mintProvenanceCertificate(
    input: SharedMintProvenanceInput
  ): Promise<SharedProvenanceCertificate> {
    const buyerAddress = input.buyerWalletAddress
      ? deriveActorAddress(input.buyerWalletAddress)
      : deriveActorAddress(input.buyerId);

    const projectKey = input.projectId || input.ideaId || `cert-${Date.now()}`;
    const minted = await this.mintProvenance({
      buyerAddress,
      projectId: projectKey,
      assetType: input.assetType,
      specHash: input.specHash,
      manifestUri: input.manifestUri,
      licenseTermsHash: input.licenseTermsHash,
    });

    return {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      ideaId: input.ideaId,
      buyerId: input.buyerId,
      assetType: input.assetType,
      title: input.title,
      priorityHash: input.priorityHash,
      specHash: minted.specHash,
      manifestUri: minted.manifestUri,
      licenseTermsHash: minted.licenseTermsHash,
      licenseType: input.licenseType,
      tokenId: minted.tokenId,
      chainId: minted.chainId,
      contractAddress: minted.contractAddress,
      txHash: minted.txHash,
      issuedAt: minted.issuedAt,
    };
  }

  async verifyProvenanceCertificate(
    tokenOrCertId: string
  ): Promise<SharedProvenanceVerificationResult> {
    try {
      const { chainId, addresses } = await this.ensureConnected();
      const record = await this.getProvenance(tokenOrCertId);
      const certificate: SharedProvenanceCertificate = {
        id: record.tokenId,
        projectId: record.projectIdBytes32,
        ideaId: null,
        buyerId: record.originalBuyer,
        assetType: record.assetType,
        title: `Provenance Certificate #${record.tokenId}`,
        priorityHash: record.specHash,
        specHash: record.specHash,
        manifestUri: record.manifestUri,
        licenseTermsHash: record.licenseTermsHash,
        licenseType:
          record.assetType === "raw_idea_vault_lock"
            ? "EXCLUSIVE_VAULT_LOCK"
            : "WORK_FOR_HIRE_COMMERCIAL",
        tokenId: record.tokenId,
        chainId,
        contractAddress: addresses.provenanceRegistry,
        txHash: null,
        issuedAt: record.issuedAt,
      };

      return {
        valid: true,
        certificate,
        onChainOwner: record.owner,
      };
    } catch (err) {
      return {
        valid: false,
        certificate: null,
        onChainOwner: null,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export const EvmSettlementAdapter = SettlementAdapter;

export async function createSettlementAdapter(
  config: SettlementAdapterConfig = {}
): Promise<SettlementAdapter> {
  const adapter = new SettlementAdapter(config);
  await adapter.connect();
  return adapter;
}
