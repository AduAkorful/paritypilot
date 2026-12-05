# ParityPilot

**Trade a whole multi-outcome market as one basket, and know your worst case before you sign.**

ParityPilot keeps three-outcome prediction markets on [PREDICT's pm-AMM](https://predict-pm-amm.dev) adding up to 100%, and pays the people who close the gap. Pick a market and a budget. ParityPilot buys the same side on all three outcomes, shows the lowest payout the basket can return before anything is approved, and tracks the position through resolution and claims.

> Live app: _add the deployed URL here_ · Demo video: _add link here_ · Network: Solana Devnet with test USDC

## The problem

On PREDICT, each outcome of an event (say "Atlas", "Beacon" or "Comet wins") is its own binary YES/NO market with its own pm-AMM curve. Nothing ties the three prices together, so their YES prices can add up to more or less than 100%.

That gap is either an opportunity or a trap, and the displayed prices can't tell you which:

- Displayed prices aren't fills. Fees, price impact and slippage decide what three buys actually cost.
- Buying three legs one at a time can leave you holding one or two legs of a bet you meant to hedge.
- After resolution you still have to claim each leg and work out what the basket really returned.

## What ParityPilot does

| | |
|---|---|
| **Baskets, not single bets** | A **NO basket** holds NO on every outcome. In a normal resolution exactly one outcome wins, so two NO legs pay out. A **YES basket** holds YES on every outcome, and exactly one leg pays. |
| **Protected surplus** | Every basket is priced from the pm-AMM's own quote, with protocol fees and a 1% slippage floor. *Protected surplus* is the guaranteed minimum payout minus the exact spend. Markets are ranked by it. The optimistic figure is shown beside it but is never used for ranking. |
| **Best size, not biggest size** | Price impact means profit rises and then falls with size. ParityPilot searches the budget for the size with the highest guaranteed result. |
| **Guided execution** | Each leg gets a fresh quote and a simulation against the exact transaction bytes. The guest wallet buys all three with one approval; a connected wallet approves each buy. If a later leg can't be bought profitably, you can finish at a clearly shown small loss that beats the worst case of stopping, or sell what you hold. |
| **Positions to claims** | Fills are reconciled from finalized receipts. Claims settle each leg's full balance. Proceeds are allocated first-in, first-out across baskets that share a market, so realized results stay exact. |
| **Parity monitor** | A public page shows how far each listed market's YES prices sit from 100%, now and over the last 24 hours and 7 days, and how often a protected basket was profitable. Where prices were recorded on both sides, it also shows the gap just before the first buy made through the app and just after the latest. |
| **Verified activity** | Baskets completed, test USDC traded and claims settled, counted only from finalized receipts that match the execution journal. Wallets the operator declares as their own tests are left out. |
| **Alerts** | Save a rule, such as "tell me when a NO basket guarantees at least 0.25 test USDC on a 25 test USDC budget", and get an in-app or browser push notice. |

## Why it needs pm-AMM

pm-AMM is built for outcome tokens. Its liquidity is shaped for prices that converge to 0 or 1, and it changes as expiry approaches. That makes each binary market good to trade on its own. But each outcome is priced on a separate curve, so a multi-outcome event is really three markets that can drift apart. An order book or LMSR over all outcomes would keep them in sync by construction. On pm-AMM, keeping them in sync needs a layer above the markets. ParityPilot is that layer: it reads every leg's curve state, quotes the exact basket, and trades it as one position. Every completed basket also pulls the legs back toward parity.

## Why Solana

- A basket is three swaps and three claims. At Solana fees that costs a fraction of a cent: the recorded run below paid 0.000030 SOL in network fees for all six transactions.
- Quotes are only worth something while they're fresh. ParityPilot rejects quotes older than five seconds and simulates against the same slot it quoted.
- A basket does not fit in one transaction: one swap uses about 650,000 to 690,000 compute units, so three exceed the 1,400,000 limit (measured on Devnet with `pnpm measure:basket`). Instead, the guest wallet buys all three with one approval: three transactions sent one after another, each with a fresh price and its own minimum. If one does not go through, the run stops and the holder decides what happens next.

## Verified devnet activity

One complete basket on market group `56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF`:

| Step | Signature |
|---|---|
| Buy leg 1 | [`5ksBiGx…S91rXt`](https://explorer.solana.com/tx/5ksBiGxEvNNB6dCiPmX9pxM4wdTipkeVPRaenahCWBLo5pGkXgQvDk8gSh2eDgdiVA6ZnvYAQux6BjmvDhS91rXt?cluster=devnet) |
| Buy leg 2 | [`5p8yzqx…j5zF3w`](https://explorer.solana.com/tx/5p8yzqxWAzVQMS9L8zGwhz6L5vQfWwmo9BZ6EmH5Yy7QyuVzSAvCz48DxcTMBjisFZQGHGM99tFv4Ehc1Dj5zF3w?cluster=devnet) |
| Buy leg 3 | [`4A7TjBW…YjoLFczdf`](https://explorer.solana.com/tx/4A7TjBWsZZQYyxw21CunhiZpB9LsMsTgCNPsqvQFNYHosKontkiTNngJuvUNYDbNBz32f2S1xxfpcB4YjoLFczdf?cluster=devnet) |
| Claim 1 | [`Ee1cg58…SBA9VkF`](https://explorer.solana.com/tx/Ee1cg58vTGBtFSVH2P2bfYmG3pxSjmDKH5CcXjcscUpayfZ2CJgF5JJ7CKAnUpJHD15cydUYoKcdoxqbSBA9VkF?cluster=devnet) |
| Claim 2 | [`47eH4Kb…hg9q4Jif`](https://explorer.solana.com/tx/47eH4KbdTSv24DMwCU6UpkFiDUim8ETv7ykHbwjaNzoYgkawvSV9c8cMG5SxbKdBs9o1KRjx1b5SQAo3hg9q4Jif?cluster=devnet) |
| Claim 3 | [`2j7gcfk…S1QnVGZWWk`](https://explorer.solana.com/tx/2j7gcfkLFGoREqAdNzFhNw3a8zbP9PwWZENTdCBsQxca3fn5k3vzeRkT1nM9urXyKCHBgsawoX1NCbS1QnVGZWWk?cluster=devnet) |

At a 10 test USDC budget, the scanner showed a protected surplus of 0.544176. The three buys cost 10.000000. The claims returned 10.644497 to the basket, a realized result of +0.644497.

## Safety model

- **Devnet only, enforced on every send.** A transaction is built only when the cluster, the genesis hash, the PREDICT program id and the devnet test-USDC mint all match. Mainnet USDC is rejected.
- **What you sign is what you saw.** The browser decodes each swap and checks the direction, amount and minimum output against the terms on screen before asking your wallet.
- **Durable sends.** An attempt is written as `broadcasting` before it reaches the RPC, so a crash, a lost response or a second tab can't double-send. Reconciliation uses finalized receipts only.
- **Listed markets only.** A market is listed either after an operator review of its outcome definitions, resolver, expiry and cancellation rules, signed with an allowlisted key, or (with `CATALOG_AUTO_APPROVE=1`) after automatic onchain checks. Automatically listed markets are labelled as not reviewed by a person, take smaller baskets, and are not listed when their creator has overdue results. A suspension stops new buys. Holders can still sell until trading closes.
- **No server-held user keys.** External wallets sign in the browser. The optional Guest wallet lives only in the browser and is for test funds.

## Architecture

```
frontend/          Next.js app: markets, sizing, review, execution, positions, alerts
backend/           Node HTTP API, Prisma/Postgres, market collector, execution journal, settlement
packages/domain/   Money math and shared types (bigint micro-units, sizing, FIFO, exposure)
packages/protocol/ Devnet guard, pm-AMM quote helpers, chain reads, transaction building and verification
scripts/           Devnet proof runner and operator CLI
```

The collector re-prices reviewed markets every five seconds and runs full program discovery every five minutes (configurable). Websocket account notifications trigger immediate refreshes, and polling remains the fallback. RPC traffic fails over to backup providers that have proven they serve devnet.

## Run locally

Requirements: Node 20.9+, pnpm 10, PostgreSQL 16+.

```bash
pnpm install
cp .env.example .env.local   # fill in DATABASE_URL, SOLANA_RPC_URL and origins
pnpm --filter @paritypilot/backend exec prisma migrate deploy
pnpm --filter @paritypilot/backend start
NEXT_PUBLIC_BACKEND_URL=http://localhost:4000 pnpm --filter frontend dev
```

Key settings (see [.env.example](.env.example)):

| Variable | Purpose |
|---|---|
| `SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URLS` | Primary devnet RPC and a comma-separated list of backups |
| `SOLANA_WS_URL` | Optional websocket endpoint for live invalidation |
| `CATALOG_DISCOVERY_SECONDS` | How often to scan the whole program for new market groups (default 300) |
| `CATALOG_AUTO_APPROVE` | `1` lists third-party three-outcome markets that pass every onchain check, labelled as not reviewed by a person (default off) |
| `HOSTED_DEVNET_EXECUTION` | Enable browser trading on every listed market. Automatically listed markets take up to $25 a basket and $50 per wallet; operator-reviewed markets up to $100 a basket |
| `HOSTED_DEVNET_GROUP` | Optional. Limits new baskets to one market address |
| `HOSTED_ATOMIC_WALLETS` | Wallet kinds whose one-transaction basket passed measurement; empty keeps it off |

Deployment, operator review and rollback are covered in [backend/RELEASE.md](backend/RELEASE.md).

## Tests

```bash
pnpm typecheck
pnpm test                    # set PARITY_TEST_DATABASE_URL to a disposable database for the Postgres suites
pnpm test:browser
```

The suites cover sizing against an exhaustive oracle and price-impact curves, FIFO conservation, the devnet guard, transaction verification, durable broadcast and reconciliation, and hosted market policy.

## Status

ParityPilot runs on Solana Devnet with test USDC. It does not predict outcomes, trade automatically, or guarantee profit. Protected surplus is a guarantee about the basket's payout under normal resolution at the quoted prices, not a promise about future quotes.
