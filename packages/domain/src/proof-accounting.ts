/** Serialized micro-unit evidence; presentation strings are never arithmetic inputs. */
export type ProofBalances = {
  decimals: 6; slot: string; wallets: Record<string, { lamports: string; tokens: Record<string, string>; nonAssociated: Record<string, string> }>;
  accounts: Record<string, { owner: string; mint: string; amount: string } | null>;
};
export type ProofSwap = { wallet: string; mint: string; inputMicro: string; minimumMicro: string; quotedOutputMicro: string; quotedFeeMicro: string; vault: string; dao: string; creator: string | null };
export type ProofEffects =
  | { kind: "exact"; tokenDeltas: Array<{ wallet: string; mint: string; amount: string }> }
  | { kind: "swaps"; collateralMint: string; swaps: ProofSwap[] }
  | { kind: "sale"; wallet: string; outcomeMint: string; collateralMint: string; inputMicro: string; minimumMicro: string; quotedOutputMicro: string; vault: string; dao: string; creator: string }
  | { kind: "lp_withdrawal"; wallet: string; yesMint: string; noMint: string; lpPosition: string; market: string; shares: string }
  | { kind: "claim"; wallet: string; collateralMint: string; yesMint: string; noMint: string; winningSide: "yes" | "no" }
  | { kind: "sol_transfer"; sender: string; recipient: string; lamports: string };
export type ProofReceipt = { decimals: 6; slot: string; signature: string; failed: boolean; feePayer: string; feeLamports: string; tokenDeltas: Record<string, Record<string, string>>; solDeltas: Record<string, string>; accountDeltas: Record<string, string> };
const uint = (value: string) => { if (!/^\d+$/.test(value)) throw new Error("Invalid unsigned proof amount"); return BigInt(value); };
const signed = (value: string) => { if (!/^-?\d+$/.test(value)) throw new Error("Invalid proof delta"); return BigInt(value); };
const token = (s: ProofBalances, wallet: string, mint: string) => uint(s.wallets[wallet]?.tokens[mint] ?? "0");
const account = (s: ProofBalances, address: string) => uint(s.accounts[address]?.amount ?? "0");
export function proofQuoteMicro(value: number): string {
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.floor(value))) throw new Error("Unsafe quote units");
  return String(Math.floor(value));
}
export function proofQuoteGapPpb(quoted: string, actual: string): string {
  const q = uint(quoted), a = uint(actual); if (q === 0n) throw new Error("Zero quote");
  const distance = q > a ? q - a : a - q;
  return ((distance * 1_000_000_000n + q - 1n) / q).toString();
}

