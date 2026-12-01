/**
 * Storyboard thumbnails on a 160×100 canvas. A dashed arrow means movement.
 * Tones use the frame tokens: rule for the notch, surplus for a positive protected
 * figure, short for a negative or failed leg, held for stale or unknown.
 */

export type Tone = "ink" | "rule" | "surplus" | "short" | "held" | "ghost";

export type Shape =
  | { t: "doc"; x: number; y: number; w: number; h: number; tone?: Tone; fill?: boolean }
  | { t: "rows"; x: number; y: number; w: number; n: number; gap?: number; tone?: Tone }
  | { t: "stamp"; x: number; y: number; r?: number; tone?: Tone; word?: string }
  | { t: "text"; x: number; y: number; s: string; size?: number; tone?: Tone; mono?: boolean; anchor?: "start" | "middle" | "end" }
  | { t: "arrow"; x1: number; y1: number; x2: number; y2: number; tone?: Tone }
  | { t: "btn"; x: number; y: number; w: number; s: string; filled?: boolean; tone?: Tone }
  | { t: "bar"; x: number; y: number; w: number; h: number; tone?: Tone; outline?: boolean }
  | { t: "tick"; x: number; y: number; tone?: Tone; cross?: boolean }
  | { t: "line"; x1: number; y1: number; x2: number; y2: number; tone?: Tone; dash?: boolean; w?: number }
  | { t: "step"; pts: [number, number][]; tone?: Tone; dash?: boolean };

const color = (tone: Tone = "ink") => {
  if (tone === "rule") return "var(--rule)";
  if (tone === "surplus") return "var(--surplus)";
  if (tone === "short") return "var(--short)";
  if (tone === "held") return "var(--held)";
  if (tone === "ghost") return "var(--muted)";
  return "var(--ink)";
};

function Draw({ s }: { s: Shape }) {
  switch (s.t) {
    case "doc":
      return (
        <rect
          x={s.x}
          y={s.y}
          width={s.w}
          height={s.h}
          rx="2"
          fill={s.fill === false ? "none" : "var(--slip)"}
          stroke={color(s.tone)}
          strokeWidth="0.8"
          strokeDasharray={s.tone === "ghost" ? "2 2" : undefined}
        />
      );
    case "rows":
      return (
        <g>
          {Array.from({ length: s.n }, (_, i) => (
            <line
              key={i}
              x1={s.x}
              x2={s.x + s.w}
              y1={s.y + i * (s.gap ?? 5)}
              y2={s.y + i * (s.gap ?? 5)}
              stroke={color(s.tone ?? "ghost")}
              strokeWidth="0.6"
            />
          ))}
        </g>
      );
    case "stamp":
      return (
        <g transform={`rotate(-8 ${s.x} ${s.y})`}>
          {s.word ? (
            <>
              <rect x={s.x - 18} y={s.y - 5} width="36" height="10" fill="var(--slip)" stroke={color(s.tone ?? "held")} strokeWidth="0.8" />
              <text x={s.x} y={s.y + 2.2} fontSize="4.6" textAnchor="middle" letterSpacing="0.6" fill={color(s.tone ?? "held")} fontFamily="IBM Plex Mono, monospace">
                {s.word}
              </text>
            </>
          ) : (
            <circle cx={s.x} cy={s.y} r={s.r ?? 6} fill="none" stroke={color(s.tone ?? "rule")} strokeWidth="0.9" />
          )}
        </g>
      );
    case "text":
      return (
        <text
          x={s.x}
          y={s.y}
          fontSize={s.size ?? 5}
          textAnchor={s.anchor ?? "start"}
          fill={color(s.tone)}
          fontFamily={s.mono ? "IBM Plex Mono, monospace" : "IBM Plex Sans, sans-serif"}
        >
          {s.s}
        </text>
      );
    case "arrow": {
      const c = color(s.tone ?? "rule");
      const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
      const hx = (a: number) => s.x2 - 3.2 * Math.cos(ang + a);
      const hy = (a: number) => s.y2 - 3.2 * Math.sin(ang + a);
      return (
        <g>
          <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={c} strokeWidth="0.9" strokeDasharray="2 1.6" />
          <path d={`M ${hx(0.5)} ${hy(0.5)} L ${s.x2} ${s.y2} L ${hx(-0.5)} ${hy(-0.5)}`} fill="none" stroke={c} strokeWidth="0.9" />
        </g>
      );
    }
    case "btn":
      return (
        <g>
          <rect x={s.x} y={s.y} width={s.w} height="8" rx="1.5" fill={s.filled ? color(s.tone) : "none"} stroke={color(s.tone)} strokeWidth="0.7" />
          <text x={s.x + s.w / 2} y={s.y + 5.4} fontSize="3.6" textAnchor="middle" fill={s.filled ? "var(--paper)" : color(s.tone)} fontFamily="IBM Plex Sans, sans-serif">
            {s.s}
          </text>
        </g>
      );
    case "bar":
      return (
        <rect
          x={s.x}
          y={s.y}
          width={s.w}
          height={s.h}
          fill={s.outline ? "none" : color(s.tone)}
          stroke={color(s.tone)}
          strokeWidth={s.outline ? 0.7 : 0}
          opacity={s.outline ? 1 : 0.9}
        />
      );
    case "tick":
      return s.cross ? (
        <path d={`M ${s.x - 2} ${s.y - 2} L ${s.x + 2} ${s.y + 2} M ${s.x + 2} ${s.y - 2} L ${s.x - 2} ${s.y + 2}`} stroke={color(s.tone ?? "short")} strokeWidth="0.9" />
      ) : (
        <path d={`M ${s.x - 2.2} ${s.y} L ${s.x - 0.4} ${s.y + 1.7} L ${s.x + 2.4} ${s.y - 2}`} fill="none" stroke={color(s.tone ?? "surplus")} strokeWidth="0.9" />
      );
    case "line":
      return (
        <line
          x1={s.x1}
          y1={s.y1}
          x2={s.x2}
          y2={s.y2}
          stroke={color(s.tone)}
          strokeWidth={s.w ?? 0.8}
          strokeDasharray={s.dash ? "2 2" : undefined}
        />
      );
    case "step":
      return (
        <polyline
          points={s.pts.map((p) => p.join(",")).join(" ")}
          fill="none"
          stroke={color(s.tone)}
          strokeWidth="0.9"
          strokeDasharray={s.dash ? "2 1.6" : undefined}
        />
      );
  }
}

export function Sketch({ shapes, label }: { shapes: Shape[]; label: string }) {
  return (
    <svg viewBox="0 0 160 100" className="block w-full rounded-xl border border-line bg-paper" role="img" aria-label={label}>
      {shapes.map((s, i) => (
        <Draw key={i} s={s} />
      ))}
    </svg>
  );
}
