import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import { createGuestIdentity, decodeGuestSecret, encodeGuestSecret } from "../../src/wallet/guest";

test("guest key export round-trips through base58 and the CLI array format", () => {
  const identity = createGuestIdentity();
  const exported = encodeGuestSecret(identity.secretKey);
  assert.match(exported, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  assert.equal(decodeGuestSecret(exported).publicKey, identity.publicKey);
  assert.equal(decodeGuestSecret(` ${JSON.stringify(Array.from(identity.secretKey))}\n`).publicKey, identity.publicKey);
});

test("guest key import rejects malformed input", () => {
  assert.throws(() => decodeGuestSecret("not-a-key"), /valid Solana private key/);
  assert.throws(() => decodeGuestSecret("[1,2,3]"), /valid Solana private key/);
  assert.throws(() => decodeGuestSecret(Keypair.generate().publicKey.toBase58()), /valid Solana private key/);
});
