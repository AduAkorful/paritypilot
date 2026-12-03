import assert from "node:assert/strict";
import test from "node:test";
import {
  DEVNET_GENESIS_HASH,
  DEVNET_MUSDC_MINT,
  DevnetSendRefused,
  MAINNET_GENESIS_HASH,
  MAINNET_USDC_MINT,
  PREDICT_PROGRAM_ID,
  assertDevnetSendAllowed,
  loadNetworkConfig,
} from "../src/network.js";

const devnet = {
  cluster: "devnet",
  rpcUrl: "https://api.devnet.solana.com",
  programId: PREDICT_PROGRAM_ID,
  collateralMint: DEVNET_MUSDC_MINT,
  genesisHash: DEVNET_GENESIS_HASH,
};

test("allows a devnet mUSDC send", () => {
  assert.doesNotThrow(() => assertDevnetSendAllowed(devnet));
});

test("rejects a mainnet USDC mint", () => {
  assert.throws(
    () => assertDevnetSendAllowed({ ...devnet, collateralMint: MAINNET_USDC_MINT }),
    DevnetSendRefused,
  );
});

test("rejects a non-devnet cluster and genesis", () => {
  assert.throws(
    () => assertDevnetSendAllowed({ ...devnet, cluster: "mainnet-beta" }),
    DevnetSendRefused,
  );
  assert.throws(
    () => assertDevnetSendAllowed({ ...devnet, genesisHash: MAINNET_GENESIS_HASH }),
    DevnetSendRefused,
  );
});

test("loads server env without public fallbacks", () => {
  const config = loadNetworkConfig({
    SOLANA_CLUSTER: "devnet",
    SOLANA_RPC_URL: "https://api.devnet.solana.com",
    SOLANA_WS_URL: "wss://api.devnet.solana.com",
    PREDICT_PROGRAM_ID: PREDICT_PROGRAM_ID,
    PREDICT_COLLATERAL_MINT: DEVNET_MUSDC_MINT,
    NEXT_PUBLIC_SOLANA_CLUSTER: "mainnet-beta",
  });
  assert.equal(config.cluster, "devnet");
  assert.equal(config.collateralMint, DEVNET_MUSDC_MINT);
  assert.equal(config.wsUrl, "wss://api.devnet.solana.com");
});

test("derives only a Helius WSS URL when a private override is absent", () => {
  const base = { SOLANA_CLUSTER: "devnet", SOLANA_RPC_URL: "https://devnet.helius-rpc.com/?api-key=private", PREDICT_PROGRAM_ID, PREDICT_COLLATERAL_MINT: DEVNET_MUSDC_MINT };
  assert.equal(loadNetworkConfig(base).wsUrl, "wss://devnet.helius-rpc.com/?api-key=private");
  assert.equal(loadNetworkConfig({ ...base, SOLANA_WS_URL: "wss://custom.helius-rpc.com/?api-key=other" }).wsUrl, "wss://custom.helius-rpc.com/?api-key=other");
  assert.equal(loadNetworkConfig({ ...base, SOLANA_RPC_URL: "https://rpc.example.test" }).wsUrl, "");
});
