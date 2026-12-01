"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { CATALOG_BUDGET } from "@/lib/sizing";

export type Board = "current" | "unavailable" | "empty";
export type QuoteLife = "fresh" | "expired";
export type SizableId = "harbour" | "inland";
export type LegName = "north" | "east" | "west";
export type LegState = "ready" | "submitted" | "unknown" | "reconciled";
export type Ending = "none" | "pending" | "claimable" | "receipt" | "cancelled";

export type Legs = Record<LegName, LegState>;

const readyLegs = (): Legs => ({ north: "ready", east: "ready", west: "ready" });

type Wallet = {
  kind: "none" | "guest";
  refused: boolean;
  phantomMissing: boolean;
  forgotten: boolean;
  faucet: "idle" | "waiting";
  balances: "read" | "unavailable";
};

type State = {
  board: Board;
  setBoard: (board: Board) => void;
  budget: bigint;
  setBudget: (budget: bigint) => void;
  life: Record<SizableId, QuoteLife>;
  expire: (id: SizableId) => void;
  refresh: (id: SizableId) => void;
  wallet: Wallet;
  chooseGuest: () => boolean;
  forgetGuest: () => void;
  setRefused: (refused: boolean) => void;
  markPhantomMissing: () => void;
  requestFunds: () => void;
  failBalances: () => void;
  readBalances: () => void;
  legs: Legs;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
  ending: Ending;
  submitLeg: (leg: LegName) => void;
  unknownLeg: (leg: LegName) => void;
  reconcileLeg: (leg: LegName) => void;
  setEnding: (ending: Ending) => void;
  switchWallet: () => void;
  alerts: { cutoff: boolean; quality: boolean };
  saveAlertsOff: () => void;
  approved: boolean;
  approveHarbour: () => void;
};

const PrototypeContext = createContext<State | null>(null);

export function PrototypeState({ children }: { children: ReactNode }) {
  const [board, setBoard] = useState<Board>("current");
  const [budget, setBudget] = useState(CATALOG_BUDGET);
  const [life, setLife] = useState<Record<SizableId, QuoteLife>>({ harbour: "fresh", inland: "fresh" });
  const [wallet, setWallet] = useState<Wallet>({
    kind: "none",
    refused: false,
    phantomMissing: false,
    forgotten: false,
    faucet: "idle",
    balances: "read",
  });
  const [legs, setLegs] = useState<Legs>(readyLegs);
  const [acknowledged, setAcknowledged] = useState(false);
  const [ending, setEnding] = useState<Ending>("none");
  const [alerts, setAlerts] = useState({ cutoff: true, quality: true });
  const [approved, setApproved] = useState(false);

  const expire = (id: SizableId) => setLife((current) => ({ ...current, [id]: "expired" }));
  const refresh = (id: SizableId) => setLife((current) => ({ ...current, [id]: "fresh" }));

  const chooseGuest = () => {
    if (wallet.refused) return false;
    setWallet((current) => ({
      ...current,
      kind: "guest",
      phantomMissing: false,
      forgotten: false,
      faucet: "idle",
      balances: "read",
    }));
    return true;
  };

  const forgetGuest = () => {
    setWallet((current) => ({ ...current, kind: "none", forgotten: true, faucet: "idle", balances: "read" }));
    setAcknowledged(false);
    setLegs((current) => {
      const started = Object.values(current).some((state) => state !== "ready");
      return started ? current : readyLegs();
    });
  };

  const setRefused = (refused: boolean) => {
    setWallet((current) => ({ ...current, refused, phantomMissing: false }));
  };

  const markPhantomMissing = () => {
    if (wallet.refused) return;
    setWallet((current) => ({ ...current, phantomMissing: true }));
  };

  const requestFunds = () => {
    if (wallet.kind !== "guest" || wallet.refused) return;
    setWallet((current) => ({ ...current, faucet: "waiting" }));
  };

  const failBalances = () => {
    if (wallet.refused) return;
    setWallet((current) => ({ ...current, balances: "unavailable" }));
  };

  const readBalances = () => {
    if (wallet.refused) return;
    setWallet((current) => ({ ...current, balances: "read", faucet: "idle" }));
  };

  const submitLeg = (leg: LegName) => {
    setLegs((current) => (current[leg] === "ready" ? { ...current, [leg]: "submitted" } : current));
  };

  const unknownLeg = (leg: LegName) => {
    setLegs((current) => (current[leg] === "submitted" ? { ...current, [leg]: "unknown" } : current));
  };

  const reconcileLeg = (leg: LegName) => {
    setLegs((current) => (current[leg] === "unknown" || current[leg] === "submitted" ? { ...current, [leg]: "reconciled" } : current));
  };

  const switchWallet = () => {
    setWallet((current) => ({
      ...current,
      kind: "none",
      forgotten: false,
      phantomMissing: false,
      faucet: "idle",
      balances: "read",
    }));
    setAcknowledged(false);
    setLegs((current) => ({
      north: current.north === "submitted" ? "unknown" : current.north,
      east: current.east === "submitted" ? "unknown" : current.east,
      west: current.west === "submitted" ? "unknown" : current.west,
    }));
  };

  const saveAlertsOff = () => setAlerts({ cutoff: false, quality: false });
  const approveHarbour = () => setApproved(true);

  return (
    <PrototypeContext.Provider
      value={{
        board,
        setBoard,
        budget,
        setBudget,
        life,
        expire,
        refresh,
        wallet,
        chooseGuest,
        forgetGuest,
        setRefused,
        markPhantomMissing,
        requestFunds,
        failBalances,
        readBalances,
        legs,
        acknowledged,
        setAcknowledged,
        ending,
        submitLeg,
        unknownLeg,
        reconcileLeg,
        setEnding,
        switchWallet,
        alerts,
        saveAlertsOff,
        approved,
        approveHarbour,
      }}
    >
      {children}
    </PrototypeContext.Provider>
  );
}

export function usePrototype() {
  const value = useContext(PrototypeContext);
  if (!value) throw new Error("Prototype state is missing.");
  return value;
}
