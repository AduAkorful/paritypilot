"use client";

import { useEffect, useId, useState } from "react";
import { EASES, MS, PRINCIPLES, REDUCED, registerMotion, type EaseName } from "@/lib/motion";

const DURATIONS: { name: string; ms: number; use: string }[] = [
  { name: "Tick", ms: MS.tick, use: "A tick or a press" },
  { name: "Quick", ms: MS.quick, use: "A status word" },
  { name: "Base", ms: MS.base, use: "The usual change" },
  { name: "Arrive", ms: MS.arrive, use: "A slip opening, or the three marks carrying" },
  { name: "Tour", ms: MS.tour, use: "The tour opening only" },
];

function prefersReduced() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function MotionBench() {
  const [playKey, setPlayKey] = useState(0);
  const [reduced, setReduced] = useState(false);
  const [registered, setRegistered] = useState<"pending" | "ready" | "failed">("pending");

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(media.matches);
    apply();
    media.addEventListener("change", apply);
    try {
      registerMotion();
      setRegistered("ready");
    } catch {
      setRegistered("failed");
    }
    return () => media.removeEventListener("change", apply);
  }, []);

  return (
    <div className="mt-8 space-y-10">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="rounded-full bg-ink px-4 py-2 text-sm text-paper"
          onClick={() => setPlayKey((key) => key + 1)}
        >
          Play again
        </button>
        <p className="text-sm text-muted">
          {reduced
            ? "Reduced motion is on. Each sample sits at its finished position."
            : "The ease samples run for 900 ms so the curve is visible. Workbench moves use the shorter durations."}
        </p>
      </div>

      <section aria-labelledby="durations">
        <h2 id="durations" className="text-lg font-medium">
          Durations
        </h2>
        <ul className="mt-4 space-y-3">
          {DURATIONS.map((item) => (
            <li key={item.name} className="panel grid gap-2 rounded-2xl p-4 sm:grid-cols-[8rem_6rem_1fr] sm:items-center">
              <span className="text-sm">{item.name}</span>
              <span className="font-mono text-sm">{item.ms} ms</span>
              <DurationBar ms={item.ms} reduced={reduced} playKey={playKey} label={item.use} />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="eases">
        <h2 id="eases" className="text-lg font-medium">
          Eases
        </h2>
        <ul className="mt-4 space-y-3">
          {(Object.keys(EASES) as EaseName[]).map((name) => (
            <li key={name} className="panel rounded-2xl p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium capitalize">{name}</h3>
                <p className="font-mono text-[11px] text-muted">{EASES[name].css}</p>
              </div>
              <p className="mt-1 text-sm text-muted">{EASES[name].use}</p>
              <EaseTrack name={name} reduced={reduced} playKey={playKey} />
            </li>
          ))}
        </ul>
        {registered === "failed" ? (
          <p className="mt-3 text-sm text-short">The notch ease did not register.</p>
        ) : null}
      </section>

      <section aria-labelledby="reduced">
        <h2 id="reduced" className="text-lg font-medium">
          Reduced motion
        </h2>
        <ul className="mt-4 space-y-2">
          {REDUCED.map((row) => (
            <li key={row.motion} className="panel grid gap-1 rounded-2xl p-4 sm:grid-cols-2">
              <p className="text-sm">{row.motion}</p>
              <p className="text-sm text-muted">{row.becomes}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="principles">
        <h2 id="principles" className="text-lg font-medium">
          Principles
        </h2>
        <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm">
          {PRINCIPLES.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function DurationBar({ ms, reduced, playKey, label }: { ms: number; reduced: boolean; playKey: number; label: string }) {
  const id = useId();
  const [node, setNode] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!node) return;
    node.getAnimations().forEach((animation) => animation.cancel());
    if (reduced || prefersReduced()) {
      node.style.transform = "scaleX(1)";
      return;
    }
    node.style.transform = "scaleX(0)";
    const animation = node.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
      duration: ms,
      easing: EASES.settle.css,
      fill: "forwards",
    });
    return () => animation.cancel();
  }, [node, ms, reduced, playKey]);

  return (
    <div className="h-2 overflow-hidden rounded-full bg-line" role="img" aria-label={label}>
      <div id={id} ref={setNode} className="h-full origin-left bg-rule" style={{ transform: "scaleX(0)" }} />
    </div>
  );
}

function EaseTrack({ name, reduced, playKey }: { name: EaseName; reduced: boolean; playKey: number }) {
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  const [dot, setDot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!track || !dot) return;
    const distance = Math.max(0, track.clientWidth - dot.offsetWidth);
    dot.getAnimations().forEach((animation) => animation.cancel());
    if (reduced || prefersReduced()) {
      dot.style.transform = `translateX(${distance}px)`;
      return;
    }
    dot.style.transform = "translateX(0px)";
    const animation = dot.animate(
      [{ transform: "translateX(0px)" }, { transform: `translateX(${distance}px)` }],
      { duration: MS.tour, easing: EASES[name].css, fill: "forwards" },
    );
    return () => animation.cancel();
  }, [track, dot, name, reduced, playKey]);

  return (
    <div ref={setTrack} className="relative mt-4 h-8 rounded-full bg-line">
      <div ref={setDot} className="absolute top-1 left-1 size-6 rounded-full bg-rule" />
    </div>
  );
}
