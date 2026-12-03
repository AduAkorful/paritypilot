import { expect, test } from "@playwright/test";
import { Keypair } from "@solana/web3.js";

const backend = "http://127.0.0.1:42171";
const address = () => Keypair.generate().publicKey.toBase58();

test("Positions names and groups baskets by verified next action, and Activity filters loaded receipts", async ({ page }) => {
  const group = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  const recoveryMarkets = [address(), address(), address()];
  const claimMarkets = [address(), address(), address()];
  const openMarkets = [address(), address(), address()];
  const doneMarkets = [address(), address(), address()];
  const makeBasket = (id: string, markets: string[], status: "empty" | "partial" | "complete") => ({
    id, groupAddress: group, groupName: `${id} event`, createdAtUnix: 1796120430, budgetMicro: "5000000", version: 1, status,
    basket: { id, wallet: "unused", acknowledged: true, stopped: false, legs: markets.map((address, index) => ({
      address, status: status === "partial" && index === 0 || status === "complete" ? "reconciled" : "ready",
      attemptId: status === "empty" || status === "partial" && index > 0 ? null : `${id}-attempt`,
      quoteId: status === "empty" || status === "partial" && index > 0 ? null : `${id}-quote`,
      signature: status === "empty" || status === "partial" && index > 0 ? null : `${id}-signature`,
      acquiredMicro: status === "empty" || status === "partial" && index > 0 ? null : "1000000",
    })) },
  });
  const position = (market: string, index: number, basketId: string, options: { claim?: boolean; done?: boolean } = {}) => ({
    market, group, legIndex: index, label: `Outcome ${index + 1}`, groupName: "Reviewable Event", sources: [],
    lifecycle: options.done ? "resolved" : "active", settlementStatus: options.claim ? "claim_candidate" : "pending_resolution",
    observedAtUnix: 1796120430, claimable: options.claim ? { amount: "1000000", decimals: 6, symbol: "mUSDC" } : null,
    claimBlockers: [], latestClaim: null,
    holdings: ["no", "yes"].map((side, holdingIndex) => ({
      mint: `${market}-${side}`, side, slot: "100", status: "matched",
      quantity: { amount: options.done || holdingIndex === 1 ? "0" : "1000000", decimals: 6, symbol: "OUTCOME" }, remainingCost: null,
      attribution: holdingIndex === 0 && !options.done ? [{ basketId, quantity: { amount: "1000000", decimals: 6, symbol: "OUTCOME" }, remainingCost: null }] : [],
    })),
    recordedProceeds: null, recordedRealizedResult: null, liquidationValue: null, ledgerCoverage: "provided_receipts_only", receipts: 1, ledgerIssues: 0,
  });
  const baskets = [makeBasket("recovery", recoveryMarkets, "partial"), makeBasket("claim", claimMarkets, "complete"),
    makeBasket("open", openMarkets, "empty"), makeBasket("done", doneMarkets, "complete")];
  const markets = [
    position(claimMarkets[0]!, 0, "claim", { claim: true }),
    ...doneMarkets.map((market, index) => position(market, index, "done", { done: true })),
  ];
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.route(`${backend}/wallet/portfolio`, async route => {
    const request = route.request().postDataJSON() as { action?: string };
    const wallet = route.request().headers()["x-wallet-public-key"];
    const body = request.action === "positions" ? {
      wallet, asOfUnix: 1796120430, markets, baskets, nextMarketCursor: null, nextBasketCursor: null,
      coverage: { inventorySlot: "100", inventoryUnavailable: false, truncated: false, unmatchedMintCount: 0, historyIncomplete: true }, walletTotals: null,
    } : {
      wallet, entries: [
        { signature: "buy-signature", explorerUrl: "https://explorer.solana.com/tx/buy-signature?cluster=devnet", slot: "100", transactionIndex: 0,
          markets: [claimMarkets[0]], outcome: "success", walletFeeLamports: "5000", trade: { kind: "buy", mint: "outcome", quantityMicro: "1000000", collateralMicro: "1000000" }, claim: null, evidence: "verified" },
        { signature: "sell-signature", explorerUrl: "https://explorer.solana.com/tx/sell-signature?cluster=devnet", slot: "101", transactionIndex: 0,
          markets: [claimMarkets[0]], outcome: "success", walletFeeLamports: "5000", trade: { kind: "sell", mint: "outcome", quantityMicro: "500000", collateralMicro: "450000" }, claim: null, evidence: "verified" },
        { signature: "claim-signature", explorerUrl: "https://explorer.solana.com/tx/claim-signature?cluster=devnet", slot: "102", transactionIndex: 0,
          markets: [claimMarkets[0]], outcome: "success", walletFeeLamports: "5000", trade: null,
          claim: { yesMint: "yes", noMint: "no", winningSide: "no", yesBurnMicro: "0", noBurnMicro: "1000000", collateralMicro: "1000000" }, evidence: "verified" },
      ], nextCursor: null, unresolvedAttempts: [{ id: "pending-attempt", kind: "trade", market: claimMarkets[0], signature: "pending-signature", state: "unknown", legIndex: 0 }],
      unresolvedTruncated: false, coverage: "provided_receipts_only", historyIncomplete: true, walletTotals: null,
    };
    await route.fulfill({ headers: { "access-control-allow-origin": "http://127.0.0.1:42172" }, json: body });
  });

  await page.goto("/wallet");
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();
  await page.goto("/positions");
  await expect(page.getByRole("heading", { name: "Basket status" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Needs attention 1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ready to claim 1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open 1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Complete 1" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "claim event" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Claim Outcome 1 →" })).toBeVisible();
  await page.goto("/activity");
  await page.getByRole("button", { name: "Recovery" }).click();
  await expect(page.getByText("Recovery sale · success")).toBeVisible();
  await expect(page.getByText("Buy · success")).toHaveCount(0);
  await page.getByRole("button", { name: "Claims" }).click();
  await expect(page.getByText("Claim · success")).toBeVisible();
  await page.getByRole("button", { name: "Pending" }).click();
  await expect(page.getByText("Transaction · unknown")).toBeVisible();
});
