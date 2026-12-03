# Local operator readiness and maintenance

Both routes require a one-use operator signature bound to the exact body, method and route, plus the configured operator allowlist. They expose no key material, database credentials or RPC endpoint. GET and a public-key header alone grant no access.

`POST /operations/readiness` with `{}` checks the required market-intelligence migration, live devnet genesis/program/mUSDC guard, catalog freshness, operator/wallet authorization configuration, unresolved trade, claim and reservation counts, policy-approved group count and expired nonce counts. It reports read-only readiness separately. `tradingReady` and `claimsReady` remain false regardless of successful read checks. The group count is not a claim of executable quotes, verified rules or funded protocol readiness. A stale/unavailable RPC or catalog prevents a positive read-only result.

`POST /operations/prune-expired-challenges` with `{}` atomically deletes only expired operator, portfolio, basket, settlement, notification, alert-settings and claim nonces. It retains unexpired proofs (including the authorization just used), receipts, reservations, plans, audits, accounting and notification history. It is safe to repeat. Use a controlled scheduled operator action in deployment; no public cron endpoint or imported server signing key is provided.

The existing CLI displays the exact action and asks the operator to authorize its local signature:

```sh
pnpm operator --url http://localhost:4191 --keypair /absolute/path/to/operator.keypair.json --path /operations/readiness
pnpm operator --url http://localhost:4191 --keypair /absolute/path/to/operator.keypair.json --path /operations/prune-expired-challenges
```

The maintenance integration test uses an isolated clock/database and verifies that durable notifications survive pruning. Local verification runs readiness only; it does not prune the persistent development database.

## Deployment preparation

CI starts a disposable Postgres 16 service, generates Prisma, deploys migrations, runs database-backed tests, checks the single web3 version, type checks and builds. CI credentials are for its disposable database only. Production deployment is still pending.

For a future read-only deployment, provision a private managed database with backups, run `prisma migrate deploy`, and configure the backend's devnet RPC, exact program and mUSDC identity, operator public-key allowlist, exact HTTPS operator/wallet audiences and catalog refresh. Frontend configuration contains only `NEXT_PUBLIC_` values and the public HTTPS backend origin. Builder/trader keypairs belong only in the independent protocol-proof workspace, never in a backend or frontend deployment. Put request-size/rate limits and TLS at ingress; the in-process wallet limiter is not a distributed quota. Retain no-store responses for wallet data and omit signatures, request headers and keys from logs. Check recovery from a database backup and RPC outage before release.

Before publishing a functioning trading app, complete funded protocol measurements, a controlled short-expiry group with reviewed rules, guest and external-wallet browser journeys, validated transaction/claim senders, balance reconciliation, deployment security review and public acceptance evidence. The current read-only checks cannot satisfy those gates. Exercise both wallet adapters in the browser during release acceptance. The hosted profile uses the same transaction policy for Guest and Phantom.
