# Basket tracking and execution provenance

Wallet-signed HTTP requests support basket tracking and an unsigned first-leg devnet simulation. The [local CLI](../../../scripts/manual-first-leg.ts) can execute the first leg. The full three-leg execution route is available for approved controlled demos in explicitly enabled loopback mode.

## Wallet-authorized tracking

`POST /wallet/baskets/challenge` accepts `{ wallet, bodyHash }`. The two-minute, single-use challenge uses a separate table and the message purpose `Manage basket tracking only; no transaction sending`, bound to devnet, the exact backend audience, `POST /wallet/baskets`, and the raw body hash. Portfolio-read and operator proofs cannot authorize tracking. `WALLET_AUTH_AUDIENCE` configures both wallet purposes; guest signing stays in the browser and Phantom uses its documented `signMessage` interface. Neither path transmits private keys.

`POST /wallet/baskets` requires the same three wallet headers as the portfolio endpoint, with a basket-purpose signature. The verified signer determines ownership; any wallet supplied in the body is ignored. GET is refused, responses are no-store, and wallet endpoints share the existing bounded request/concurrency limits. TLS, ingress rate limits and expiry pruning for both challenge tables remain deployment requirements.

Supported signed bodies:

- `{ action: "list" }`: latest 25 plans for the signer, with an explicit truncation flag.
- `{ action: "create", requestId, groupAddress, budgetMicro, acknowledgeManualRisk: true }`: immutable tracking plan. The group must have fresh valid chain structure, reviewed resolution/cancellation evidence and a matching approval fingerprint. Budget is an integer string of mUSDC micro-units, capped at 100 mUSDC. The server derives the three NO mints. Creating a plan authorizes no transaction and is not a quote or execution-risk approval.
- `{ action: "preview_first_leg", id, version }` reads live devnet state and simulates the first protected leg of an unchanged, owned basket. A reviewed approval, explicit manual-risk acknowledgement, and no conflicting reservation are required.
- `{ action: "inspect", id }`: durable attempt states plus receipt-backed basket holdings. Current wallet-wide balances must reconcile at a common slot; missing/mixed-slot data returns unavailable amounts.
- `{ action: "reconcile", id }`: reads one pending recorded signature from devnet; never accepts a client receipt, amount, transition or replacement signature.
- `{ action: "stop", id, version }`: versioned stop; retains every pending signature and reservation. Does not cancel an already signed transaction or unwind holdings.

Stable `(wallet, requestId)` identity makes duplicate create requests and lost responses idempotent. Reusing a request ID for different plan parameters is rejected. Ownership also scopes inspect, stop and reconciliation. No browser API exposes internal state-machine events. Public `prepare`, `submit`, and `record_attempt` actions return 409 regardless of wallet identity.

No real external group currently has the required published rules review, so live tracking-plan creation is correctly blocked. Synthetic reviewed groups are used only in the isolated test database and never inserted into the live catalog.

## First-leg preview

The preview takes the budget and leg identities from the stored plan. It checks actual devnet genesis, program, collateral, live market identities and cutoff, then quotes all three legs with the accrued SDK helper. A positive protected surplus and sufficient mUSDC for the proposed basket are required. The server simulates one unsigned legacy NO purchase using the quoted minimum output. For a fresh wallet it includes idempotent creation of the two outcome token accounts when missing.

The response reports the basket estimates, selected leg quote and simulated mUSDC and NO deltas, observed quote gap, first-leg SOL fee and rent, and account creations. It also reports the quote and simulation slots. An advancing RPC slot requires an independent read at the simulation slot with unchanged quoted accounts and a valid chain clock. Approval, plan version, reservations and quote expiry are rechecked before returning the result. The route returns neither signable bytes nor an attempt ID. Successful previews set `simulationOnly: true` and `executionEnabled: false`; the quote acceptance threshold is unset.

The local CLI can simulate a later leg after verifying the prior receipt. The local HTTP sender can include canonical idempotent creation of missing YES and NO associated token accounts. Generated simulation records remain local under the ignored `evidence/` directory.

## Local manual execution

Set `LOCAL_MANUAL_MAX_QUOTE_GAP_PPB` to enable the loopback-only sender with a local Postgres database and devnet RPC. The configured value is a local proof bound. Default backend startup leaves the sender disabled. Use and verify a reviewed controlled market.

- `prepare_devnet_leg` accepts the owned basket ID, its version and the leg index. Each preceding leg must be finalized and reconciled. The returned attempt ID holds the exact simulated unsigned message only until the freshness deadline.
- `submit_devnet_leg` accepts that attempt ID and the wallet-signed transaction. It matches the exact prepared message, checks devnet and freshness, verifies the signature, and commits the attempt and reservation before broadcast. It returns the signature and either `submitted` or `reconcile_required`.
- `reconcile` looks up the recorded signature. A lost response or unknown outcome never triggers an automatic resend. A confirmed failure retains its reservation. A later leg requires another prepare and approval.

The [typed wallet client](../../../frontend/src/wallet/manual-trade.ts) separates preparation and wallet authorization. It discards work when the session changes or the quote expires. Generated manual API proof records remain local under ignored `evidence/`.

## Private attempt journal

