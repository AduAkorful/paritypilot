import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import type { WalletAccount } from "@wallet-standard/base";
import type { StandardEventsChangeProperties } from "@wallet-standard/features";
import { standardWalletProvider } from "../../src/wallet/standard-wallet.js";
import { signBrowserLegacy } from "../../src/wallet/transaction-signing.js";

test("Wallet Standard signing is bound to Devnet and cannot change the reviewed message", async () => {
  const key = Keypair.generate();
  let chains: WalletAccount["chains"] = ["solana:mainnet"];
  let listener: ((change: StandardEventsChangeProperties) => void) | undefined;
  let prompts = 0;
  let alter = false;
  const account = () => ({ address: key.publicKey.toBase58(), publicKey: key.publicKey.toBytes(), chains,
    features: ["solana:signMessage", "solana:signTransaction"] as const });
  const provider = standardWalletProvider({ version: "1.0.0", name: "Test wallet", icon: "data:image/svg+xml;base64,",
    get chains() { return chains; }, get accounts() { return [account()]; }, features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account()] }) },
      "standard:events": { version: "1.0.0", on: (_event, callback) => { listener = callback; return () => { listener = undefined; }; } },
      "solana:signMessage": { version: "1.0.0", signMessage: async ({ message }) => [{ signedMessage: message, signature: new Uint8Array(64) }] },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async ({ account, chain, transaction }) => {
        prompts++;
        assert.equal(chain, "solana:devnet");
        assert.equal(account.address, key.publicKey.toBase58());
        const signed = Transaction.from(transaction);
        if (alter) signed.recentBlockhash = Keypair.generate().publicKey.toBase58();
        signed.sign(key);
        return [{ signedTransaction: signed.serialize() }];
      } },
    } });
  const transaction = new Transaction({ feePayer: key.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() })
    .add(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
  await provider.connect();
  const unsubscribe = provider.subscribe!(() => undefined);
  const request = { transaction, wallet: key.publicKey.toBase58(), isCurrent: () => true };
  assert.equal(provider.supportsDevnet!(), false);
  await assert.rejects(signBrowserLegacy(request, provider), /Switch your wallet to Solana Devnet/);
  assert.equal(prompts, 0);
  chains = ["solana:devnet"];
  listener?.({ chains, accounts: [account()] });
  const signed = await signBrowserLegacy(request, provider);
  assert.deepEqual(signed.serializeMessage(), transaction.serializeMessage());
  alter = true;
  await assert.rejects(signBrowserLegacy(request, provider), /modified or invalid/);
  listener?.({ accounts: [] });
  assert.equal(provider.publicKey, null);
  unsubscribe();
});
