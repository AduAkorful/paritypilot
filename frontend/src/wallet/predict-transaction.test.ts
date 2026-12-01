import assert from "node:assert/strict";
import test from "node:test";
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID, openReadClient } from "@paritypilot/protocol";
import { verifyPredictTransaction } from "./predict-transaction";

const network = { cluster: "devnet", rpcUrl: "http://127.0.0.1:8899", collateralMint: DEVNET_MUSDC_MINT, programId: PREDICT_PROGRAM_ID };
const { client } = openReadClient(network);
const wallet = Keypair.generate().publicKey;
const market = Keypair.generate().publicKey;
const authority = Keypair.generate().publicKey;
const blockhash = Keypair.generate().publicKey.toBase58();
const tx = () => new Transaction({ feePayer: wallet, recentBlockhash: blockhash })
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }));

test("browser validates the exact hosted buy and recovery instructions from the installed SDK", async () => {
  for (const [action, direction] of [["buy", "usdcToNo"], ["reduce", "noToUsdc"]] as const) {
    const ix = await client.ix.swap({ signer: wallet, market, direction, amountIn: 5000n, minOutput: 4000n, creatorAuthority: authority });
    const transaction = Transaction.from(tx().add(ix).serialize({ requireAllSignatures: false }));
    const terms = { action, wallet: wallet.toBase58(), market: market.toBase58(), mint: client.noMint(market).toBase58(),
      authority: authority.toBase58(), input: "5000", minimum: "4000" };
    assert.doesNotThrow(() => verifyPredictTransaction(transaction, terms));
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
