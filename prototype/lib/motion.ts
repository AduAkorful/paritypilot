import gsap from "gsap";
import { CustomEase } from "gsap/CustomEase";

/**
 * Motion tokens for the storyboard beats. Workbench changes stay inside 150–250 ms.
 * The tour opening is the only longer move. Markup is the finished state, so reduced
 * motion shows that state and skips the travel.
 *
 * Figures replace in place. They do not roll, scramble, or blur.
 */

export const MS = {
  /** A tick or a press. */
  tick: 120,
  /** A status word. */
  quick: 180,
  /** The usual change. */
  base: 200,
  /** A slip opening, or the three marks carrying across. */
  arrive: 220,
  /** The tour opening only. */
  tour: 900,
} as const;

/** Durations in seconds, for a timeline. */
export const D = {
  tick: MS.tick / 1000,
  quick: MS.quick / 1000,
  base: MS.base / 1000,
  arrive: MS.arrive / 1000,
  tour: MS.tour / 1000,
} as const;

/** Stagger between siblings, in seconds. */
export const S = {
  /** Scanner slips. */
  slip: 0.04,
  /** Leg rows and fields inside one slip. */
  row: 0.05,
} as const;

type EaseDef = { css: string; path: string; use: string };

function cubic(x1: number, y1: number, x2: number, y2: number, use: string): EaseDef {
  return {
    css: `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`,
    path: `M0,0 C${x1},${y1} ${x2},${y2} 1,1`,
    use,
  };
}

export const EASES = {
  arrive: cubic(0.16, 1, 0.3, 1, "Something entering. Fast start, soft landing."),
  settle: cubic(0.2, 0, 0, 1, "A change inside the view."),
  depart: cubic(0.4, 0, 1, 1, "Something leaving."),
  notch: cubic(0.22, 1.08, 0.36, 1, "The hundred line’s notch. One small overshoot, then it sits."),
} as const;

export type EaseName = keyof typeof EASES;

export const E = (name: EaseName) => `pp.${name}`;

let registered = false;

export function registerMotion() {
  if (registered || typeof window === "undefined") return;
  gsap.registerPlugin(CustomEase);
  for (const [name, def] of Object.entries(EASES)) {
    CustomEase.create(`pp.${name}`, def.path);
  }
  registered = true;
}

export const PRINCIPLES = [
  "Only money, trust, time, and progress move.",
  "A change the person caused takes 150–250 ms.",
  "A refresh replaces a figure in place and keeps the selected row, scroll, and focus.",
  "The hundred line is the one mark that may overshoot, and only as the notch lands.",
  "The tour opening may run 900 ms. Skip and Continue are available immediately.",
  "Reduced motion shows the finished beat.",
  "An unknown result holds. It does not resolve itself.",
] as const;

export const REDUCED: { motion: string; becomes: string }[] = [
  { motion: "Slips arriving", becomes: "The finished slip, in place" },
  { motion: "The hundred line drawing to its notch", becomes: "The finished line, with the notch and the hatch" },
  { motion: "A figure writing in", becomes: "The final figure" },
  { motion: "A status word replacing another", becomes: "The new word" },
  { motion: "The tour opening", becomes: "The finished frame. Skip and Continue are already there" },
  { motion: "An unknown result", becomes: "It stays unknown. Nothing moves it on" },
  { motion: "Quote age", becomes: "A label. It does not tick" },
];

type Tl = gsap.core.Timeline;
type Pos = gsap.Position;

/** A slip or a mark arrives. The element’s own place is the end state. */
export function arrive(tl: Tl, targets: gsap.TweenTarget, at: Pos, vars: gsap.TweenVars = {}) {
  tl.from(targets, { opacity: 0, y: 8, duration: D.arrive, ease: E("arrive"), ...vars }, at);
}

/** A figure or a status replaces what was there. No travel. */
export function settle(tl: Tl, targets: gsap.TweenTarget, at: Pos) {
  tl.from(targets, { opacity: 0, duration: D.base, ease: E("settle") }, at);
}

/** A sheet or a tour frame leaves. */
export function depart(tl: Tl, targets: gsap.TweenTarget, at: Pos) {
  tl.to(targets, { opacity: 0, duration: D.quick, ease: E("depart") }, at);
}

/** The hundred line draws on. Paths need pathLength="1". The notch uses the one overshoot. */
export function draw(tl: Tl, targets: gsap.TweenTarget, at: Pos, stagger = 0) {
  tl.from(targets, { strokeDashoffset: 1, duration: D.base, ease: E("notch"), stagger }, at);
}

/** Leg rows write across. */
export function writeIn(tl: Tl, targets: gsap.TweenTarget, at: Pos, stagger: number = S.row) {
  tl.from(targets, { clipPath: "inset(0 100% 0 0)", duration: D.base, ease: E("settle"), stagger }, at);
}
