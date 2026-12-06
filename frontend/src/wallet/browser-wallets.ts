/**
 * Whether wallets such as Phantom can connect. Off for now: every buy needs its own approval in a browser
 * wallet, while the Guest wallet signs inside the page and buys a whole basket on one click. Turning this
 * on brings back wallet detection, reconnecting on load and the one-approval batch.
 */
export const BROWSER_WALLETS_ENABLED = false;
