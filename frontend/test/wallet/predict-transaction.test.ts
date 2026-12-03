import assert from "node:assert/strict";
import test from "node:test";
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient } from "@paritypilot/protocol";
import { verifyPredictAtomicBuys, verifyPredictTransaction } from "../../src/wallet/predict-transaction";

const network = { cluster: "devnet", rpcUrl: "http://127.0.0.1:8899", collateralMint: DEVNET_MUSDC_MINT, programId: PREDICT_PROGRAM_ID };
const { client } = openReadClient(network);
const wallet = Keypair.generate().publicKey;
const market = Keypair.generate().publicKey;
const authority = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const tx = () => new Transaction({ feePayer: wallet, recentBlockhash: blockhash })
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));

test("browser validates the exact hosted buy and recovery instructions from the installed SDK", async () => {
  for (const [action, direction] of [["buy", "usdcToNo"], ["reduce", "noToUsdc"], ["buy", "usdcToYes"], ["reduce", "yesToUsdc"]] as const) {
    const ix = await client.ix.swap({ signer: wallet, market, direction, amountIn: 5000n, minOutput: 4000n, creatorAuthority: authority });
    const transaction = Transaction.from(tx().add(ix).serialize({ requireAllSignatures: false }));
    const strategy: "yes" | "no" = direction === "usdcToYes" || direction === "yesToUsdc" ? "yes" : "no";
    const terms = { action, strategy, wallet: wallet.toBase58(), market: market.toBase58(), mint: (strategy === "yes" ? client.yesMint(market) : client.noMint(market)).toBase58(),
      authority: authority.toBase58(), input: "5000", minimum: "4000" };
    assert.doesNotThrow(() => verifyPredictTransaction(transaction, terms));
    assert.throws(() => verifyPredictTransaction(transaction, { ...terms, strategy: strategy === "yes" ? "no" : "yes" }), /approved terms/);
    assert.throws(() => verifyPredictTransaction(transaction, { ...terms, minimum: "1" }), /approved terms/);
    transaction.instructions.splice(1, 0, SystemProgram.transfer({ fromPubkey: wallet, toPubkey: authority, lamports: 1 }));
    assert.throws(() => verifyPredictTransaction(transaction, terms), /approved terms/);
  }
});

test("browser validates the full-wallet claim account layout", async () => {
  const claim = await client.ix.claimWinnings({ signer: wallet, market });
  const transaction = Transaction.from(tx().add(claim).serialize({ requireAllSignatures: false }));
  const terms = { action: "claim" as const, wallet: wallet.toBase58(), market: market.toBase58(),
    yesMint: client.yesMint(market).toBase58(), noMint: client.noMint(market).toBase58() };
  assert.doesNotThrow(() => verifyPredictTransaction(transaction, terms));
  assert.throws(() => verifyPredictTransaction(transaction, { ...terms, market: authority.toBase58() }), /approved terms/);
});

test("browser checks each YES leg of an atomic basket against the selected strategy", async () => {
  const markets = Array.from({ length: 3 }, () => Keypair.generate().publicKey);
  const swaps = await Promise.all(markets.map(market => client.ix.swap({
    signer: wallet, market, direction: "usdcToYes", amountIn: 5000n, minOutput: 4000n, creatorAuthority: authority,
  })));
  const transaction = tx().add(...swaps);
  const terms = markets.map(market => ({
    action: "buy" as const, strategy: "yes" as const, wallet: wallet.toBase58(), market: market.toBase58(),
    mint: client.yesMint(market).toBase58(), authority: authority.toBase58(), input: "5000", minimum: "4000",
  }));
  assert.doesNotThrow(() => verifyPredictAtomicBuys(transaction, terms));
  assert.throws(() => verifyPredictAtomicBuys(transaction, terms.map((leg, index) => index === 1 ? { ...leg, minimum: "3999" } : leg)), /approved terms/);
});
