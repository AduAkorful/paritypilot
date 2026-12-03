const key = "paritypilot.browser-trading.v1";

export function browserWalletCredential(): string {
  const current = localStorage.getItem(key);
  if (current && /^[a-f0-9]{64}$/.test(current)) return current;
  const credential = [...crypto.getRandomValues(new Uint8Array(32))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(key, credential);
  return credential;
}
