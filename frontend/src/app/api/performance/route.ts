import { NextResponse, type NextRequest } from "next/server";

const metricNames = new Set(["FCP", "LCP", "CLS", "INP", "TTFB", "FID", "API", "HYDRATION", "ROUTE_RENDER", "RENDER", "JS"]);
const routes = new Set(["home", "scanner", "market", "size", "review", "positions", "alerts", "activity", "progress", "recover", "settle", "quality", "wallet", "other"]);
const apiNames = new Set(["catalog", "market", "sizing", "history", "past_prices", "other"]);

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 2048) return NextResponse.json({ ok: false }, { status: 413 });
  let input: unknown;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > 2048) return NextResponse.json({ ok: false }, { status: 413 });
    input = JSON.parse(body);
  } catch { return NextResponse.json({ ok: false }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return NextResponse.json({ ok: false }, { status: 400 });
  const metric = input as Record<string, unknown>;
  if (typeof metric.name !== "string" || !metricNames.has(metric.name) || typeof metric.route !== "string" || !routes.has(metric.route) ||
      typeof metric.value !== "number" || !Number.isFinite(metric.value) || metric.value < 0 || metric.value > 120_000 ||
      (metric.api !== undefined && (typeof metric.api !== "string" || !apiNames.has(metric.api))) ||
      (metric.bytes !== undefined && (typeof metric.bytes !== "number" || !Number.isSafeInteger(metric.bytes) || metric.bytes < 0 || metric.bytes > 20_000_000))) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  console.info(JSON.stringify({ event: "paritypilot_performance", name: metric.name, route: metric.route, value: metric.value,
    ...(typeof metric.api === "string" ? { api: metric.api } : {}), ...(typeof metric.bytes === "number" ? { bytes: metric.bytes } : {}) }));
  return new Response(null, { status: 204 });
}
