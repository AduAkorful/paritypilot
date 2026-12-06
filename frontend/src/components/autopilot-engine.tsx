"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ScannerRow } from "@paritypilot/domain";
import { AUTOPILOT_MAX_FAILURES, autopilotSkipWords, autopilotStore, pickBasket } from "@/lib/autopilot";
import { backendUrl } from "@/lib/backend";
import { useLimitOrderWatcher } from "@/components/limit-order-watcher";
import { useLiveWallet } from "@/lib/live-session";
import { signedUsdMicro, usdMicro } from "@/lib/money";
import { readScannerCatalog, readScannerMarket, scannerQuoteIsCurrent } from "@/scanner/client";
import { trackManualBasket } from "@/wallet/basket-client";
import { mandateStore } from "@/wallet/basket-mandate";

/** How often auto-pilot reads the board for a qualifying basket. */
const WATCH_MS = 8_000;
/** A market whose basket the backend refused to record is left alone this long, so the next market gets its turn. */
const REFUSED_MS = 5 * 60_000;
// The buy engine is large; it is fetched only once auto-pilot has a basket to buy.
const AutopilotRun = dynamic(() => import("@/components/autopilot-run").then(module => module.AutopilotRun), { ssr: false });

const sideWord = (side: "yes" | "no") => side.toUpperCase();
const basketHref = (id: string) => `/basket/${id}`;

/**
 * Mounted once for the whole app, so auto-pilot keeps working while the holder moves between pages.
 * It renders nothing. Watching chooses a basket and records it; the run itself is the same engine the
 * ticket and the basket page use.
 */
