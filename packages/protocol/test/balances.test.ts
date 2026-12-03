import assert from "node:assert/strict";
import test from "node:test";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT } from "../src/network.js";
import { readOwnerBalances } from "../src/balances.js";

test("SOL lamports and a missing mUSDC account stay separate", async () => {
  const owner = Keypair.generate().publicKey;
  const mint = new PublicKey(DEVNET_MUSDC_MINT);
  const ata = getAssociatedTokenAddressSync(mint, owner);
  let asked = "";
  const balances = await readOwnerBalances(
    {
      getBalance: async () => 42,
      getAccountInfo: async (publicKey) => {
        asked = publicKey.toBase58();
        return null;
      },
    },
    owner,
    mint,
  );
  assert.equal(balances.solLamports, 42n);
  assert.equal(balances.musdcMicro, null);
  assert.equal(asked, ata.toBase58());
});

test("an undecodable token account does not invent an mUSDC balance", async () => {
  const owner = Keypair.generate().publicKey;
  const mint = new PublicKey(DEVNET_MUSDC_MINT);
  const balances = await readOwnerBalances(
    {
      getBalance: async () => 7,
      getAccountInfo: async () => ({ data: Uint8Array.from([1, 2, 3]) }),
    },
    owner,
    mint,
  );
  assert.equal(balances.solLamports, 7n);
  assert.equal(balances.musdcMicro, null);
});
