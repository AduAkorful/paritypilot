/**
 * Creates and resolves small Devnet markets with a chosen number of outcomes, so screens and settlement can be
 * checked on sizes nobody else happens to have open. Devnet test USDC only; the builder keypair stays local.
 *
 *   node --env-file=.env.catalog --import tsx scripts/outcome-market.ts balance
 *   node --env-file=.env.catalog --import tsx scripts/outcome-market.ts create <minutes> <price-bps> <liquidity-usdc> "<name>" "<outcome>" "<outcome>" ...
 *   node --env-file=.env.catalog --import tsx scripts/outcome-market.ts resolve <group-address> <winning-outcome-number>
 *   node --env-file=.env.catalog --import tsx scripts/outcome-market.ts fund <wallet-address> <sol> <test-usdc>
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MAX_OUTCOMES, MIN_OUTCOMES } from "@paritypilot/domain";
import { assertDevnetSendAllowed, loadNetworkConfig, openReadClient } from "@paritypilot/protocol";

const MICRO = 1_000_000;
// Opening a market and adding liquidity need more than the default 200,000 units.
const COMPUTE_LIMIT = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
const freshId = () => randomBytes(6).readUIntBE(0, 6);

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const network = loadNetworkConfig();
  const { connection, client } = openReadClient(network);
  assertDevnetSendAllowed({ ...network, genesisHash: await connection.getGenesisHash() });
  const builder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.BUILDER_KEYPAIR_PATH ?? "builder.keypair.json", "utf8"))));
  const send = async (label: string, instructions: TransactionInstruction[]) => {
    // Confirmation is polled: the RPC used here offers no reliable subscription to wait on.
    const recent = await connection.getLatestBlockhash("confirmed");
    const transaction = new Transaction({ feePayer: builder.publicKey, ...recent }).add(COMPUTE_LIMIT, ...instructions);
    transaction.sign(builder);
    const signature = await connection.sendRawTransaction(transaction.serialize());
    for (;;) {
      const status = (await connection.getSignatureStatuses([signature])).value[0];
      if (status?.err) throw new Error(`${label} failed onchain: ${JSON.stringify(status.err)}`);
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") break;
      if (await connection.getBlockHeight("confirmed") > recent.lastValidBlockHeight) throw new Error(`${label} expired before it was confirmed.`);
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    console.log(`${label}: confirmed`);
  };
  const collateralAta = getAssociatedTokenAddressSync(client.collateralMint, builder.publicKey);

  if (command === "balance") {
    const [sol, token] = await Promise.all([connection.getBalance(builder.publicKey), connection.getTokenAccountBalance(collateralAta).catch(() => null)]);
    console.log(`Builder ${builder.publicKey.toBase58()}: ${sol / 1e9} SOL, ${token?.value.uiAmountString ?? "0"} test USDC`);
    return;
  }

  if (command === "fund") {
    // Gives a wallet Devnet SOL for fees and test USDC to trade with, for trying the app with a browser wallet.
    const [address, solAmount, usdcAmount] = args;
    const to = new PublicKey(address ?? ""), lamports = Math.round(Number(solAmount) * 1e9), micro = Math.round(Number(usdcAmount) * MICRO);
    if (!PublicKey.isOnCurve(to.toBytes()) || !(lamports >= 0) || !(micro >= 0) || lamports + micro === 0) throw new Error("Usage: fund <wallet-address> <sol> <test-usdc>");
    const toAta = getAssociatedTokenAddressSync(client.collateralMint, to);
    await send(`Sent ${lamports / 1e9} SOL and ${micro / MICRO} test USDC to ${to.toBase58()}`, [
      ...(lamports > 0 ? [SystemProgram.transfer({ fromPubkey: builder.publicKey, toPubkey: to, lamports })] : []),
      ...(micro > 0 ? [createAssociatedTokenAccountIdempotentInstruction(builder.publicKey, toAta, to, client.collateralMint),
        createTransferCheckedInstruction(collateralAta, client.collateralMint, toAta, builder.publicKey, micro, 6)] : []),
    ]);
    return;
  }

  if (command === "create") {
    const [minutes, priceBps, liquidity, name, ...labels] = args;
    const duration = Number(minutes) * 60, price = Number(priceBps), amount = Math.round(Number(liquidity) * MICRO);
    if (!name || labels.length < MIN_OUTCOMES || labels.length > MAX_OUTCOMES || new Set(labels).size !== labels.length ||
        !(duration > 0) || !Number.isInteger(price) || price <= 0 || price >= 10_000 || !(amount > 0)) {
      throw new Error(`Give minutes, a price in basis points, liquidity per outcome, a name and ${MIN_OUTCOMES} to ${MAX_OUTCOMES} distinct outcomes.`);
    }
    const groupId = freshId(), marketIds = labels.map(freshId);
    const group = client.groupPda(BigInt(groupId)), endTs = Math.floor(Date.now() / 1000) + duration;
    console.log(`Creating ${group.toBase58()}`);
    await send("collateral account", [createAssociatedTokenAccountIdempotentInstruction(builder.publicKey, collateralAta, builder.publicKey, client.collateralMint)]);
    await send("group", [await client.ix.initializeGroupMarket({ authority: builder.publicKey, groupId, endTs, name, legCount: labels.length })]);
    for (const [index, label] of labels.entries()) {
      const market = client.marketPda(BigInt(marketIds[index]!));
      await send(`outcome ${index + 1} market`, [await client.ix.initializeMarket({ authority: builder.publicKey, marketId: marketIds[index]!, endTs, name: label, initialPriceBps: price, collateralMint: client.collateralMint })]);
      await send(`outcome ${index + 1} liquidity`, [await client.ix.depositLiquidity({ signer: builder.publicKey, market, amount, collateralMint: client.collateralMint })]);
      await send(`outcome ${index + 1} attach`, [await client.ix.attachLegToGroup({ authority: builder.publicKey, group, market, legIndex: index })]);
    }
    console.log(`Created ${group.toBase58()} with ${labels.length} outcomes, trading ends ${new Date(endTs * 1000).toISOString()}`);
    return;
  }

  if (command === "resolve") {
    const group = new PublicKey(args[0] ?? ""), winner = Number(args[1]) - 1;
    const account = await client.fetchGroup(group);
    if (!account || !account.authority.equals(builder.publicKey)) throw new Error("This group was not created by the builder key.");
    if (!Number.isInteger(winner) || winner < 0 || winner >= account.legCount) throw new Error(`Name the winner by its number, 1 to ${account.legCount}.`);
    if (!account.resolved) await send("winner", [await client.ix.resolveGroup({ authority: builder.publicKey, group, winningLeg: winner })]);
    for (const [index, market] of account.legs.slice(0, account.legCount).entries()) {
      if (!(await client.fetchMarket(market))?.resolved) await send(`outcome ${index + 1} settled`, [await client.ix.resolveGroupLeg({ group, market, legIndex: index })]);
    }
    console.log(`Resolved ${group.toBase58()}: outcome ${winner + 1} won.`);
    return;
  }
  throw new Error("Use balance, create or resolve.");
}

main().catch(error => { console.error(String(error instanceof Error ? error.message : error).replace(/https?:\/\/\S+/g, "[rpc]")); process.exitCode = 1; });
