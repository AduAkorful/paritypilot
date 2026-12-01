export function Logo({ className = "size-8 shrink-0" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <clipPath id="pp-west">
          <rect x="18.9" y="6" width="10.2" height="20" rx="2" />
        </clipPath>
        <pattern id="pp-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line x1="0" y1="0" x2="0" y2="3" stroke="var(--hatch)" strokeWidth="1.4" />
        </pattern>
      </defs>
      <rect width="32" height="32" rx="8" fill="var(--slip)" stroke="var(--line)" />
      <rect x="3" y="6" width="6.8" height="20" rx="2" fill="currentColor" />
      <rect x="11.1" y="6" width="6.5" height="20" rx="2" fill="currentColor" />
      <g clipPath="url(#pp-west)">
        <rect x="18.9" y="6" width="10.2" height="20" fill="currentColor" />
        <rect x="26.2" y="6" width="3" height="20" fill="url(#pp-hatch)" />
      </g>
      <rect x="24.4" y="3.5" width="2.2" height="25" rx="1.1" fill="var(--rule)" />
    </svg>
  );
}
