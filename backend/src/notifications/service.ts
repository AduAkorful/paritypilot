import { randomUUID } from "node:crypto";
import type { InboxAcknowledgement, WalletInbox } from "@paritypilot/domain";
import type { PrismaClient } from "@prisma/client";
import { CatalogRequestError } from "../catalog/service.js";
import { createSkippingDuplicates } from "../db.js";
export type Notice = { wallet: string; eventKey: string; kind: "execution_failed" | "execution_unknown" | "basket_incomplete" | "market_suspended" | "trade_confirmed" | "settlement_candidate" | "claim_confirmed"; severity: "info" | "warning" | "critical"; title: string; message: string; href: string };
export async function publishNotification(db: Pick<PrismaClient, "walletNotification">, event: Notice) {
  // Internal typed facts only; no client notification creation route exists.
  if (!event.eventKey || !/^\/(progress|settle|market|basket|baskets|settlement|catalog)([/?#]|$)/.test(event.href)) throw new Error("Invalid notification target");
  await createSkippingDuplicates(row => db.walletNotification.create(row), [{ id: randomUUID(), ...event }]);
}
export class WalletNotifications {
  constructor(private readonly db: PrismaClient) {}
  async list(wallet: string, cursor?: string): Promise<WalletInbox> {
    let boundary: { at: string; id: string } | null = null;
    if (cursor) {
      try { boundary = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); if (!boundary || !/^[0-9a-f-]{36}$/i.test(boundary.id) || new Date(boundary.at).toISOString() !== boundary.at) throw new Error(); }
      catch { throw new CatalogRequestError("Invalid notification cursor.", 400); }
    }
    const [rows, unread] = await Promise.all([
      this.db.walletNotification.findMany({ where: { wallet, ...(boundary ? { OR: [{ createdAt: { lt: new Date(boundary.at) } }, { createdAt: new Date(boundary.at), id: { lt: boundary.id } }] } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 26 }),
      this.db.walletNotification.count({ where: { wallet, readAt: null } }),
    ]);
    const notifications = rows.slice(0, 25), last = notifications.at(-1);
    return { wallet, notifications: notifications.map(row => ({ ...row, createdAt: row.createdAt.toISOString(), readAt: row.readAt?.toISOString() ?? null })), unread, nextCursor: rows.length > 25 && last ? Buffer.from(JSON.stringify({ at: last.createdAt.toISOString(), id: last.id })).toString("base64url") : null };
  }
  async acknowledge(wallet: string, ids: string[]): Promise<InboxAcknowledgement> {
    if (!ids.length || ids.length > 50 || ids.some(id => !/^[0-9a-f-]{36}$/i.test(id))) throw new CatalogRequestError("Choose 1–50 notification IDs.", 400);
    const result = await this.db.walletNotification.updateMany({ where: { wallet, id: { in: ids }, readAt: null }, data: { readAt: new Date() } });
    return { wallet, updated: result.count };
  }
}
