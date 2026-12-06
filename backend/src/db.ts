import { PrismaLibSQL } from "@prisma/adapter-libsql";
import { PrismaClient } from "@prisma/client";

/**
 * Storage is SQLite: a Turso database when deployed (`libsql://…` with DATABASE_AUTH_TOKEN), a local file
 * (`file:…`) for development and tests.
 *
 * INVARIANT: one client runs one transaction at a time. The adapter holds a lock from BEGIN to COMMIT, so
 * within a process every `$transaction` is serial. The code that records a signed buy, sale or claim relies
 * on this in place of row locks: it reads a version, then writes, and nothing else can run in between.
 * Two processes writing the same database are kept apart by SQLite itself, which lets one writer commit and
 * fails the other.
 */
export function databaseConfig(url = process.env.DATABASE_URL, authToken = process.env.DATABASE_AUTH_TOKEN) {
  if (!url || !/^(file:|libsql:\/\/|https:\/\/)/.test(url)) throw new Error("DATABASE_URL must be a file: path or a libsql:// address.");
  return { url, authToken: url.startsWith("file:") ? undefined : authToken };
}

export function openDatabase(url?: string, authToken?: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaLibSQL(databaseConfig(url, authToken)) });
}

/**
 * A local file reports an existing key with Prisma's own code. Turso reports it without the SQLite result code the
 * adapter needs to classify it, so there it arrives unclassified and only the SQLite message names it.
 */
export function isDuplicateKey(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: unknown };
  return code === "P2002" || (code === undefined && typeof message === "string" && /SQLITE_CONSTRAINT[^\n]*(UNIQUE|PRIMARY KEY) constraint failed/.test(message));
}

/** A SQLite insert that meets an existing key fails alone, so the rows around it and the open transaction carry on. */
export async function createSkippingDuplicates<Row>(create: (args: { data: Row }) => Promise<unknown>, rows: readonly Row[]): Promise<{ count: number }> {
  let count = 0;
  for (const data of rows) {
    try { await create({ data }); count++; }
    catch (error) { if (!isDuplicateKey(error)) throw error; }
  }
  return { count };
}
