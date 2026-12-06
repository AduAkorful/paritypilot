import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol/network";

const predict = new PublicKey(PREDICT_PROGRAM_ID);
const collateral = new PublicKey(DEVNET_MUSDC_MINT);
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const associatedProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const protocolDao = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
// Instruction discriminators and account order from the installed @pm-amm/sdk 0.2.0 IDL.
const swapDiscriminator = [248, 198, 158, 145, 225, 117, 135, 200];
const claimDiscriminator = [161, 215, 24, 59, 14, 236, 242, 221];
const redeemPairDiscriminator = [157, 102, 125, 192, 31, 48, 165, 114];
// Swap directions in the order the program declares them.
const YES_TO_NO = 4, NO_TO_YES = 5;

type Terms = { wallet: string; market: string } & (
  | { action: "buy" | "reduce"; authority: string; mint: string; strategy?: "yes" | "no"; input: string; minimum: string }
  // Leaving without the sale fee: `input` tokens of `mint` leave the wallet, `minimum` pairs are redeemed for collateral.
  | { action: "redeem"; authority: string; mint: string; input: string; minimum: string }
  | { action: "claim"; yesMint: string; noMint: string }
);

export function verifyPredictTransaction(transaction: Transaction, terms: Terms) {
  const wallet = new PublicKey(terms.wallet), market = new PublicKey(terms.market);
  const derive = (seed: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode(seed), market.toBytes()], predict)[0];
  const ata = (mint: PublicKey, owner = wallet) => PublicKey.findProgramAddressSync([owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()], associatedProgram)[0];
  const yes = derive("yes_mint"), no = derive("no_mint"), vault = derive("vault");
  const [budget, ...rest] = transaction.instructions;
  const instruction = rest.pop();
  const fail = () => { throw new Error("Prepared PREDICT instructions do not match the approved terms."); };
  if (!transaction.feePayer?.equals(wallet) || !budget?.programId.equals(ComputeBudgetProgram.programId) ||
      budget.keys.length !== 0 || budget.data.length !== 5 || budget.data[0] !== 2 || budget.data.readUInt32LE(1) !== 1_400_000 ||
      !instruction?.programId.equals(predict)) return fail();
  const keyMatches = (actual: { pubkey: PublicKey }[], expected: PublicKey[]) =>
    actual.length === expected.length && expected.every((key, index) => key.equals(actual[index]!.pubkey));
  const common = [wallet, market, collateral, yes, no, vault];
  if (terms.action === "claim") {
    if (rest.length || yes.toBase58() !== terms.yesMint || no.toBase58() !== terms.noMint ||
        !keyMatches(instruction.keys, [...common, ata(yes), ata(no), ata(collateral), tokenProgram]) ||
        instruction.data.length !== 16 || !claimDiscriminator.every((byte, index) => instruction.data[index] === byte) ||
        instruction.data.readBigUInt64LE(8) !== 1n) return fail();
    return;
  }
  const authority = new PublicKey(terms.authority);
  const isYes = yes.toBase58() === terms.mint;
  const swapKeys = [...common, ata(collateral), ata(yes), ata(no), ata(collateral, protocolDao),
    authority.equals(wallet) ? predict : ata(collateral, authority), tokenProgram];
  if (terms.action === "redeem") {
    const swap = rest.pop(), pairs = BigInt(terms.minimum), swapIn = BigInt(terms.input) - pairs;
    if (rest.length || !swap?.programId.equals(predict) || (!isYes && terms.mint !== no.toBase58()) || pairs <= 0n || swapIn <= 0n ||
        !keyMatches(swap.keys, swapKeys) || swap.data.length !== 25 || !swapDiscriminator.every((byte, index) => swap.data[index] === byte) ||
        swap.data[8] !== (isYes ? YES_TO_NO : NO_TO_YES) || swap.data.readBigUInt64LE(9) !== swapIn || swap.data.readBigUInt64LE(17) !== pairs ||
        !keyMatches(instruction.keys, [...common, ata(yes), ata(no), ata(collateral), tokenProgram]) ||
        instruction.data.length !== 16 || !redeemPairDiscriminator.every((byte, index) => instruction.data[index] === byte) ||
        instruction.data.readBigUInt64LE(8) !== pairs) return fail();
    return;
  }
  if ((terms.strategy !== undefined && isYes !== (terms.strategy === "yes")) || (!isYes && terms.mint !== no.toBase58()) ||
      !keyMatches(instruction.keys, swapKeys) ||
      instruction.data.length !== 25 || !swapDiscriminator.every((byte, index) => instruction.data[index] === byte) ||
      instruction.data[8] !== (terms.action === "buy" ? (isYes ? 0 : 1) : (isYes ? 2 : 3)) ||
      instruction.data.readBigUInt64LE(9) !== BigInt(terms.input) || instruction.data.readBigUInt64LE(17) !== BigInt(terms.minimum)) return fail();
  const created = new Set<string>();
  for (const setup of rest) {
    const mint = [yes, no].find(key =>
      keyMatches(setup.keys, [wallet, ata(key), wallet, key, SystemProgram.programId, tokenProgram]));
    if (terms.action !== "buy" || !setup.programId.equals(associatedProgram) || setup.data.length !== 1 || setup.data[0] !== 1 ||
        !mint || created.has(mint.toBase58())) return fail();
    created.add(mint.toBase58());
  }
}

export function verifyPredictAtomicBuys(transaction: Transaction, legs: Array<Extract<Terms, { action: "buy" | "reduce" }>>, selling = false) {
  if (legs.length !== 3 || new Set(legs.map(leg => leg.market)).size !== 3 || legs.some(leg => leg.action !== (selling ? "reduce" : "buy"))) {
    throw new Error("Expected three distinct reviewed swaps.");
  }
  const [budget, ...instructions] = transaction.instructions;
  const swaps = instructions.slice(-3);
  const setup = instructions.slice(0, -3);
  if (!budget || swaps.length !== 3 || (selling && setup.length !== 0) || setup.some(ix => !ix.programId.equals(associatedProgram))) {
    throw new Error("Unexpected atomic basket instructions.");
  }
  const remaining = new Set(setup);
  for (const [index, leg] of legs.entries()) {
    const swap = swaps[index]!;
    const related = setup.filter(ix => ix.keys[1]?.pubkey.equals(swap.keys[7]?.pubkey ?? predict) ||
      ix.keys[1]?.pubkey.equals(swap.keys[8]?.pubkey ?? predict));
    const view = new Transaction({ feePayer: transaction.feePayer }).add(budget, ...related, swap);
    verifyPredictTransaction(view, leg);
    for (const ix of related) {
      if (!remaining.delete(ix)) throw new Error("Unexpected shared atomic account setup.");
    }
  }
  if (remaining.size) throw new Error("Unexpected atomic account setup.");
}