/** Checks the intended economics against independently observed account balances. */
export function verifyProofEffects(effects: ProofEffects, before: ProofBalances, after: ProofBalances) {
  if (before.decimals !== 6 || after.decimals !== 6) throw new Error("Proof collateral/outcome units must have six decimals");
  const expected = new Map<string, bigint>();
  const add = (wallet: string, mint: string, delta: bigint) => { const key = JSON.stringify([wallet, mint]); expected.set(key, (expected.get(key) ?? 0n) + delta); };
  const measurements: Array<{ outputMicro: string; inputMicro: string; vaultIncreaseMicro: string; transferredFeeMicro: string; creatorTransferOmitted: boolean; gapPpb: string }> = [];
  if (effects.kind === "exact") for (const d of effects.tokenDeltas) add(d.wallet, d.mint, signed(d.amount));
  if (effects.kind === "lp_withdrawal") {
    if (effects.yesMint === effects.noMint || uint(effects.shares) === 0n) throw new Error("Invalid LP withdrawal scope");
    const yes = token(after, effects.wallet, effects.yesMint) - token(before, effects.wallet, effects.yesMint);
    const no = token(after, effects.wallet, effects.noMint) - token(before, effects.wallet, effects.noMint);
    if (yes < 0n || no < 0n || yes + no === 0n) throw new Error("Invalid LP withdrawal output");
    add(effects.wallet, effects.yesMint, yes); add(effects.wallet, effects.noMint, no);
  }
  if (effects.kind === "claim") {
    const yes = token(before, effects.wallet, effects.yesMint), no = token(before, effects.wallet, effects.noMint);
    if (yes + no === 0n || uint(before.wallets[effects.wallet]?.nonAssociated[effects.yesMint] ?? "0") || uint(before.wallets[effects.wallet]?.nonAssociated[effects.noMint] ?? "0")) throw new Error("Full-wallet claim account scope is not supported");
    add(effects.wallet, effects.yesMint, -yes); add(effects.wallet, effects.noMint, -no);
    add(effects.wallet, effects.collateralMint, effects.winningSide === "yes" ? yes : no);
  }
  if (effects.kind === "sale") {
    if (effects.outcomeMint === effects.collateralMint || new Set([effects.vault, effects.dao, effects.creator]).size !== 3) throw new Error("Invalid sale account identities");
    const input=uint(effects.inputMicro), output=token(after,effects.wallet,effects.collateralMint)-token(before,effects.wallet,effects.collateralMint);
    if (input === 0n || output <= 0n || output < uint(effects.minimumMicro)) throw new Error("Sale output is below its committed minimum");
    if (after.accounts[effects.vault]?.mint !== effects.collateralMint) throw new Error("Sale collateral vault mint mismatch");
    const gross=account(before,effects.vault)-account(after,effects.vault),fee=gross-output;
    if (gross <= 0n || fee < 0n || fee !== gross*200n/10_000n) throw new Error("Sale fee or vault change is invalid");
    let fees=0n;
    for (const [address,expectedFee] of [[effects.dao,fee/2n],[effects.creator,fee-fee/2n]] as const) {
      const row=after.accounts[address],delta=account(after,address)-account(before,address);
      if (!row || row.mint!==effects.collateralMint || row.owner===effects.wallet || delta!==expectedFee) throw new Error("Invalid sale fee account or split");
      fees+=delta; if (before.wallets[row.owner]) add(row.owner,effects.collateralMint,delta);
    }
    if (fees!==fee) throw new Error("Sale fee transfers do not conserve collateral");
    add(effects.wallet,effects.outcomeMint,-input); add(effects.wallet,effects.collateralMint,output);
    measurements.push({outputMicro:output.toString(),inputMicro:effects.inputMicro,vaultIncreaseMicro:(-gross).toString(),transferredFeeMicro:fee.toString(),creatorTransferOmitted:false,gapPpb:proofQuoteGapPpb(effects.quotedOutputMicro,output.toString())});
  }
  if (effects.kind === "swaps") {
    const feeAccounts = new Set<string>(), vaults = new Set<string>(), outputs = new Set<string>();
    let totalTransferred = 0n;
    for (const swap of effects.swaps) {
      if (vaults.has(swap.vault) || outputs.has(`${swap.wallet}:${swap.mint}`)) throw new Error("Duplicate swap market in proof");
      vaults.add(swap.vault); outputs.add(`${swap.wallet}:${swap.mint}`);
      const output = token(after, swap.wallet, swap.mint) - token(before, swap.wallet, swap.mint);
      if (output <= 0n || output < uint(swap.minimumMicro)) throw new Error("Output is below its committed minimum");
      if (after.accounts[swap.vault]?.mint !== effects.collateralMint) throw new Error("Collateral vault mint mismatch");
      const input = uint(swap.inputMicro), vaultDelta = account(after, swap.vault) - account(before, swap.vault);
      const fee = input - vaultDelta, quotedFee = uint(swap.quotedFeeMicro);
      if (input === 0n || fee < 0n || fee !== quotedFee) throw new Error("Observed fees disagree with quoted input");
      // The deployed protocol splits its fee equally; when the signer is the creator,
      // the SDK omits the self-transfer. Odd fees need independently verified rounding.
      if (!swap.creator && fee % 2n !== 0n) throw new Error("Self-creator fee split has unverified rounding");
      const retainedCreatorFee = swap.creator ? 0n : fee / 2n, transferredFee = fee - retainedCreatorFee;
      totalTransferred += transferredFee; feeAccounts.add(swap.dao); if (swap.creator) feeAccounts.add(swap.creator);
      add(swap.wallet, swap.mint, output); add(swap.wallet, effects.collateralMint, -input + retainedCreatorFee);
      measurements.push({ outputMicro: output.toString(), inputMicro: swap.inputMicro, vaultIncreaseMicro: vaultDelta.toString(), transferredFeeMicro: transferredFee.toString(), creatorTransferOmitted: swap.creator === null, gapPpb: proofQuoteGapPpb(swap.quotedOutputMicro, output.toString()) });
    }
    let observedFees = 0n;
    for (const address of feeAccounts) {
      if (vaults.has(address)) throw new Error("Fee account overlaps a vault");
      const delta = account(after, address) - account(before, address), row = after.accounts[address];
      if (delta < 0n || !row || row.mint !== effects.collateralMint) throw new Error("Invalid fee-account observation");
      observedFees += delta;
      if (before.wallets[row.owner]) add(row.owner, effects.collateralMint, delta);
    }
    if (observedFees !== totalTransferred) throw new Error("Vault and fee transfers do not conserve collateral input");
  }
  for (const wallet of Object.keys(before.wallets)) {
    if (!after.wallets[wallet]) throw new Error("Missing wallet observation");
    for (const mint of new Set([...Object.keys(before.wallets[wallet]!.tokens), ...Object.keys(after.wallets[wallet]!.tokens)])) {
      if (token(after, wallet, mint) - token(before, wallet, mint) !== (expected.get(JSON.stringify([wallet, mint])) ?? 0n)) throw new Error("Unexpected wallet token change");
    }
  }
  return measurements;
}

