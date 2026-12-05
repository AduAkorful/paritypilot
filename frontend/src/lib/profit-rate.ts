import type { ProfitRate } from "@paritypilot/domain";
import { signedUsdMicro } from "@/lib/money";

/** "12 days" or "1 day". A market closing within a day is counted as one day. */
export const daysLabel = (rate: ProfitRate) => rate.days === 1 ? "1 day" : `${rate.days} days`;

/** "+$0.10 a day". */
export const perDayLabel = (rate: ProfitRate) => `${signedUsdMicro(rate.perDayMicro.toString()) ?? "—"} a day`;

/** "365% a year", a simple rate that is not compounded. Above 1,000% it is shown without decimals. */
export function yearLabel(rate: ProfitRate): string {
  const percent = Number(rate.annualisedBps) / 100;
  const shown = Math.abs(percent) >= 1000 ? Math.round(percent).toLocaleString("en-US") : percent.toFixed(Math.abs(percent) >= 100 ? 0 : 1);
  return `${shown}% a year`;
}
