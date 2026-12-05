# Devnet release runbook

## Public read-only preview

Build the Next.js frontend and deploy it at the selected HTTPS frontend origin. Set its `NEXT_PUBLIC_BACKEND_URL` to the canonical HTTPS API origin at build time. Use the devnet cluster, approved PREDICT program and devnet mUSDC mint in both environments. Give the Node backend an always-on process and managed PostgreSQL. Apply all Prisma migrations before starting a new backend image.

Start the public backend with `PUBLIC_READ_ONLY_PREVIEW=1`, `CATALOG_STORE=postgres`, `CATALOG_REFRESH=1`, and `FRONTEND_ORIGIN` set to the exact HTTPS frontend origin. Set `WALLET_AUTH_AUDIENCE` to the canonical HTTPS API origin if serving signed wallet views. Omit local trade/claim flags. The public preview process binds loopback for a colocated TLS ingress, rejects operator and partner routes, and schedules expired challenge cleanup hourly. Use a separate private operator process against the same database. Keep its collector disabled so it can read published snapshots without competing with the public collector. Approval checks the fresh observation and default-budget quote persisted by the public collector. Preserve exact request paths and query strings at ingress.

Rate-limit challenge issuance and costly sizing, history and wallet operations per client at the trusted TLS ingress. Keep Node’s local process limits as a secondary bound. Use `/live` for process liveness, `/ready` for catalog readiness, and `/capabilities` for the supported operation modes. A fresh catalog with zero approvals is ready. Verify startup and RPC failure, denied public operator/partner access, reviewed-market visibility and the absence of enabled send controls.

Record the frontend origin, API origin, private operator origin, deployed revision, migration head, date and reviewer in the release evidence. Treat an unset origin or missing acceptance record as an incomplete deployment step.

## Private execution validation

Use a new reviewed controlled market labelled as a short-expiry devnet example and separate test wallets. Use the existing loopback proof flags and a private same-machine backend and PostgreSQL. Exercise Guest and a real installed Phantom browser extension. Capture provider and app version, market and leg identities, exact receipt signatures, simulation and quote provenance, cost and FIFO results for both wallets. Include normal and cancellation settlement and an interrupted/reloaded manual basket. Confirm one new signature per approval and no conflicting pending attempts. Use a separate provider measurement for any atomic mode.

Keep the public preview read-only while this evidence is incomplete. Public sending also requires a reviewed enablement change that limits execution to the approved controlled market. Local proof flags are deliberately incompatible with the public preview profile.

## Rollback

Disable preparation and submission at the affected process or ingress. Keep wallet reads and reconciliation available for recorded attempts. Preserve the database and journal across rollback, and use build versions compatible with the applied migrations. Do not retry transactions without finalized evidence or a durable proof that broadcast never began. Verify capabilities and readiness after restoring the previous frontend or backend.

## Dependency review before enabling public traffic

CI captures the production lockfile advisory output. The 25 November 2026 scan returned nine high and four moderate transitive advisories. The local review identified the following boundaries. Repeat the audit and confirm them in the deployed image before promotion.

