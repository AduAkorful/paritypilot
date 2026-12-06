"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ScannerMarket, TrackedBasketInspection } from "@paritypilot/domain";
import { useBasketRun, useTrackedBasket } from "@/components/basket-run";
import { autopilotStore, type AutopilotRunning } from "@/lib/autopilot";
import { limitOrderStore } from "@/lib/limit-orders";
import { backendUrl } from "@/lib/backend";
import { useLoad } from "@/lib/load";
import { usdMicro } from "@/lib/money";
import { readScannerMarket } from "@/scanner/client";
import { MANDATE_LIFETIME_MS, mandateStopMessage, mandateStore } from "@/wallet/basket-mandate";

/** How often it reads a running basket that another page is driving. */
const OBSERVE_MS = 5_000;
/** A run that has neither finished nor stopped by now is given up on: longer than the approval lasts. */
const RUN_LIMIT_MS = MANDATE_LIFETIME_MS + 60_000;

/** After a run stops: how long between reads of the basket, and how many, while a sent buy is still unconfirmed. */
const SETTLE_MS = 4_000;
const SETTLE_READS = 10;
const sideWord = (side: "yes" | "no") => side.toUpperCase();
const basketHref = (id: string) => `/basket/${id}`;

/** Follows the basket auto-pilot is buying, drives its run unless the basket's own page is open, and logs how it ended. */
export function AutopilotRun({ running }: { running: AutopilotRunning }) {
  const pathname = usePathname();
  const configured = backendUrl();
  const [nonce, setNonce] = useState(0);
  const [refresh] = useState(() => () => setNonce(value => value + 1));
  const opened = useTrackedBasket(running.basketId, nonce);
  const inspection = opened.state.phase === "ready" ? opened.state.data : null;
  const market = useLoad(configured.ok ? running.groupAddress : null, signal => {
    if (!configured.ok) return Promise.reject(new Error(configured.reason));
    return readScannerMarket({ backend: configured.origin, group: running.groupAddress, signal });
  });
  const mandates = useSyncExternalStore(mandateStore.subscribe, mandateStore.snapshot, mandateStore.serverSnapshot);
  // The basket page runs the same engine. Two engines on one basket would both prepare the next buy.
  const driving = pathname !== basketHref(running.basketId);
  useEffect(() => {
    if (driving) return;
    const timer = setInterval(refresh, OBSERVE_MS);
    return () => clearInterval(timer);
  }, [driving, refresh]);

  const legs = inspection?.basket.legs ?? null;
  const used = legs?.filter(leg => leg.status !== "skipped") ?? [];
  const bought = used.filter(leg => leg.status === "reconciled").length;
  const finished = legs !== null && used.length > 0 && bought === used.length;
  const mine = mandates.mandate?.basketId === running.basketId;
  const stopReason = mandates.stopped?.basketId === running.basketId ? mandates.stopped.reason : null;
  // A buy can already be on its way when a run stops. The log waits for it, so the count it gives is final.
  const inFlight = inspection !== null && (inspection.position.unresolved || used.some(leg => ["awaiting_signature", "submitted", "confirmed", "unknown"].includes(leg.status)));
  const settleReads = useRef(0);
  useEffect(() => {
    if (!inspection || (!finished && mine)) return;
    if (!finished && (settleReads.current === 0 || (inFlight && settleReads.current < SETTLE_READS))) {
      settleReads.current++;
      const timer = setTimeout(refresh, SETTLE_MS);
      return () => clearTimeout(timer);
    }
    const paid = inspection.receipts?.acquisitionMicro ?? null;
    const spent = paid === null ? null : BigInt(paid);
    const side = sideWord(running.side);
    if (running.order) {
      // A limit order's fill: one outcome, reported against the order.
      const what = `the limit order on ${running.order.label} (${running.name})`;
      autopilotStore.end(finished ? "bought" : "stopped", null);
      if (finished) {
        limitOrderStore.filled(running.order.id);
        autopilotStore.log("bought", `Filled ${what}${spent === null ? "" : `: paid ${usdMicro(spent)}`}. It is in Portfolio.`, basketHref(running.basketId));
        return;
      }
      const reason = stopReason ? mandateStopMessage[stopReason].replace(/ (Carry on|Decide|Check)[^.]*below[^.]*\.$/, "") : "The run was stopped.";
      const note = `${reason}${inFlight ? " One buy is still unconfirmed; open the position to check it." : bought > 0 ? " Open the position to finish it or sell back." : " Nothing was bought."}`;
      limitOrderStore.stopped(running.order.id, note);
      autopilotStore.log("stopped", `Stopped filling ${what} with ${bought} of ${used.length} buys made. ${note}`, basketHref(running.basketId));
      return;
    }
    if (finished) {
      autopilotStore.end("bought", spent);
      autopilotStore.log("bought", `Bought the ${side} basket on ${running.name}${spent === null ? "" : `: paid ${usdMicro(spent)}`}. It is in Portfolio.`, basketHref(running.basketId));
      return;
    }
    const why = stopReason ? mandateStopMessage[stopReason].replace(/ (Carry on|Decide|Check)[^.]*below[^.]*\.$/, "") : autopilotStore.snapshot().on ? "The run was stopped." : "Auto-pilot was turned off.";
    // A basket that bought nothing spent nothing; otherwise the budget stays held unless the amount is known.
    autopilotStore.end("stopped", bought === 0 ? 0n : spent);
    autopilotStore.log("stopped", `Stopped on ${running.name} with ${bought} of ${used.length} buys made. ${why}${inFlight ? " One buy is still unconfirmed; open the basket to check it." : bought > 0 ? " Open the basket to finish it or sell back." : ""}`, basketHref(running.basketId));
  }, [inspection, finished, mine, stopReason, running, bought, used.length, inFlight, refresh]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (autopilotStore.snapshot().running?.basketId !== running.basketId) return;
      if (mandateStore.snapshot().mandate?.basketId === running.basketId) mandateStore.cancel();
      autopilotStore.end("stopped", null);
      if (running.order) limitOrderStore.stopped(running.order.id, "The position could not be read. Open it to see where it stands.");
      autopilotStore.log("stopped", `Gave up on ${running.name}: the basket could not be read. Open it to see where it stands.`, basketHref(running.basketId));
    }, RUN_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [running]);

  const resolved = market.phase === "ready" ? market.data : null;
  if (!driving || !inspection || !resolved || finished || !mine) return null;
  return <AutopilotDriver key={`${inspection.id}:${inspection.version}`} inspection={inspection} market={resolved} onChange={refresh} />;
}

function AutopilotDriver({ inspection, market, onChange }: { inspection: TrackedBasketInspection; market: ScannerMarket; onChange: () => void }) {
  useBasketRun({ inspection, market, onChange });
  return null;
}
