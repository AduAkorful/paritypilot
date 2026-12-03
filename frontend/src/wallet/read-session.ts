type ReadSession = { token: string; wallet: string; expiresAt: string };

const storageKey = (origin: string) => `paritypilot.read-session.v1:${origin}`;
export const READ_SESSION_CHANGED = "paritypilot:read-session-changed";

export function readSession(origin: string, wallet: string): ReadSession | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey(origin)) ?? "null") as ReadSession | null;
    return stored?.wallet === wallet && /^[A-Za-z0-9_-]{43}$/.test(stored.token) && Date.parse(stored.expiresAt) > Date.now() ? stored : null;
  } catch { return null; }
}

export function saveReadSession(origin: string, session: ReadSession) {
  sessionStorage.setItem(storageKey(origin), JSON.stringify(session));
  window.dispatchEvent(new Event(READ_SESSION_CHANGED));
}

export function clearReadSession(origin: string, wallet: string, expectedToken?: string) {
  const session = readSession(origin, wallet);
  if (!session || (expectedToken && session.token !== expectedToken)) return;
  sessionStorage.removeItem(storageKey(origin));
  window.dispatchEvent(new Event(READ_SESSION_CHANGED));
}

export function revokeReadSession(origin: string, wallet: string) {
  const session = readSession(origin, wallet);
  if (!session) return;
  clearReadSession(origin, wallet, session.token);
  void fetch(`${origin}/wallet/portfolio`, {
    method: "POST", headers: { "content-type": "application/json", "x-wallet-public-key": wallet, "x-wallet-read-session": session.token },
    body: JSON.stringify({ action: "close_read_session" }), cache: "no-store", redirect: "error", keepalive: true,
  }).catch(() => undefined);
}
