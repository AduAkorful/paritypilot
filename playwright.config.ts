import { defineConfig } from "@playwright/test";
import { DEVNET_MUSDC_MINT, PREDICT_PROGRAM_ID } from "@paritypilot/protocol/network";

const backend = "http://127.0.0.1:42171";
const frontend = "http://127.0.0.1:42172";
const database = process.env.PARITY_TEST_DATABASE_URL;
if (!database) throw new Error("Browser acceptance requires an isolated, migrated PARITY_TEST_DATABASE_URL.");

export default defineConfig({
  testDir: "tests/browser",
  workers: 1,
  use: {
    baseURL: frontend,
    browserName: "chromium",
    launchOptions: { executablePath: process.env.PARITY_BROWSER_CHROMIUM },
  },
  webServer: [
    {
      command: "pnpm --filter @paritypilot/backend start",
      url: `${backend}/live`,
      env: {
        DATABASE_URL: database,
        PORT: "42171",
        CATALOG_STORE: "database",
        CATALOG_REFRESH: "0",
        PUBLIC_READ_ONLY_PREVIEW: "0",
        SOLANA_CLUSTER: "devnet",
        SOLANA_RPC_URL: "http://127.0.0.1:42173",
        PREDICT_PROGRAM_ID,
        PREDICT_COLLATERAL_MINT: DEVNET_MUSDC_MINT,
        WALLET_AUTH_AUDIENCE: backend,
        OPERATOR_AUTH_AUDIENCE: "",
      },
    },
    {
      command: "pnpm --filter frontend start --hostname 127.0.0.1 --port 42172",
      url: frontend,
    },
  ],
});
