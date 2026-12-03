export type GuestStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const GUEST_STORAGE_KEY = "paritypilot.guest.v1";
export const ACTIVE_WALLET_KEY = "paritypilot.wallet.active";
export type ActiveWallet = "guest" | "phantom" | `standard:${string}`;

export function rememberActiveWallet(store: GuestStore, kind: ActiveWallet): void {
  store.setItem(ACTIVE_WALLET_KEY, kind);
}

export function readActiveWallet(store: GuestStore): ActiveWallet | null {
  const value = store.getItem(ACTIVE_WALLET_KEY);
  return value === "guest" || value === "phantom" || value?.startsWith("standard:") ? value as ActiveWallet : null;
}
