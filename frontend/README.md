# ParityPilot web app

Next.js App Router frontend for ParityPilot. It covers market discovery, basket sizing, trade review, per-leg wallet signing, execution progress and recovery, positions, claims and alerts.

```bash
NEXT_PUBLIC_BACKEND_URL=http://localhost:4000 pnpm --filter frontend dev
```

- Market data, quotes, holdings and transaction results come from the backend API and the chain. The runtime UI contains no mock market data. Synthetic fixtures live only in tests.
- `src/wallet` holds wallet connection (Wallet Standard wallets such as Phantom and Solflare, plus an optional browser-only Guest wallet), read sessions, transaction verification and signing.
- Devnet, program and collateral configuration come from `NEXT_PUBLIC_` variables and are checked by `packages/protocol`.

See the [root README](../README.md) for the product overview and setup.
