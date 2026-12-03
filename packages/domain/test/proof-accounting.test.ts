import test from "node:test";
import assert from "node:assert/strict";
import { proofFundingReady, proofQuoteGapPpb, proofQuoteMicro, reconcileProofReceipt, verifyProofEffects, type ProofBalances, type ProofEffects, type ProofReceipt } from "../src/proof-accounting.js";
const balances = (): ProofBalances => ({ decimals: 6, slot: "10", wallets: { trader: { lamports: "1000", tokens: { c: "100", n: "0", y: "0", n2: "0" }, nonAssociated: {} }, creator: { lamports: "1000", tokens: { c: "0", n: "0", y: "0", n2: "0" }, nonAssociated: {} } }, accounts: { vault: { owner: "pool", mint: "c", amount: "0" }, dao: { owner: "dao", mint: "c", amount: "0" }, fee: { owner: "creator", mint: "c", amount: "0" } } });
const effects: ProofEffects = { kind: "swaps", collateralMint: "c", swaps: [{ wallet: "trader", mint: "n", inputMicro: "100", minimumMicro: "150", quotedOutputMicro: "160", quotedFeeMicro: "2", vault: "vault", dao: "dao", creator: "fee" }] };
function fixture() {
 const before = balances(), after = structuredClone(before); after.slot = "12";
 after.wallets.trader!.tokens.c = "0"; after.wallets.trader!.tokens.n = "155"; after.wallets.trader!.lamports = "995";
 after.wallets.creator!.tokens.c = "1"; after.accounts.vault!.amount = "98"; after.accounts.dao!.amount = "1"; after.accounts.fee!.amount = "1";
 const receipt: ProofReceipt = { decimals: 6, signature: "signature", slot: "11", failed: false, feePayer: "trader", feeLamports: "5", solDeltas: { trader: "-5", creator: "0" }, tokenDeltas: { trader: { c: "-100", n: "155" }, creator: { c: "1" } }, accountDeltas: { vault: "98", dao: "1", fee: "1" } };
 return { before, after, receipt };
}
test("swap proof checks actual output floors, input conservation, fee accounts and independent SOL/token reads", () => {
 const f = fixture(); const result = reconcileProofReceipt(f.before, f.after, f.receipt, effects);
 assert.equal(result[0]?.outputMicro, "155"); assert.equal(result[0]?.transferredFeeMicro, "2"); assert.equal(result[0]?.gapPpb, "31250000");
 const low = structuredClone(f.after); low.wallets.trader!.tokens.n = "149";
 assert.throws(() => verifyProofEffects(effects, f.before, low), /minimum/);
 assert.throws(() => reconcileProofReceipt(f.before, f.after, { ...f.receipt, solDeltas: { trader: "-6" } }, effects), /SOL/);
 assert.throws(() => reconcileProofReceipt(f.before, f.after, { ...f.receipt, accountDeltas: { ...f.receipt.accountDeltas, fee: "2" } }, effects), /fee\/vault/);
 const changed = structuredClone(f.after); changed.wallets.trader!.tokens.y = "1";
 assert.throws(() => verifyProofEffects(effects, f.before, changed), /Unexpected/);
 const fee = structuredClone(f.after); fee.accounts.fee!.amount = "0";
 assert.throws(() => verifyProofEffects(effects, f.before, fee), /conserve/);
});
test("atomic swaps count shared fee destinations once and enforce every leg's floor", () => {
 const before = balances(), after = structuredClone(before);
 before.wallets.trader!.tokens.c = "200"; before.accounts.vault2 = { owner: "pool2", mint: "c", amount: "0" };
 after.wallets.trader!.tokens.c = "0"; after.wallets.trader!.tokens.n = "155"; after.wallets.trader!.tokens.n2 = "155"; after.wallets.creator!.tokens.c = "2";
 after.accounts.vault!.amount = "98"; after.accounts.vault2 = { owner: "pool2", mint: "c", amount: "98" }; after.accounts.dao!.amount = "2"; after.accounts.fee!.amount = "2";
 if (effects.kind !== "swaps") throw Error();
 const atomic: ProofEffects = { ...effects, swaps: [effects.swaps[0]!, { ...effects.swaps[0]!, mint: "n2", vault: "vault2" }] };
 assert.equal(verifyProofEffects(atomic, before, after).length, 2);
 after.wallets.trader!.tokens.n2 = "1"; assert.throws(() => verifyProofEffects(atomic, before, after), /minimum/);
});
test("claim proof burns the entire YES/NO wallet balance and requires exact winning collateral", () => {
 const before = balances(), after = structuredClone(before); before.wallets.trader!.tokens.y = "20"; before.wallets.trader!.tokens.n = "30";
 after.wallets.trader!.tokens.c = "130";
 const claim: ProofEffects = { kind: "claim", wallet: "trader", collateralMint: "c", yesMint: "y", noMint: "n", winningSide: "no" };
 assert.deepEqual(verifyProofEffects(claim, before, after), []);
 after.wallets.trader!.tokens.y = "1"; assert.throws(() => verifyProofEffects(claim, before, after), /Unexpected/);
 after.wallets.trader!.tokens.y = "0"; before.wallets.trader!.nonAssociated.n = "1";
 assert.throws(() => verifyProofEffects(claim, before, after), /account scope/);
});
test("failed transactions prove token rollback and separately charged fees; mismatched observation slots fail", () => {
 const before = balances(), after = structuredClone(before); after.slot = "12"; after.wallets.trader!.lamports = "995";
 const receipt: ProofReceipt = { decimals: 6, signature: "failure", slot: "11", failed: true, feePayer: "trader", feeLamports: "5", solDeltas: { trader: "-5" }, tokenDeltas: {}, accountDeltas: {} };
 assert.deepEqual(reconcileProofReceipt(before, after, receipt, effects), []);
 assert.throws(() => reconcileProofReceipt({ ...before, slot: "12" }, after, receipt, effects), /bracket/);
 after.wallets.trader!.tokens.n = "1"; assert.throws(() => reconcileProofReceipt(before, after, receipt, effects), /token/);
});
test("quote gaps and funding gates preserve integer units and do not reimpose a consumed initial budget", () => {
 assert.equal(proofQuoteMicro(123.9), "123"); assert.throws(() => proofQuoteMicro(Number.MAX_SAFE_INTEGER * 2));
 assert.equal(proofQuoteGapPpb("3", "2"), "333333334");
 assert.equal(proofFundingReady([{ solLamports: 1_000_000_000n, musdcMicro: 400_000_000n }, { solLamports: 50_000_000n, musdcMicro: 25_000_000n }]), true);
 assert.equal(proofFundingReady([{ solLamports: 0n, musdcMicro: 400_000_000n }, { solLamports: 50_000_000n, musdcMicro: 25_000_000n }]), false);
 assert.equal(proofFundingReady([{ solLamports: 100_000_000n, musdcMicro: 0n }, { solLamports: 10_000_000n, musdcMicro: 0n }], true), true);
});
test("creator trading their own market retains their creator fee while all external transfers reconcile", () => {
 const before = balances(), after = structuredClone(before); after.slot = "12";
 after.wallets.trader!.tokens.c = "1"; after.wallets.trader!.tokens.n = "155"; after.wallets.trader!.lamports = "995";
 after.accounts.vault!.amount = "98"; after.accounts.dao!.amount = "1";
 const self: ProofEffects = { kind: "swaps", collateralMint: "c", swaps: [{ wallet: "trader", mint: "n", inputMicro: "100", minimumMicro: "150", quotedOutputMicro: "160", quotedFeeMicro: "2", vault: "vault", dao: "dao", creator: null }] };
 const receipt: ProofReceipt = { decimals: 6, signature: "signature", slot: "11", failed: false, feePayer: "trader", feeLamports: "5", solDeltas: { trader: "-5", creator: "0" }, tokenDeltas: { trader: { c: "-99", n: "155" }, creator: {} }, accountDeltas: { vault: "98", dao: "1", fee: "0" } };
 assert.equal(reconcileProofReceipt(before, after, receipt, self)[0]?.transferredFeeMicro, "1");
 const missingDao = structuredClone(after); missingDao.accounts.dao!.amount = "0";
 assert.throws(() => verifyProofEffects(self, before, missingDao), /conserve/);
 const wrongWallet = structuredClone(after); wrongWallet.wallets.trader!.tokens.c = "2";
 assert.throws(() => verifyProofEffects(self, before, wrongWallet), /Unexpected/);
 if (self.kind !== "swaps") throw Error();
 const odd: ProofEffects = { ...self, swaps: [{ ...self.swaps[0]!, quotedFeeMicro: "3" }] };
 const oddAfter = structuredClone(after); oddAfter.accounts.vault!.amount = "97";
 assert.throws(() => verifyProofEffects(odd, before, oddAfter), /unverified rounding/);
});
test("sell proof reconciles outcome debit, collateral output, vault and external fee accounts", () => {
 const before=balances(),after=structuredClone(before);before.wallets.trader!.tokens.y='150';before.accounts.vault!.amount='100';after.slot='12';
 after.wallets.trader!.tokens.y='50';after.wallets.trader!.tokens.c='198';after.wallets.trader!.lamports='995';after.wallets.creator!.tokens.c='1';after.accounts.vault!.amount='0';after.accounts.dao!.amount='1';after.accounts.fee!.amount='1';
 const sale:ProofEffects={kind:'sale',wallet:'trader',outcomeMint:'y',collateralMint:'c',inputMicro:'100',minimumMicro:'97',quotedOutputMicro:'98',vault:'vault',dao:'dao',creator:'fee'};
 const receipt:ProofReceipt={decimals:6,signature:'s',slot:'11',failed:false,feePayer:'trader',feeLamports:'5',solDeltas:{trader:'-5',creator:'0'},tokenDeltas:{trader:{c:'98',y:'-100'},creator:{c:'1'}},accountDeltas:{vault:'-100',dao:'1',fee:'1'}};
 assert.equal(reconcileProofReceipt(before,after,receipt,sale)[0]?.outputMicro,'98');
 const bad=structuredClone(after);bad.accounts.dao!.amount='0';assert.throws(()=>verifyProofEffects(sale,before,bad),/fee/);
 const low=structuredClone(after);low.wallets.trader!.tokens.c='196';assert.throws(()=>verifyProofEffects(sale,before,low),/minimum|fee/);
 const badInput=structuredClone(after);badInput.wallets.trader!.tokens.y='51';assert.throws(()=>verifyProofEffects(sale,before,badInput),/Unexpected/);
});

test("LP withdrawal only permits positive outcome credits and no unrelated token changes", () => {
 const before=balances(), after=structuredClone(before), effect:ProofEffects={kind:"lp_withdrawal",wallet:"trader",yesMint:"y",noMint:"n",lpPosition:"lp",market:"market",shares:"10"};
 after.wallets.trader!.tokens.y="4";after.wallets.trader!.tokens.n="6";
 assert.deepEqual(verifyProofEffects(effect,before,after),[]);
 after.wallets.trader!.tokens.c="99";assert.throws(()=>verifyProofEffects(effect,before,after),/Unexpected/);
 after.wallets.trader!.tokens.c="100";after.wallets.trader!.tokens.y="0";after.wallets.trader!.tokens.n="0";assert.throws(()=>verifyProofEffects(effect,before,after),/output/);
});
