import { createPublicKey, randomBytes, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { PrismaClient } from "@prisma/client";
import { walletReadMessage, type WalletReadChallenge, walletBasketMessage, walletSettlementMessage, walletClaimMessage, walletNotificationMessage, walletAlertPreferenceMessage } from "@paritypilot/domain";
import { bodyDigest, validAudience } from "../operator-auth/auth.js";
import { WALLET_READ_SESSION_MS, walletReadSessionMessage } from "@paritypilot/domain/wallet-read";

export class WalletReadAuth {
  constructor(private readonly db: PrismaClient, private readonly audience: string, private readonly clock: () => Date = () => new Date(), private readonly purpose: "portfolio" | "baskets" | "settlement" | "claims" | "notifications" | "alert-settings" = "portfolio", private readonly onAuthorized?: (wallet: string) => void) {
    if (!validAudience(audience)) throw new Error("Invalid wallet read audience");
  }
  async issue(wallet: string, bodyHash: string): Promise<WalletReadChallenge> {
    const key = new PublicKey(wallet);
    if (key.toBase58() !== wallet || !PublicKey.isOnCurve(key.toBytes()) || !/^[a-f0-9]{64}$/.test(bodyHash)) throw new Error("Invalid wallet challenge");
    const c: WalletReadChallenge = { id: randomBytes(32).toString("base64url"), wallet, bodyHash, audience: this.audience, cluster: "devnet", expiresAt: new Date(this.clock().getTime() + 120_000).toISOString() };
    const data = { id: c.id, wallet, bodyHash, audience: c.audience, expiresAt: new Date(c.expiresAt) };
    if (this.purpose === "portfolio") await this.db.walletReadChallenge.create({ data });
    else if (this.purpose === "baskets") await this.db.walletBasketChallenge.create({ data });
    else if (this.purpose === "settlement") await this.db.walletSettlementChallenge.create({ data });
    else if (this.purpose === "claims") await this.db.walletClaimChallenge.create({ data });
    else if (this.purpose === "notifications") await this.db.walletNotificationChallenge.create({ data });
    else await this.db.walletAlertPreferenceChallenge.create({ data });
    return c;
  }
  async createReadSession(wallet: string) {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(this.clock().getTime() + WALLET_READ_SESSION_MS);
    await this.db.walletReadSession.create({ data: { tokenHash: bodyDigest(Buffer.from(token)), wallet, audience: this.audience, expiresAt } });
    return { token, wallet, expiresAt: expiresAt.toISOString() };
  }

  async authorize(input: { wallet: string; id: string; signature: string; body: Uint8Array; readToken?: string; sessionProof?: boolean; revokeSession?: boolean }): Promise<string | null> {
    if (input.readToken && !input.sessionProof) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(input.readToken)) return null;
      const where = { tokenHash: bodyDigest(Buffer.from(input.readToken)), wallet: input.wallet, audience: this.audience, expiresAt: { gt: this.clock() } };
      if (input.revokeSession) return (await this.db.walletReadSession.deleteMany({ where })).count === 1 ? input.wallet : null;
      if (!await this.db.walletReadSession.findFirst({ where, select: { tokenHash: true } })) return null;
      this.onAuthorized?.(input.wallet);
      return input.wallet;
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.id) || !/^[A-Za-z0-9+/]{86}==$/.test(input.signature)) return null;
    let publicKey: PublicKey;
    try { publicKey = new PublicKey(input.wallet); if (publicKey.toBase58() !== input.wallet || !PublicKey.isOnCurve(publicKey.toBytes())) return null; } catch { return null; }
    const query = { where: { id: input.id } };
    const row = this.purpose === "portfolio" ? await this.db.walletReadChallenge.findUnique(query) : this.purpose === "baskets" ? await this.db.walletBasketChallenge.findUnique(query) : this.purpose === "settlement" ? await this.db.walletSettlementChallenge.findUnique(query) : this.purpose === "claims" ? await this.db.walletClaimChallenge.findUnique(query) : this.purpose === "notifications" ? await this.db.walletNotificationChallenge.findUnique(query) : await this.db.walletAlertPreferenceChallenge.findUnique(query);
    if (!row || row.consumedAt || row.wallet !== input.wallet || row.audience !== this.audience || row.bodyHash !== bodyDigest(input.body) || row.expiresAt <= this.clock()) return null;
    const c: WalletReadChallenge = { id: row.id, wallet: row.wallet, bodyHash: row.bodyHash, audience: row.audience, cluster: "devnet", expiresAt: row.expiresAt.toISOString() };
    const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKey.toBytes())]), format: "der", type: "spki" });
    if (input.sessionProof && this.purpose !== "portfolio") return null;
    if (!verify(null, Buffer.from(input.sessionProof ? walletReadSessionMessage(c) : this.purpose === "portfolio" ? walletReadMessage(c) : this.purpose === "baskets" ? walletBasketMessage(c) : this.purpose === "settlement" ? walletSettlementMessage(c) : this.purpose === "claims" ? walletClaimMessage(c) : this.purpose === "notifications" ? walletNotificationMessage(c) : walletAlertPreferenceMessage(c)), key, Buffer.from(input.signature, "base64"))) return null;
    const consume = { where: { id: c.id, consumedAt: null, expiresAt: { gt: this.clock() } }, data: { consumedAt: this.clock() } };
    const used = this.purpose === "portfolio" ? await this.db.walletReadChallenge.updateMany(consume) : this.purpose === "baskets" ? await this.db.walletBasketChallenge.updateMany(consume) : this.purpose === "settlement" ? await this.db.walletSettlementChallenge.updateMany(consume) : this.purpose === "claims" ? await this.db.walletClaimChallenge.updateMany(consume) : this.purpose === "notifications" ? await this.db.walletNotificationChallenge.updateMany(consume) : await this.db.walletAlertPreferenceChallenge.updateMany(consume);
    if (used.count !== 1) return null;
    this.onAuthorized?.(input.wallet);
    return input.wallet;
  }
}
