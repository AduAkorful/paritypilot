import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout } from "node:timers/promises";
import { Keypair, PublicKey } from "@solana/web3.js";
import { assertDevnetSendAllowed, loadNetworkConfig, openReadClient } from "@paritypilot/protocol";
import { readDevnetCatalog } from "../backend/src/catalog/chain.js";
import { PrismaCatalogStore } from "../backend/src/catalog/prisma-store.js";
import { CatalogService } from "../backend/src/catalog/service.js";
import { BasketTrackingService, uuid } from "../backend/src/execution/tracking.js";

const { PrismaClient } = createRequire(new URL("../backend/package.json", import.meta.url))("@prisma/client") as {
  PrismaClient: new () => ConstructorParameters<typeof BasketTrackingService>[0];
};
const { utils } = createRequire(import.meta.url)("@anchor-lang/core") as typeof import("@anchor-lang/core");

async function main() {
  const [mode, basketId, walletAddress, keypairPath, maxInputMicro, minOutputMicro, maxGapPpb, ...extra] = process.argv.slice(2);
  const validAmount = (value: string | undefined) => typeof value === "string" && /^[1-9][0-9]{0,11}$/.test(value);
  if (!uuid(basketId) || !walletAddress || extra.length ||
      (mode === "reconcile" || mode === "preview" || mode === "preview-next" ? Boolean(keypairPath) :
        mode !== "execute" || !keypairPath || !validAmount(maxInputMicro) || !validAmount(minOutputMicro) || !validAmount(maxGapPpb))) {
    throw new Error("Usage: manual-first-leg.ts preview|preview-next|reconcile BASKET_ID WALLET, or execute BASKET_ID WALLET KEYPAIR MAX_INPUT_MICRO MIN_OUTPUT_MICRO MAX_QUOTE_GAP_PPB");
  }
  const wallet = new PublicKey(walletAddress);
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (database.protocol !== "postgresql:" || !["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) || database.searchParams.has("host")) {
    throw new Error("Local proof requires a loopback PostgreSQL database.");
  }
  const network = loadNetworkConfig();
  const { connection } = openReadClient(network);
  assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
  const db = new PrismaClient();
  try {
    const catalog = new CatalogService(new PrismaCatalogStore(db), network, "postgres");
    const service = new BasketTrackingService(db, catalog, network);
    const state = await service.get(walletAddress, basketId);
    if (mode === "reconcile") {
      console.log(JSON.stringify(await service.reconcile(walletAddress, basketId)));
      return;
    }
    if (state.attempts.length && mode !== "preview-next") throw new Error("Basket already has a recorded attempt. Use reconcile.");
    const observation = await readDevnetCatalog(network);
    const now = Math.floor(Date.now() / 1000);
    if (observation.chainHalted) throw new Error("Live devnet market refresh failed.");
    await catalog.applyRead(observation.groups, now, false);
    if (mode === "preview" || mode === "preview-next") {
      const result = mode === "preview" ? await service.previewFirstLeg(walletAddress, basketId, state.version) :
        await service.previewSecondLeg(walletAddress, basketId, state.version);
      console.log(JSON.stringify(result));
      return;
    }

    const secret: unknown = JSON.parse(await readFile(keypairPath!, "utf8"));
    if (!Array.isArray(secret) || secret.length !== 64 || !secret.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      throw new Error("Expected a local Solana test keypair file.");
    }
    const signer = Keypair.fromSecretKey(Uint8Array.from(secret));
    if (!signer.publicKey.equals(wallet)) throw new Error("Test keypair differs from the basket wallet.");
    const { preview, transaction, lastValidBlockHeight, source } = await service.prepareFirstLeg(walletAddress, basketId, state.version);
    if (source !== "controlled_demo") throw new Error("The local execution proof requires a reviewed controlled demo market.");
    if (preview.simulatedAccountCreations.length) throw new Error("The test wallet needs existing outcome token accounts for this signed commitment.");
    if (BigInt(maxGapPpb!) > 10_000_000n || BigInt(preview.observedQuoteGapPpb) > BigInt(maxGapPpb!) ||
        BigInt(preview.inputMicro) > BigInt(maxInputMicro!) || BigInt(preview.minimumOutputMicro) < BigInt(minOutputMicro!)) {
      throw new Error("Fresh simulation exceeded the explicitly authorized input, output or quote deviation bounds.");
    }
    const message = transaction.message.serialize();
    const quoteId = createHash("sha256").update(message).digest("hex");
    transaction.sign([signer]);
    const signature = utils.bytes.bs58.encode(transaction.signatures[0]!);
    const blockHeight = await connection.getBlockHeight("confirmed");
    if (Date.now() >= preview.expiresAtMs || blockHeight > lastValidBlockHeight) throw new Error("Fresh authorization expired before recording.");
    await service.recordSignedAttempt({
      wallet: walletAddress, basketId, version: state.version, id: randomUUID(), leg: 0, quoteId, message,
      signature, inputMicro: preview.inputMicro, minimumMicro: preview.minimumOutputMicro,
    });
    console.log(JSON.stringify({ basketId, signature, quoteId, inputMicro: preview.inputMicro, minimumMicro: preview.minimumOutputMicro, quoteSlot: preview.quoteSlot, simulationSlot: preview.simulationSlot, observedQuoteGapPpb: preview.observedQuoteGapPpb, maxGapPpb }));
    if (Date.now() >= preview.expiresAtMs) throw new Error("Quote expired after journal commit. Reservation retained for investigation.");
    try {
      const returned = await connection.sendRawTransaction(transaction.serialize(), { maxRetries: 0, skipPreflight: false, preflightCommitment: "confirmed", minContextSlot: Number(preview.simulationSlot) });
      if (returned !== signature) throw new Error("RPC returned a different signature.");
    } catch {
      throw new Error("Broadcast status is unknown. Reconcile the recorded signature before taking any further action.");
    }
    for (let retry = 0; retry < 16; retry++) {
      await setTimeout(2_000);
      const result = await service.reconcile(walletAddress, basketId);
      const leg = result.basket.legs[0];
      if (leg.status === "reconciled") {
        console.log(JSON.stringify({ basketId, leg }));
        return;
      }
      if (leg.status === "failed") throw new Error("The recorded leg finalized with a failure and remains reserved.");
    }
    throw new Error("Finalized receipt is pending. Use reconcile without preparing or sending a new transaction.");
  } finally {
    await db.$disconnect();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message.replace(/(?:https?|postgresql):\/\/[^\s]+/g, "[redacted endpoint]") : "Local proof failed.");
  process.exitCode = 1;
});
