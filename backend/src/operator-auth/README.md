# Operator authorization

Catalog mutation and manual refresh require an Ed25519 signature by an allowlisted Solana operator. Challenges bind the operator, devnet, exact request path, method, SHA-256 of the exact body bytes, backend audience, expiration and a random nonce. Postgres atomically consumes a challenge before the action is attempted. If the request fails after consumption, request a new challenge and review the result before retrying.

Configure `CATALOG_STORE=postgres`, `DATABASE_URL`, `OPERATOR_PUBKEYS` (comma-separated public keys), `OPERATOR_AUTH_AUDIENCE` (the exact public HTTPS backend origin; HTTP is accepted only for loopback), `SOLANA_CLUSTER=devnet`, the configured PREDICT program, and devnet mUSDC. Apply migrations first. If required configuration or Postgres is unavailable, operator requests fail closed; public reads remain available where their own storage is healthy. Keep trusted TLS termination and the configured public origin aligned. Do not trust forwarded headers as identity. Restrict network access to the challenge endpoint and apply ingress rate limits: a public key is public and challenge requests can otherwise consume database resources. Periodically remove expired challenges using an operationally controlled retention job.

The local CLI reads an operator keypair on the operator's own machine, displays the backend, public key, action, full request body and body hash, then requires typing `AUTHORIZE`. The backend receives only the public key and signature, never the keypair. Example, after preparing `registration.json` with a group address and source:

```
pnpm operator --url http://localhost:4191 --keypair /secure/operator.json --path /catalog/register --body registration.json
```

For refresh, use `--path /catalog/refresh`; the default body is `{}`. For a decision, use `--path /catalog/<group-address>/decision` and a JSON body with `status`, `rulesNote`, and `riskNote`. Approvals require a rules note. The CLI rejects non-loopback HTTP and redirects. Use a distinct audience per deployment.

The authentication layer does not grant signing authority for trades or claims. It does not establish that a market is valid; catalog validation and manual review remain necessary. This operator workflow uses an explicit local keypair and does not implement Phantom message signing.
