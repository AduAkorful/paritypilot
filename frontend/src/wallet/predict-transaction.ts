import { ComputeBudgetProgram, PublicKey, SystemProgram, type Transaction } from "@solana/web3.js";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol/network";

const predict = new PublicKey(PREDICT_PROGRAM_ID);
const collateral = new PublicKey(DEVNET_MUSDC_MINT);
const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const associatedProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const protocolDao = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
// Instruction discriminators and account order from the installed @pm-amm/sdk 0.2.0 IDL.
const swapDiscriminator = [248, 198, 158, 145, 225, 117, 135, 200];
const claimDiscriminator = [161, 215, 24, 59, 14, 236, 242, 221];

type Terms = { wallet: string; market: string } & (
  | { action: "buy" | "reduce"; authority: string; mint: string; input: string; minimum: string }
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
  if (terms.mint !== no.toBase58() ||
      !keyMatches(instruction.keys, [...common, ata(collateral), ata(yes), ata(no), ata(collateral, protocolDao),
        authority.equals(wallet) ? predict : ata(collateral, authority), tokenProgram]) ||
      instruction.data.length !== 25 || !swapDiscriminator.every((byte, index) => instruction.data[index] === byte) ||
      instruction.data[8] !== (terms.action === "buy" ? 1 : 3) ||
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
