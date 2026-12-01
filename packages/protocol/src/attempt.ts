import { createHash, createPublicKey, verify } from "node:crypto";
import { utils, type BorshInstructionCoder } from "@anchor-lang/core";
import { ComputeBudgetProgram, PublicKey, VersionedMessage } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PmAmmClient } from "@pm-amm/sdk";
import { assertDevnetSendAllowed, type NetworkConfig } from "./network.js";
import { readWalletReceipt } from "./receipt.js";

export const encodeTransactionSignature = (signature: Uint8Array) => utils.bytes.bs58.encode(signature);

export function verifyWalletMessageSignature(wallet: string, message: Uint8Array, encodedSignature: string) {
  const signature = utils.bytes.bs58.decode(encodedSignature);
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), new PublicKey(wallet).toBuffer()]), format: "der", type: "spki" });
  if (signature.length !== 64 || utils.bytes.bs58.encode(signature) !== encodedSignature || !verify(null, message, key, signature)) throw new Error("Invalid committed wallet signature");
}

/** Legacy NO buy with optional canonical wallet outcome-account creation. */
export function verifyManualBuyCommitment(args: { client: PmAmmClient; network: NetworkConfig; wallet: string; market: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string; direction?: "usdcToNo" | "noToUsdc" }) {
  assertDevnetSendAllowed(args.network);
  const { client, direction = "usdcToNo" } = args;
  if (client.programId.toBase58() !== args.network.programId || client.collateralMint.toBase58() !== args.network.collateralMint || args.message.length > 1167 || !(direction === "usdcToNo" ? /^[1-9][0-9]{0,8}$/ : /^[1-9][0-9]{0,19}$/).test(args.inputMicro) || !/^[1-9][0-9]{0,19}$/.test(args.minimumMicro)) throw new Error("Invalid manual commitment");
  const message = VersionedMessage.deserialize(args.message);
  if (message.version !== "legacy" || message.header.numRequiredSignatures !== 1 || message.staticAccountKeys[0]?.toBase58() !== args.wallet || !Buffer.from(message.serialize()).equals(Buffer.from(args.message))) throw new Error("Unsupported signing configuration");
  verifyWalletMessageSignature(args.wallet, args.message, args.signature);
  const publicKey = new PublicKey(args.wallet);
  const market = new PublicKey(args.market), yes = client.yesMint(market), no = client.noMint(market);
  const ataInstructions = [yes, no].map(mint => {
    const ata = getAssociatedTokenAddressSync(mint, publicKey);
    return createAssociatedTokenAccountIdempotentInstruction(publicKey, ata, publicKey, mint);
  });
  const created = new Set<string>();
  let swaps = 0;
  for (const ix of message.compiledInstructions) {
    const program = message.staticAccountKeys[ix.programIdIndex];
    if (program?.equals(ComputeBudgetProgram.programId)) continue;
    if (program?.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      const accounts = ix.accountKeyIndexes.map(index => message.staticAccountKeys[index]);
      const expected = ataInstructions.find(candidate => accounts.length === candidate.keys.length &&
        candidate.keys.every((key, index) => accounts[index]?.equals(key.pubkey)) &&
        Buffer.from(ix.data).equals(candidate.data));
      const address = expected?.keys[1]?.pubkey.toBase58();
      if (direction !== "usdcToNo" || swaps || !address || created.has(address)) throw new Error("Unsupported outcome-account creation");
      created.add(address);
      continue;
    }
    if (!program?.equals(client.programId)) throw new Error("Unsupported additional instruction");
    const keys = ix.accountKeyIndexes.map(i => message.staticAccountKeys[i]?.toBase58());
    if ([args.wallet, args.market, args.network.collateralMint, yes.toBase58(), no.toBase58()].some((value, i) => keys[i] !== value)) throw new Error("Committed swap identity mismatch");
    const decoded = (client.program.coder.instruction as BorshInstructionCoder).decode(Buffer.from(ix.data)) as { name: string; data: Record<string, unknown> } | null;
    if (!decoded || decoded.name !== "swap" || Object.keys(decoded.data.direction as object ?? {}).join() !== direction || String(decoded.data.amountIn) !== args.inputMicro || String(decoded.data.minOutput) !== args.minimumMicro) throw new Error("Committed swap economics mismatch");
    swaps += 1;
  }
  if (swaps !== 1) throw new Error("Expected one committed NO swap");
  return { signature: args.signature, messageHash: createHash("sha256").update(args.message).digest("hex"), inputMicro: args.inputMicro, minimumMicro: args.minimumMicro, mint: no.toBase58() };
}

/** Exact message identity must match the commitment persisted before a future sender broadcasts. */
export async function readCommittedManualReceipt(args: { client: PmAmmClient; network: NetworkConfig; signature: string; wallet: PublicKey; market: PublicKey; messageHash: string }) {
  assertDevnetSendAllowed({ ...args.network, genesisHash: await args.client.connection.getGenesisHash() });
  const tx = await args.client.connection.getTransaction(args.signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
  if (!tx) return null;
  if (tx.transaction.signatures[0] !== args.signature || createHash("sha256").update(tx.transaction.message.serialize()).digest("hex") !== args.messageHash) throw new Error("Finalized transaction differs from committed message");
  const receipt = await readWalletReceipt(args);
  if (receipt && receipt.slot !== String(tx.slot)) throw new Error("Inconsistent finalized transaction");
  return receipt;
}
