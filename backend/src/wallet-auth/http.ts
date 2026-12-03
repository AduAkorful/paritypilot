import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
import { browserWallet } from "./browser.js";
import type { WalletReadAuth } from "./auth.js";
import { PublicKey } from "@solana/web3.js";
import { uuid } from "../execution/tracking.js";

export function walletRoutes(auth: WalletReadAuth, read: (wallet: string, market: string, mode: "older" | "recent", browserScope?: string) => Promise<unknown>, extra?: { discover: (wallet: string, cursor?: string, browserScope?: string) => Promise<unknown>; exit: (wallet: string, market: string, mint: string) => Promise<unknown>; lp?: (wallet: string, market: string) => Promise<unknown>; lpDiscover?: (wallet: string, cursor?: string) => Promise<unknown>; positions?: (wallet: string, marketCursor?: string, basketCursor?: string, browserScope?: string) => Promise<unknown>; activity?: (wallet: string, cursor?: string, browserScope?: string) => Promise<unknown> }) {
  return async (path: string, body: unknown, bytes: Uint8Array, headers: Record<string, string | string[] | undefined>) => {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (path === "/wallet/challenge") {
      if (typeof input.wallet !== "string" || typeof input.bodyHash !== "string") return { status: 400, body: { error: "Wallet and body hash are required." } };
      try { const key = new PublicKey(input.wallet); if (key.toBase58() !== input.wallet || !PublicKey.isOnCurve(key.toBytes())) throw new Error(); } catch { return { status: 400, body: { error: "Invalid wallet." } }; }
      if (!/^[a-f0-9]{64}$/.test(input.bodyHash)) return { status: 400, body: { error: "Invalid body hash." } };
      const challenge = await auth.issue(input.wallet, input.bodyHash);
      return { status: 200, body: { challenge } };
    }
    const header = (name: string) => typeof headers[name] === "string" ? headers[name] as string : "";
    const sessionProof = path === "/wallet/portfolio" && input.action === "open_read_session" && Object.keys(input).length === 1;
    const revokeSession = path === "/wallet/portfolio" && input.action === "close_read_session" && Object.keys(input).length === 1;
    const readToken = revokeSession || isWalletSessionRead(path, input.action) ? header("x-wallet-read-session") : "";
    if (revokeSession && !readToken) return { status: 403, body: { error: "Wallet session required." } };
    const browser = path === "/wallet/portfolio" && (isWalletSessionRead(path, input.action) ||
      (input.action === undefined && (input.mode === "older" || input.mode === "recent"))) ? browserWallet(headers) : null;
    const wallet = browser?.wallet ?? await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes, readToken, sessionProof, revokeSession });
    if (!wallet) return { status: 403, body: { error: "Wallet ownership verification required." } };
    if (sessionProof) return { status: 200, body: await auth.createReadSession(wallet) };
    if (revokeSession) return { status: 200, body: { revoked: true } };
    if (input.action === "positions") {
      if (!extra?.positions) return { status: 503, body: { error: "Wallet positions unavailable." } };
      try {
        if (input.marketCursor !== undefined &&
            (typeof input.marketCursor !== "string" || new PublicKey(input.marketCursor).toBase58() !== input.marketCursor)) throw new Error();
        if (input.basketCursor !== undefined && !uuid(input.basketCursor)) throw new Error();
      } catch { return { status: 400, body: { error: "Invalid positions cursor." } }; }
      return { status: 200, body: await extra.positions(wallet, input.marketCursor as string | undefined, input.basketCursor as string | undefined, browser?.scope) };
    }
    if (input.action === "activity") {
      if (!extra?.activity) return { status: 503, body: { error: "Wallet activity unavailable." } };
      if (input.cursor !== undefined && typeof input.cursor !== "string") return { status: 400, body: { error: "Invalid activity cursor." } };
      return { status: 200, body: await extra.activity(wallet, input.cursor, browser?.scope) };
    }
    if (input.action === "discover") {
      if (!extra) return { status: 503, body: { error: "Market discovery unavailable." } };
      if (input.cursor !== undefined) { try { if (typeof input.cursor !== "string" || new PublicKey(input.cursor).toBase58() !== input.cursor) throw new Error(); } catch { return { status: 400, body: { error: "Invalid market cursor." } }; } }
      return { status: 200, body: await extra.discover(wallet, input.cursor as string | undefined, browser?.scope) };
    }
    if (input.action === "lp_discover") {
      if (!extra?.lpDiscover) return { status: 503, body: { error: "LP discovery unavailable." } };
      if (input.cursor !== undefined) { try { if (typeof input.cursor !== "string" || new PublicKey(input.cursor).toBase58() !== input.cursor) throw new Error(); } catch { return { status: 400, body: { error: "Invalid market cursor." } }; } }
      return { status: 200, body: await extra.lpDiscover(wallet, input.cursor as string | undefined) };
    }
    if (input.action === "lp_position") {
      if (!extra?.lp) return { status: 503, body: { error: "LP inspection unavailable." } };
      try { if (typeof input.market !== "string" || new PublicKey(input.market).toBase58() !== input.market) throw new Error(); } catch { return { status: 400, body: { error: "Canonical market address required." } }; }
      return { status: 200, body: await extra.lp(wallet, input.market as string) };
    }
    if (input.action === "exit_quote") {
      if (!extra) return { status: 503, body: { error: "Exit estimates unavailable." } };
      try { if (typeof input.market !== "string" || typeof input.mint !== "string" || new PublicKey(input.market).toBase58() !== input.market || new PublicKey(input.mint).toBase58() !== input.mint) throw new Error(); } catch { return { status: 400, body: { error: "Canonical market and mint addresses are required." } }; }
      return { status: 200, body: await extra.exit(wallet, input.market as string, input.mint as string) };
    }
    if (typeof input.market !== "string" || !["older", "recent"].includes(input.mode as string)) return { status: 400, body: { error: "A market and history mode are required." } };
    try { if (new PublicKey(input.market).toBase58() !== input.market) throw new Error(); } catch { return { status: 400, body: { error: "Invalid market." } }; }
    return { status: 200, body: await read(wallet, input.market, input.mode as "older" | "recent", browser?.scope) };
  };
}
