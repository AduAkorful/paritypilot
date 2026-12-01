# Checkpointed devnet proof runner

This runner produces controlled protocol evidence. It does not enable any application execution mode, authorize a trader workflow, or stand in for a real Guest/Phantom measurement. The 2026-11-20 controlled devnet run produced funded trade and claim evidence; external-wallet measurements remain missing.

## Commands

Run from the repository root with the existing gitignored keypair paths and `.env.catalog` devnet configuration:

```bash
pnpm proof:check
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --new
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --run .local/proof/runs/<run-id>.json
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --run .local/proof/runs/<run-id>.json --recover-self-creator
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --run .local/proof/runs/<run-id>.json --execute
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --run .local/proof/runs/<run-id>.json --execute --sell-probe
node --env-file=.env.catalog --import tsx scripts/protocol-proof.ts --run .local/proof/runs/<run-id>.json --execute --sell-probe --quote-study
```

The default mode is a read-only funding check. `--new` pins random group/market IDs, controlled-test rules, signer identities and required validation cells, without signing or sending. Review this concrete plan before a future execute run. `--run` alone reconciles only recorded broadcast signatures; it does not load keypair files, construct a new transaction or send anything. Only `--run ... --execute` advances new operations. The optional `--sell-probe` adds a small controlled-market YES buy and separate YES/NO sells, each with exact simulation, recorded signatures, output floors and independent vault/fee/token reconciliation. The optional `--quote-study` stops after normal settlement and records its narrower completion; it does not mark the full cancellation lifecycle complete. `--new --execute` is rejected so planning cannot silently become execution.

All CLI modes use one OS `flock` under `.local/proof/runner.lock`. It excludes simultaneous runners and releases when their processes exit/crash. Linux/util-linux `flock` is required. Do not bypass the lock, launch the executor directly, edit journal state, or create another run to work around an unknown/mismatched transaction. Other runs with unresolved/failed/mismatched signed operations also block new execution. Corrupt or different-version journals are rejected.

## Local manual basket proof

A fresh plan can use `--run <path> --execute --manual-preview-setup` to build a controlled three-leg group, seed its liquidity and exercise one labelled price-distortion trade. Setup stops before manual basket execution. Use the sealed group observation and pinned controlled rules in the operator review, then create a versioned basket through the wallet-signed API.

```bash
node --env-file=.env.catalog --import tsx scripts/manual-first-leg.ts preview <basket-id> <test-wallet>
node --env-file=.env.catalog --import tsx scripts/manual-first-leg.ts execute <basket-id> <test-wallet> <test-keypair-file> <max-input-micro> <min-output-micro> <max-quote-gap-ppb>
node --env-file=.env.catalog --import tsx scripts/manual-first-leg.ts reconcile <basket-id> <test-wallet>
node --env-file=.env.catalog --import tsx scripts/manual-first-leg.ts preview-next <basket-id> <test-wallet>
```

Execution requires the approved controlled group, exact test wallet, existing outcome token accounts, a loopback Postgres database and explicit bounds. The CLI simulates a fresh transaction, signs the exact message locally and commits the signature, message hash, reservation and limits before attempting broadcast. Repeating execution for a basket with a recorded attempt is rejected. Use reconciliation after an interrupted or ambiguous send. A successful next-leg preview uses finalized first-leg spend and acquired tokens, verifies the held NO balance, and only simulates the second leg. The quote-gap limit is per local run. Browser and HTTP execution remain disabled.

## Funding and configuration

Cluster, program, collateral and actual RPC genesis must all match the locked devnet identities. The runner uses a read-only SDK client plus explicit locally signed instruction transactions. The installed SDK's `ix.*` types and IDL define builders/accounts; no `flows.*`, `send.*`, `sendIxs`, faucet, airdrop or automatic SOL transfer is used.

The initial gate requires builder 1 devnet SOL / 400 mUSDC, and trader 0.05 devnet SOL / 25 mUSDC. These are test-run funding floors, not a claim about exact deployment costs. Check current wallet balances before execution; earlier zero-SOL observations are historical. Funding checks validate the collateral mint/owner/units and ATA balance at a common finalized bank; missing genuine wallet/ATA accounts can be zero, while failed or malformed reads cannot. A partial run uses smaller SOL floors (0.02 / 0.005), rather than requiring the already-spent initial collateral budget again. Fresh simulation and actual balances can still block a later step if remaining funds are insufficient. There is no automatic funding retry.

## Durable transaction ordering

Each operation has a stable ID within its immutable plan. The runner:

1. Obtains a same-bank pre-observation covering full wallet mint balances, SOL, fee/vault accounts and planned group/market accounts.
2. Builds and signs one exact legacy transaction, recording its blockhash expiry, first signature, message hash, raw signed bytes, watch scope, expected effects and packet/account measurements.
3. Atomically writes and fsyncs that checkpoint before any broadcast. The local journal is mode 0600 under gitignored `.local/proof/runs/`; keypairs are never serialized into it.
4. Reads the network fee for that exact message and simulates that exact signed message with signature verification and no blockhash replacement. Simulation failures, stale quotes, expired blockhashes and oversized packets cannot broadcast. A final network/freshness check runs before the broadcast-intent checkpoint.
5. Fsyncs broadcast intent before calling `sendRawTransaction` with the same bytes. A missing/inconsistent response stays unknown under the pre-recorded signature.
6. Searches signature history and waits for finalized metadata. It compares the raw message hash, signature, slot, status and parsed receipt, then reads independent post-balances at or after the finalized slot.
7. Checks the finalized network fee against the prior exact-message fee read, then reconciles all observed wallet token/SOL deltas and watched fee/vault changes against the receipt before marking success.

Private journals and individual operations have checksums; public reports have a separate checksum and omit signed transaction bytes. Generated reports are written under the gitignored `evidence/` directory and are intentionally not committed. The canonical local report is updated only after the complete normal-resolution and cancellation journey. Earlier failures or pauses never overwrite it. Public per-run reports retain partial evidence and explicit blockers.

## Recovery contract

A process interrupted after broadcast may have changed chain state. Resume reconciles the stored signature before any new builder or funding gate runs. Confirmed/processed status is insufficient; unavailable, pruned or incomplete finalized data stays unknown even after blockhash expiry. No replacement or automatic rebroadcast occurs. A crash with a merely prepared checkpoint also pauses for investigation rather than inferring it was safe to sign a new payload. Failed and mismatched operations stop the run and retain evidence. There is no generic automated release/replacement procedure in this slice. The narrowly scoped `--release-absent-claim` procedure is described below. The explicit `--recover-self-creator` command handles only one recorded self-creator fee conservation mismatch. It verifies the sealed signature and original message, requires the exact recorded issue and single omitted-creator swap, re-reads finalized chain evidence and same-bank balances, reruns full accounting, and records the prior operation checksum and issue. It signs and sends nothing; any incomplete or contradictory evidence leaves the original mismatch locked.

Dedicated proof wallets should remain idle outside this runner during execution. Other activity between pre/post reads, including shared fee-account activity, can cause an honest balance mismatch. Such interference is reported and stops validation; checks must not be removed to force a passing result. Historical reconciled operations reuse their sealed evidence instead of comparing old snapshots to today's balances or rebuilding old transactions.

## Financial and protocol evidence

All serialized token quantities explicitly use six decimals; domain checks operate on integer micro-units. Metadata adds every token-account row for an owner/mint. The observations enumerate the entire owner token-account set, including non-associated accounts. Mint/layout/ownership errors, frozen holdings, mixed slots and contradictory account reads fail closed.

Individual and atomic purchases verify every committed output floor, gross collateral input, vault increase and independently observed DAO/creator fee transfers. Shared fee destinations are counted once across atomic legs. External creator-fee transfers must sum to the quoted fee; omitted self-creator transfer accounts are recorded explicitly and cannot manufacture a fee credit. The full wallet collateral changes still must reconcile. The sell probe requires distinct external fee accounts and checks gross vault debit, the 2% fee, the trader’s actual outcome debit and collateral output, and both fee recipients. Network fees are recorded separately in lamports; native balance changes may additionally include account rent and explicit transfers.

Normal settlement acquires YES and NO on one leg, resolves the group, finalizes each leg separately and verifies the resulting group/leg states. One claim on that leg must burn both full wallet balances and produce exactly the winning-token collateral amount. Cancellation acquires positions on all three legs, verifies the actual cancellation sentinel and all NO finalizations, then executes one full-wallet claim per leg. Positive non-associated holdings remain a blocker; no consolidation proof or transaction is supplied. These paths were exercised in the 2026-11-20 controlled funded run; see the feasibility evidence for scope and limitations.

Quotes come from the vendored post-accrual `quoteSwap` helper. Measured gaps use integer parts per billion. A maximum observed gap is evidence about those samples; it is not an approved acceptance threshold. New public evidence deliberately keeps `quoteAcceptanceThreshold: null`, and the application remains disabled. Simulation units, errors, packet/account measurements and finalized evidence belong to the specific signer/setup tested.

## Required matrix and workflow boundaries

The plan includes three local-keypair cells: trader with fresh outcome ATAs created inside the atomic transaction, trader with all outcome ATAs existing, and builder with existing accounts. Fresh cells verify no pre-existing outcome accounts/holdings. Guest and Phantom each require separate fresh/existing-account measurements and remain explicitly not validated by this CLI. Versioned/ALT transaction support is not claimed.