| Dependency | Local disposition |
| --- | --- |
| Anchor `toml` (six high) | The affected parser is loaded by Anchor's workspace helper for project TOML files. The application uses SDK clients and exposes no TOML parser or project file input. Keep application filesystem content immutable at runtime. [TOML advisory](https://github.com/advisories/GHSA-h895-cgqg-jf52) |
| Prisma `deepmerge-ts` and `effect` (two high) | These advisories enter through `prisma` → `@prisma/config`. Generation and migration run as separate commands with deployment-owned input. The backend starts the generated client directly. Check the retained Prisma peer when auditing the final image. [DeepmergeTS](https://github.com/advisories/GHSA-ggr8-5vv4-36mx), [Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw) |
| Jayson `uuid` (one moderate) | The installed client uses UUID v4 for request IDs. The advisory covers v3, v5 and v6 writes to a supplied buffer. [UUID advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq) |
| Jayson `stream-json` (three moderate) | Public API requests enter the app's Node HTTP routes and bounded JSON parser. The Solana RPC client builds requests against the fixed server-configured URL. Confirm the running image still uses that client path. [Stream parser advisory](https://github.com/advisories/GHSA-mjw6-4jj6-33hc) |
| SPL Token `bigint-buffer` (one high) | pnpm skips native build scripts for this package. The frozen production-only backend package started with the pure-JavaScript fallback. Verify the fallback is in use in the final image. [Bigint buffer advisory](https://github.com/advisories/GHSA-3gc7-fjrx-p6mg) |

## Hosted Devnet execution

Build the root Dockerfile's `migrations`, `backend-runtime`, and `frontend-runtime` targets. In the frontend image, set the build arguments `NEXT_PUBLIC_BACKEND_URL`, `NEXT_PUBLIC_SOLANA_RPC_URL`, and `NEXT_PUBLIC_HOSTED_DEVNET_EXECUTION=1`. Apply migrations with the migration image, then run the API and frontend behind the trusted TLS proxy in the same network namespace as their loopback listeners. Use a dedicated Devnet RPC for the backend and a browser-safe Devnet RPC URL for the frontend. A private API key must remain server-side.

For Helius live updates, configure backend-only `SOLANA_RPC_URL` (HTTPS) and optionally `SOLANA_WS_URL` (WSS). If the RPC URL is a Helius HTTPS endpoint, the WebSocket URL is derived by changing its scheme to WSS; an explicit setting overrides that derivation. Do not put either paid endpoint in `NEXT_PUBLIC_` variables. The backend uses account notifications only as invalidation signals, then obtains coherent market data over HTTP. `GET /realtime-health` reports connection freshness, subscription count, last notification, reconnect estimate, and fallback mode without returning endpoint values. `GET /events/markets` is a public invalidation stream; `GET /events/wallet` requires the wallet address and current wallet read-session headers. Browser polling and the five-second backend HTTP refresh remain active as recovery paths.

Set `HOSTED_DEVNET_EXECUTION=1` on the hosted API with exact HTTPS origins, `CATALOG_STORE=postgres`, and `CATALOG_REFRESH=1`. Buying is then open on every listed market: automatically listed markets take up to $25 a basket and $50 per wallet, operator-reviewed markets up to $100 a basket. Set `HOSTED_DEVNET_GROUP` only to limit new baskets to one market. The hosted profile offers buys, recovery, claims, and atomic execution to Guest and Phantom. `GET /capabilities?group=<address>` reports the applicable policy. The public process rejects operator and partner routes. Maintain a private operator process against the same database.

Set `TRUST_LOCAL_PROXY=1` only when the TLS proxy overwrites `X-Parity-Client-IP` from its trusted client connection and drops client-supplied values. Apply ingress request limits and preserve request paths, query strings, and bodies. Verify that normal wallet traffic from separate clients receives separate limits.

Use the offline proof runner to provision and resolve a controlled group. Register it as `controlled_demo` and approve its fresh quote with published rules, authority, expiry and cancellation treatment through the private operator API. Register and approve the successor before switching `HOSTED_DEVNET_GROUP`. The hosted claim and recovery policies accept earlier reviewed short-expiry controlled groups whose current chain state permits that action. Follow the rollback steps above for an incident or provider outage.

Each release record should include the public repository revision, a short recording, and verification signatures. The deployment record should include the published origins, reviewed address, release revision, applicable migration, wallet evidence, and dependency dispositions.

## Release acceptance status

Complete the managed deployment, final image and ingress checks, funded reviewed market and successor, full-day observation baseline, funded Guest and Phantom acceptance, and first-time tester sessions as part of release acceptance. Fix any failures found in rehearsal.

Local Devnet proofs, browser rehearsals, collector observations, and other generated acceptance records are written under the gitignored `evidence/` directory. They are machine-local artifacts and are intentionally excluded from source commits. Consult the operator's local evidence when checking a particular rehearsal; this runbook records release procedures and gates only.