/** Finalized metadata must agree with separate pre/post wallet and fee-account reads. */
export function reconcileProofReceipt(before: ProofBalances, after: ProofBalances, receipt: ProofReceipt, effects: ProofEffects) {
  if (receipt.decimals !== 6) throw new Error("Receipt units must have six decimals");
  if (uint(before.slot) > uint(receipt.slot) || uint(after.slot) < uint(receipt.slot)) throw new Error("Proof observations do not bracket the transaction");
  for (const wallet of Object.keys(before.wallets)) {
    const post = after.wallets[wallet]; if (!post) throw new Error("Missing post wallet");
    const sol = uint(post.lamports) - uint(before.wallets[wallet]!.lamports);
    if (sol !== signed(receipt.solDeltas[wallet] ?? "0")) throw new Error("Independent SOL balances disagree with receipt");
    for (const mint of new Set([...Object.keys(before.wallets[wallet]!.tokens), ...Object.keys(post.tokens), ...Object.keys(receipt.tokenDeltas[wallet] ?? {})])) {
      const change = token(after, wallet, mint) - token(before, wallet, mint);
      if (change !== signed(receipt.tokenDeltas[wallet]?.[mint] ?? "0") || (receipt.failed && change !== 0n)) throw new Error("Independent token balances disagree with receipt");
    }
    let expectedSol = wallet === receipt.feePayer ? -uint(receipt.feeLamports) : 0n;
    if (!receipt.failed && effects.kind === "sol_transfer") {
      if (wallet === effects.sender) expectedSol -= uint(effects.lamports);
      if (wallet === effects.recipient) expectedSol += uint(effects.lamports);
      if (sol !== expectedSol) throw new Error("Funding transfer is not reconciled");
    }
    if (receipt.failed && sol !== expectedSol) throw new Error("Failed transaction changed more than its network fee");
  }
  for (const address of Object.keys(before.accounts)) if (account(after, address) - account(before, address) !== signed(receipt.accountDeltas[address] ?? "0")) throw new Error("Independent fee/vault balances disagree with receipt");
  if (receipt.failed) return [];
  return verifyProofEffects(effects, before, after);
}

export function proofFundingReady(balances: Array<{ solLamports: bigint; musdcMicro: bigint | null }>, started = false): boolean {
  if (balances.length !== 2) return false;
  return started
    ? balances[0]!.solLamports >= 20_000_000n && balances[1]!.solLamports >= 5_000_000n
    : balances[0]!.solLamports >= 1_000_000_000n && balances[1]!.solLamports >= 50_000_000n && (balances[0]!.musdcMicro ?? 0n) >= 400_000_000n && (balances[1]!.musdcMicro ?? 0n) >= 25_000_000n;
}

export function summarizeProofGaps(gaps: readonly string[]) {
  const values = gaps.map(uint);
  return { sampleCount: values.length, maxObservedGapPpb: values.length ? values.reduce((max, value) => value > max ? value : max, 0n).toString() : null };
}
