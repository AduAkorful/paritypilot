import { MAX_OUTCOMES, validLegIndex } from "@paritypilot/domain";
import { browserWallet } from "../wallet-auth/browser.js";
import { isWalletSessionRead } from "@paritypilot/domain/wallet-read";
import { PublicKey } from "@solana/web3.js";
import type { WalletReadAuth } from "../wallet-auth/auth.js";
import type { WalletSettlementService } from "./service.js";
export function settlementRoutes(auth: WalletReadAuth, service: Pick<WalletSettlementService, "read">) {
  return async (path: string, body: unknown, bytes: Uint8Array, headers: Record<string, string | string[] | undefined>) => {
    const input = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    if (path === "/wallet/settlement/challenge") {
      try {
        if (typeof input.wallet !== "string" || typeof input.bodyHash !== "string" || !/^[a-f0-9]{64}$/.test(input.bodyHash)) throw new Error();
        const key = new PublicKey(input.wallet);
        if (key.toBase58() !== input.wallet || !PublicKey.isOnCurve(key.toBytes())) throw new Error();
      } catch { return { status: 400, body: { error: "Invalid settlement challenge." } }; }
      return { status: 200, body: { challenge: await auth.issue(input.wallet as string, input.bodyHash as string) } };
    }
    const header = (key: string) => typeof headers[key] === "string" ? headers[key] as string : "";
    const browser = input.action === "read" ? browserWallet(headers) : null;
    const wallet = browser?.wallet ?? await auth.authorize({ wallet: header("x-wallet-public-key"), id: header("x-wallet-challenge"), signature: header("x-wallet-signature"), body: bytes, readToken: isWalletSessionRead(path, input.action) ? header("x-wallet-read-session") : undefined });
    if (!wallet) return { status: 403, body: { error: "Settlement read ownership verification required." } };
    if (input.action !== "read") return { status: 409, body: { error: "Only settlement reads are available. Claim preparation and sending remain disabled." } };
    try {
      if (typeof input.group !== "string" || typeof input.market !== "string" || !validLegIndex(input.legIndex, MAX_OUTCOMES) || new PublicKey(input.group).toBase58() !== input.group || new PublicKey(input.market).toBase58() !== input.market) throw new Error();
    } catch { return { status: 400, body: { error: "A canonical group, market and leg index are required." } }; }
    return { status: 200, body: await service.read(wallet, input.group as string, input.market as string, input.legIndex as number, browser?.scope) };
  };
}
