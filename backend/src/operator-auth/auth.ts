import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { PrismaClient } from "@prisma/client";
import { allowedOperatorAction as allowedAction, operatorChallengeMessage as challengeMessage, type OperatorChallenge as Challenge } from "@paritypilot/domain";
export { allowedAction, challengeMessage };
export type { Challenge };

const TTL_MS = 120_000;
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
export interface ChallengeStore {
  create(challenge: Challenge): Promise<void>;
  get(id: string): Promise<Challenge | null>;
  consume(id: string, now: Date): Promise<boolean>;
}
export function bodyDigest(body: Uint8Array): string { return createHash("sha256").update(body).digest("hex"); }
export function validAudience(value: string): boolean {
  try { const url = new URL(value); return (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) && url.origin === value && !url.username && !url.password; } catch { return false; }
}
export class OperatorAuth {
  constructor(private readonly store: ChallengeStore, private readonly audience: string, private readonly isOperator: (key: string) => boolean, private readonly clock: () => Date = () => new Date()) {
    if (!validAudience(audience)) throw new Error("Operator audience must be an HTTPS origin, or an HTTP loopback origin");
  }
  async issue(input: { operator: string; method: string; path: string; bodyHash: string }): Promise<Challenge> {
    const now = this.clock();
    if (!this.isOperator(input.operator) || !validKey(input.operator) || !allowedAction(input.method, input.path) || !/^[a-f0-9]{64}$/.test(input.bodyHash) || !Number.isFinite(now.getTime())) throw new Error("Invalid operator challenge request");
    const challenge: Challenge = { id: randomBytes(32).toString("base64url"), operator: input.operator, method: "POST", path: input.path, bodyHash: input.bodyHash, audience: this.audience, cluster: "devnet", expiresAt: new Date(now.getTime() + TTL_MS).toISOString() };
    await this.store.create(challenge);
    return challenge;
  }
  async authorize(input: { operator: string; id: string; signature: string; method: string; path: string; body: Uint8Array }): Promise<string | null> {
    const now = this.clock();
    if (!this.isOperator(input.operator) || !validKey(input.operator) || !allowedAction(input.method, input.path) || !/^[A-Za-z0-9_-]{43}$/.test(input.id) || !/^[A-Za-z0-9+/]{86}==$/.test(input.signature) || !Number.isFinite(now.getTime())) return null;
    const challenge = await this.store.get(input.id);
    if (!challenge || challenge.operator !== input.operator || challenge.method !== input.method || challenge.path !== input.path || challenge.bodyHash !== bodyDigest(input.body) || challenge.audience !== this.audience || challenge.cluster !== "devnet" || !Number.isFinite(Date.parse(challenge.expiresAt)) || Date.parse(challenge.expiresAt) <= now.getTime()) return null;
    const pubkey = new PublicKey(input.operator).toBytes();
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(pubkey)]), format: "der", type: "spki" });
    if (!verify(null, Buffer.from(challengeMessage(challenge), "utf8"), key, Buffer.from(input.signature, "base64"))) return null;
    return await this.store.consume(challenge.id, this.clock()) ? input.operator : null;
  }
}
function validKey(value: string): boolean { try { return new PublicKey(value).toBase58() === value; } catch { return false; } }

export class PrismaChallengeStore implements ChallengeStore {
  constructor(private readonly db: PrismaClient) {}
  async create(c: Challenge): Promise<void> { await this.db.operatorChallenge.create({ data: { ...c, expiresAt: new Date(c.expiresAt) } }); }
  async get(id: string): Promise<Challenge | null> {
    const row = await this.db.operatorChallenge.findUnique({ where: { id } });
    if (!row || row.consumedAt || row.method !== "POST" || row.cluster !== "devnet") return null;
    return { id: row.id, operator: row.operator, method: row.method, path: row.path, bodyHash: row.bodyHash, audience: row.audience, cluster: row.cluster, expiresAt: row.expiresAt.toISOString() };
  }
  async consume(id: string, now: Date): Promise<boolean> {
    const result = await this.db.operatorChallenge.updateMany({ where: { id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    return result.count === 1;
  }
}
