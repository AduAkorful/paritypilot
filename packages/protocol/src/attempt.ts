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
export function verifyManualBuyCommitment(args: { client: PmAmmClient; network: NetworkConfig; wallet: string; market: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string; direction?: "usdcToNo" | "usdcToYes" | "noToUsdc" | "yesToUsdc" }) {
  assertDevnetSendAllowed(args.network);
  const { client, direction = "usdcToNo" } = args;
  const buy = direction === "usdcToNo" || direction === "usdcToYes";
  if (client.programId.toBase58() !== args.network.programId || client.collateralMint.toBase58() !== args.network.collateralMint || args.message.length > 1167 || !(buy ? /^[1-9][0-9]{0,8}$/ : /^[1-9][0-9]{0,19}$/).test(args.inputMicro) || !/^[1-9][0-9]{0,19}$/.test(args.minimumMicro)) throw new Error("Invalid manual commitment");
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
      if (!buy || swaps || !address || created.has(address)) throw new Error("Unsupported outcome-account creation");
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
  if (swaps !== 1) throw new Error("Expected one committed outcome swap");
  return { signature: args.signature, messageHash: createHash("sha256").update(args.message).digest("hex"), inputMicro: args.inputMicro, minimumMicro: args.minimumMicro, mint: (direction === "usdcToYes" || direction === "yesToUsdc" ? yes : no).toBase58() };
}

/**
 * A fee-free exit: one free swap of part of the holding to the opposite side, then a redemption of exactly the
 * pairs that swap must return. `inputMicro` is the whole quantity leaving the held side, `minimumMicro` the pairs.
 */
export function verifyPairExitCommitment(args: { client: PmAmmClient; network: NetworkConfig; wallet: string; market: string; message: Uint8Array; signature: string; inputMicro: string; minimumMicro: string; side: "yes" | "no" }) {
  assertDevnetSendAllowed(args.network);
  const { client } = args;
  if (client.programId.toBase58() !== args.network.programId || client.collateralMint.toBase58() !== args.network.collateralMint || args.message.length > 1167 ||
      !/^[1-9][0-9]{0,19}$/.test(args.inputMicro) || !/^[1-9][0-9]{0,19}$/.test(args.minimumMicro) || BigInt(args.minimumMicro) >= BigInt(args.inputMicro)) throw new Error("Invalid pair exit commitment");
  const message = VersionedMessage.deserialize(args.message);
  if (message.version !== "legacy" || message.header.numRequiredSignatures !== 1 || message.staticAccountKeys[0]?.toBase58() !== args.wallet || !Buffer.from(message.serialize()).equals(Buffer.from(args.message))) throw new Error("Unsupported signing configuration");
  verifyWalletMessageSignature(args.wallet, args.message, args.signature);
  const market = new PublicKey(args.market), yes = client.yesMint(market), no = client.noMint(market);
  const pairs = BigInt(args.minimumMicro), swapIn = BigInt(args.inputMicro) - pairs;
  const steps: string[] = [];
  for (const ix of message.compiledInstructions) {
    const program = message.staticAccountKeys[ix.programIdIndex];
    if (program?.equals(ComputeBudgetProgram.programId)) continue;
    if (!program?.equals(client.programId)) throw new Error("Unsupported additional instruction");
    const keys = ix.accountKeyIndexes.map(i => message.staticAccountKeys[i]?.toBase58());
    if ([args.wallet, args.market, args.network.collateralMint, yes.toBase58(), no.toBase58()].some((value, i) => keys[i] !== value)) throw new Error("Committed exit identity mismatch");
    const decoded = (client.program.coder.instruction as BorshInstructionCoder).decode(Buffer.from(ix.data)) as { name: string; data: Record<string, unknown> } | null;
    if (decoded?.name === "swap" && steps.length === 0 && Object.keys(decoded.data.direction as object ?? {}).join() === (args.side === "yes" ? "yesToNo" : "noToYes") &&
        String(decoded.data.amountIn) === swapIn.toString() && String(decoded.data.minOutput) === pairs.toString()) steps.push("swap");
    else if (decoded?.name === "redeemPair" && steps.length === 1 && String(decoded.data.amount) === pairs.toString()) steps.push("redeem");
    else throw new Error("Committed exit terms mismatch");
  }
  if (steps.length !== 2) throw new Error("Expected one swap and one pair redemption");
  return { signature: args.signature, messageHash: createHash("sha256").update(args.message).digest("hex"), inputMicro: args.inputMicro, minimumMicro: args.minimumMicro, mint: (args.side === "yes" ? yes : no).toBase58() };
}

