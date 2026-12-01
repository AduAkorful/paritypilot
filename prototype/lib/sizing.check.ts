import { CATALOG_BUDGET, formatMicro, harbourAt, inlandAt, readSize } from "./sizing.ts";

const at10 = harbourAt(CATALOG_BUDGET);
const checks: [string, string, string][] = [
  ["spend", formatMicro(at10.spend), "10.000000"],
  ["fees", formatMicro(at10.fees), "0.100000"],
  ["north spend", formatMicro(at10.rows[0]!.spend), "3.400000"],
  ["east fee", formatMicro(at10.rows[1]!.fee), "0.033000"],
  ["west minimum", formatMicro(at10.rows[2]!.minimum), "5.200000"],
  ["protected payout", formatMicro(at10.protectedPayout), "10.450000"],
  ["protected", formatMicro(at10.protected, "plus"), "+0.450000"],
  ["optimistic", formatMicro(at10.optimistic, "plus"), "+0.750000"],
  ["cancellation", formatMicro(at10.cancellation), "15.750000"],
  ["bps", at10.bps.toString(), "450"],
];

const at5 = harbourAt(5_000_000n);
checks.push(["5 protected", formatMicro(at5.protected, "plus"), "+0.225000"]);
checks.push(["5 bps", at5.bps.toString(), "450"]);

const at25 = harbourAt(25_000_000n);
checks.push(["25 optimistic", formatMicro(at25.optimistic, "plus"), "+1.875000"]);

const inland = inlandAt(CATALOG_BUDGET);
checks.push(["inland protected", formatMicro(inland.protected), "−0.400000"]);
checks.push(["inland optimistic", formatMicro(inland.optimistic, "plus"), "+0.050000"]);

const cap = readSize("100");
const over = readSize("100.000001");
const zero = readSize("0");
const messy = readSize("1.1234567");
const empty = readSize("  ");
const word = readSize("ten");
if (!cap.ok || cap.micro !== 100_000_000n) checks.push(["cap", "bad", "100"]);
if (over.ok || over.reason !== "cap") checks.push(["over", "bad", "cap"]);
if (zero.ok || zero.reason !== "zero") checks.push(["zero", "bad", "zero"]);
if (messy.ok || messy.reason !== "decimals") checks.push(["messy", "bad", "decimals"]);
if (empty.ok || empty.reason !== "empty") checks.push(["empty", "bad", "empty"]);
if (word.ok || word.reason !== "format") checks.push(["word", "bad", "format"]);

const failed = checks.filter(([, got, want]) => got !== want);
if (failed.length) {
  console.error(failed);
  process.exit(1);
}
console.log("sizing ok");
