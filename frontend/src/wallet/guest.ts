import { Keypair } from "@solana/web3.js";

export type GuestIdentity = {
  publicKey: string;
  secretKey: Uint8Array;
};

export type GuestStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const GUEST_STORAGE_KEY = "paritypilot.guest.v1";
export const ACTIVE_WALLET_KEY = "paritypilot.wallet.active";
export type ActiveWallet = "guest" | "phantom" | `standard:${string}`;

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
  store.setItem(ACTIVE_WALLET_KEY, "guest");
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

export function rememberActiveWallet(store: GuestStore, kind: ActiveWallet): void {
  store.setItem(ACTIVE_WALLET_KEY, kind);
}

export function readActiveWallet(store: GuestStore): ActiveWallet | null {
  const value = store.getItem(ACTIVE_WALLET_KEY);
  return value === "guest" || value === "phantom" || value?.startsWith("standard:") ? value as ActiveWallet : null;
}