/** Verify exactly one wallet-signed transaction containing the three committed outcome swaps. */
export function verifyAtomicBuyCommitment(args:{client:PmAmmClient;network:NetworkConfig;wallet:string;markets:readonly string[];message:Uint8Array;signature:string;strategy?: "yes" | "no"; selling?: boolean;effects:[{inputMicro:string;minimumMicro:string},{inputMicro:string;minimumMicro:string},{inputMicro:string;minimumMicro:string}]}){
  assertDevnetSendAllowed(args.network);const {client}=args;
  if(client.programId.toBase58()!==args.network.programId||client.collateralMint.toBase58()!==args.network.collateralMint||args.message.length>1167||args.effects.some(effect=>!(args.selling ? /^[1-9][0-9]{0,19}$/ : /^[1-9][0-9]{0,8}$/).test(effect.inputMicro)||! /^[1-9][0-9]{0,19}$/.test(effect.minimumMicro)))throw new Error("Invalid atomic commitment");
  const message=VersionedMessage.deserialize(args.message);
  if(message.version!=="legacy"||message.header.numRequiredSignatures!==1||message.staticAccountKeys[0]?.toBase58()!==args.wallet||!Buffer.from(message.serialize()).equals(Buffer.from(args.message)))throw new Error("Unsupported atomic signing configuration");
  verifyWalletMessageSignature(args.wallet,args.message,args.signature);
  const wallet=new PublicKey(args.wallet),markets=args.markets.map(market=>new PublicKey(market)) as [PublicKey,PublicKey,PublicKey];
  const expectedMints=markets.flatMap(market=>[client.yesMint(market),client.noMint(market)]),expectedAtas=expectedMints.map(mint=>createAssociatedTokenAccountIdempotentInstruction(wallet,getAssociatedTokenAddressSync(mint,wallet),wallet,mint));
  const created=new Set<string>(),swaps=new Set<number>();
  for(const ix of message.compiledInstructions){
    const program=message.staticAccountKeys[ix.programIdIndex];if(program?.equals(ComputeBudgetProgram.programId))continue;
    const keys=ix.accountKeyIndexes.map(index=>message.staticAccountKeys[index]);
    if(program?.equals(ASSOCIATED_TOKEN_PROGRAM_ID)){
      const candidate=expectedAtas.find(item=>item.keys.length===keys.length&&item.keys.every((key,index)=>keys[index]?.equals(key.pubkey))&&Buffer.from(ix.data).equals(item.data));
      const address=candidate?.keys[1]?.pubkey.toBase58();if(args.selling||!address||created.has(address)||swaps.size)throw new Error("Unsupported atomic account setup");created.add(address);continue;
    }
    if(!program?.equals(client.programId))throw new Error("Unsupported atomic instruction");
    const leg=markets.findIndex(market=>keys[1]?.equals(market));if(leg<0||swaps.has(leg)||keys[0]?.toBase58()!==args.wallet||keys[2]?.toBase58()!==args.network.collateralMint||keys[3]?.equals(client.yesMint(markets[leg]!))!==true||keys[4]?.equals(client.noMint(markets[leg]!))!==true)throw new Error("Atomic swap identity mismatch");
    const expected=args.effects[leg]!,decoded=(client.program.coder.instruction as BorshInstructionCoder).decode(Buffer.from(ix.data)) as {name:string;data:Record<string,unknown>}|null;
    if(!decoded||decoded.name!=="swap"||Object.keys(decoded.data.direction as object??{}).join()!==(args.selling ? (args.strategy === "yes" ? "yesToUsdc" : "noToUsdc") : (args.strategy === "yes" ? "usdcToYes" : "usdcToNo"))||String(decoded.data.amountIn)!==expected.inputMicro||String(decoded.data.minOutput)!==expected.minimumMicro)throw new Error("Atomic swap limits mismatch");swaps.add(leg);
  }
  if(swaps.size!==3)throw new Error("Expected exactly three committed outcome swaps");
  return {signature:args.signature,messageHash:createHash("sha256").update(args.message).digest("hex"),effects:args.effects.map((effect,leg)=>({...effect,leg,mint:(args.strategy === "yes" ? client.yesMint(markets[leg]!) : client.noMint(markets[leg]!)).toBase58()})),createdAccounts:[...created]};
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
