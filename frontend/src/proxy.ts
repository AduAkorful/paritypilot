import { NextResponse, type NextRequest } from "next/server";
import { THEME_SCRIPT } from "./lib/theme";

// The one inline script the page ships is the fixed theme snippet. It is allowed by the hash of its exact text,
// computed from the same constant the layout renders, so the two cannot drift apart.
const themeScriptHash = crypto.subtle.digest("SHA-256", new TextEncoder().encode(THEME_SCRIPT))
  .then(digest => btoa(String.fromCharCode(...new Uint8Array(digest))));

export async function proxy(request: NextRequest) {
  const nonce = crypto.randomUUID();
  const connect = ["'self'", "https://pm-amm-devnet.vercel.app"];
  for (const endpoint of [process.env.NEXT_PUBLIC_BACKEND_URL, process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com"]) {
    if (!endpoint) continue;
    try { connect.push(new URL(endpoint).origin); } catch { /* Invalid configuration remains unavailable. */ }
  }
  const development = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'sha256-${await themeScriptHash}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}${development ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.png|icon.svg).*)"] };
