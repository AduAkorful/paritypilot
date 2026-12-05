export default function Loading() {
  return (
    <main className="page" aria-busy="true" aria-label="Loading page">
      <div className="skel">
        <i style={{ width: 120 }} />
        <i style={{ maxWidth: 520, height: 44, marginTop: 16 }} />
        <i style={{ maxWidth: 640, marginTop: 14 }} />
        <i style={{ height: 128, marginTop: 32, borderRadius: 16 }} />
        <i style={{ height: 128, marginTop: 12, borderRadius: 16 }} />
      </div>
      <p className="sr-only" role="status">Loading page content.</p>
    </main>
  );
}
