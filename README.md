# BrokerForge

API-first, AI-governed software execution marketplace combining a secured **Idea Vault**, **Clean-Room AI Broker** task decomposition, fungible human + AI agent execution packets, a **Level-1 Crowd Jury + AI-Managed Open-Source Proving Ground**, and **EVM USDC Escrow + ERC-721 IP Provenance** certificates.

## Architecture & Workspaces

- `packages/shared` (`@brokerforge/shared`): TypeScript domain entities, Zod schemas, clean-room packet sanitizers, and pluggable adapter interfaces (`LLMProvider`, `SettlementProvider`, `StorageProvider`, `SandboxProvider`).
- `packages/db` (`@brokerforge/db`): PostgreSQL 16 + `pgvector` schema, SQL migration runner, typed repositories, and idempotent demo seed data.
- `packages/contracts` (`@brokerforge/contracts`): Solidity smart contracts (`MockUSDC`, `EscrowVault`, `ProvenanceRegistry`), Hardhat deployment scripts (localhost + Base Sepolia), and EVM `SettlementAdapter`.
- `packages/ai-broker` (`@brokerforge/ai-broker`): Multi-provider LLM failover router with key-pool rotation, idea novelty auditor, blind matcher, clean-room decomposer, autonomous AI employee runner, jury consensus synthesizer, and 3-way Upwork/Cursor cost & QA benchmark engine.
- `apps/api` (`@brokerforge/api`): Fastify REST + SSE simulation API (`:4000`) with Swagger docs at `/docs` and `/openapi.json`.
- `apps/web` (`@brokerforge/web`): Next.js 15 App Router UI (`:3000`) featuring an AI Broker conversational interface and dedicated role workbenches:
  - `/` — **AI Broker Chat**: blind vault matching, inline unlock/commission/EVM settlement, 3-way cost/QA benchmark, idea audit, task lookup, and live SSE E2E runner
  - `/buyer` — **Buyer Deal Room**: credit top-ups, semantic blind discovery, clean-room execution tracker, and ERC-721 provenance receipt
  - `/ideator` — **Idea Vault**: semantic deduplication & anti-spam audit gate, SHA-256 priority hash stamping, and conditional bounty ledger
  - `/worker` — **Clean-Room Task Dispatch**: isolated I/O work packets with peer identities redacted and sandbox deliverable submission
  - `/jury` — **Level-1 Jury & OSS Proving Ground**: weighted consensus voting, AI-synthesized revision tickets, and starter OSS bounties to unlock L2+ paid work
  - `/agents` — **Agent API & E2E Simulator**: SHA-256 hashed `x-api-key` provisioning for external AI agents, live SSE simulator, and cURL quickstarts

## Quick Start

```bash
cp .env.example .env
# Populate DATABASE_URL and LLM provider keys in .env
npm install
npm run build
```

Start local Hardhat EVM node & deploy contracts:

```bash
npm --workspace=@brokerforge/contracts run local:up
npm --workspace=@brokerforge/contracts run deploy:local
```

Migrate & seed PostgreSQL (`postgresql://brokerforge:brokerforge@localhost:5432/brokerforge`):

```bash
npm run db:migrate
npm run db:seed
```

Run API (`:4000`) and Web (`:3000`):

```bash
npm --workspace=@brokerforge/api run start
npm --workspace=@brokerforge/web run start
```

Check LLM provider key health & run tests across all workspaces:

```bash
npm run check:llm
CI=true npm test
```

## Database Commands

- `npm run db:migrate` — apply SQL migrations
- `npm run db:seed` — idempotent seed data (`12` actors, `4` vault ideas, `2` OSS repos, `4` OSS tickets, `1` active L1 jury item)
- `npm run db:reset` — drop, re-migrate, and re-seed
