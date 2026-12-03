import test from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { MintLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { openReadClient } from "../src/groups.js";
import { readWalletHistoryPage, emptyHistoryProgress } from "../src/history.js";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";

test("backfill reads only five signatures from one derived source and retains continuation", async () => {
  const network = { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT };
  const { client } = openReadClient(network);
  const wallet = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
  client.connection.getGenesisHash = async () => DEVNET_GENESIS_HASH;
  const info = (owner = client.programId, data = Buffer.alloc(1)) => ({ owner, data, lamports: 1, executable: false, rentEpoch: 0 });
  client.connection.getAccountInfo = async () => info();
  client.program.coder.accounts.decode = (() => ({ collateralMint: client.collateralMint, yesMint: client.yesMint(market), noMint: client.noMint(market) })) as typeof client.program.coder.accounts.decode;
  const mint = Buffer.alloc(MintLayout.span); mint[44] = 6; mint[45] = 1;
  client.connection.getMultipleAccountsInfo = async () => [info(TOKEN_PROGRAM_ID, mint), info(TOKEN_PROGRAM_ID, mint)];
  client.connection.getTokenAccountsByOwner = async () => ({ context: { slot: 100 }, value: [] });
  let calls = 0, before: string | undefined;
  client.connection.getSignaturesForAddress = async (source, options) => {
    calls += 1; assert.equal(source.toBase58(), wallet.toBase58()); assert.equal(options?.limit, 5); before = options?.before;
    return Array.from({ length: 5 }, (_, index) => ({ signature: `signature${index}`, slot: 10 - index, err: null, memo: null, blockTime: null, confirmationStatus: "finalized" as const }));
  };
  const page = await readWalletHistoryPage({ client, network, wallet, market, mode: "older", state: emptyHistoryProgress() });
  assert.equal(calls, 1); assert.equal(page.signatures.length, 5); assert.equal(page.knownSourcesExhausted, false);
  assert.equal(page.state.before[wallet.toBase58()], "signature4");
  await readWalletHistoryPage({ client, network, wallet, market, mode: "older", state: page.state });
  assert.equal(before, "signature4");
});
