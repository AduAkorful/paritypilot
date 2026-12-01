import { reconcileHoldings } from "@paritypilot/domain";
import { PublicKey } from "@solana/web3.js";
import { openReadClient, loadNetworkConfig, readWalletReceipt, readWalletOutcomeBalances } from "@paritypilot/protocol";
import { persistVerifiedReceipt } from "../backend/src/portfolio/ingest.js";

async function main() {
  const [walletText, marketText, signature] = process.argv.slice(2);
  if (!walletText || !marketText || !signature || process.argv.length !== 5) throw new Error("Usage: pnpm receipt <wallet> <market> <signature>");
  const network = loadNetworkConfig();
  const { client } = openReadClient(network);
  const receipt = await readWalletReceipt({ client, network, wallet: new PublicKey(walletText), market: new PublicKey(marketText), signature });
  if (!receipt) { console.log(JSON.stringify({ status: "confirmation_unknown", signature })); return; }
  const result = await persistVerifiedReceipt(receipt, network.collateralMint);
  const observations = await readWalletOutcomeBalances({ client, network, wallet: new PublicKey(walletText), market: new PublicKey(marketText) });
  const holdings = reconcileHoldings(result.projection, observations, result.projection.throughSlot);
  console.log(JSON.stringify({ ...result, holdings }, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2));
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : "Receipt reconciliation failed"); process.exitCode = 1; });
