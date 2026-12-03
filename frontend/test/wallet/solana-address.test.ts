import test from "node:test";
import assert from "node:assert/strict";
import { isSolanaAddress, requireSolanaAddress } from "../../src/lib/solana-address.js";

test("accepts canonical 32-byte Solana public keys without web3.js", () => {
  const knownAddresses = [
    "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
    "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ",
    "11111111111111111111111111111111",
  ];
  for (const address of knownAddresses) assert.equal(isSolanaAddress(address), true, address);
  assert.equal(requireSolanaAddress(knownAddresses[0]), knownAddresses[0]);
});

test("rejects malformed base58 strings and values that do not decode to 32 bytes", () => {
  for (const address of ["", "0".repeat(32), "1".repeat(31), "1".repeat(33), "z".repeat(44)]) {
    assert.equal(isSolanaAddress(address), false, address);
    assert.throws(() => requireSolanaAddress(address), /canonical Solana address/);
  }
});
