import assert from "node:assert/strict";
import test from "node:test";
import type { PmAmmClient } from "@pm-amm/sdk";
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { classifySettlement } from "@paritypilot/domain";
import { DEVNET_GENESIS_HASH, DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "../src/network.js";
import { readSettlementSnapshot } from "../src/settlement-read.js";

const key = () => Keypair.generate().publicKey;
function fixture() {
  const program = new PublicKey(PREDICT_PROGRAM_ID), collateral = new PublicKey(DEVNET_MUSDC_MINT);
  const group = key(), market = key(), wallet = key(), yes = key(), no = key(), authority = key();
  const groupAccount = { authority, legCount: 3, legs: [market, key(), key()], resolved: true, winningLeg: 255, endTs: { toString: () => "123" } };
  const marketAccount = { group, authority, endTs: { toString: () => "123" }, collateralMint: collateral, yesMint: yes, noMint: no, resolved: true, winningSide: 2 };
  const mintData = Buffer.alloc(MintLayout.span); mintData[44] = 6; mintData[45] = 1;
  const info = (owner: PublicKey, data: Buffer) => ({ owner, data, executable: false, lamports: 1, rentEpoch: 0 });
  const tokenData = (mint: PublicKey, owner: PublicKey, amount: bigint) => { const data = Buffer.alloc(AccountLayout.span); mint.toBuffer().copy(data, 0); owner.toBuffer().copy(data, 32); data.writeBigUInt64LE(amount, 64); data[108] = 1; return data; };
  const yesRows = [{ pubkey: getAssociatedTokenAddressSync(yes, wallet), account: info(TOKEN_PROGRAM_ID, tokenData(yes, wallet, 2n)) }];
  const noRows = [{ pubkey: getAssociatedTokenAddressSync(no, wallet), account: info(TOKEN_PROGRAM_ID, tokenData(no, wallet, 7n)) }];
  const connection = {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getMultipleAccountsInfoAndContext: async () => ({ context: { slot: 42 }, value: [info(program, Buffer.from([1])), info(program, Buffer.from([2])), info(TOKEN_PROGRAM_ID, mintData), info(TOKEN_PROGRAM_ID, mintData)] }),
    getTokenAccountsByOwner: async (_wallet: PublicKey, filter: { mint: PublicKey }) => ({ context: { slot: 42 }, value: filter.mint.equals(yes) ? yesRows : noRows }),
  };
  const client = { connection, programId: program, collateralMint: collateral, yesMint: () => yes, noMint: () => no, program: { coder: { accounts: { decode: (name: string) => name === "groupMarket" ? groupAccount : marketAccount } } } };
  const network = { cluster: "devnet", rpcUrl: "https://api.devnet.solana.com", programId: PREDICT_PROGRAM_ID, collateralMint: DEVNET_MUSDC_MINT };
  const args = { client: client as unknown as PmAmmClient, network, group, market, wallet, legIndex: 0 as const, claim: { kind: "none" as const } };
  return { args, connection, groupAccount, marketAccount, yesRows, noRows, tokenData, info, wallet, yes, no, program, mintData };
}

test("reads verified group, mints and full account balances at one slot", async () => {
  const { args } = fixture();
  const snapshot = await readSettlementSnapshot(args);
  assert.deepEqual(snapshot.group, { kind: "cancelled" });
  assert.equal(snapshot.yesBalance?.amount, 2n);
  assert.equal(snapshot.noBalance?.amount, 7n);
  assert.equal(snapshot.minContextSlot, 42n);
  assert.equal(classifySettlement(snapshot, snapshot.observedAtUnix, 5).status, "claim_candidate");
});

test("rejects non-associated positive balances instead of claiming full-wallet coverage", async () => {
  const f = fixture();
  f.noRows.push({ pubkey: key(), account: f.info(TOKEN_PROGRAM_ID, f.tokenData(f.no, f.wallet, 1n)) });
  await assert.rejects(readSettlementSnapshot(f.args), /Non-associated/);
});

test("rejects different context slots and wrong token ownership", async () => {
  const f = fixture();
  f.connection.getTokenAccountsByOwner = async () => ({ context: { slot: 43 }, value: [] });
  await assert.rejects(readSettlementSnapshot(f.args), /different context slots/);
  const g = fixture();
  g.noRows[0]!.account = g.info(TOKEN_PROGRAM_ID, g.tokenData(g.no, key(), 7n));
  await assert.rejects(readSettlementSnapshot(g.args), /owner, mint, or state/);
});

test("rejects wrong cluster identity, membership, collateral and mint layouts", async () => {
  const f = fixture();
  f.connection.getGenesisHash = async () => "mainnet";
  await assert.rejects(readSettlementSnapshot(f.args), /genesis/);
  const g = fixture();
  g.groupAccount.legs[0] = key();
  await assert.rejects(readSettlementSnapshot(g.args), /membership/);
  const h = fixture();
  h.marketAccount.collateralMint = key();
  await assert.rejects(readSettlementSnapshot(h.args), /collateral/);
  const j = fixture();
  j.mintData[44] = 9;
  await assert.rejects(readSettlementSnapshot(j.args), /decimals/);
});

test("missing token accounts mean zero only after a successful full-owner query", async () => {
  const f = fixture();
  f.yesRows.length = 0; f.noRows.length = 0;
  const snapshot = await readSettlementSnapshot(f.args);
  assert.equal(snapshot.yesBalance?.amount, 0n);
  assert.equal(snapshot.noBalance?.amount, 0n);
  assert.equal(classifySettlement(snapshot, snapshot.observedAtUnix, 5).status, "no_winning_balance");
});

test("retries the whole snapshot after mixed slots and never combines batches", async () => {
  const f = fixture();
  let batches = 0;
  const original = f.connection.getMultipleAccountsInfoAndContext;
  f.connection.getMultipleAccountsInfoAndContext = async () => { batches += 1; return original(); };
  const tokens = f.connection.getTokenAccountsByOwner;
  f.connection.getTokenAccountsByOwner = async (wallet, filter) => {
    const response = await tokens(wallet, filter);
    return { ...response, context: { slot: batches === 1 ? 41 : 42 } };
  };
  const snapshot = await readSettlementSnapshot(f.args);
  assert.equal(batches, 2);
  assert.equal(snapshot.minContextSlot, 42n);
  assert.equal(snapshot.noBalance?.amount, 7n);
});

test("finalized monitoring shows all non-ATA holdings while leaving strict claim reads blocked", async () => {
  const { readSettlementMonitoringSnapshot } = await import("../src/settlement-read.js");
  const f = fixture();
  f.noRows.push({ pubkey: key(), account: f.info(TOKEN_PROGRAM_ID, f.tokenData(f.no, f.wallet, 3n)) });
  const configs: string[] = [];
  const accounts = f.connection.getMultipleAccountsInfoAndContext;
  const tokens = f.connection.getTokenAccountsByOwner;
  f.args.client.connection.getMultipleAccountsInfoAndContext = async (_keys, config) => { configs.push(typeof config === "object" ? String(config.commitment) : String(config)); return accounts(); };
  f.args.client.connection.getTokenAccountsByOwner = async (wallet, filter, config) => { configs.push(typeof config === "object" ? String(config.commitment) : String(config)); return tokens(wallet, filter as { mint: PublicKey }); };
  const result = await readSettlementMonitoringSnapshot(f.args);
  assert.equal(result.commitment, "finalized"); assert.deepEqual(configs, ["finalized", "finalized", "finalized"]);
  assert.equal(result.snapshot.noBalance?.amount, 10n); assert.equal(result.accounts.no.nonAssociatedAmount.amount, 3n);
  assert.deepEqual(result.claimBlockers, ["non_associated_holdings"]);
  await assert.rejects(readSettlementSnapshot(f.args), /Non-associated/);
});
test("monitoring includes frozen balances, flags them and does not trust wrong token owners", async () => {
  const { readSettlementMonitoringSnapshot } = await import("../src/settlement-read.js");
  const f = fixture(); f.noRows[0]!.account.data[108] = 2;
  const result = await readSettlementMonitoringSnapshot(f.args);
  assert.equal(result.snapshot.noBalance?.amount, 7n); assert.equal(result.accounts.no.frozenAccounts, 1);
  assert.ok(result.claimBlockers.includes("frozen_outcome_account"));
  await assert.rejects(readSettlementSnapshot(f.args), /state mismatch/);
  f.noRows[0]!.account = f.info(TOKEN_PROGRAM_ID, f.tokenData(f.no, key(), 7n));
  await assert.rejects(readSettlementMonitoringSnapshot(f.args), /owner, mint, or state/);
});
