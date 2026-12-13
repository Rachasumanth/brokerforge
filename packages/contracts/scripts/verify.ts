import fs from "node:fs";
import path from "node:path";
import { network, run } from "hardhat";
import type { DeploymentManifest } from "./deploy";

async function verifyContract(address: string, constructorArguments: unknown[], label: string) {
  console.log(`Verifying ${label} at ${address}...`);
  try {
    await run("verify:verify", {
      address,
      constructorArguments,
    });
    console.log(`  Verified ${label}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.toLowerCase().includes("already verified")) {
      console.log(`  ${label} is already verified.`);
    } else {
      throw err;
    }
  }
}

async function main() {
  if (network.name === "hardhat" || network.name === "localhost") {
    throw new Error(`Verification targets public explorers (use --network baseSepolia).`);
  }

  if (!process.env.BASESCAN_API_KEY) {
    throw new Error("BASESCAN_API_KEY is required in .env to verify contracts on Base Sepolia.");
  }

  const manifestPath = path.resolve(__dirname, "..", "deployments", `${network.name}.json`);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No deployment manifest found at ${manifestPath}. Run deploy first.`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as DeploymentManifest;

  await verifyContract(manifest.contracts.MockUSDC, manifest.constructorArgs.MockUSDC, "MockUSDC");
  await verifyContract(
    manifest.contracts.EscrowVault,
    manifest.constructorArgs.EscrowVault,
    "EscrowVault"
  );
  await verifyContract(
    manifest.contracts.ProvenanceRegistry,
    manifest.constructorArgs.ProvenanceRegistry,
    "ProvenanceRegistry"
  );
}

main().catch((err) => {
  console.error("Verification failed:", err);
  process.exitCode = 1;
});
