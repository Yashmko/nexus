/**
 * Opt-in real MySQL migration verification. This script is destructive only to
 * an explicitly isolated database whose name ends in `_test`.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConnection, type Connection } from "mysql2/promise";

type JournalEntry = { idx: number; tag: string; when: number; breakpoints: boolean };
type Journal = { version: number; dialect: string; entries: JournalEntry[] };

const databaseUrl = process.env.MYSQL_MIGRATION_TEST_DATABASE_URL;
const startedAt = Date.now();
let connection: Connection | undefined;
let temporaryDirectory: string | undefined;

function assertIsolatedDatabase(value: string | undefined): asserts value is string {
  if (process.env.NEXUS_MYSQL_TEST !== "isolated") throw new Error("Set NEXUS_MYSQL_TEST=isolated to opt in to destructive test-database verification.");
  if (!value) throw new Error("MYSQL_MIGRATION_TEST_DATABASE_URL is required.");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("MYSQL_MIGRATION_TEST_DATABASE_URL must be a MySQL URL."); }
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mysql2:") throw new Error("MYSQL_MIGRATION_TEST_DATABASE_URL must use mysql://.");
  if (!/_test\/?$/i.test(parsed.pathname)) throw new Error("The migration test database name must end in _test.");
}

async function main() {
  assertIsolatedDatabase(databaseUrl);
  const sourceDirectory = path.resolve("drizzle");
  const journal = JSON.parse(await fs.readFile(path.join(sourceDirectory, "meta/_journal.json"), "utf8")) as Journal;
  assert.equal(journal.entries.length, 4, "Expected the four canonical migration entries.");
  temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "nexus-mysql-migration-"));
  await fs.mkdir(path.join(temporaryDirectory, "meta"));
  connection = await createConnection(databaseUrl);
  const { drizzle } = await import("drizzle-orm/mysql2");
  const { migrate } = await import("drizzle-orm/mysql2/migrator");
  const db = drizzle(connection);

  const writeJournal = async (entries: JournalEntry[]) => {
    await fs.writeFile(path.join(temporaryDirectory!, "meta/_journal.json"), JSON.stringify({ ...journal, entries }, null, 2));
  };
  const copyMigration = async (entry: JournalEntry) => {
    await fs.copyFile(path.join(sourceDirectory, `${entry.tag}.sql`), path.join(temporaryDirectory!, `${entry.tag}.sql`));
  };

  // Phase 1: apply the original schema through the real Drizzle migrator.
  for (const entry of journal.entries.slice(0, 3)) await copyMigration(entry);
  await writeJournal(journal.entries.slice(0, 3));
  await migrate(db, { migrationsFolder: temporaryDirectory });

  await connection.query("INSERT INTO users (openId, name, email, role) VALUES ('legacy-migration-user', 'Legacy user', 'legacy@example.invalid', 'user')");
  await connection.query("INSERT INTO missions (missionKey, ownerId, title, account, scope) SELECT 'MIS-LEGACY-MIGRATION', id, 'Legacy case', 'legacy-account', 'legacy-scope' FROM users WHERE openId = 'legacy-migration-user'");
  await connection.query("INSERT INTO report_records (ownerId, missionId, title, scope, status, summary, findingSnapshot, evidenceSnapshot) SELECT id, 'MIS-LEGACY-MIGRATION', 'Legacy report', 'legacy-scope', 'complete', 'legacy summary', '[]', '[]' FROM users WHERE openId = 'legacy-migration-user'");
  await connection.query("INSERT INTO mission_activity (missionId, actorId, action, summary) SELECT m.id, u.id, 'legacy_event', 'Legacy activity' FROM missions m JOIN users u ON u.id = m.ownerId WHERE m.missionKey = 'MIS-LEGACY-MIGRATION'");
  await connection.query("INSERT INTO mission_attachments (missionId, uploadedById, fileName, mimeType, fileKey, url, sizeBytes) SELECT m.id, u.id, 'legacy.txt', 'text/plain', 'missions/legacy/legacy.txt', '/manus-storage/missions/legacy/legacy.txt', 7 FROM missions m JOIN users u ON u.id = m.ownerId WHERE m.missionKey = 'MIS-LEGACY-MIGRATION'");

  // Phase 2: apply only the additive canonical migration and verify legacy rows.
  await copyMigration(journal.entries[3]!);
  await writeJournal(journal.entries);
  await migrate(db, { migrationsFolder: temporaryDirectory });
  const [legacyReports] = await connection.query("SELECT source, missionInternalId, snapshot, revision FROM report_records WHERE missionId = 'MIS-LEGACY-MIGRATION'");
  assert.equal((legacyReports as Array<Record<string, unknown>>)[0]?.source, "legacy");
  assert.equal((legacyReports as Array<Record<string, unknown>>)[0]?.missionInternalId, null);
  assert.equal((legacyReports as Array<Record<string, unknown>>)[0]?.snapshot, null);
  const [legacyActivity] = await connection.query("SELECT previousHash, entryHash FROM mission_activity WHERE action = 'legacy_event'");
  assert.equal((legacyActivity as Array<Record<string, unknown>>)[0]?.entryHash, null);
  const [sessionTable] = await connection.query("SHOW TABLES LIKE 'auth_sessions'");
  assert.equal((sessionTable as unknown[]).length, 1);
  const [canonicalColumns] = await connection.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'report_records' AND COLUMN_NAME IN ('missionInternalId', 'revision', 'snapshot', 'contentHash')");
  assert.equal((canonicalColumns as unknown[]).length, 4);

  // Phase 3: drop only this disposable database's tables and apply all migrations
  // from an empty schema to cover the fresh-install path as well.
  await connection.query("SET FOREIGN_KEY_CHECKS=0");
  for (const table of ["mission_notifications", "mission_attachments", "mission_activity", "mission_approvals", "mission_assignments", "report_records", "auth_sessions", "missions", "users", "__drizzle_migrations"]) {
    await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
  }
  await connection.query("SET FOREIGN_KEY_CHECKS=1");
  await writeJournal(journal.entries);
  await migrate(db, { migrationsFolder: temporaryDirectory });
  const [freshTables] = await connection.query("SHOW TABLES");
  const tableNames = (freshTables as Array<Record<string, string>>).map((row) => Object.values(row)[0]);
  for (const table of ["users", "missions", "auth_sessions", "report_records", "mission_activity", "mission_attachments"]) assert(tableNames.includes(table), `Fresh migration missing ${table}`);

  console.log(JSON.stringify({ status: "passed", freshMigration: true, upgradedMigration: true, legacyRowsPreserved: true, durationMs: Date.now() - startedAt }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  if (connection) await connection.end().catch(() => undefined);
  if (temporaryDirectory) await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
});
