import { expect, test } from "@playwright/test";

const backend = "http://127.0.0.1:42171";

test("scanner reports unavailable source data and all send modes stay disabled", async ({ page, request }) => {
  const live = await request.get(`${backend}/live`);
  expect(live.ok()).toBe(true);
  const readiness = await request.get(`${backend}/ready`);
  expect(readiness.status()).toBe(503);
  expect(await readiness.json()).toEqual({ ready: false, reason: "catalog_unpublished" });
  expect(await (await request.get(`${backend}/capabilities`)).json()).toEqual({ manualTrade: false, claims: false, atomic: false });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Opportunity scanner" })).toBeVisible();
  await expect(page.getByText("Market data is unavailable.")).toBeVisible();
  for (const budget of ["5", "25"]) {
    const button = page.getByRole("button", { name: `${budget}.000000 mUSDC`, exact: true });
    const read = page.waitForResponse(response => response.url() === `${backend}/catalog?budget=${budget}000000`);
    await button.click();
    expect((await read).ok()).toBe(true);
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
});

test("Guest restores after reload and signs the PostgreSQL-backed activity query", async ({ page }) => {
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());

  await page.goto("/wallet");
  await page.getByRole("button", { name: "Try Phantom" }).click();
  await expect(page.getByText("Phantom is not available in this browser.")).toBeVisible();
  await page.getByRole("button", { name: "Create a Devnet wallet" }).click();
  await expect(page.getByRole("heading", { name: "The guest key is in this browser" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "The guest key is in this browser" })).toBeVisible();

  const signedRead = page.waitForResponse(response => response.url() === `${backend}/wallet/portfolio` && response.request().method() === "POST");
  await page.goto("/activity");
  expect((await signedRead).status()).toBe(200);
  await expect(page.getByText("No finalized signature")).toBeVisible();
});

test("mobile visitors keep their selected budget from the scanner to a reviewed market", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const group = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  const authority = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
  const sizeReads: Array<string | null> = [];
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.route(`${backend}/catalog**`, async route => {
    const url = new URL(route.request().url());
    const now = Math.floor(Date.now() / 1000);
    const budget = url.searchParams.get("budget") ?? "10000000";
    const row = {
      groupAddress: group, name: "Controlled browser fixture", authority, source: "controlled_demo", lane: "short_expiry_demo",
      approvalStatus: "approved", outcomeLabels: ["Alpha", "Beta", "Gamma"], legAddresses: ["a", "b", "c"],
      reasons: [], budgetMicro: budget, protectedSurplusMicro: "500000", optimisticSurplusMicro: "600000",
      lifecycle: "active", integrityOk: true, quoteState: "fresh", quoteEligible: true, quoteValidUntilUnix: now + 5,
      priceObservedAtUnix: null, figuresAreLive: false,
    };
    if (url.pathname.endsWith("/size-analysis")) {
      sizeReads.push(url.searchParams.get("compare"));
      const scenario = { budgetMicro: budget, inputMicro: budget, strategy: "no", status: "estimate",
        protectedPayoutMicro: "25500000", protectedSurplusMicro: "500000", optimisticSurplusMicro: "600000",
        allocations: ["8000000", "8000000", "9000000"].map(inputMicro => ({ inputMicro, feeMicro: "1000", minimumOutputMicro: "12750000", expectedOutputMicro: "12800000" })) };
      await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {
        groupAddress: group, strategy: "no", slippageBps: 100, observedAtUnix: now, validUntilUnix: now + 5, slot: "50",
        scenarios: [scenario], comparison: { strategy: "yes", scenarios: [{ ...scenario, strategy: "yes", protectedSurplusMicro: "-150000" }] },
      } });
      return;
    }
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: url.pathname === "/catalog"
      ? { asOfUnix: now, lastSuccessfulRefreshUnix: now, requestedBudgetMicro: budget, connection: "current", protectedRanking: [row], executableRanking: [], groups: [row] }
      : { ...row, review: { authority, rulesSource: "https://example.com", cancellationRules: "All NO legs pay if cancelled." } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "25.000000 mUSDC" }).click();
  const link = page.getByRole("main").getByRole("link", { name: "Controlled browser fixture" });
  await expect(link).toHaveAttribute("href", `/market/${group}?budget=25000000`);
  const request = page.waitForRequest(value => value.url() === `${backend}/catalog/${group}?budget=25000000`);
  await link.click();
  await request;
  await expect(page.getByText(/Protected surplus at 25\.000000 mUSDC/)).toBeVisible();
  const size = page.getByRole("link", { name: "Choose the size" });
  await expect(size).toHaveAttribute("href", `/size/${group}?budget=25000000`);
  await size.click();
  await expect(page.getByText("Lowest payout", { exact: true })).toBeVisible();
  await expect(page.getByText("25.500000 mUSDC", { exact: true })).toBeVisible();
  await page.getByText("Compare NO and YES estimates").click();
  await expect(page.getByText("Protected surplus −0.150000 mUSDC")).toBeVisible();
  const wallet = page.getByRole("link", { name: "Choose a Devnet wallet" });
  await expect(wallet).toHaveAttribute("href", `/wallet?from=${encodeURIComponent(`/size/${group}?budget=25000000`)}`);
  await wallet.click();
  await expect(page.getByRole("button", { name: "Create a Devnet wallet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try Phantom" })).toBeVisible();
  expect(sizeReads).toEqual(["1"]);
  await page.getByRole("button", { name: "Create a Devnet wallet" }).click();
  await page.getByRole("link", { name: "Continue" }).click();
  await expect(page).toHaveURL(`/review?group=${group}&budget=25000000`);
  const acknowledgement = page.getByRole("checkbox", { name: /I understand these trades/ });
  await expect(acknowledgement).toBeVisible();
  expect(sizeReads).toEqual(["1"]);
  await acknowledgement.check();
  await page.getByText("If you stop before all three legs fill").click();
  await expect(page.getByRole("heading", { name: "After the first minimum fill" })).toBeVisible();
  const afterTwo = page.getByRole("heading", { name: "After two minimum fills" }).locator("..");
  await expect(afterTwo.getByText("If Gamma wins").locator("..")).toContainText("25.500000 mUSDC");
  expect(sizeReads).toEqual(["1", null]);
});