export function AutopilotEngine() {
  const auto = useSyncExternalStore(autopilotStore.subscribe, autopilotStore.snapshot, autopilotStore.serverSnapshot);
  useEffect(() => { autopilotStore.restore(); }, []);
  const { wallet, matches } = useLiveWallet();
  const configured = backendUrl();
  const session = wallet.session;
  const guestKey = session?.kind === "guest" && session.connectionState === "connected" ? session.publicKey : null;
  // The watcher reads the wallet through a ref so a balance update does not restart its timer.
  const walletRef = useRef(wallet);
  const matchesRef = useRef(matches);
  useEffect(() => { walletRef.current = wallet; matchesRef.current = matches; });

  useEffect(() => {
    if (auto.on && !guestKey) {
      autopilotStore.turnOff();
      autopilotStore.log("off", "Turned off: the guest wallet is no longer connected.");
    }
  }, [auto.on, guestKey]);

  useLimitOrderWatcher({ origin: configured.ok ? configured.origin : null, guestKey, walletRef, matchesRef });

  const watching = auto.on && guestKey !== null && auto.running === null && configured.ok;
  const origin = configured.ok ? configured.origin : null;
  useEffect(() => {
    if (!watching || !origin || !guestKey) return;
    const abort = new AbortController();
    let busy = false;
    // The same reason is logged once per market until that market stops qualifying.
    const told = new Set<string>();
    let lastProblem: string | null = null;
    const refused = new Map<string, number>();
    const tell = (key: string, text: string) => { if (!told.has(key)) { told.add(key); autopilotStore.log("skipped", text); } };

    const tick = async () => {
      const now = autopilotStore.snapshot();
      if (busy || abort.signal.aborted || !now.on || now.running || mandateStore.snapshot().mandate) return;
      if (now.failures >= AUTOPILOT_MAX_FAILURES) {
        autopilotStore.turnOff();
        autopilotStore.log("off", `Turned itself off after ${AUTOPILOT_MAX_FAILURES} baskets in a row did not complete. Check them in Portfolio before turning it on again.`, "/positions");
        return;
      }
      const { settings, ledger } = now;
      const budget = BigInt(settings.basketBudgetMicro);
      if (ledger.committedMicro + budget > BigInt(settings.totalBudgetMicro)) {
        autopilotStore.turnOff();
        autopilotStore.log("off", `Turned itself off: the total budget of ${usdMicro(settings.totalBudgetMicro)} does not cover another basket.`);
        return;
      }
      busy = true;
      try {
        const balances = walletRef.current.balances;
        if (balances && balances.solLamports <= 0n) { tell("sol", "Waiting: the wallet needs Devnet SOL to pay network fees."); return; }
        const sides = settings.side === "both" ? ["no", "yes"] as const : [settings.side] as const;
        const catalogs = await Promise.all(sides.map(side => readScannerCatalog({ backend: origin, budgetMicro: budget, strategy: side, signal: abort.signal })));
        const rows: ScannerRow[] = catalogs.flatMap((catalog, index) => catalog.groups.map(row => ({ ...row, strategy: row.strategy ?? sides[index] })))
          .filter(row => (refused.get(`${row.groupAddress}:${row.strategy}`) ?? 0) <= Date.now());
        const nowUnix = Math.floor(Date.now() / 1000);
        const pick = pickBasket({ settings, ledger, rows, current: row => scannerQuoteIsCurrent(row, nowUnix), walletMicro: balances?.musdcMicro ?? null });
        lastProblem = null;
        const held = new Set(pick.skipped.map(skip => `${skip.groupAddress}:${skip.side}:${skip.reason}`));
        for (const key of told) if (key.includes(":") && !held.has(key)) told.delete(key);
        for (const skip of pick.skipped) {
          tell(`${skip.groupAddress}:${skip.side}:${skip.reason}`, `Skipped the ${sideWord(skip.side)} basket on ${skip.name} (minimum profit ${signedUsdMicro(skip.profitMicro.toString())}): ${autopilotSkipWords[skip.reason]}.`);
        }
        const choice = pick.buy;
        if (!choice) return;

        // The board is a few seconds old. Price this one market again before recording anything.
        const market = await readScannerMarket({ backend: origin, group: choice.groupAddress, budgetMicro: budget, strategy: choice.side, signal: abort.signal });
        const profit = market.protectedSurplusMicro;
        if (!market.quoteEligible || profit === null || BigInt(profit) < BigInt(settings.minProfitMicro)) {
          autopilotStore.log("skipped", `Skipped the ${sideWord(choice.side)} basket on ${choice.name}: its minimum profit fell to ${profit === null ? "nothing" : signedUsdMicro(profit)} before buying.`);
          return;
        }
        const riskVersion = market.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? market.decisionVersion : undefined;
        if (choice.side === "yes" && riskVersion === undefined) {
          tell(`${choice.groupAddress}:yes:review`, `Skipped the YES basket on ${choice.name}: its review does not confirm the cancellation rules.`);
          return;
        }
        if (abort.signal.aborted || !autopilotStore.snapshot().on || mandateStore.snapshot().mandate) return;
        const live = walletRef.current;
        let created: Awaited<ReturnType<typeof trackManualBasket>>;
        try {
          created = await trackManualBasket({
            backend: origin, wallet: guestKey, signal: abort.signal,
            isCurrent: matchesRef.current(guestKey, "guest"), browser: false, sign: live.signBasketMessage,
          }, {
            requestId: crypto.randomUUID(), groupAddress: choice.groupAddress, budgetMicro: budget,
            acknowledgeManualRisk: true, strategy: choice.side, yesRiskReviewVersion: choice.side === "yes" ? riskVersion : undefined,
          });
        } catch (cause) {
          if (abort.signal.aborted) return;
          // A refusal for one market, such as its limit per wallet, must not hold up every other market.
          refused.set(`${choice.groupAddress}:${choice.side}`, Date.now() + REFUSED_MS);
          autopilotStore.log("skipped", `Skipped the ${sideWord(choice.side)} basket on ${choice.name}: ${cause instanceof Error ? cause.message : "it could not be recorded."}`);
          return;
        }
        if (!autopilotStore.snapshot().on || mandateStore.snapshot().mandate) {
          autopilotStore.log("stopped", `Recorded a ${sideWord(choice.side)} basket on ${choice.name} but bought nothing: auto-pilot was turned off first.`, basketHref(created.id));
          return;
        }
        // Turning auto-pilot on was the approval. This is the same grant a click on the ticket gives.
        mandateStore.grant(created.id, guestKey, budget.toString());
        autopilotStore.begin({ basketId: created.id, groupAddress: choice.groupAddress, name: choice.name, side: choice.side, budgetMicro: budget.toString(), wallet: guestKey });
        autopilotStore.log("started", `Buying the ${sideWord(choice.side)} basket on ${choice.name}: minimum profit ${signedUsdMicro(profit)}, spending up to ${usdMicro(budget)}.`, basketHref(created.id));
      } catch (cause) {
        if (abort.signal.aborted) return;
        const message = cause instanceof Error ? cause.message : "A step did not go through.";
        if (message !== lastProblem) autopilotStore.log("problem", `Could not check or record a basket: ${message}`);
        lastProblem = message;
      } finally { busy = false; }
    };
    void tick();
    const timer = setInterval(() => void tick(), WATCH_MS);
    return () => { abort.abort(); clearInterval(timer); };
  }, [watching, origin, guestKey, auto.settings]);

  return auto.running ? <AutopilotRun key={auto.running.basketId} running={auto.running} /> : null;
}
