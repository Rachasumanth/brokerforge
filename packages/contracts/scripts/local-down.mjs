#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "..");
const pidPath = path.join(pkgRoot, ".hardhat-node.pid");

if (!fs.existsSync(pidPath)) {
  console.log("[local:down] No .hardhat-node.pid found; nothing to stop.");
  process.exit(0);
}

const rawPid = fs.readFileSync(pidPath, "utf8").trim();
const pid = Number(rawPid);
if (!Number.isInteger(pid) || pid <= 0) {
  fs.unlinkSync(pidPath);
  console.log("[local:down] Removed invalid PID file.");
  process.exit(0);
}

try {
  process.kill(pid, "SIGTERM");
  console.log(`[local:down] Sent SIGTERM to Hardhat node pid=${pid}`);
} catch (err) {
  if (err && err.code === "ESRCH") {
    console.log(`[local:down] Process pid=${pid} was already stopped.`);
  } else {
    throw err;
  }
}

fs.unlinkSync(pidPath);
