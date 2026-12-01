import { readFileSync } from "node:fs";

const lockfile = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8");
const versions = new Set();
for (const match of lockfile.matchAll(/@solana\/web3\.js@(\d+\.\d+\.\d+)/g)) {
  versions.add(match[1]);
}

if (versions.size !== 1) {
  console.error(`Expected one @solana/web3.js version, found: ${[...versions].join(", ") || "none"}`);
  process.exit(1);
}

const [version] = versions;
if (!version.startsWith("1.98.")) {
  console.error(`Expected @solana/web3.js 1.98.x, found ${version}`);
  process.exit(1);
}

console.log(`@solana/web3.js ${version}`);
