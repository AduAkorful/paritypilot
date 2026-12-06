# Market intelligence and operator analytics

This is the first stage of the expanded PRD §18/§25 roadmap approved on 2026-11-19. It collects observations and analyzes known receipts. It does not enable trading, strategies, claims or mainnet.

## Collection and history

Apply migration `0013_market_intelligence`, regenerate Prisma and run the Postgres backend with catalog refresh enabled. After a successful devnet read and quote attachment, `MarketIntelligence.capture` saves each observed three-leg mUSDC group's prices, quote estimates, outcome labels/addresses, catalog slot marker, identity fingerprint, source, review match and eligibility reasons. Candidate observations are collected for operator review. A review matches only when its audit and approved fingerprint match the actual observation. Current quote eligibility is separate from review and execution support.

The first successful observation per group/one-minute time bucket is immutable. Concurrent collectors deduplicate using the database unique constraint; retries never manufacture earlier observations. Snapshot payloads have SHA-256 checksums and checked identity columns. Reads validate those fields and the domain schema. Collection begins when this service starts; no historical backfill is inferred from a current price. The catalog's slot is an observation marker, not proof that every market account was read at one bank or that the quote was simulated.

`GET /catalog/<canonical-group-address>/history?window=24h&points=360` supports `24h`, `7d` or `30d` and 2–720 returned chart points. Unknown/duplicate parameters are rejected. Public access follows the current catalog approval/audit boundary; unreviewed candidate history returns 404. Suspended previously reviewed groups retain history access. Operators can inspect candidate history through the signed report below.

History loads up to 5,761 observations for a 24-hour window and 5,000 for longer windows, and explicitly reports truncation, its actual first/last timestamp and the number of loaded observations. Chart sampling preserves actual prices rather than generating interpolated records. Break markers retain underlying >45-second collection gaps, unavailable-price intervals and identity/outcome-label boundaries even when observations are decimated. Long-window analysis is partial when the row limit is reached; full-window rollups/backfill are not implemented. Prices are market-implied, not forecasts.

The summary counts observed overround/underround/balanced states, drift extrema, and quote estimates grouped by their exact budget. Monetary comparisons use bigint micro-units in the domain package. Positive protected estimates and quote-eligible sample counts do not establish current entry eligibility, continuous opportunity duration or realized profit. Quality changes retain before/after policy/reason/quote state and identity fingerprints. SOL costs are separate and remain unmeasured by catalog quotes. There is no trading action in this API.

The scanner adds exact minimum-protected-estimate filtering, text search, direction, source, lifecycle and expiry horizon. Filtering preserves the existing protected-surplus ranking. Market details show a price chart, quality report and accessible observation table using historical labels. These are integration-scaffold additions, not the planned UI rebuild.

## Signed operator reports

`POST /operations/analytics` uses existing operator authorization: exact-origin, two-minute, one-use challenges bound to the method, path and body hash. The body is `{ "window": "24h", "group": "<optional-group-address>" }`. `window` applies to market observation coverage; financial activity is explicitly scoped to the latest 5,000 **imported receipts across all time** and reports truncation. Omit `group` for the catalog/activity overview. Unauthenticated headers, GET, changed bodies, cross-path proofs and replay do not grant report access.

The report includes collection counts/coverage, current catalog quality reasons, optional historical detail, activity categories and the latest 50 classification audit events. Receipt checksums, network and row identity are validated before financial aggregation. Only supported finalized swaps contribute collateral exchange volume. Repeated signature evidence deduplicates; conflicting cross-view evidence is excluded and counted. Funding/transfers are not swaps. Exact collateral amounts retain six decimals. Wallet addresses are never labelled unique people.

Completed baskets require three distinct immutable planned markets, three reconciled attempts, valid budget commitments, unique signatures and all matching receipt checksums, wallet/market/mint identities, purchase amounts and floors within the loaded receipt evidence. A journal state alone does not count as verified completion. Plan scanning is separately capped at 5,000 and its truncation is exposed. Current report classification is an **operator declaration**, not independently proven organic usage. Unclassified remains its own category.

First-leg preparations use the selected window and are grouped by requested budget and activity category. A first swap requires the same preparation ID, basket, wallet, market and message, a commitment written before expiry, and a matching finalized receipt. Completed baskets count once per matched cohort. Collateral spend comes from the matching buys. Realized results require attributable FIFO disposition evidence for all three legs. SOL fees use their own unit, with shared fees labeled separately.
 
New coherent observations record YES and NO estimates at 5, 10 and 25 mUSDC. Older observations retain their original coverage. The operator compares candidate and reviewed samples separately and caps this overview at the latest 30,000 observations in the selected window. Positive windows use adjacent observed 15-second buckets with matching identity and review state. Sampled seconds describe the recorded intervals. The report also counts verified claims and protocol fees where receipt evidence supports them.

`POST /operations/activity-classification` accepts `{ "wallet": "<canonical-address>", "category": "operator_test|guided_demo|independent|unclassified", "reason": "..." }`. The operator signs the exact action. Updating the current declaration and appending its audit event commit together. This changes reporting labels only and grants no wallet authority. Keep reasons concise and free of keys, seed phrases or unnecessary personal data. No real wallet was reclassified by local verification.

Examples using the existing local CLI:

```sh
pnpm operator --url http://localhost:4191 --keypair /absolute/path/operator.keypair.json --path /operations/analytics
pnpm operator --url http://localhost:4191 --keypair /absolute/path/operator.keypair.json --path /operations/analytics --body /absolute/path/report.json
```

The CLI displays the exact action for local authorization. Keys stay in the local client; neither backend nor analytics imports them. No cookies, device fingerprints, signing payloads or private keys are collected by this stage. Backend tests run files serially against the disposable database because analytics deliberately aggregates the shared receipt tables. Synthetic market histories and trade receipts stay in that isolated test database. Live candidate history is never approved merely to make a chart visible.

## Creator price-consistency summary

History summaries now include a creator-facing, observation-weighted quality section: priced sample count, counts within one and five percentage points of a 100% YES-price sum, and mean/maximum absolute deviation. Each component price is rounded to parts per million before summation. Counts describe the loaded samples, not the proportion of elapsed time; unavailable prices are excluded and empty data has unknown deviations. Totals can include more than one historical identity, and the existing quality-change report shows identity boundaries.

Consecutive observations are compared only if both have prices, are at most 45 seconds apart, and retain the same fingerprint, outcome labels and leg addresses. Their absolute deviation is classified as narrowed, widened or unchanged; all other adjacent pairs are counted as excluded. These are observed price movements, not proof of trader activity or causation. Existing 5,000-row limit, collection gaps, reviewed-public versus signed-operator access, and historical-estimate limitations still apply. No new market, RPC history, trading permission or execution path is introduced.

New coherent Devnet observations retain the group and three market account payloads with a checksum. To reprice one group's observations offline against the configured database, run `pnpm --filter @paritypilot/backend replay:quotes <group> <fromUnix> <throughUnix>`. The command accepts at most 24 hours and emits one JSON record per observation. Historical rows collected before account payloads were stored are marked `account_snapshot_missing`. A replay prices captured states and does not interpolate markets or certify that a historical order could have been sent.
