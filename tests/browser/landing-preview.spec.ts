import { expect, test } from "@playwright/test";

test("landing welcomes users without requesting catalog or market data", async ({ page }) => {
  const requests: string[] = [];
  await page.route("http://127.0.0.1:42171/**", async route => {
    requests.push(new URL(route.request().url()).pathname);
    await route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Find pricing gaps across prediction markets." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Which outcome wins?" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Explore markets" })).toHaveAttribute("href", "/scanner");
  expect(requests).toEqual([]);
});
