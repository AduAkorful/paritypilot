/** The parity bar in miniature: three outcome segments and the fixed 100% mark. */
export function BrandMark({ width = 30 }: { width?: number }) {
  return (
    <svg width={width} height={(width * 22) / 30} viewBox="0 0 30 22" aria-hidden="true">
      <rect x="0" y="7" width="11" height="8" rx="2.5" fill="var(--o1)" />
      <rect x="12" y="7" width="7" height="8" rx="2.5" fill="var(--o2)" />
      <rect x="20" y="7" width="8" height="8" rx="2.5" fill="var(--o3)" />
      <rect x="24" y="1" width="2.4" height="20" rx="1.2" fill="var(--ink)" />
    </svg>
  );
}