`recordSignedAttempt` is an internal boundary. The local CLI validates fresh quotes, simulation, wallet balances and cutoff before recording the signed message commitment and sending. Only the opt-in loopback submit action accepts a signed transaction for a matching preparation. A tracking message signature does not grant transaction-signing authority. Each transaction still needs separate wallet approval.

Sequential commitment verification supports one legacy, single-signer, fee-payer-owned YES or NO purchase. The separate atomic verifier supports one legacy transaction with exactly three reviewed-market purchases on the selected side. Both permit only compute-budget instructions and canonical wallet outcome-account creation; other instructions and transaction formats are refused. The hosted Devnet profile offers sequential and atomic trades through both Guest and Phantom. Verifiers check the wallet's Ed25519 transaction signature and exact instruction identity/amounts, and persist hashes and economic limits rather than keys or signed transaction bytes. Committed maximum inputs must fit the immutable basket budget.

Attempt IDs, signatures and basket/leg identities are globally unique in the journal. Exact retries return the existing attempt; modified retries are rejected. The reservation and initial chain state persist atomically before broadcast. Atomic preparation reserves all three wallet markets and stores one transaction attempt with three effects. Its final policy check locks the reviewed catalog row against suspension or re-review before the `broadcasting` transition. A failed final check records a non-broadcast outcome and releases only its own reservations. Unknown or absent RPC results retain the signature and reservations until reconciliation. Confirmed failures release reservations only after finalized no-token-change evidence. Do not infer expiry or permission to retry from a timeout.

Reconciliation checks the finalized transaction's exact serialized message hash and signature, then uses the protocol receipt reader to verify network, market/mint identity, finalized order, wallet balance changes and supported swap economics. An atomic receipt reader splits one transaction into three market-local effects, allocates its shared collateral debit in instruction order, and records the SOL fee once. Successful attribution requires each expected outcome mint, acquired quantity at least its committed minimum, and collateral spend equal to each committed input. Receipt ingestion, all three attempt rows, the basket state, effect hashes and reservation release share one Postgres transaction. Finalized failures retain a fee-only receipt and stop the plan. Conflicting evidence or stale versions roll back the whole operation.

## Portfolio attribution

Immutable receipt payloads stay unchanged. Only a reconciled journal entry with the exact receipt checksum supplies a purchase lot's basket ID. Arbitrary historical wallet receipts remain unattributed. FIFO sales/transfers preserve basket IDs across shared mints; realized collateral allocations in Activity show their source basket where known. Basket holdings sum only that basket's surviving lots after reconciliation of the entire wallet mint. Normal-resolution scenarios remain conditional, use partial provided history and are never labelled protected surplus. Missing history, unmatched balances, mixed slots, unknown cost, executable liquidation quotes and cancellation estimates remain explicit/unavailable. SOL fees remain separate.

## Verification and handoff

Use a dedicated disposable database via `PARITY_TEST_DATABASE_URL`; apply all migrations first. Tests cover concurrent plan creation, request-ID collisions, ownership isolation, cross-purpose and single-use proofs, reserved markets, exact signed messages, restart recovery, unresolved/mismatched receipts, concurrent reconciliation, failed attempts, evidence-conflict rollback, FIFO sales across shared baskets, browser cancellation and stale wallet sessions. Fixtures are synthetic and sign no broadcast transactions.

Official references checked on 2026-11-18: [Solana transactions](https://solana.com/docs/core/transactions), [Phantom message signing](https://docs.phantom.com/solana/signing-a-message). Installed `@pm-amm/sdk` 0.2.0 coder types determine swap decoding; web3.js is pinned to 1.98.4. Neither these references nor the fixtures replace real funded execution evidence.

## Conditional basket exposure display

The basket inspection response includes proportional outcome bars derived from the exact normal-resolution payouts for the reconciled basket-attributed FIFO lots. Bars are available only when every outcome is known; unknown holdings are never represented as zero. Payout amounts and remaining basis are kept in exact micro-units, and SOL fees remain separate. The display is conditional on the supplied partial receipt history and is not protected surplus, realized P&L, an executable liquidation value, or a cancellation estimate.

The UI expires observations after 15 seconds and keeps unresolved-attempt and incomplete-acquisition warnings visible even after the snapshot expires. The inspector rejects a snapshot if the basket version changes while balances and ledger are being read; wallet-wide balances must still reconcile at a common slot. Synthetic isolated fixtures verify these cases. A real approved basket and browser/Phantom journey remain necessary to validate the live display.

Completed baskets can request a read-only combined exit estimate. The estimate uses the basket's FIFO holdings, quotes all three sales from one account snapshot, and simulates the exact transaction. Hosted confirmation uses the same market and wallet checks for both wallet types. Successful reconciliation requires each leg's finalized token debit and collateral transfer, and the sum of the leg proceeds must match the wallet's collateral increase.

Atomic approval lasts up to 30 seconds, bounded by the market cutoff and the original blockhash. The quote still expires after five seconds. If the wallet returns the signed message after quote expiry, the backend checks the exact approved quantities and minimum outputs against fresh accounts and simulates that same signed transaction. Increased fees, increased rent, policy changes, or stale dispatch checks require a new preparation.
