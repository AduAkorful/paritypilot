# Persistent read-only catalog

The local integration environment uses Postgres on `127.0.0.1:55440`, a gitignored data directory under `.local/postgres`, private `.env.catalog` configuration, and a separate local operator key in `.local/operator.keypair.json`. These files are local working state and must not be committed or copied into the frontend. The backend receives only the operator public key and signatures.

On this checkout, start the database if needed:

```
.local/postgres-runtime/usr/lib/postgresql/18/bin/pg_ctl -D .local/postgres -l .local/postgres.log start
pnpm catalog:backend
```

In another terminal, `pnpm catalog:frontend` starts the temporary integration UI at port 3191. Its only backend configuration is `NEXT_PUBLIC_BACKEND_URL`. The persistent backend polls devnet every five seconds without overlapping refreshes. The browser scanner polls every 15 seconds while visible. Scanner polling pauses in hidden tabs. Public catalog responses contain only groups with a recorded structured approval; discovered candidates and incomplete legacy reviews remain hidden. The authenticated operator queue is available with:

```
pnpm operator --url http://localhost:4191 --keypair .local/operator.keypair.json --path /catalog/review-queue
```

For other environments, supply your own Postgres and the settings in `.env.example`. Apply all migrations through the current schema before starting. See [Devnet release runbook](RELEASE.md) for public preview configuration and the execution gates. The local bundled Postgres runtime is working state, not a repository dependency or deployment package. See `src/operator-auth/README.md` for signing, audience, TLS, rate-limit and retention requirements.

## Approval evidence

Registering a group does not approve it. An approval body must include `status: "approved"`, a nonempty `rulesNote`, `riskNote`, and `reviewEvidence` with:

- `authority`: the exact on-chain resolver address.
- `deadlineUnix`: the exact on-chain expiry.
- `outcomes`: three ordered `{ legAddress, definition }` entries matching the chain legs, with mutually exclusive definitions.
- `normalResolution`: the documented expectation for exactly one winning outcome, including exceptional cases such as ties.
- `settlementEvidence`: the identifiable source and criterion the resolver uses.
- `cancellationRules`: the documented treatment of cancellation and exceptional outcomes.
- `rulesSource`: a public HTTPS source for the reviewed rules.

Fetch the signed review queue before preparing a decision. Include its `decisionVersion` and the observation fingerprint shown as `latest.fingerprint`, or `null` if the group has no observation. Send the signed CLI decision to `/catalog/<group-address>/decision` with a JSON body file. Approvals also require a fresh default-budget liquidity check. Reload the queue after a 409 conflict. The reviewer is responsible for inspecting the source and outcome semantics; the server verifies identity, structure, required fields, freshness and lifecycle. It cannot prove that prose is true. Source-classification changes invalidate the prior approval. Group integrity is checked again for every public snapshot; neither an approval nor a positive quote enables execution.

## Verification

Use `PARITY_TEST_DATABASE_URL` only with a separate disposable database migrated to the latest schema. The Postgres tests exercise persisted review evidence, duplicate-audit rollback, stale refresh preservation of approvals, suspension, outage states, and signed operator replay prevention. Synthetic fixture rules are confined to tests. Generated Devnet observations and evidence gaps are stored locally under gitignored `evidence/` and are not committed.

Wallet ownership reads use `WALLET_AUTH_AUDIENCE` and the separate one-time wallet-read flow described in `src/portfolio/README.md`. `/positions` and `/activity` remain temporary selected-market views with explicit partial history.

Wallet-authorized basket plans, durable attempt provenance and gated reconciliation are documented in [execution/README.md](src/execution/README.md). Apply migration `0010_basket_tracking` before starting the updated service.

Signed read-only settlement monitoring and hypothetical full-wallet FIFO previews are documented in [settlement/README.md](src/settlement/README.md). Apply migration `0011_settlement_reads`; claims remain disabled.

Wallet market discovery and conservative unsigned exit simulations now share the portfolio authorization route. Persistent signed notification history is documented in [notifications/README.md](src/notifications/README.md), and operator readiness, nonce retention and deployment preparation in [operations/README.md](src/operations/README.md). Apply all migrations through `0012_notifications` and regenerate Prisma before starting. CI now supplies a migrated disposable Postgres database; tests should not point at development or production storage.

Local integration reports distinguish synthetic financial checks, live signed read-only API checks, and outstanding browser/funded execution proof. They are stored under ignored `evidence/` and are not included in source commits.

The expanded roadmap's first stage adds [market intelligence and operator analytics](src/intelligence/README.md): append-only observed prices, historical estimate/quality reports, advanced scanner filters, signed verified-activity reports and audited activity classifications. Apply `0013_market_intelligence`. Public history retains the catalog review boundary; candidate history is operator-only. This stage begins collecting real observations now and does not reconstruct prior prices from current state.

Read-only budget comparisons and hypothetical YES/NO strategy estimates are documented in [size analysis](src/catalog/size-analysis.README.md). The endpoint uses reviewed, fresh devnet data and enforces the existing 100 mUSDC and 1% limits. No transaction or new execution mode is enabled.

Tracked-basket cutoff and integrity warnings and wallet-signed optional preferences are described in [notifications/README.md](src/notifications/README.md). Apply all migrations through `0014_alert_preferences`. Critical transaction, incomplete-basket, suspension and settlement notifications are unaffected by optional settings.

A versioned read-only partner API foundation is available as a direct-loopback devnet preview; see [partner API documentation](src/partner/README.md). It has no partner credentials or deployment configuration and is not ready for external access.