The normal and cancellation groups are clearly labelled controlled tests with ten-minute expiry. Market/group IDs and absolute expiries are checkpointed before their creation transaction. At a pending expiry boundary the process saves a resume time and exits, instead of sleeping for minutes, changing group IDs or recreating positions. Re-run the same journal after that time. There is no automatic unwind, application approval, or switch to another execution mode.

## Tests and references

`pnpm typecheck` now includes `scripts/tsconfig.json`; `pnpm test` includes `pnpm test:proof`. Recovery tests cover pre-broadcast fsync ordering, interruption, lost send responses, exact signature reuse, missing metadata, stale quotes, oversized packets, failed fees/rollback, balance interference, checksum/signature tampering and crash-safe OS exclusion. Domain and protocol tests cover floors, shared fee destinations, whole-wallet claims, owner-wide observations and multi-account metadata aggregation. Tests use synthetic transactions and send no chain requests.

Checked on 2026-11-19: [Solana sendTransaction](https://solana.com/docs/rpc/http/sendtransaction), [signature-history lookup](https://solana.com/docs/rpc/http/getsignaturestatuses), [PREDICT reference](https://predict-pm-amm.dev/llms.txt), installed SDK 0.2.0 builder/flow source, and web3.js 1.98.4 types. Installed types and source determine the actual instruction composition. The completed controlled devnet proof is recorded in the feasibility evidence; independent inspection and the applicable wallet-specific measurements remain required before enabling trading or claims.

## Prospective quote simulation

Run `PARITY_QUOTE_WALLET=<devnet-wallet-public-key> PARITY_QUOTE_MARKET=<devnet-market-public-key> node --env-file=.env.catalog --import tsx scripts/quote-validation.ts` with a configured devnet RPC. The harness signs and sends nothing, and records quote, output floor, simulated output, slots, market-state hash, elapsed time and failures. It tests both buy directions at several sizes plus intentional fresh and stale delays. The simulations use idempotent token-account setup and the approved 1% floor. The wallet and market are required explicit inputs; no sample addresses are embedded in the script.

A matching quote/simulation bank is stronger evidence. Unchanged market and wallet outcome accounts observed at a later bank are labelled cross-bank and does not prove absence of transient concurrent changes. Failed, changed-state and stale attempts are not accepted as quote comparisons. The output is exploratory, not a prospective finalized-trade proof or a tolerance approval; public markets may expire. The run does not validate sells, near-expiry markets, concurrency, wallet signing or the app. RPC credentials must not appear in evidence.

`node --env-file=.env.catalog --import tsx scripts/quote-state-validation.ts` runs unsigned sell-after-buy and intervening-trade diagnostic simulations on one devnet market. It records output floors, accounts, freshness and simulation slots. An unprotected zero-floor diagnostic is used only after a protected intervening-trade simulation fails; this script has no signing or send path. The separate simulations may run in different banks and cannot establish a true concurrent transaction or finalized trade.

### Real intervention and near-expiry studies

With a reviewed, incomplete controlled proof plan, `--execute --sell-probe --price-change-probe --near-expiry-study` captures an original trader quote, performs one checkpointed builder trade and then simulates the unchanged trader minimum without signing or broadcasting it. It also waits for a defined final-45-to-8-second window before a fresh, checkpointed near-expiry trader trade, then settles and claims after expiry. The original quote capture and each transaction are durable and idempotent. If the test window is missed, the runner stops rather than creating a late trade. This is a real intervening trade followed by an unsigned simulation, not true concurrent submission.

A fresh reviewed plan may use `--execute --sell-probe --near-expiry-study --near-expiry-only` to run only the controlled cancellation group, near-expiry trader buy and post-expiry claims. It leaves the full proof incomplete because the trading and normal-resolution scenarios were not run. The runner itself exits at the recorded wait times; any external timed driver must resume that same journal and stop on any error other than an explicit wait.

## Reviewed trading-group recovery

`--run .local/proof/runs/33c6e617-f055-43e6-aeeb-4a3c82abb62d.json --execute --recover-trading` is restricted to the completed, reviewed controlled run and its pinned Alpha-wins rules. It withdraws the builder's entire LP position per market, verifies the closed LP account and zero remaining market LP shares against finalized pre/post state, resolves the group, and claims eligible full-wallet positions. Each transaction is independently checkpointed and reconciled. On an unknown signature, use read-only `--run` reconciliation; do not replace, bypass, or rebroadcast it.

If a recorded claim remains unknown after its blockhash expires, the explicitly scoped `--run ... --release-absent-claim` command signs and sends nothing. It verifies the sealed signed checkpoint, Devnet genesis, unchanged wallet balances, canonical recent-blockhash anchor, and a continuous finalized signature range through the standard 150-block validity window. It seals an `expired_absent` result, not a failed transaction receipt. Only the specifically reviewed claim may use this procedure. A subsequent replacement is separately checkpointed and retains the original signature. Store generated recovery evidence locally under the ignored `evidence/` directory.
