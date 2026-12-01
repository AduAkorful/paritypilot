# Settlement and local devnet claims

`POST /wallet/settlement` monitors one group leg and shows hypothetical allocation or a verified claim receipt. Set `LOCAL_DEVNET_CLAIMS=1` to enable the separate claim API with loopback Postgres and an exclusively loopback backend listener. Default startup leaves claim submission disabled.

## Authorization and request contract

Set `WALLET_AUTH_AUDIENCE` to the exact public HTTPS backend origin (HTTP loopback locally). Apply migrations through `0015_claim_attempts` before starting the backend. Settlement reads use the existing bounded wallet request/concurrency limits, no-store responses and wallet headers. Deployment still requires TLS, ingress limits and periodic pruning of expired wallet challenges.

`POST /wallet/settlement/challenge` takes `{ wallet, bodyHash }`. The two-minute, one-use Ed25519 message binds devnet, the exact audience, `POST /wallet/settlement`, the verified wallet and raw request-body hash. Its purpose is `Read settlement and allocation previews only; no claims or transactions`. Portfolio, basket-tracking and operator proofs cannot authorize this endpoint, and settlement proofs cannot mutate basket tracking. Guest keys stay browser-local; Phantom uses `signMessage`. No private key or reusable bearer credential reaches the server.

The signed body is `{ action: "read", group: "<group public key>", market: "<market public key>", legIndex: 0 }`, where legIndex is 0, 1 or 2. The three wallet headers are `x-wallet-public-key`, `x-wallet-challenge`, and base64 `x-wallet-signature`. GET is refused. Extra wallet, amount, claim-state and receipt fields cannot override signer identity, chain reads or accounting. This route accepts only reads. Claims use a separate challenge and transaction approval. Market approval is not required to inspect existing holdings or claim an already-resolved position.

## Chain truth and blocked states

`readSettlementMonitoringSnapshot` verifies actual devnet genesis, SDK program/collateral identity, account owners, three-leg membership, market authority/expiry/group linkage, derived YES/NO mints and six-decimal initialized SPL mint state. It reads group/leg state and all wallet token accounts at the same finalized context slot, retrying the complete batch up to three times. Mismatched slots, wrong owners/layouts, missing accounts and RPC outages produce unavailable data. The backend never substitutes an old cached snapshot.

Monitoring totals include positive non-associated holdings and frozen balances, with explicit `non_associated_holdings` / `frozen_outcome_account` blockers. The existing strict `readSettlementSnapshot` contract still rejects those cases. The claim path requires existing wallet ATAs for collateral, YES and NO. Frozen or positive non-associated outcome balances block preparation.

Normal group resolution, cancellation and per-leg finalization are distinct. Cancellation requires the actual resolved group sentinel and a consistent NO-resolved leg. Expiry alone never establishes a winner or cancellation. Pending resolution shows the on-chain resolver and expiry. Candidate payout estimates come from the verified winning-token balance, not a basket's assumed payout. Read estimates expire after 15 seconds; the browser suppresses expired candidates and allocation estimates until a fresh signed read. Wallet changes, reconnects, group/market/leg changes and aborted requests cannot reveal or reuse an old response.

A finalized recorded claim and subsequent zero balances show `already_claimed`. Zero balances alone show `no_winning_balance`. Unknown and mismatched attempts remain reserved and appear in the settlement read. The latest verified receipt shows allocated proceeds and cost where supported.

## Local claim transaction

`POST /wallet/claims/challenge` accepts `{ wallet, bodyHash }` and issues a one-use proof scoped to `/wallet/claims`. The claim proof binds the exact body and authenticates the wallet. Every claim transaction requires its own wallet signature.

- `prepare` takes `group`, `market` and `legIndex`. It verifies chain resolution and wallet balances and returns the exact unsigned transaction, both balances to burn, the collateral payout, network fee and preview expiry. Devnet simulation verifies zero remaining outcome balances and the expected collateral credit.
- `submit` takes `attemptId` and `signedTransaction`. It verifies the exact wallet signature and rechecks current claim terms. The journal reserves the wallet market before any broadcast. A repeated submission returns the recorded attempt.
- `reconcile` takes `attemptId`. It matches the finalized signature and serialized message and verifies both balance burns and the collateral credit from the receipt. Finalization, FIFO disposition, and the claim notification commit together. A lost RPC response requires reconciliation of the stored signature.
- `list` takes `market` and returns up to 25 wallet-specific attempts with a truncation flag.

The [typed wallet client](../../../frontend/src/wallet/settlement-claims.ts) prepares, separately authorizes, and recovers claims. The local proof runner can provision both fixture paths with `--new --claim-api-fixtures`, then `--run <plan> --execute --claim-api-fixtures`. Resume after the reported expiry to finalize both groups, leaving the trader balances for the app to claim.

## Hypothetical FIFO preview

The domain preview reuses exact full-market FIFO allocation with hypothetical winning-token proceeds. It consumes both YES and NO balances in the preview, including losing tokens with zero proceeds, and includes every known wallet lot across baskets. A receipt-bound basket ID is preserved; external holdings stay unattributed. Unknown cost produces unknown estimated collateral result. These values are estimates, not realized P&L, and no ledger, lot, basket, reservation or claim record is changed.

Preview requires fresh consistent resolution, compatible token accounts, no unresolved execution reservation and a receipt projection matching both wallet-wide balances at or before the observation slot. Missing/gapped history, unmatched balances or a snapshot older than an included receipt makes it unavailable. History is always labelled partial/provided-receipts-only, even when quantities match. Only 100 allocation rows are returned, with explicit truncation and full allocation count; the full estimated claim includes all rows. SOL network fees stay separate from mUSDC, and no claim fee is invented.

## Verification and remaining gates

Domain tests cover normal YES/NO outcomes, cancellation, losing-token allocation, shared baskets, unknown costs, non-mutating previews, stale/pending/inconsistent reads, missing history and balance mismatches. Protocol tests cover finalized same-slot reads, full non-associated/frozen monitoring, strict rejection, wrong ownership/mints/genesis, missing token accounts and complete-batch retries. Disposable Postgres tests verify trusted receipt provenance and no financial writes, reservation blocking, outages, purpose isolation, body/owner spoofing, nonce replay/concurrency, expiry and verifier reconstruction. Frontend tests cover local signatures, request cancellation, wallet/context isolation and expiration.

Official references checked on 2026-11-18: [PREDICT SDK reference](https://predict-pm-amm.dev/llms.txt), [Solana getMultipleAccounts](https://solana.com/docs/rpc/http/getmultipleaccounts), [Phantom message signing](https://docs.phantom.com/solana/signing-a-message). Installed `@pm-amm/sdk` 0.2.0 account types and PDA helpers determine actual decoding; web3.js remains 1.98.4. No instruction signature is inferred from documentation.

Browser wallet transaction signing and support for non-associated or frozen outcome accounts remain outside the verified local claim path. Public claim sending remains disabled.
