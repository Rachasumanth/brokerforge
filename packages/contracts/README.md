# `@brokerforge/contracts`

EVM smart contracts, Hardhat tests, deployment scripts, and TypeScript `SettlementAdapter` for BrokerForge.

## Smart Contracts (Solidity 0.8.24)

- **`MockUSDC.sol`**: 6-decimal ERC-20 test stablecoin with `faucet(to, amount)`, `claimFaucet()`, and owner `mint(to, amount)`.
- **`EscrowVault.sol`**: Per-`projectId` Buyer escrow vault supporting USDC (`fundEscrowUSDC`, `fundEscrowUSDCFor`, `topUpEscrowUSDC`) and native ETH (`fundEscrowNative`). Authorized `brokerSigner` or `owner` can atomically release splits across `ideator`, `workers[]`, and `platformTreasury` (`releaseEscrowByBps` or `releaseEscrowByAmounts`) or issue a pre-settlement refund (`refundEscrow`).
- **`ProvenanceRegistry.sol`**: ERC-721 IP & License Provenance Registry minting immutable certificates for `raw_idea_vault_lock` and `polished_product_work_for_hire` with `projectId`, `assetType`, `specHash`, `manifestUri`, `issuedAt`, and `licenseTermsHash`.

## Local EVM Stack (One-Command Boot)

```bash
# Run Hardhat unit & integration tests
npm --workspace=@brokerforge/contracts test

# Build Solidity artifacts + TypeScript dist/
npm --workspace=@brokerforge/contracts run build

# Start background Hardhat node on 127.0.0.1:8545, deploy contracts, and write .env.contracts + deployments/localhost.json
npm --workspace=@brokerforge/contracts run local:up

# Stop background Hardhat node
npm --workspace=@brokerforge/contracts run local:down
```

## Base Sepolia Deployment & Verification (Chain ID 84532)

Set in root `.env`:

```dotenv
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
DEPLOYER_PRIVATE_KEY=0x_your_funded_base_sepolia_private_key
BASESCAN_API_KEY=your_basescan_api_key
```

Then run:

```bash
# Deploy to Base Sepolia (writes deployments/baseSepolia.json & .env.contracts)
npm --workspace=@brokerforge/contracts run deploy:sepolia

# Verify deployed contracts on BaseScan Sepolia
npm --workspace=@brokerforge/contracts run verify:sepolia
```

## TypeScript SDK (`src/index.ts`)

Exports `SettlementAdapter` (also aliased as `EvmSettlementAdapter`), `createSettlementAdapter`, contract ABIs/bytecodes, and hash/USDC helpers for `apps/api`.
