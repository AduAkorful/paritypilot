import test from "node:test";
import assert from "node:assert/strict";
import { verifyAbsentClaim, type FinalizedBlock } from "../../proof/absence.js";
const input = { anchorSlot: 10, anchorHash: "anchor", lastValidBlockHeight: 250, signature: "target" };
const blocks = (): FinalizedBlock[] => Array.from({ length: 152 }, (_, i) => ({ slot: 10 + i, blockhash: i ? `hash${i}` : "anchor", parentSlot: 9 + i, blockHeight: 100 + i, signatures: [`sig${i}`] }));
test("absence proof requires a canonical anchor and contiguous finalized blocks beyond expiry", () => {
 assert.equal(verifyAbsentClaim(blocks(), input).blockCount, 152);
 const wrongAnchor=blocks(); wrongAnchor[0]!.blockhash="other"; assert.throws(()=>verifyAbsentClaim(wrongAnchor,input),/anchor/);
 const missing=blocks(); missing.splice(7,1); assert.throws(()=>verifyAbsentClaim(missing,input),/chain/);
 assert.throws(()=>verifyAbsentClaim(blocks().slice(0,151),input),/expiry/);
 const found=blocks(); found[50]!.signatures.push("target"); assert.throws(()=>verifyAbsentClaim(found,input),/exists/);
 assert.throws(()=>verifyAbsentClaim(blocks(),{...input,lastValidBlockHeight:251}),/window/);
});
