# Frontend integration shell

The temporary ParityPilot presentation has been removed pending the UI prototype. The Next.js App Router shell intentionally renders no product screens.

Wallet connection, message-authentication, transaction-signing, and funding integration modules remain under `src/wallet`; they contain no market fixtures and do not enable application trading. Protocol and devnet configuration remain owned by `packages/protocol`.

Diagnostic quote scripts require explicit `PARITY_QUOTE_WALLET` and `PARITY_QUOTE_MARKET` inputs. Test-only synthetic fixtures stay within test files and protocol fixture data.
