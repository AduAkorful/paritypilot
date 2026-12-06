import assert from "node:assert/strict";
import test from "node:test";
import { createSkippingDuplicates, isDuplicateKey } from "../../src/db.js";

test("an existing key is recognised from a local file and from Turso, and nothing else is", async () => {
  const turso = new Error(`Error occurred during query execution: ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(SqliteError { extended_code: 1, message: Some("SQLITE_CONSTRAINT: SQLite error: UNIQUE constraint failed: WalletNotification.wallet, WalletNotification.eventKey") }), transient: false })`);
  assert.equal(isDuplicateKey(Object.assign(new Error("Unique constraint failed"), { code: "P2002" })), true);
  assert.equal(isDuplicateKey(turso), true);
  assert.equal(isDuplicateKey(new Error(`SqliteError { extended_code: 1, message: Some("SQLITE_CONSTRAINT: SQLite error: FOREIGN KEY constraint failed") }`)), false);
  assert.equal(isDuplicateKey(Object.assign(new Error("UNIQUE constraint failed"), { code: "P2003" })), false);
  assert.equal(isDuplicateKey(new Error("socket hang up")), false);

  let calls = 0;
  const result = await createSkippingDuplicates(async () => { if (++calls === 2) throw turso; }, [1, 2, 3]);
  assert.deepEqual(result, { count: 2 });
  await assert.rejects(createSkippingDuplicates(async () => { throw new Error("socket hang up"); }, [1]));
});
