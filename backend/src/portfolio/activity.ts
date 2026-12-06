import { OPEN_ATTEMPT_STATES } from "../execution/send-state.js";
import type { PrismaClient } from "@prisma/client";
import { projectWalletLedger, type WalletActivity, type WalletActivityEntry, type WalletReceipt } from "@paritypilot/domain";
import { CatalogRequestError } from "../catalog/service.js";
import { decodeStoredReceipt } from "./service.js";

const PAGE_SIZE = 25;
type TransactionKey = { signature: string; slot: string; transactionIndex: number };
type Cursor = TransactionKey & { wallet: string };

function readCursor(encoded: string | undefined, wallet: string): Cursor | null {
  if (encoded === undefined) return null;
  try {
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(encoded)) throw new Error();
    const bytes = Buffer.from(encoded, "base64url");
    const cursor = JSON.parse(bytes.toString("utf8")) as Cursor;
    if (bytes.toString("base64url") !== encoded || cursor.wallet !== wallet ||
        !/^(0|[1-9][0-9]{0,17})$/.test(cursor.slot) || !Number.isInteger(cursor.transactionIndex) ||
        cursor.transactionIndex < 0 || cursor.transactionIndex > 2_147_483_647 ||
        !/^[1-9A-HJ-NP-Za-km-z]{43,88}$/.test(cursor.signature)) throw new Error();
    return cursor;
  } catch { throw new CatalogRequestError("Invalid activity cursor.", 400); }
}

/** Market-level views of one transaction share its network fee and chain order. */
function collapse(key: TransactionKey, receipts: WalletReceipt[]): WalletActivityEntry {
  const first = receipts[0]!;
  const inconsistent = receipts.some(row => row.slot !== key.slot || row.transactionIndex !== key.transactionIndex ||
    row.walletFeeLamports !== first.walletFeeLamports || row.outcome !== first.outcome);
  const economics = new Map<string, Pick<WalletActivityEntry, "trade" | "claim">>();
  for (const row of receipts) {
    if (!row.trade && !row.claim) continue;
    const value = { trade: row.trade, claim: row.claim ?? null };
    economics.set(JSON.stringify(value), value);
  }
  const recognized = !inconsistent && economics.size === 1 ? [...economics.values()][0]! : { trade: null, claim: null };
  return {
    ...key, explorerUrl: `https://explorer.solana.com/tx/${encodeURIComponent(key.signature)}?cluster=devnet`,
    markets: receipts.map(row => row.market).sort(),
    outcome: inconsistent ? "unavailable" : first.outcome,
    walletFeeLamports: inconsistent ? null : first.walletFeeLamports,
    ...recognized, evidence: inconsistent || economics.size > 1 ? "ambiguous" : "verified",
  };
}

export async function readWalletActivity(db: PrismaClient, collateralMint: string, wallet: string, encoded?: string, browserScope?: string): Promise<WalletActivity> {
  const cursor = readCursor(encoded, wallet);
  return db.$transaction(async tx => {
    const keys = await tx.$queryRaw<TransactionKey[]>`
      SELECT signature, CAST(slot AS TEXT) AS slot, "transactionIndex" FROM (
        SELECT signature, MIN(CAST(slot AS INTEGER)) AS slot, MIN("transactionIndex") AS "transactionIndex"
        FROM "WalletReceipt" WHERE wallet = ${wallet} GROUP BY signature
      ) receipts
      WHERE ${cursor === null} OR (receipts.slot, "transactionIndex", signature) <
        (CAST(${cursor?.slot ?? "0"} AS INTEGER), CAST(${cursor?.transactionIndex ?? 0} AS INTEGER), ${cursor?.signature ?? ""})
      ORDER BY receipts.slot DESC, "transactionIndex" DESC, signature DESC LIMIT ${PAGE_SIZE + 1}`;
    const page = keys.slice(0, PAGE_SIZE).map(key => ({ ...key, transactionIndex: Number(key.transactionIndex) }));
    const stored = await tx.walletReceipt.findMany({ where: { wallet, signature: { in: page.map(key => key.signature) } } });
    const grouped = new Map<string, WalletReceipt[]>();
    for (const row of stored) {
      const receipt = decodeStoredReceipt(row, collateralMint);
      projectWalletLedger([receipt], wallet, collateralMint);
      const group = grouped.get(receipt.signature) ?? [];
      group.push(receipt);
      grouped.set(receipt.signature, group);
    }
    const [trades, claims] = await Promise.all([
      tx.trackedExecutionAttempt.findMany({ where: { wallet, ...(browserScope ? { plan: { browserScope } } : {}), state: { in: OPEN_ATTEMPT_STATES } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE + 1 }),
      tx.trackedClaimAttempt.findMany({ where: { wallet, browserScope, state: { in: OPEN_ATTEMPT_STATES } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE + 1 }),
    ]);
    return {
      wallet, entries: page.map(key => collapse(key, grouped.get(key.signature)!)),
      nextCursor: keys.length > PAGE_SIZE ? Buffer.from(JSON.stringify({ wallet, ...page.at(-1)! })).toString("base64url") : null,
      unresolvedAttempts: [
        ...trades.slice(0, PAGE_SIZE).map(row => ({ id: row.id, kind: "trade" as const, market: row.market, signature: row.signature, state: row.state, basketId: row.basketId, legIndex: row.leg })),
        ...claims.slice(0, PAGE_SIZE).map(row => ({ id: row.id, kind: "claim" as const, market: row.market, signature: row.signature, state: row.state, group: row.group, legIndex: row.legIndex })),
      ],
      unresolvedTruncated: trades.length > PAGE_SIZE || claims.length > PAGE_SIZE,
      coverage: "provided_receipts_only", historyIncomplete: true, walletTotals: null,
    };
  });
}
