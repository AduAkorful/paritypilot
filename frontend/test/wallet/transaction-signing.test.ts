import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { authorizePreparedSubmission, signGuestLegacy, signBrowserLegacy } from "../../src/wallet/transaction-signing.js";
function fixture() {
 const key = Keypair.generate(), tx = new Transaction({feePayer:key.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()}).add(SystemProgram.transfer({fromPubkey:key.publicKey,toPubkey:Keypair.generate().publicKey,lamports:0}));
 let current=true; return { key, tx, request:{transaction:tx,wallet:key.publicKey.toBase58(),isCurrent:()=>current}, change:()=>{current=false;} };
}
test("guest signs the exact legacy message without modifying the input",()=>{
 const f=fixture(), signed=signGuestLegacy(f.request,f.key.secretKey);
 assert.ok(signed.verifySignatures());assert.equal(f.tx.signatures[0]?.signature??null,null);assert.deepEqual(signed.serializeMessage(),f.tx.serializeMessage());
 assert.throws(()=>signGuestLegacy(f.request,Keypair.generate().secretKey),/does not match/);
});
test("Phantom signer must return the unchanged message and connected key",async()=>{
 const f=fixture(), provider={publicKey:f.key.publicKey,signTransaction:async(tx:Transaction)=>{tx.sign(f.key);return tx;}};
 assert.ok((await signBrowserLegacy(f.request,provider)).verifySignatures());
 const invalid={...provider,signTransaction:async(tx:Transaction)=>tx};
 await assert.rejects(signBrowserLegacy(f.request,invalid),/invalid signed/);
 const rejected={...provider,signTransaction:async()=>{throw new Error("User rejected");}};
 await assert.rejects(signBrowserLegacy(f.request,rejected),/User rejected/);
 const altered={...provider,signTransaction:async(tx:Transaction)=>{tx.recentBlockhash=Keypair.generate().publicKey.toBase58();tx.sign(f.key);return tx;}};
 await assert.rejects(signBrowserLegacy(f.request,altered),/modified/);
 const changed={...provider,signTransaction:async(tx:Transaction)=>{tx.sign(f.key);f.change();return tx;}};
 await assert.rejects(signBrowserLegacy(f.request,changed),/changed/);
});
test("rejects already signed and multi-signer transactions",()=>{
 const f=fixture();f.tx.sign(f.key);assert.throws(()=>signGuestLegacy(f.request,f.key.secretKey),/already signed/);
 const g=fixture(), other=Keypair.generate();g.tx.add(SystemProgram.transfer({fromPubkey:other.publicKey,toPubkey:g.key.publicKey,lamports:0}));assert.throws(()=>signGuestLegacy(g.request,g.key.secretKey),/single wallet/);
});

test("expiry during the submit challenge prevents using the message signature", async t => {
  const f = fixture();
  const now = Date.now();
  let time = now;
  t.mock.method(Date, "now", () => time);
  const approval = await authorizePreparedSubmission({
    ...f.request,
    unsignedTransaction: f.tx.serialize({ requireAllSignatures: false }).toString("base64"),
    expiresAtMs: now + 5000,
    signal: new AbortController().signal,
    signTransaction: (transaction, isCurrent) => signGuestLegacy({ ...f.request, transaction, isCurrent }, f.key.secretKey),
    sign: async () => {
      time = now + 5000;
      return new Uint8Array(64);
    },
  });
  await assert.rejects(approval.sign("submit"), /preparation expired/);
});
