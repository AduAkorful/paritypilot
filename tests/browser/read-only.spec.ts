import { expect, test, type Page } from "@playwright/test";
import { generateKeyPairSync, sign } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

const backend = "http://127.0.0.1:42171";

test("scanner reports unavailable source data and all send modes stay disabled", async ({ page, request }) => {
  const live = await request.get(`${backend}/live`);
  expect(live.ok()).toBe(true);
  const readiness = await request.get(`${backend}/ready`);
  expect(readiness.status()).toBe(503);
  expect(await readiness.json()).toEqual({ ready: false, reason: "catalog_unpublished" });
  expect(await (await request.get(`${backend}/capabilities`)).json()).toEqual({ manualTrade: false, claims: false, atomic: false });

  await page.goto("/scanner");
  await expect(page.getByRole("heading", { name: "Find a basket" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Market data is unavailable" })).toBeVisible();
  for (const budget of ["5", "25"]) {
    const button = page.getByRole("button", { name: budget, exact: true });
    const read = page.waitForResponse(response => response.url() === `${backend}/catalog?budget=${budget}000000&strategy=both`);
    await button.click();
    expect((await read).ok()).toBe(true);
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
});

test("Guest restores after reload and signs the PostgreSQL-backed activity query", async ({ page }) => {
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());

  await page.goto("/wallet");
  await expect(page.getByRole("dialog").getByText(/No compatible Solana wallet detected/)).toBeVisible();
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();

  const signedRead = page.waitForResponse(response => response.url() === `${backend}/wallet/portfolio` && response.request().method() === "POST");
  await page.goto("/activity");
  expect((await signedRead).status()).toBe(200);
  await expect(page.getByText("No finalized signature")).toBeVisible();
});

async function installTestPhantom(page: Page, restored = false) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const wallet = new PublicKey(publicKey.export({ type: "spki", format: "der" }).subarray(-32)).toBase58();
  const messages: string[] = [];
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.exposeFunction("signTestWalletMessage", (bytes: number[]) => {
    const message = Buffer.from(bytes);
    messages.push(message.toString());
    return [...sign(null, message, privateKey)];
  });
  await page.addInitScript(({ address, restored }) => {
    if (restored) localStorage.setItem("paritypilot.wallet.active", "phantom");
    const key = { toBase58: () => address };
    const browser = window as unknown as { signTestWalletMessage: (bytes: number[]) => Promise<number[]>; phantom: unknown };
    browser.phantom = { solana: {
      isPhantom: true, publicKey: key, connect: async () => ({ publicKey: key }), disconnect: async () => undefined,
      signMessage: async (bytes: Uint8Array) => ({ signature: Uint8Array.from(await browser.signTestWalletMessage([...bytes])) }),
    } };
  }, { address: wallet, restored });
  return messages;
}

test("a discovered Solana wallet needs Devnet before signing and opens wallet pages without a message signature", async ({ page }) => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicBytes = [...publicKey.export({ type: "spki", format: "der" }).subarray(-32)];
  const address = new PublicKey(Uint8Array.from(publicBytes)).toBase58();
  const messages: string[] = [];
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.exposeFunction("signStandardMessage", (bytes: number[]) => {
    const message = Buffer.from(bytes);
    messages.push(message.toString());
    return [...sign(null, message, privateKey)];
  });
  await page.addInitScript(({ address, publicBytes }) => {
    const browser = window as unknown as { signStandardMessage: (message: number[]) => Promise<number[]> };
    const chains = () => [sessionStorage.getItem("wallet-test-cluster") ?? "solana:mainnet"];
    const accounts = () => [{ address, publicKey: Uint8Array.from(publicBytes), chains: chains(), features: ["solana:signMessage", "solana:signTransaction"] }];
    const wallet = { name: "Test Solana Wallet", version: "1.0.0", get chains() { return chains(); }, get accounts() { return accounts(); }, features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: accounts() }) },
      "standard:events": { version: "1.0.0", on: () => () => undefined },
      "solana:signMessage": { version: "1.0.0", signMessage: async ({ message }: { message: Uint8Array }) =>
        [{ signedMessage: message, signature: Uint8Array.from(await browser.signStandardMessage([...message])) }] },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy"], signTransaction: async () => [] },
    } };
    window.addEventListener("wallet-standard:app-ready", event => {
      (event as CustomEvent<{ register: (wallet: unknown) => void }>).detail.register(wallet);
    });
  }, { address, publicBytes });
  await page.goto("/scanner");
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL("/scanner");
  await dialog.getByRole("button", { name: "Connect Test Solana Wallet" }).click();
  await expect(page.getByRole("heading", { name: "Switch to Solana Devnet" })).toBeVisible();
  expect(messages).toHaveLength(0);
  await page.evaluate(() => sessionStorage.setItem("wallet-test-cluster", "solana:devnet"));
  await dialog.getByRole("button", { name: "Check network again" }).click();
  await expect(dialog.getByRole("heading", { name: "Your wallet" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /Test Solana Wallet ·/ })).toBeFocused();
  const positions = page.waitForResponse(response => response.url() === `${backend}/wallet/portfolio` &&
    response.request().postDataJSON()?.action === "positions");
  await page.getByRole("link", { name: "Positions", exact: true }).click();
  expect((await positions).ok()).toBe(true);
  await expect(page.getByRole("heading", { name: "Your positions", exact: true })).toBeVisible();
  await page.goto("/activity");
  await expect(page.getByText("No finalized signature")).toBeVisible();
  await page.reload();
  await expect(page.getByText("No finalized signature")).toBeVisible();
  expect(messages).toHaveLength(0);
});

