import { writeFileSync } from "node:fs";
import { ComputeBudgetProgram, PublicKey, Transaction, VersionedTransaction, PACKET_DATA_SIZE } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { GroupMarketAccount, MarketAccount } from "@pm-amm/sdk";
import { assertDevnetSendAllowed, loadNetworkConfig, openReadClient } from "@paritypilot/protocol";

// Read-only measurement: simulates unsigned transactions for a public wallet address. It holds no key
// and calls no send or sign API. It answers one question: how many compute units do one, two and
// three basket swaps need in a single transaction, with and without creating token accounts?
const MAX_UNITS = 1_400_000;
const INPUT_MICRO = 1_000_000n;

const walletValue = process.env.PARITY_MEASURE_WALLET;
const groupValues = (process.env.PARITY_MEASURE_GROUPS ?? "").split(",").map(value => value.trim()).filter(Boolean);
const output = process.env.PARITY_MEASURE_OUT;
if (!walletValue || groupValues.length === 0) throw new Error("PARITY_MEASURE_WALLET and PARITY_MEASURE_GROUPS are required.");

const safe = (error: unknown) => error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, "[redacted endpoint]") : "Unknown error";

async function main() {
  const network = loadNetworkConfig();
  const { client, connection } = openReadClient(network);
  const genesisHash = await connection.getGenesisHash();
  assertDevnetSendAllowed({ ...network, genesisHash });
  const wallet = new PublicKey(walletValue!);
  const rows: Record<string, unknown>[] = [];

  for (const groupValue of groupValues) {
    const groupAddress = new PublicKey(groupValue);
    const groupInfo = await connection.getAccountInfo(groupAddress, "confirmed");
    if (!groupInfo) { rows.push({ group: groupValue, error: "Group account not found." }); continue; }
    const group = client.program.coder.accounts.decode("groupMarket", groupInfo.data) as GroupMarketAccount;
    const markets = group.legs.slice(0, group.legCount);
    const marketInfos = await connection.getMultipleAccountsInfo(markets, "confirmed");
    const accounts = marketInfos.map(info => client.program.coder.accounts.decode("market", info!.data) as MarketAccount);

    for (const direction of ["usdcToNo", "usdcToYes"] as const) {
      const mints = markets.map(market => direction === "usdcToNo" ? client.noMint(market) : client.yesMint(market));
      // A swap names both outcome token accounts, so both must exist or be created.
      const pairMints = markets.flatMap(market => [client.yesMint(market), client.noMint(market)]);
      const existing = await connection.getMultipleAccountsInfo(pairMints.map(mint => getAssociatedTokenAddressSync(mint, wallet)), "confirmed");
      const missing = pairMints.filter((_, index) => !existing[index]);

      for (let count = 1; count <= markets.length; count++) {
        for (const createAll of [false, true]) {
          // "createAll" measures the worst case: every outcome account for these legs is created in the same transaction.
          const neededMissing = missing.filter(mint => pairMints.indexOf(mint) < count * 2);
          if (!createAll && neededMissing.length > 0 && missing.length === pairMints.length) continue;
          const creates = (createAll ? pairMints.slice(0, count * 2) : neededMissing)
            .map(mint => createAssociatedTokenAccountIdempotentInstruction(wallet, getAssociatedTokenAddressSync(mint, wallet), wallet, mint));
          const row: Record<string, unknown> = {
            group: groupValue, name: Buffer.from(group.name as unknown as number[]).toString("utf8").replace(/\0+$/, "").slice(0, 40),
            direction, swaps: count, tokenAccountsCreated: creates.length, accountsAlreadyExisting: createAll ? count * 2 - neededMissing.length : 0,
          };
          rows.push(row);
          try {
            const swaps = await Promise.all(markets.slice(0, count).map((market, index) => client.ix.swap({
              signer: wallet, market, direction, amountIn: INPUT_MICRO, minOutput: 1n,
              creatorAuthority: accounts[index]!.authority, collateralMint: client.collateralMint,
            })));
            const recent = await connection.getLatestBlockhash("confirmed");
            const transaction = new Transaction({ feePayer: wallet, recentBlockhash: recent.blockhash })
              .add(ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_UNITS }), ...creates, ...swaps);
            const unsigned = new VersionedTransaction(transaction.compileMessage());
            row.packetBytes = unsigned.serialize().length;
            row.fitsPacket = (row.packetBytes as number) <= PACKET_DATA_SIZE;
            const simulation = await connection.simulateTransaction(unsigned, { commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true });
            row.unitsConsumed = simulation.value.unitsConsumed ?? null;
            row.error = simulation.value.err ? JSON.stringify(simulation.value.err) : null;
            row.lastLogs = simulation.value.err ? (simulation.value.logs ?? []).slice(-3) : undefined;
            void mints;
          } catch (error) { row.error = safe(error); }
        }
      }
    }
  }
  const report = { measuredAt: new Date().toISOString(), cluster: "devnet", genesisHash, programId: network.programId, wallet: wallet.toBase58(),
    unitLimit: MAX_UNITS, inputMicroPerSwap: INPUT_MICRO.toString(), simulationOnly: true, rows };
  if (output) writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  for (const row of rows) console.log([String(row.name ?? row.group).padEnd(28), row.direction, `swaps=${row.swaps}`, `creates=${row.tokenAccountsCreated}`,
    `units=${row.unitsConsumed ?? "-"}`, `bytes=${row.packetBytes ?? "-"}`, row.error ? `ERR ${row.error}` : "ok"].join("  "));
}

main().catch(error => { console.error(safe(error)); process.exit(1); });
