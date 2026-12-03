import { browserWallet } from "../wallet-auth/browser.js";
import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
import { PublicKey } from "@solana/web3.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
import type { WalletNotifications } from "./service.js";
export function notificationRoutes(auth: WalletReadAuth, service: WalletNotifications) {
  return async (path: string, body: unknown, bytes: Uint8Array, headers: Record<string, string | string[] | undefined>) => {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (path === "/wallet/notifications/challenge") {
      try { if (typeof input.wallet !== "string" || typeof input.bodyHash !== "string" || !/^[a-f0-9]{64}$/.test(input.bodyHash)) throw new Error(); const key = new PublicKey(input.wallet); if (key.toBase58() !== input.wallet || !PublicKey.isOnCurve(key.toBytes())) throw new Error(); }
      catch { return { status: 400, body: { error: "Invalid notification challenge." } }; }
      return { status: 200, body: { challenge: await auth.issue(input.wallet as string, input.bodyHash as string) } };
    }
    const header = (key: string) => typeof headers[key] === "string" ? headers[key] as string : "";
    const browser = typeof input.action === "string" && ["list", "mark_read"].includes(input.action) ? browserWallet(headers) : null;
    const wallet = browser?.alertProfile ?? await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes, readToken: isWalletSessionRead(path, input.action) ? header("x-wallet-read-session") : undefined });
    const forBrowser = async <T extends { wallet: string }>(result: Promise<T>) => {
      const data = await result;
      return browser ? { ...data, wallet: browser.wallet } : data;
    };
    if (!wallet) return { status: 403, body: { error: "Notification ownership verification required." } };
    if (input.action === "list" && (input.cursor === undefined || typeof input.cursor === "string")) return { status: 200, body: await forBrowser(service.list(wallet, input.cursor as string | undefined)) };
    if (input.action === "mark_read" && Array.isArray(input.ids) && input.ids.every(id => typeof id === "string")) return { status: 200, body: await forBrowser(service.acknowledge(wallet, input.ids)) };
    return { status: 400, body: { error: "Supported actions are list and mark_read." } };
  };
}
