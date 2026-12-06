import { openDatabase } from "../db.js";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { classifyGroup, DEFAULT_SLIPPAGE_BPS, groupFingerprint, PRESET_BUDGETS_MICRO } from "@paritypilot/domain";
import { analyzeMarketSizes, decodeQuoteSnapshot, DEVNET_MUSDC_MINT, openReadClient, PREDICT_PROGRAM_ID, type QuoteAccountSnapshot } from "@paritypilot/protocol";
import { PublicKey } from "@solana/web3.js";
import { decodeObservation } from "./history.js";

const network = { cluster: "devnet", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT, rpcUrl: "http://127.0.0.1:1" };

async function main() {
  const [address, start, end] = process.argv.slice(2);
  const from = Number(start), through = Number(end);
  if (!address || new PublicKey(address).toBase58() !== address ||
      !start || !end || !Number.isSafeInteger(from) || !Number.isSafeInteger(through) ||
      from < 0 || through < from || through > 2_147_483_647 || through - from > 86_400) {
    throw new Error("Usage: replay:quotes <group address> <start unix seconds> <end unix seconds>, up to 24 hours");
  }
  const db = openDatabase();
  try {
    const { client } = openReadClient(network);
    const limit = 5761;
    const rows = await db.marketObservation.findMany({
      where: { groupAddress: address, observedAtUnix: { gte: from, lte: through } },
      orderBy: { observedAtUnix: "asc" }, take: limit + 1,
    });
    let repriced = 0;
    for (const row of rows.slice(0, limit)) {
      const point = decodeObservation(row);
      if (!row.quoteSnapshot) {
        console.log(JSON.stringify({ observedAtUnix: row.observedAtUnix, slot: row.slot, status: "account_snapshot_missing" }));
        continue;
      }
      if (createHash("sha256").update(row.quoteSnapshot).digest("hex") !== row.quoteSnapshotHash) {
        throw new Error(`Account snapshot checksum failed at slot ${row.slot}`);
      }
      const raw = JSON.parse(row.quoteSnapshot) as QuoteAccountSnapshot;
      if (raw.groupAddress !== address || raw.slot !== row.slot || raw.observedAtUnix !== row.observedAtUnix ||
          raw.marketAddresses.some((market, i) => market !== point.legAddresses[i])) {
        throw new Error(`Account snapshot identity mismatch at slot ${row.slot}`);
      }
      const { group, markets } = decodeQuoteSnapshot(client, raw);
      if (point.fingerprint !== "unobserved" && groupFingerprint(group) !== point.fingerprint) {
        throw new Error(`Account snapshot fingerprint mismatch at slot ${row.slot}`);
      }
      const decision = classifyGroup(group, {
        ...network, nowUnix: row.observedAtUnix, source: point.source, approval: point.approvalStatus,
        approvedFingerprint: point.reviewed ? point.fingerprint : null, quoteValidated: false, chainHalted: false,
      });
      const scenarios = (["no", "yes"] as const).flatMap(strategy => analyzeMarketSizes(
        markets, [...PRESET_BUDGETS_MICRO], DEFAULT_SLIPPAGE_BPS, strategy, row.observedAtUnix, row.observedAtUnix,
      ));
      repriced++;
      console.log(JSON.stringify({ observedAtUnix: row.observedAtUnix, slot: row.slot, status: "repriced",
        approvalStatus: point.approvalStatus, reviewed: point.reviewed, source: point.source, reasons: decision.reasons, scenarios }));
    }
    console.error(JSON.stringify({ observations: Math.min(rows.length, limit), repriced,
      legacyQuoteOnly: Math.min(rows.length, limit) - repriced, truncated: rows.length > limit }));
  } finally {
    await db.$disconnect();
  }
}

await main();
