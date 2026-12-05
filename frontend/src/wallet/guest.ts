import { Keypair } from "@solana/web3.js";
import { ACTIVE_WALLET_KEY, GUEST_STORAGE_KEY, rememberActiveWallet } from "./guest-storage";
import type { GuestStore } from "./guest-storage";
export { ACTIVE_WALLET_KEY, GUEST_STORAGE_KEY, readActiveWallet, rememberActiveWallet } from "./guest-storage";
export type { ActiveWallet, GuestStore } from "./guest-storage";

export type GuestIdentity = {
  publicKey: string;
  secretKey: Uint8Array;
};

export function createGuestIdentity(): GuestIdentity {
  const keypair = Keypair.generate();
  return { publicKey: keypair.publicKey.toBase58(), secretKey: keypair.secretKey };
}

export function saveGuest(store: GuestStore, identity: GuestIdentity): void {
  const checked = Keypair.fromSecretKey(identity.secretKey);
  if (checked.publicKey.toBase58() !== identity.publicKey) {
    throw new Error("Guest wallet record does not match its public key.");
  }
  store.setItem(
    GUEST_STORAGE_KEY,
    JSON.stringify({ v: 1, publicKey: identity.publicKey, secretKey: Array.from(identity.secretKey) }),
  );
  rememberActiveWallet(store, "guest");
}

export function loadGuest(store: GuestStore): GuestIdentity | null {
  const raw = store.getItem(GUEST_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; publicKey?: unknown; secretKey?: unknown };
    if (parsed.v !== 1 || typeof parsed.publicKey !== "string" || !Array.isArray(parsed.secretKey)) {
      throw new Error("unreadable");
    }
    const secretKey = Uint8Array.from(parsed.secretKey);
    const checked = Keypair.fromSecretKey(secretKey);
    if (checked.publicKey.toBase58() !== parsed.publicKey) throw new Error("mismatch");
    return { publicKey: parsed.publicKey, secretKey };
  } catch {
    store.removeItem(GUEST_STORAGE_KEY);
    return null;
  }
}

export function forgetGuest(store: GuestStore): void {
  store.removeItem(GUEST_STORAGE_KEY);
  if (store.getItem(ACTIVE_WALLET_KEY) === "guest") store.removeItem(ACTIVE_WALLET_KEY);
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index++) {
      carry += digits[index]! << 8;
      digits[index] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let text = "";
  for (const byte of bytes) { if (byte !== 0) break; text += "1"; }
  for (let index = digits.length - 1; index >= 0; index--) text += BASE58[digits[index]!];
  return text;
}

function decodeBase58(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of text) {
    let carry = BASE58.indexOf(character);
    if (carry < 0) throw new Error("not base58");
    for (let index = 0; index < bytes.length; index++) {
      carry += bytes[index]! * 58;
      bytes[index] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const character of text) { if (character !== "1") break; bytes.push(0); }
  return Uint8Array.from(bytes.reverse());
}

/** Base58 64-byte secret key, the format Phantom and Solflare accept for private-key import. */
export function encodeGuestSecret(secretKey: Uint8Array): string {
  return encodeBase58(secretKey);
}

/** Accept a base58 secret key or a Solana CLI keypair array (`[12, 34, …]`). */
export function decodeGuestSecret(text: string): GuestIdentity {
  const trimmed = text.trim();
  let secretKey: Uint8Array;
  try {
    if (trimmed.startsWith("[")) {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed) || parsed.some(value => !Number.isInteger(value) || value < 0 || value > 255)) throw new Error("array");
      secretKey = Uint8Array.from(parsed as number[]);
    } else {
      secretKey = decodeBase58(trimmed);
    }
    if (secretKey.length !== 64) throw new Error("length");
    const keypair = Keypair.fromSecretKey(secretKey);
    return { publicKey: keypair.publicKey.toBase58(), secretKey };
  } catch {
    throw new Error("That is not a valid Solana private key. Paste the exported key exactly as it was copied.");
  }
}

export function storedGuestPublicKey(store: GuestStore): string | null {
  return loadGuest(store)?.publicKey ?? null;
}
