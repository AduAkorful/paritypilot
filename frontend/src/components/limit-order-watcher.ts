"use client";

import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { autopilotStore } from "@/lib/autopilot";
import { creatorAllowsFill, limitOrderStore, matchLimitOrder, type LimitOrder } from "@/lib/limit-orders";
import { usdMicro } from "@/lib/money";
import { centsLabel } from "@/lib/outcome";
import { readOutcomeQuotes, readScannerMarket } from "@/scanner/client";
import { trackManualBasket } from "@/wallet/basket-client";
import { mandateStore } from "@/wallet/basket-mandate";
import type { useLiveWallet } from "@/lib/live-session";

/** How often open orders are checked against current prices. */
const WATCH_MS = 8_000;
type Live = ReturnType<typeof useLiveWallet>;

/**
 * Watches the Guest wallet's open limit orders while the app is open. When an outcome's price is at or under an
 * order's limit, it records the position with that price as its floor and hands it to the same run a click starts.
 * One run at a time: an order waits while a basket or another order is buying.
 */
export function useLimitOrderWatcher({ origin, guestKey, walletRef, matchesRef }: {
  origin: string | null; guestKey: string | null; walletRef: RefObject<Live["wallet"]>; matchesRef: RefObject<Live["matches"]>;
}) {
  const orders = useSyncExternalStore(limitOrderStore.subscribe, limitOrderStore.snapshot, limitOrderStore.serverSnapshot).orders;
  useEffect(() => { limitOrderStore.restore(); }, []);
  const watching = origin !== null && guestKey !== null && orders.some(order => order.status === "open" && order.wallet === guestKey);

  useEffect(() => {
    if (!watching || !origin || !guestKey) return;
    const abort = new AbortController();
    let busy = false;
    const told = new Map<string, string>();
    const tell = (order: LimitOrder, text: string) => {
      if (told.get(order.id) === text) return;
      told.set(order.id, text);
      autopilotStore.log("order", text);
    };
    const free = () => !autopilotStore.snapshot().running && !mandateStore.snapshot().mandate;

    const tick = async () => {
      if (busy || abort.signal.aborted || !free()) return;
      busy = true;
      try {
        const open = limitOrderStore.snapshot().orders.filter(order => order.status === "open" && order.wallet === guestKey);
        for (const order of open) {
          if (abort.signal.aborted || !free()) return;
          const what = `${order.label} on ${order.marketName}`;
          // A failed read is retried on the next pass; only a position the server would not record counts against the order.
          let recording = false;
          try {
            if (order.endUnix <= Math.floor(Date.now() / 1000)) { limitOrderStore.expire(order.id, "Trading on the market ended before the price reached the limit."); continue; }
            const market = await readScannerMarket({ backend: origin, group: order.groupAddress, signal: abort.signal });
            if (market.lifecycle !== "active") {
              if (market.lifecycle !== "pending_start") limitOrderStore.expire(order.id, "Trading on the market ended before the price reached the limit.");
              continue;
            }
            if (market.approvalStatus !== "approved" || !market.integrityOk) { tell(order, `Waiting on the limit order for ${what}: buying is paused on this market.`); continue; }
            const quotes = await readOutcomeQuotes({ backend: origin, group: order.groupAddress, amountMicro: BigInt(order.atRiskMicro), signal: abort.signal });
            if (quotes.validUntilUnix * 1000 <= Date.now()) continue;
            const riskVersion = market.review.resolutionModel === "exactly_one_yes_all_no_on_cancellation" ? market.decisionVersion : undefined;
            const match = matchLimitOrder(order, quotes.outcomes[order.leg], riskVersion !== undefined);
            if (!match) continue;
            if (!creatorAllowsFill(order, market.creator)) { tell(order, `The limit order for ${what} reached its price, but it waits until the market's creator has named a result on one of their markets.`); continue; }
            const balances = walletRef.current.balances;
            if (balances && balances.solLamports <= 0n) { tell(order, `The limit order for ${what} reached its price, but the wallet needs Devnet SOL to pay network fees.`); continue; }
            if (balances && (balances.musdcMicro ?? 0n) < BigInt(match.view.spendMicro)) {
              tell(order, `The limit order for ${what} reached its price, but it needs ${usdMicro(match.view.spendMicro)} and the wallet holds ${usdMicro(balances.musdcMicro ?? 0n)}.`);
              continue;
            }
            if (!free() || limitOrderStore.snapshot().orders.find(item => item.id === order.id)?.status !== "open") return;
            const live = walletRef.current;
            const strategy = match.route === "direct" ? "yes" as const : "no" as const;
            recording = true;
            // The order's id makes the request repeatable: asking twice records one position.
            const created = await trackManualBasket({
              backend: origin, wallet: guestKey, signal: abort.signal,
              isCurrent: matchesRef.current(guestKey, "guest"), browser: false, sign: live.signBasketMessage,
            }, {
              requestId: order.id, groupAddress: order.groupAddress, budgetMicro: BigInt(match.view.spendMicro), acknowledgeManualRisk: true,
              strategy, yesRiskReviewVersion: strategy === "yes" ? riskVersion : undefined,
              targetLeg: order.leg, minWinPayoutMicro: BigInt(match.view.winPayoutMicro),
            });
            const href = `/basket/${created.id}`;
            if (limitOrderStore.snapshot().orders.find(item => item.id === order.id)?.status !== "open") {
              autopilotStore.log("stopped", `Recorded a position for the limit order on ${what} but bought nothing: the order was cancelled first.`, href);
              return;
            }
            if (!autopilotStore.begin({ basketId: created.id, groupAddress: order.groupAddress, name: order.marketName, side: strategy, budgetMicro: match.view.spendMicro, wallet: guestKey, order: { id: order.id, label: order.label } })) {
              limitOrderStore.stopped(order.id, "Another buy started at the same moment, so nothing was bought. Place the order again.");
              return;
            }
            limitOrderStore.filling(order.id, created.id, match.route, match.pricePpm.toString());
            // Placing the order was the approval, bounded by what this fill spends.
            mandateStore.grant(created.id, guestKey, match.view.spendMicro);
            autopilotStore.log("started", `Filling the limit order on ${what}: ${centsLabel(match.pricePpm.toString())} per $1.00 of payout, at or under your ${centsLabel(order.limitPricePpm)} limit, by buying ${match.route === "direct" ? "YES" : "NO on the others"}. Spending ${usdMicro(match.view.spendMicro)}.`, href);
            return;
          } catch (cause) {
            if (abort.signal.aborted) return;
            const message = cause instanceof Error ? cause.message : "A step did not go through.";
            if (!recording) { tell(order, `Could not check the limit order for ${what}: ${message}`); continue; }
            limitOrderStore.attemptFailed(order.id, message);
            tell(order, `The limit order for ${what} reached its price but the position was not recorded: ${message}`);
          }
        }
      } finally { busy = false; }
    };
    void tick();
    const timer = setInterval(() => void tick(), WATCH_MS);
    return () => { abort.abort(); clearInterval(timer); };
  }, [watching, origin, guestKey, walletRef, matchesRef]);
}
