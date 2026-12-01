"use client";

import Link from "next/link";
import { Shell } from "@/components/shell";
import { usePrototype, type LegName, type LegState } from "@/components/prototype-state";
import { formatMicro, harbourAt } from "@/lib/sizing";

const action = "rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-paper";
const quiet = "rounded-2xl border border-line px-4 py-3 text-sm";

export function ProgressView() {
  const { legs, budget, submitLeg, unknownLeg, reconcileLeg, switchWallet, setEnding } = usePrototype();
  const sized = harbourAt(budget);
  const northSpend = formatMicro(sized.rows[0]!.spend);
  const recovery = legs.north === "reconciled" && legs.east === "unknown" && legs.west === "ready";
  const finished = legs.north === "reconciled" && legs.east === "reconciled" && legs.west === "reconciled";

  const current: LegName = legs.north !== "reconciled" ? "north" : legs.east !== "reconciled" ? "east" : "west";
  const title =
    finished
      ? "All three legs reconciled"
      : legs[current] === "unknown"
        ? `${label[current]} needs a recorded signature`
        : legs[current] === "submitted"
          ? `${label[current]} is waiting on confirmation`
          : `Approve ${label[current]}`;

  return (
    <Shell current="Review" step="rehearse">
      <div className="max-w-xl">
        <ol className="flex gap-4 font-mono text-[11px] text-muted">
          {(["north", "east", "west"] as const).map((name, index) => (
            <li key={name} className={name === current && !finished ? "text-ink" : ""}>
              {index + 1} {label[name]}
              {legs[name] === "reconciled" ? " · done" : ""}
            </li>
          ))}
        </ol>
        <h1 className="mt-4 text-4xl font-medium tracking-tight">{title}</h1>
        {!finished ? (
          <>
            <p className="mt-4 font-mono text-3xl">{current === "north" ? northSpend : formatMicro(sized.rows[current === "east" ? 1 : 2]!.spend)}</p>
            <p className="mt-2 text-sm text-muted">mUSDC on this leg. The later quote uses North’s spend {northSpend}.</p>
          </>
        ) : null}

        <div className="mt-6 flex flex-wrap gap-2">
          {current === "north" ? (
            <LegActions name="north" state={legs.north} previous="reconciled" canStart={legs.north === "ready"} submit={submitLeg} unknown={unknownLeg} reconcile={reconcileLeg} label="Approve North only" />
          ) : null}
          {current === "east" ? (
            <LegActions name="east" state={legs.east} previous={legs.north} canStart={legs.north === "reconciled"} submit={submitLeg} unknown={unknownLeg} reconcile={reconcileLeg} label="Approve East" />
          ) : null}
          {current === "west" && !finished ? (
            <LegActions name="west" state={legs.west} previous={legs.east} canStart={legs.east === "reconciled"} submit={submitLeg} unknown={unknownLeg} reconcile={reconcileLeg} label="Approve West" />
          ) : null}
          {recovery ? (
            <Link href="/recover" className={action}>
              Open recovery
            </Link>
          ) : null}
          {finished ? (
            <Link href="/settle" className={action} onClick={() => setEnding("pending")}>
              Harbour has expired
            </Link>
          ) : null}
        </div>
        <button type="button" className={`${quiet} mt-6`} onClick={() => switchWallet()}>
          Switch wallet
        </button>
      </div>
    </Shell>
  );
}

const label: Record<LegName, string> = { north: "North", east: "East", west: "West" };

function LegActions({
  name,
  state,
  previous,
  canStart,
  submit,
  unknown,
  reconcile,
  label,
}: {
  name: LegName;
  state: LegState;
  previous: LegState | "reconciled";
  canStart: boolean;
  submit: (leg: LegName) => void;
  unknown: (leg: LegName) => void;
  reconcile: (leg: LegName) => void;
  label: string;
}) {
  if (state === "ready" && canStart && (name === "north" || previous === "reconciled")) {
    return (
      <button type="button" className={action} onClick={() => submit(name)}>
        {label}
      </button>
    );
  }
  if (state === "submitted") {
    return (
      <>
        <button type="button" className={quiet} onClick={() => unknown(name)}>
          The confirmation is missing
        </button>
        <button type="button" className={action} onClick={() => reconcile(name)}>
          Reconcile {name === "north" ? "North" : name === "east" ? "East" : "West"}
        </button>
      </>
    );
  }
  if (state === "unknown") {
    return (
      <button type="button" className={action} onClick={() => reconcile(name)}>
        Reconcile the recorded signature
      </button>
    );
  }
  return null;
}
