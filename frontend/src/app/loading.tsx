export default function Loading() {
  return (
    <main className="shell-pad mx-auto min-w-0 max-w-6xl py-6" aria-busy="true" aria-label="Loading page">
      <div className="h-7 w-28 animate-pulse rounded bg-slip" />
      <div className="mt-4 h-12 max-w-xl animate-pulse rounded bg-slip" />
      <div className="mt-3 h-5 max-w-2xl animate-pulse rounded bg-slip" />
      <div className="mt-8 space-y-3">
        <div className="h-32 animate-pulse rounded-2xl border border-line bg-slip" />
        <div className="h-32 animate-pulse rounded-2xl border border-line bg-slip" />
      </div>
      <p className="sr-only" role="status">Loading page content.</p>
    </main>
  );
}
