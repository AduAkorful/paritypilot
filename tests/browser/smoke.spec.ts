import { expect, test } from "@playwright/test";

const backend = "http://127.0.0.1:42171";

// The suite runs against a backend with no published catalog and no reachable RPC, so it checks that every
// page stands up, says so when it has no data, and that the Guest wallet can sign a read.

test("the landing page states the product and leads to the markets", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Know the least you can get back/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Browse markets/ }).first()).toHaveAttribute("href", "/scanner");
});

test("with no catalog the backend keeps every send mode off and Markets says prices are unavailable", async ({ page, request }) => {
  expect((await request.get(`${backend}/live`)).ok()).toBe(true);
  const readiness = await request.get(`${backend}/ready`);
  expect(readiness.status()).toBe(503);
  expect(await readiness.json()).toEqual({ ready: false, reason: "catalog_unpublished" });
  expect(await (await request.get(`${backend}/capabilities`)).json()).toEqual({ manualTrade: false, claims: false, atomic: false });

  await page.goto("/scanner");
  await expect(page.getByRole("heading", { level: 1, name: /Markets/ })).toBeVisible();
  await expect(page.getByText("Prices are unavailable")).toBeVisible();
});

test("a Guest wallet is created, survives a reload, and signs the Portfolio read", async ({ page }) => {
  await page.route("https://pm-amm-devnet.vercel.app/**", route => route.abort());
  await page.route("https://api.devnet.solana.com/**", route => route.abort());

  await page.goto("/wallet");
  await page.getByRole("button", { name: /Create a Guest wallet/ }).click();
  await expect(page.getByRole("button", { name: /^Guest / })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /^Guest / })).toBeVisible();

  const signedRead = page.waitForResponse(response => response.url() === `${backend}/wallet/portfolio` && response.request().method() === "POST");
  await page.goto("/positions");
  expect((await signedRead).status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: /Portfolio/ })).toBeVisible();
});

// A page built ahead of time carries no script nonce, so the policy blocks its scripts and it never becomes interactive.
for (const [path, heading] of [["/", /Know the least/], ["/parity", /Monitor/], ["/autopilot", /Auto-pilot/], ["/positions", /Portfolio/], ["/activity", /./]] as const) {
  test(`${path} runs its scripts under the content security policy`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error" && message.text().includes("Content Security Policy")) errors.push(message.text()); });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    // The wallet dialog only opens once the page's scripts have run.
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    await expect(page.getByRole("button", { name: /Create a Guest wallet/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
}
