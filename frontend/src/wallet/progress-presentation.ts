import type { ScannerMarket } from "@paritypilot/domain";

export type ProgressLifecycle = ScannerMarket["lifecycle"] | undefined;

export function marketHasSettled(lifecycle: ProgressLifecycle): boolean {
  return lifecycle === "resolved" || lifecycle === "cancelled";
}
