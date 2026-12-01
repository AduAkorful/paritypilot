import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Keypair } from "@solana/web3.js";
import { allowedAction, bodyDigest, challengeMessage, validAudience, type Challenge } from "../backend/src/operator-auth/auth.js";

async function main() {
  const values = new Map<string, string>();
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!name || !value || !["--url", "--keypair", "--path", "--body"].includes(name) || values.has(name)) throw new Error("Usage: pnpm operator --url <backend-origin> --keypair <local-keypair.json> --path <admin-path> [--body <json-file>]");
    values.set(name, value);
  }
  const url = values.get("--url") ?? "", keyPath = values.get("--keypair") ?? "", path = values.get("--path") ?? "";
  if (!validAudience(url) || !keyPath || !allowedAction("POST", path)) throw new Error("A valid backend origin, local keypair and operator path are required.");
  const body = values.has("--body") ? await readFile(values.get("--body")!) : Buffer.from("{}");
  if (body.length > 32_000) throw new Error("Request body is too large.");
  JSON.parse(body.toString("utf8"));
  const secret = JSON.parse(await readFile(keyPath, "utf8"));
  if (!Array.isArray(secret) || secret.length !== 64 || secret.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error("Invalid local keypair file.");
  const keypair = Keypair.fromSecretKey(Uint8Array.from(secret));
  const operator = keypair.publicKey.toBase58();
  const hash = bodyDigest(body);
  stdout.write(`Backend: ${url}\nOperator: ${operator}\nCluster: devnet\nAction: POST ${path}\nBody:\n${body.toString("utf8")}\nBody SHA-256: ${hash}\n`);
  const reader = createInterface({ input: stdin, output: stdout });
  let answer: string;
  try { answer = await reader.question("Type AUTHORIZE to sign and send this exact action: "); } finally { reader.close(); }
  if (answer !== "AUTHORIZE") throw new Error("Action cancelled.");
  const challengeResponse = await fetch(`${url}/operator/challenge`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operator, method: "POST", path, bodyHash: hash }), redirect: "error" });
  if (!challengeResponse.ok) throw new Error(`Challenge request failed (${challengeResponse.status}).`);
  const payload = await challengeResponse.json() as { challenge?: Challenge };
  const c = payload.challenge;
  const expiresMs = c ? Date.parse(c.expiresAt) : NaN;
  const remaining = expiresMs - Date.now();
  if (!c || c.operator !== operator || c.method !== "POST" || c.path !== path || c.bodyHash !== hash || c.audience !== url || c.cluster !== "devnet" || !/^[A-Za-z0-9_-]{43}$/.test(c.id) || !Number.isFinite(remaining) || remaining <= 0 || remaining > 125_000) throw new Error("Server challenge does not match the approved action.");
  const prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const privateKey = createPrivateKey({ key: Buffer.concat([prefix, Buffer.from(keypair.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(challengeMessage(c), "utf8"), privateKey).toString("base64");
  const response = await fetch(`${url}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-operator-pubkey": operator, "x-operator-challenge": c.id, "x-operator-signature": signature }, body, redirect: "error" });
  const result = await response.text();
  stdout.write(`HTTP ${response.status}\n${result}\n`);
  if (!response.ok) process.exitCode = 1;
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Operator action failed."); process.exitCode = 1; });
