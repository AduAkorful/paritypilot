import { createClient } from "@libsql/client";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { databaseConfig } from "./db.js";

const directory = fileURLToPath(new URL("../prisma/sqlite/", import.meta.url));

/**
 * Applies every SQL file in prisma/sqlite that the database has not recorded, in name order. Prisma's own
 * migrate command cannot reach a Turso database, so this keeps the same `_prisma_migrations` record it would.
 */
export async function migrate(url?: string, authToken?: string): Promise<string[]> {
  const client = createClient(databaseConfig(url, authToken));
  try {
    await client.execute(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" TEXT PRIMARY KEY NOT NULL, "checksum" TEXT NOT NULL, "finished_at" DATETIME, "migration_name" TEXT NOT NULL,
      "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0)`);
    const applied = new Set((await client.execute(`SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL`)).rows.map(row => String(row.migration_name)));
    const done: string[] = [];
    for (const file of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
      const name = file.slice(0, -4);
      if (applied.has(name)) continue;
      const sql = readFileSync(directory + file, "utf8");
      // The schema and its record go in together: a failure leaves neither.
      const statements = sql.split(/;\s*$/m).map(part => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean);
      await client.batch([...statements, {
        sql: `INSERT INTO "_prisma_migrations" ("id", "checksum", "migration_name", "finished_at", "applied_steps_count") VALUES (?, ?, ?, current_timestamp, 1)`,
        args: [randomUUID(), createHash("sha256").update(sql).digest("hex"), name],
      }], "write");
      done.push(name);
    }
    return done;
  } finally {
    client.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const done = await migrate();
  process.stdout.write(done.length ? `Applied ${done.join(", ")}\n` : "The database is up to date.\n");
}
