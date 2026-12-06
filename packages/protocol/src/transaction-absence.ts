import { createHash } from "node:crypto";
import { assertDevnetSendAllowed } from "./network.js";
import { rpcFetchFor } from "./rpc-failover.js";

export type FinalizedBlock = { slot: number; blockhash: string; parentSlot: number; blockHeight: number; signatures: string[] };
/** A single RPC's contiguous finalized history, anchored to the transaction's recent blockhash. */
export function verifyAbsentClaim(blocks: FinalizedBlock[], input: { anchorSlot: number; anchorHash: string; lastValidBlockHeight: number; signature: string }) {
  if (!Number.isSafeInteger(input.anchorSlot) || !Number.isSafeInteger(input.lastValidBlockHeight) || !blocks.length) throw new Error("Invalid finalized range");
  const first = blocks[0]!;
  if (first.slot !== input.anchorSlot || first.blockhash !== input.anchorHash) throw new Error("Finalized blockhash anchor mismatch");
  // This explicitly scoped procedure refuses a nonstandard validity window.
  if (first.blockHeight + 150 !== input.lastValidBlockHeight) throw new Error("Blockhash validity window mismatch");
  const hash = createHash("sha256"); let previous: FinalizedBlock | undefined;
  for (const b of blocks) {
    if (!Number.isSafeInteger(b.slot) || !Number.isSafeInteger(b.parentSlot) || !Number.isSafeInteger(b.blockHeight) || !b.blockhash || !Array.isArray(b.signatures) || b.signatures.some(s => typeof s !== "string")) throw new Error("Invalid finalized block");
    if (previous && (b.slot <= previous.slot || b.parentSlot !== previous.slot || b.blockHeight !== previous.blockHeight + 1)) throw new Error("Incomplete finalized block chain");
    if (b.signatures.includes(input.signature)) throw new Error("Claim signature exists in finalized history");
    hash.update(JSON.stringify(b) + "\n"); previous = b;
  }
  if (!previous || previous.blockHeight <= input.lastValidBlockHeight) throw new Error("Finalized block range does not cover expiry");
  return { anchorSlot: first.slot, anchorHash: first.blockhash, anchorHeight: first.blockHeight, endSlot: previous.slot, endHeight: previous.blockHeight, blockCount: blocks.length, lastValidBlockHeight: input.lastValidBlockHeight, blockDigest: hash.digest("hex") };
}

const ABSENCE_DEADLINE_MS = 20_000;
const BLOCKS_PER_REQUEST = 8;
const REQUESTS_AT_ONCE = 3;

/** Returns evidence only if finalized history is continuous from the signed blockhash through expiry. */
export async function readFinalizedAbsence(
  connection: Pick<import("@solana/web3.js").Connection, "getGenesisHash" | "getSignatureStatuses" | "getBlockHeight" | "getBlocks">,
  network: import("./network.js").NetworkConfig,
  attempt: { signature: string; blockhash: string | null; blockhashContextSlot: number | null; lastValidBlockHeight: number | null },
) {
  const { blockhash, blockhashContextSlot, lastValidBlockHeight, signature } = attempt;
  if (blockhash === null || blockhashContextSlot === null || lastValidBlockHeight === null) return null;
  try {
    assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
    if (await connection.getBlockHeight("finalized") <= lastValidBlockHeight ||
        (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0] !== null) return null;

    const slots = await connection.getBlocks(Math.max(0, blockhashContextSlot - 8), blockhashContextSlot + 300, "finalized");
    const blocks: FinalizedBlock[] = [];
    const deadline = AbortSignal.timeout(ABSENCE_DEADLINE_MS);
    const readBatch = async (selected: number[]): Promise<FinalizedBlock[] | null> => {
      const response = await rpcFetchFor(network)(network.rpcUrl, {
        method: "POST", headers: { "content-type": "application/json" }, signal: deadline,
        body: JSON.stringify(selected.map(slot => ({ jsonrpc: "2.0", id: slot, method: "getBlock",
          params: [slot, { commitment: "finalized", transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 0 }] }))),
      });
      if (!response.ok) return null;
      const rows = await response.json() as Array<{ id: number; result?: Omit<FinalizedBlock, "slot"> }>;
      if (!Array.isArray(rows) || rows.length !== selected.length) return null;
      const bySlot = new Map(rows.map(row => [row.id, row.result]));
      return selected.map(slot => {
        const block = bySlot.get(slot);
        if (!block || !Number.isSafeInteger(block.blockHeight)) throw new Error("Finalized block unavailable");
        return { ...block, slot };
      });
    };
    // Read a few batches at once: one at a time, the 150-block window often outlasted the deadline
    // and a dropped transaction stayed "not confirmed" for good.
    const step = BLOCKS_PER_REQUEST * REQUESTS_AT_ONCE;
    for (let offset = 0; offset < slots.length; offset += step) {
      const requests: number[][] = [];
      for (let at = offset; at < Math.min(offset + step, slots.length); at += BLOCKS_PER_REQUEST) requests.push(slots.slice(at, at + BLOCKS_PER_REQUEST));
      const batches = await Promise.all(requests.map(readBatch));
      for (const batch of batches) {
        if (batch === null) return null;
        for (const block of batch) {
          if (blocks.length === 0 && block.blockhash !== blockhash) continue;
          blocks.push(block);
          if (block.blockHeight > lastValidBlockHeight) {
            return verifyAbsentClaim(blocks, { anchorSlot: blocks[0]!.slot, anchorHash: blockhash, lastValidBlockHeight, signature });
          }
        }
      }
    }
  } catch {
    // A partial history, other fork or provider failure cannot release the reservation.
  }
  return null;
}