test("A previously connected Phantom restores Positions and the inbox without a signature", async ({ page }) => {
  const messages = await installTestPhantom(page, true);
  const response = page.waitForResponse(result => result.url() === `${backend}/wallet/portfolio` &&
    result.request().postDataJSON()?.action === "positions");
  await page.goto("/positions");
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Allow wallet read access" })).toHaveCount(0);
  await page.getByRole("link", { name: "Alerts", exact: true }).click();
  await expect(page.getByText("The inbox is empty.")).toBeVisible();
  expect(messages).toHaveLength(0);
});

test("browser alert settings save a custom budget without a wallet prompt and stay isolated", async ({ page, request }) => {
  const messages = await installTestPhantom(page, true);
  await page.goto("/inbox?tab=settings&budget=60000000");
  const budget = page.getByLabel("Custom budget (mUSDC)");
  await expect(budget).toHaveValue("60");
  await budget.fill("101");
  await expect(budget).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("button", { name: "Save preferences" })).toBeDisabled();
  await budget.fill("75.375001");
  await page.getByLabel("Minimum protected surplus (mUSDC)").fill("0.05");
  const saving = page.waitForResponse(response => response.url() === `${backend}/wallet/alert-settings` &&
    response.request().postDataJSON()?.action === "update");
  await page.getByRole("button", { name: "Save preferences" }).click();
  const saved = await saving;
  expect(saved.ok()).toBe(true);
  const result = await saved.json();
  expect(result.opportunityBudgetMicro).toBe("75375001");
  const wallet = result.wallet;
  const isolated = await request.post(`${backend}/wallet/alert-settings`, {
    headers: { "x-wallet-public-key": wallet, "x-paritypilot-browser": "1".repeat(64) }, data: { action: "read" },
  });
  expect(isolated.ok()).toBe(true);
  expect((await isolated.json()).opportunityBudgetMicro).toBeNull();
  await page.reload();
  await expect(budget).toHaveValue("75.375001");
  await expect(page.getByLabel("Minimum protected surplus (mUSDC)")).toHaveValue("0.05");
  expect(messages).toHaveLength(0);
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
      lifecycle: "active", endUnix: now + 3600, integrityOk: true, quoteState: "fresh", quoteEligible: true, quoteValidUntilUnix: now + 5,
      priceObservedAtUnix: null, figuresAreLive: false,
    };
    if (url.pathname.endsWith("/size-analysis")) {
      sizeReads.push(url.searchParams.get("compare"));
      const scenarios = url.searchParams.getAll("budget").map(value => {
        const amount = BigInt(value);
        const first = amount * 32n / 100n;
        const minimum = amount * 51n / 100n;
        return { budgetMicro: value, inputMicro: value, strategy: "no", status: "estimate",
          protectedPayoutMicro: (minimum * 2n).toString(), protectedSurplusMicro: (minimum * 2n - amount).toString(), optimisticSurplusMicro: "600000",
          allocations: [first, first, amount - 2n * first].map(inputMicro => ({ inputMicro: inputMicro.toString(), feeMicro: "1000", minimumOutputMicro: minimum.toString(), expectedOutputMicro: (minimum + 50000n).toString() })) };
      });
      await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {
        groupAddress: group, strategy: "no", slippageBps: 100, observedAtUnix: now, validUntilUnix: now + 5, slot: "50",
        scenarios, comparison: { strategy: "yes", scenarios: scenarios.map(scenario => ({ ...scenario, strategy: "yes", protectedSurplusMicro: "-150000" })) },
      } });
      return;
    }
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: url.pathname === "/catalog"
      ? { asOfUnix: now, lastSuccessfulRefreshUnix: now, requestedBudgetMicro: budget, requestedStrategy: url.searchParams.get("strategy"), connection: "current", protectedRanking: [row], executableRanking: [], groups: [row] }
      : { ...row, review: { authority, rulesSource: "https://example.com", cancellationRules: "All NO legs pay if cancelled." } } });
  });
  await page.goto("/scanner");
  await page.getByRole("button", { name: "25", exact: true }).click();
  const link = page.getByRole("main").getByRole("link", { name: "Controlled browser fixture" });
  await expect(link).toHaveAttribute("href", `/market/${group}?budget=25000000`);
  const request = page.waitForRequest(value => value.url() === `${backend}/catalog/${group}?budget=25000000`);
  await link.click();
  await request;
  await expect(page.getByText("Quote at 25.000000 mUSDC")).toBeVisible();
  const size = page.getByRole("link", { name: "Size basket", exact: true });
  await expect(size).toHaveAttribute("href", `/size/${group}?budget=25000000`);
  await size.click();
  await expect(page.getByText("Lowest payout", { exact: true }).locator("..")).toContainText("25.500000 mUSDC");
  await page.getByText("Compare NO and YES estimates").click();
  await expect(page.getByText("Protected surplus −0.150000 mUSDC")).toBeVisible();
  const wallet = page.getByRole("button", { name: "Connect wallet to continue" });
  await wallet.click();
  await expect(page.getByRole("button", { name: "Create a Guest wallet" })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page).toHaveURL(`/size/${group}?budget=25000000`);
  expect(sizeReads).toEqual(["1"]);
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Continue to review" }).click();
  await expect(page).toHaveURL(`/review?group=${group}&budget=25000000&strategy=no`);
  const acknowledgement = page.getByRole("checkbox", { name: /I understand these trades/ });
  await expect(acknowledgement).toBeVisible();
  expect(sizeReads).toEqual(["1"]);
  await acknowledgement.check();
  await expect(page.getByRole("heading", { name: "If fewer than three legs fill" })).toBeVisible();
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
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await expect(page.getByRole("dialog").getByText(/Devnet SOL was skipped/)).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Open Solana Devnet faucet" })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Copy wallet address" })).toBeVisible();
});

