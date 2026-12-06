# ParityPilot

**The parity layer for PREDICT's multi-outcome markets. Know the least you can get back before you buy.**

On [PREDICT's pm-AMM](https://predict-pm-amm.dev) every outcome of an event trades in its own pool, and nothing ties the pools together. ParityPilot is the layer that does. It prices every way into a market of two to eight outcomes after fees and price impact: one outcome by the cheaper of two ways, or every outcome as a basket. It shows what you pay and the lowest payout before anything is approved, and follows the position through an early sale or resolution and claims.

> Live app: [paritypilot.vercel.app](https://paritypilot.vercel.app) · Network: Solana Devnet with test USDC

## Try it

1. Open [paritypilot.vercel.app](https://paritypilot.vercel.app). Markets, Monitor and every market page can be read without a wallet.
2. Choose **Connect wallet**, then create a Guest wallet. Its key is made and kept in your browser; you can export it, or import one you exported before.
3. Press **Get test funds** for Devnet SOL and test USDC. If SOL runs short, the dialog links to the Solana Devnet faucet.
4. Open the market at the top of Markets and buy a $10 basket, or choose **Back this outcome** on one outcome.

Everything runs on Solana Devnet with test USDC: test funds, not real money.

## The problem

On PREDICT, each outcome of an event (say "Atlas", "Beacon" or "Comet wins") is its own binary YES/NO market with its own pm-AMM curve. Nothing ties the prices together, so their YES prices can add up to more or less than 100%. Venues that keep a multi-outcome event in one book let a trader turn a position against one outcome into a position on all the others in one step. PREDICT has no such step, so the work falls to the trader:

- Backing an outcome has two prices. Buying NO on every other outcome backs it just as buying YES on it does, and the pools price the two separately.
- Displayed prices aren't fills. Fees, price impact and slippage decide what the buys actually cost; in a small pool the real price can be several times the displayed one.
- Buying several legs one at a time can leave you holding part of a bet you meant to hedge.
- After resolution you still have to claim each leg and work out what the position really returned.

## What ParityPilot does

| | |
|---|---|
| **Cheapest way to back one outcome** | Buying YES on an outcome and buying NO on every other are priced for the same amount at risk, and the cheaper one is chosen. The Markets board lists the price per $1.00 of payout for every outcome, so a market is useful whether or not its prices have drifted. |
| **Limit orders** | From an outcome's ticket, place an order to back it once each $1.00 of payout costs no more than your limit. While the app is open it checks open orders every few seconds and fills one by the cheaper way through the same one-approval run. An order can be set to wait for a creator who has named a result before. Orders are kept in the browser and listed on the Auto-pilot page. |
| **Baskets** | A **NO basket** holds NO on every outcome. In a normal resolution exactly one outcome wins, so every other NO leg pays out. A **YES basket** holds YES on every outcome, and exactly one leg pays. When the prices drift far enough from 100%, a basket has a minimum profit whichever outcome wins. |
| **Protected surplus** | Every basket is priced from the pm-AMM's own quote, with protocol fees and a 1% slippage floor. *Protected surplus* is the guaranteed minimum payout minus the exact spend. Markets are ranked by it. The optimistic figure is shown beside it but is never used for ranking. |
| **Best size, not biggest size** | Price impact means profit rises and then falls with size. ParityPilot searches the budget for the size with the highest guaranteed result. The ticket also shows profit per day until trading closes, and the Markets board can be sorted by it. |
| **Guided execution** | Each leg gets a fresh quote and a simulation against the exact transaction bytes. The Guest wallet buys every leg with one approval. If a later leg can't be bought profitably, you can finish at a clearly shown small loss that beats the worst case of stopping, or sell what you hold. |
| **Auto-pilot** | Set a budget per basket, a budget for one market, a total budget, a minimum profit and a side. While the tab is open, the Guest wallet buys qualifying baskets as they appear and logs every decision with its reason. A market it cannot buy, such as one at its limit per wallet, is skipped for five minutes while it moves to the next. It stops at the total budget or after three baskets in a row do not complete, and it never finishes a part-bought basket at a loss. It runs in the browser because the Guest key never leaves it: closing or reloading the tab turns it off. |
| **Exit before settlement** | A position's page shows what selling now returns against holding to the result, with a minimum for the sale. |
| **Leaving without the sale fee** | PREDICT charges 2% when tokens are sold for USDC. Its program also swaps YES for NO at no fee, and redeems one YES plus one NO for 1 USDC at any time. When you sell back the legs of an unfinished basket, ParityPilot swaps part of the holding to the other side and redeems the pairs in one transaction, which returns about 2% more than the sale. It uses only the program's public instructions, the panel shows both figures, and the sale is still used whenever the redemption can't be built. A few thousandths of the amount can stay in the wallet as tokens of the other side. |
| **Who decides the result** | One account, the market's creator, names the winner. Each market shows how many results that creator has named, cancelled or left waiting, and how long they took. |
| **Positions to claims** | Fills are reconciled from finalized receipts. Claims settle each leg's full balance. Proceeds are allocated first-in, first-out across baskets that share a market, so realized results stay exact. |
| **Parity monitor** | A public page shows how far each listed market's YES prices sit from 100%, now and over the last 24 hours and 7 days, and how often a protected basket was profitable. Each market page also charts its recorded prices, with unrecorded time cut out of the axis. Where prices were recorded on both sides, it also shows the gap just before the first buy made through the app and just after the latest. |
| **Verified activity** | Baskets completed, test USDC traded and claims settled, counted only from finalized receipts that match the execution journal. Wallets the operator declares as their own tests are left out. |
| **Alerts** | Save a rule, such as "tell me when a NO basket guarantees at least 0.25 test USDC on a 25 test USDC budget", and get an in-app or browser push notice. |

## Why it needs pm-AMM

pm-AMM is built for outcome tokens. Its liquidity is shaped for prices that converge to 0 or 1, and it changes as expiry approaches. That makes each binary market good to trade on its own. But each outcome is priced on a separate curve, so a multi-outcome event is really several markets that can drift apart. An order book or LMSR over all outcomes would keep them in sync by construction. On pm-AMM, keeping them in sync needs a layer above the markets. ParityPilot is that layer: it reads every leg's curve state, quotes the exact basket, and trades it as one position. Every completed basket also pulls the legs back toward parity.

## Why Solana

- A three-outcome basket is three swaps and three claims. At Solana fees that costs a fraction of a cent: the recorded run below paid 0.000030 SOL in network fees for all six transactions.
- Quotes are only worth something while they're fresh. ParityPilot rejects quotes older than five seconds and simulates against the same slot it quoted.
- A basket does not fit in one transaction: one swap uses about 640,000 to 825,000 compute units depending on the market, so at most two fit under the 1,400,000 limit and three never do (measured on Devnet with `pnpm measure:basket`). Instead, the Guest wallet buys every leg with one approval: one transaction per outcome, sent one after another, each with a fresh price and its own minimum. If one does not go through, the run stops and the holder decides what happens next.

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
- **No server-held user keys.** The Guest wallet is created and kept in the browser, signs there, and is for test funds. Browser-extension wallets are switched off for now.

## Architecture

```
frontend/          Next.js app: markets, sizing, review, execution, positions, alerts
backend/           Node HTTP API, Prisma on SQLite (Turso), market collector, execution journal, settlement
packages/domain/   Money math and shared types (bigint micro-units, sizing, FIFO, exposure)
packages/protocol/ Devnet guard, pm-AMM quote helpers, chain reads, transaction building and verification
scripts/           Devnet proof runner and operator CLI
```

The collector re-prices reviewed markets every five seconds and runs full program discovery every five minutes (configurable). Websocket account notifications trigger immediate refreshes, and polling remains the fallback. RPC traffic fails over to backup providers that have proven they serve devnet.

The live deployment runs the frontend on Vercel, the API on Render and the database on Turso.

## Run locally

Requirements: Node 20.9+ and pnpm 10. The database is SQLite: a local file for development, Turso when hosted.

```bash
pnpm install
cp .env.example .env.local   # fill in DATABASE_URL (e.g. file:/absolute/path/paritypilot.db), SOLANA_RPC_URL and origins
pnpm --filter @paritypilot/backend build
pnpm --filter @paritypilot/backend migrate
pnpm --filter @paritypilot/backend start
NEXT_PUBLIC_BACKEND_URL=http://localhost:4000 pnpm --filter frontend dev
```

Key settings (see [.env.example](.env.example)):

| Variable | Purpose |
|---|---|
| `SOLANA_RPC_URL`, `SOLANA_RPC_FALLBACK_URLS` | Primary devnet RPC and a comma-separated list of backups |
| `SOLANA_WS_URL` | Optional websocket endpoint for live invalidation |
| `CATALOG_DISCOVERY_SECONDS` | How often to scan the whole program for new market groups (default 300) |
| `CATALOG_AUTO_APPROVE` | `1` lists third-party markets of two to eight outcomes that pass every onchain check, labelled as not reviewed by a person (default off) |
| `HOSTED_DEVNET_EXECUTION` | Enable browser trading on every listed market. Automatically listed markets take up to $25 a basket and $50 per wallet; operator-reviewed markets up to $100 a basket |
| `HOSTED_DEVNET_GROUP` | Optional. Limits new baskets to one market address |
| `HOSTED_ATOMIC_WALLETS` | Wallet kinds whose one-transaction basket passed measurement; empty keeps it off |

Deployment, operator review and rollback are covered in [backend/RELEASE.md](backend/RELEASE.md).

## Tests

```bash
pnpm typecheck
pnpm test                    # set PARITY_TEST_DATABASE_URL to a migrated throwaway file: database for the database suites
pnpm test:browser
```

The suites cover sizing against an exhaustive oracle and price-impact curves, FIFO conservation, the devnet guard, transaction verification, durable broadcast and reconciliation, and hosted market policy.

## Status

ParityPilot runs on Solana Devnet with test USDC. It does not predict outcomes or guarantee profit, and it trades automatically only when you turn auto-pilot on, within the limits you set. Protected surplus is a guarantee about the basket's payout under normal resolution at the quoted prices, not a promise about future quotes.
