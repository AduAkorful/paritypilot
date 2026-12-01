# Partner API foundation (local preview)

The v1 preview is read-only, devnet-only and unauthenticated, and accepts direct loopback connections only (`127.0.0.1`, `::1`, or IPv4-mapped loopback). It is not a deployed partner service. A reverse proxy listening externally could forward traffic from loopback; do not expose this preview through one. No API keys, identities, partner quotas, billing, or revocation are implemented. A real partner release requires an authenticated and rate-limited ingress, explicit partner policy and operational review.

- `GET /api/v1/markets?limit=20&cursor=<group-address>` lists currently reviewed approved or suspended groups in canonical address order. Limit is 1–50 (default 20). `nextCursor` is the last returned group address when more are available; omit it for the first page. It is not an immutable snapshot: review/catalog changes between pages can change results. Candidates or groups without matching structured review evidence are excluded.
- `GET /api/v1/markets/<group-address>/history?window=24h&points=100` returns the existing reviewed-only historical quality analysis. Window is `24h`, `7d`, or `30d`; points is 2–100. It includes collection-only coverage, truncation/sampling flags, times and summary. It does not infer missing observations. History for an unreviewed candidate returns 404.

Every successful response includes `apiVersion`, `cluster`, `asOfUnix` and `executionEnabled: false`. Market records include their observation time, slot marker, `snapshotFresh`, review and current integrity reasons. A quote includes its own timestamp and `fresh` flag; protected and optimistic values are mUSDC micro-unit decimal strings, not floating-point money. Quotes and quality observations are not simulated or executable and do not include measured SOL fees. List order is address order for pagination, not an opportunity ranking. The source slot is an observation marker, not proof of a common-bank quote. History retains the existing 5,000 loaded-observation limit, latest-window truncation and chart sampling disclosures.

Unknown or duplicate query parameters, invalid addresses and out-of-range counts return 400; non-GET methods return 405. The preview has per-process limits of 60 requests per source IP per minute and four concurrent reads; excess returns 429 or 503. These in-memory bounds reset on restart and do not replace authentication, shared quotas or ingress protection. Catalog listing still traverses the existing catalog and review audits before slicing the response, so response paging is bounded but database work is not yet scalable cursor pagination.

Example from the local machine:

```sh
curl 'http://127.0.0.1:4191/api/v1/markets?limit=20'
curl 'http://127.0.0.1:4191/api/v1/markets/<reviewed-group-address>/history?window=24h&points=100'
```

No live approved group exists in the local catalog at the time of verification; positive reviewed-group pagination and history are exercised with isolated in-memory fixtures. API tests cover review privacy, request bounds, loopback checks, read-only methods, rate limits and concurrent read limits.