test("Guest funding makes a skipped Devnet SOL allotment actionable", async ({ page }) => {
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { ok: true, solSkipped: "reserve" },
  }));
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.goto("/wallet");
  await page.getByRole("button", { name: "Create a Devnet wallet" }).click();
  await expect(page.getByText(/Devnet SOL was skipped/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Solana Devnet faucet" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy wallet address" })).toBeVisible();
});

test("scanner distinguishes an empty board, quote expiry, and stale market data", async ({ page }) => {
  let phase: "empty" | "ranked" | "stale" = "empty";
  const groupAddress = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  await page.route(`${backend}/catalog?budget=10000000`, async route => {
    const now = Math.floor(Date.now() / 1000);
    const row = {
      groupAddress, name: "Reviewed quote fixture", source: "controlled_demo", lane: "short_expiry_demo",
      reasons: [], budgetMicro: "10000000", protectedSurplusMicro: "500000", optimisticSurplusMicro: "600000",
      lifecycle: "active", spendMicro: "10000000", protectedPayoutMicro: "10500000",
      quoteState: "fresh", quoteEligible: true, quoteValidUntilUnix: now + 4,
    };
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {
      asOfUnix: now, lastSuccessfulRefreshUnix: now, requestedBudgetMicro: "10000000",
      controlledGroupAddress: groupAddress, connection: phase === "stale" ? "stale" : "current", groups: phase === "empty" ? [] : [row],
      protectedRanking: phase === "empty" ? [] : [row], executableRanking: [],
    } });
  });
  await page.goto("/");
  await expect(page.getByText("No reviewed markets are listed.")).toBeVisible();
  phase = "ranked";
  const refresh = page.getByRole("button", { name: "Refresh markets" });
  const demo = page.getByRole("link", { name: "Try a live Devnet basket" });
  await refresh.click();
  await expect(demo).toBeVisible();
  await expect(page.getByText("Lowest payout", { exact: true })).toBeVisible();
  await expect(page.getByText("10.500000 mUSDC", { exact: true })).toBeVisible();
  await expect(page.getByText(/Quote expires/)).toBeVisible();
  await expect(page.getByText("No current quotes qualify at this budget.")).toBeVisible();
  await expect(demo).toHaveCount(0);
  phase = "stale";
  await refresh.click();
  await expect(page.getByText("The catalog is stale. Quotes are withheld.")).toBeVisible();
  await expect(page.getByText("Protected surplus", { exact: true })).toHaveCount(0);
});

test("an interrupted basket shows the same recorded signature after Guest reload", async ({ page }) => {
  const id = "2b05b474-39b4-4d11-8d76-3ff182cc046a";
  const groupAddress = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  const signature = "interrupted-fixture-signature";
  let reads = 0;
  let pending = true;
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.route(`${backend}/wallet/baskets`, async route => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    expect(request.postDataJSON()).toEqual({ action: "inspect", id });
    const wallet = request.headers()["x-wallet-public-key"];
    expect(request.headers()["x-wallet-signature"]).toBeTruthy();
    reads++;
    const legs = ["a", "b", "c"].map((address, index) => ({ address, status: index === 0 ? pending ? "unknown" : "reconciled" : "ready" }));
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {
      id, wallet, groupAddress, executionEnabled: false, version: pending ? 2 : 3, status: pending ? "pending" : "partial",
      basket: { id, wallet, legs, stopped: false }, recovery: "The previous transaction needs a finalized receipt.",
      attempts: [{ id: "attempt", leg: 0, state: pending ? "broadcasting" : "reconciled", signature }],
      position: { coverage: "provided_receipts_only", liquidationValue: null, observedAtUnix: Math.floor(Date.now() / 1000),
        holdings: legs.map(leg => ({ market: leg.address })), unresolved: pending,
        exposure: { remainingCost: { amount: "3000000" }, worstEstimatedPayout: { amount: "0" },
          outcomes: ["0", "8000000", "8000000"].map(amount => ({ estimatedPayout: { amount } })) } },
    } });
  });
  await page.goto("/wallet");
  await page.getByRole("button", { name: "Create a Devnet wallet" }).click();
  await expect(page.getByRole("heading", { name: "The guest key is in this browser" })).toBeVisible();
  await page.goto(`/recover?id=${id}`);
  const recorded = page.getByRole("link", { name: "View recorded signature" });
  const href = `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
  await expect(recorded).toHaveAttribute("href", href);
  await page.reload();
  await expect(recorded).toHaveAttribute("href", href);
  await expect(page.getByRole("button", { name: "Reconcile the recorded signature" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Resume basket" })).toHaveCount(0);
  await expect(page.getByText("Lowest normal payout").locator("..")).toContainText("Unavailable");
  expect(reads).toBe(2);
  pending = false;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Incomplete basket" })).toBeVisible();
  await expect(page.getByText("If Leg 1 wins").locator("..")).toContainText("0.000000 mUSDC");
  await expect(page.getByText("If Leg 2 wins").locator("..")).toContainText("8.000000 mUSDC");
});
