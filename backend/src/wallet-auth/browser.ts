import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

export const BROWSER_WALLET_HEADER = "x-paritypilot-browser";
type Headers = Record<string, string | string[] | undefined>;

/** A browser credential identifies app-local records. The address identifies public
 * chain state and is never proof of ownership or authorization to submit a trade. */
export function browserWallet(headers: Headers) {
  const credential = headers[BROWSER_WALLET_HEADER], wallet = headers["x-wallet-public-key"];
  if (typeof credential !== "string" || !/^[a-f0-9]{64}$/.test(credential) || typeof wallet !== "string") return null;
  try {
    const publicKey = new PublicKey(wallet);
    if (publicKey.toBase58() !== wallet || !PublicKey.isOnCurve(publicKey.toBytes())) return null;
  } catch { return null; }
  const digest = createHash("sha256").update("paritypilot browser wallet v1\n").update(wallet).update("\n").update(credential).digest();
  return { wallet, scope: digest.toString("hex"), alertProfile: `browser:${digest.toString("hex")}` };
}
