import type { CreatorRecord } from "@paritypilot/domain";

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A wait in the largest unit that keeps it readable: "3 days", "5 hours", "20 minutes". */
export function waitLabel(seconds: number): string {
  if (seconds >= 2 * 86_400) return `${Math.floor(seconds / 86_400)} days`;
  if (seconds >= 3_600) return plural(Math.floor(seconds / 3_600), "hour");
  if (seconds >= 60) return plural(Math.floor(seconds / 60), "minute");
  return "under a minute";
}

/** One sentence on how this creator has handled results so far. */
export function creatorSummary(record: CreatorRecord): string {
  if (record.ended === 0) {
    return record.created <= 1
      ? "This is the creator's first market seen on PREDICT's Devnet program, so there is no record of how they settle."
      : `None of this creator's ${record.created} markets has finished yet, so there is no record of how they settle.`;
  }
  const finished = plural(record.ended, "finished market");
  if (record.settled === 0 && record.cancelled === 0) {
    return `This creator has not named a result yet: ${record.ended === 1 ? "their 1 finished market is" : `all ${record.ended} of their finished markets are`} still waiting.`;
  }
  const parts = [`named a winner in ${record.settled}`];
  if (record.cancelled > 0) parts.push(`cancelled ${record.cancelled}`);
  parts.push(record.awaiting > 0 ? `left ${record.awaiting} waiting for a result` : "left none waiting");
  const list = parts.length === 2 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Of this creator's ${finished}, they ${list}.`;
}

/** Whether this creator has ever named a winner; the Markets filter uses it. */
export const creatorHasSettled = (record: CreatorRecord | undefined) => (record?.settled ?? 0) > 0;

/** The creator's record in a few words, for a list row. Null when no record was read. */
export function creatorLine(record: CreatorRecord | undefined): string | null {
  if (!record) return null;
  if (record.settled > 0) return `Creator named ${plural(record.settled, "result")}${record.awaiting > 0 ? `, ${record.awaiting} waiting` : ""}`;
  if (record.awaiting > 0) return `Creator has ${plural(record.awaiting, "result")} waiting`;
  return "Creator has named no result yet";
}