test("alert setup preserves the selected budget through Guest onboarding", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.goto("/inbox?tab=settings");
  const budgetGroup = page.getByRole("group", { name: "Opportunity budget" });
  for (const label of ["Off", "5 mUSDC", "10 mUSDC", "25 mUSDC"]) {
    await expect(budgetGroup.getByRole("radio", { name: label, exact: true })).toBeVisible();
  }
  await budgetGroup.getByRole("radio", { name: "25 mUSDC", exact: true }).check();
  await expect(page.getByRole("button", { name: "Save preferences" })).toBeDisabled();
  await page.getByRole("button", { name: "Connect wallet", exact: true }).last().click();
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL("/inbox?tab=settings&budget=25000000");
  const budget = page.getByRole("radio", { name: "25 mUSDC", exact: true });
  await expect(budget).toBeChecked();
  await expect(page.getByText("This budget is a draft. Save settings to enable the rule.")).toBeVisible();
  await page.getByLabel("Minimum protected surplus (mUSDC)").fill("0.05");
  await page.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Alert settings saved.")).toBeVisible();
  await page.reload();
  await expect(budget).toBeChecked();
  await expect(page.getByLabel("Minimum protected surplus (mUSDC)")).toHaveValue("0.05");
});

test("scanner keeps the same market card through quote expiry, stale data, and refresh", async ({ page }) => {
  let phase: "empty" | "ranked" | "stale" | "offline" = "empty";
  const groupAddress = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  await page.route(`${backend}/catalog?budget=10000000&strategy=both`, async route => {
    if (phase === "offline") return route.abort();
    const now = Math.floor(Date.now() / 1000);
    const row = {
      groupAddress, name: "Reviewed quote fixture", source: "controlled_demo", lane: "short_expiry_demo",
      reasons: [], budgetMicro: "10000000", protectedSurplusMicro: "500000", optimisticSurplusMicro: "600000",
      lifecycle: "active", endUnix: now + 3600, spendMicro: "10000000", protectedPayoutMicro: "10500000",
      quoteState: "fresh", quoteEligible: true, quoteValidUntilUnix: now + 4,
    };
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {
      asOfUnix: now, lastSuccessfulRefreshUnix: now, requestedBudgetMicro: "10000000", requestedStrategy: "both",
      controlledGroupAddress: groupAddress, connection: phase === "stale" ? "stale" : "current", groups: phase === "empty" ? [] : [row],
      protectedRanking: phase === "empty" ? [] : [row], executableRanking: [],
    } });
  });
  await page.goto("/scanner");
  await expect(page.getByRole("heading", { name: "No reviewed markets are listed" })).toBeVisible();
  phase = "ranked";
  const refresh = page.getByRole("button", { name: "Refresh markets" });
  const demo = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Reviewed quote fixture" }) });
  await refresh.click();
  await expect(demo).toBeVisible();
  const firstCard = await demo.elementHandle();
  const size = demo.getByRole("link", { name: "Size basket" });
  await size.focus();
  await expect(demo.getByText("10.500000 mUSDC", { exact: true })).toBeVisible();
  await expect(demo.getByText(/Quote expires/)).toBeVisible();
  await expect(demo.getByText("Waiting for a fresh quote.", { exact: true })).toBeVisible();
  await expect(demo.getByText("10.500000 mUSDC", { exact: true })).toHaveCount(0);
  await expect(size).toBeFocused();
  phase = "stale";
  await refresh.click();
  await expect(page.getByRole("status").filter({ hasText: "Market data is out of date" })).toBeVisible();
  await expect(demo).toBeVisible();
  phase = "offline";
  await refresh.click();
  await expect(page.getByRole("status").filter({ hasText: "Market data is unavailable" })).toBeVisible();
  await expect(demo).toBeVisible();
  phase = "ranked";
  await refresh.click();
  await expect(demo.getByText("10.500000 mUSDC", { exact: true })).toBeVisible();
  expect(await demo.evaluate((node, original) => node === original, firstCard)).toBe(true);
});

test("an interrupted basket shows the same recorded signature after Guest reload", async ({ page }) => {
  const id = "2b05b474-39b4-4d11-8d76-3ff182cc046a";
  const groupAddress = "56Tqtyn6nAM4WgToetrpAxzdWzZfFvjryatUBBRQfrQF";
  const signature = "interrupted-fixture-signature";
  let reads = 0;
  let pending = true;
  await page.route("https://pm-amm-devnet.vercel.app/api/faucet", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());
  await page.route(`${backend}/wallet/baskets/challenge`, route => {
    const { wallet, bodyHash } = route.request().postDataJSON();
    return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { challenge: {
      id: "b".repeat(43), wallet, bodyHash, audience: backend, cluster: "devnet", expiresAt: new Date(Date.now() + 120_000).toISOString(),
    } } });
  });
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
  await page.getByRole("button", { name: "Create a Guest wallet" }).click();
  await expect(page.getByRole("heading", { name: "Your wallet" })).toBeVisible();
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
