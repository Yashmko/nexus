/** Opt-in real MySQL workflow verification against synthetic, isolated data. */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConnection, type Connection } from "mysql2/promise";
import type { TrpcContext } from "./_core/context";

const databaseUrl = process.env.MYSQL_TEST_DATABASE_URL;
const startedAt = Date.now();
const runId = `${Date.now().toString(36)}`;
const missionPrefix = `MIS-MYSQL-${runId.toUpperCase()}`;
const openId = (role: string) => `mysql-${role}-${runId}`;
let connection: Connection | undefined;
let database: Awaited<ReturnType<typeof import("./db").getDb>> | undefined;
let storageDirectory: string | undefined;
let stage = "initialization";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.stack ?? error.message : String(error);
}

function annotateError(error: unknown): void {
  const annotation = `${stage}: ${errorMessage(error)}`
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
  console.log(`::error::${annotation}`);
}

async function closeDatabaseClient(client: unknown): Promise<void> {
  if (!client || typeof client !== "object") return;
  const candidate = client as {
    end?: (...args: unknown[]) => unknown;
    promise?: () => { end: () => Promise<void> };
  };
  // drizzle-orm/mysql2 creates a callback-based mysql2 pool when given a URL.
  // Its promise facade owns the same pool and returns a real Promise from end.
  if (candidate.promise) {
    await candidate.promise().end();
    return;
  }
  if (!candidate.end) return;
  await new Promise<void>((resolve, reject) => {
    let result: unknown;
    try {
      result = candidate.end!((error?: unknown) => error ? reject(error) : resolve());
    } catch (error) {
      reject(error);
      return;
    }
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).then(() => resolve(), reject);
    } else if (candidate.end!.length === 0) {
      resolve();
    }
  });
}

function assertIsolatedDatabase(value: string | undefined): asserts value is string {
  if (process.env.NEXUS_MYSQL_TEST !== "isolated") throw new Error("Set NEXUS_MYSQL_TEST=isolated to opt in to synthetic MySQL verification.");
  if (!value) throw new Error("MYSQL_TEST_DATABASE_URL is required.");
  const parsed = new URL(value);
  if (parsed.protocol !== "mysql:") throw new Error("MYSQL_TEST_DATABASE_URL must use mysql://.");
  if (!/_test\/?$/i.test(parsed.pathname)) throw new Error("The workflow test database name must end in _test.");
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { code?: string }).code, code);
    return true;
  });
}

async function cleanup(run: string, prefix: string) {
  if (!connection) return;
  const [missionRows] = await connection.query("SELECT id FROM missions WHERE missionKey LIKE ?", [`${prefix}%`]);
  const missionIds = (missionRows as Array<{ id: number }>).map((row) => row.id);
  if (missionIds.length) {
    const placeholders = missionIds.map(() => "?").join(",");
    for (const table of ["report_records", "mission_notifications", "mission_attachments", "mission_activity", "mission_approvals", "mission_assignments"]) {
      const column = table === "report_records" ? "missionInternalId" : "missionId";
      await connection.query(`DELETE FROM \`${table}\` WHERE \`${column}\` IN (${placeholders})`, missionIds);
    }
    await connection.query(`DELETE FROM missions WHERE id IN (${placeholders})`, missionIds);
  }
  await connection.query("DELETE FROM auth_sessions WHERE userId IN (SELECT id FROM users WHERE openId LIKE ?)", [`mysql-%-${run}`]);
  await connection.query("DELETE FROM users WHERE openId LIKE ?", [`mysql-%-${run}`]);
}

async function main() {
  assertIsolatedDatabase(databaseUrl);
  storageDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "nexus-mysql-evidence-"));
  process.env.DATABASE_URL = databaseUrl;
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "isolated-mysql-test-secret";
  process.env.VITE_APP_ID = "nexus-mysql-test";
  process.env.OAUTH_SERVER_URL = "https://oauth.invalid";
  process.env.OAUTH_PORTAL_URL = "https://portal.invalid";
  process.env.AUTH_PROVIDER = "manus";
  process.env.OWNER_OPEN_ID = "";
  process.env.STORAGE_PROVIDER = "local";
  process.env.LOCAL_STORAGE_DIR = storageDirectory;
  process.env.NOTIFICATION_PROVIDER = "none";

  connection = await createConnection(databaseUrl);
  const db = await import("./db");
  database = await db.getDb();
  assert(database, "The real MySQL database could not be initialized.");
  const { appRouter } = await import("./routers");
  const { sdk } = await import("./_core/sdk");

  stage = "seed synthetic users";
  const roles = [["owner", "user"], ["analyst", "user"], ["reviewer", "user"], ["approver", "user"], ["outsider", "user"], ["admin", "admin"]] as const;
  for (const [role, userRole] of roles) {
    await db.upsertUser({ openId: openId(role), name: `MySQL ${role}`, email: `${role}@example.invalid`, role: userRole, lastSignedIn: new Date() });
  }
  const callerFor = async (role: string) => {
    const user = await db.getUserByOpenId(openId(role));
    assert(user, `Missing synthetic ${role} user.`);
    return appRouter.createCaller({
      user,
      req: { protocol: "https", headers: {} } as TrpcContext["req"],
      res: {} as TrpcContext["res"],
    });
  };
  const owner = await callerFor("owner");
  const analyst = await callerFor("analyst");
  const reviewer = await callerFor("reviewer");
  const approver = await callerFor("approver");
  const outsider = await callerFor("outsider");
  const analystId = (await db.getUserByOpenId(openId("analyst")))!.id;
  const reviewerId = (await db.getUserByOpenId(openId("reviewer")))!.id;
  const approverId = (await db.getUserByOpenId(openId("approver")))!.id;

  stage = "create canonical case";
  const created = await owner.missions.create({ missionKey: `${missionPrefix}-A`, title: "MySQL workflow case", account: "synthetic-account", scope: "10.60.0.0/24", risk: "medium" });
  assert.equal(created.ownerId, (await db.getUserByOpenId(openId("owner")))!.id);
  for (const [userId, role] of [[analystId, "analyst"], [reviewerId, "reviewer"], [approverId, "approver"]] as const) {
    await owner.missions.assign({ missionId: created.id, userId, role });
  }
  await owner.missions.update({ missionId: created.id, scope: "10.60.0.0/24 and synthetic-app.internal" });
  stage = "assign participants and store evidence";
  const attachments = await analyst.missions.attachEvidence({ missionId: created.id, fileName: "mysql-evidence.txt", mimeType: "text/plain", contentBase64: Buffer.from("isolated mysql evidence").toString("base64") });
  const evidence = attachments?.find((item) => item.fileName === "mysql-evidence.txt");
  assert(evidence?.sha256);
  stage = "request and decide approval";
  const requested = await analyst.missions.requestApproval({ missionId: created.id, type: "Human review", summary: "Review isolated evidence.", assignedApproverId: approverId });
  const approval = requested?.find((item) => item.missionId === created.id && item.status === "pending");
  assert(approval);
  const decided = await approver.missions.decideApproval({ approvalId: approval.id, decision: "approved", decisionNote: "Reviewed in isolated MySQL test." });
  assert.equal(decided?.status, "approved");

  stage = "generate and export first report";
  const firstReport = await analyst.reports.generate({ missionId: created.id, evidenceIds: [evidence.id] });
  assert.equal(firstReport.revision, 1);
  assert.equal(firstReport.missionInternalId, created.id);
  assert.equal(firstReport.ownerId, created.ownerId);
  assert.equal(firstReport.source, "canonical");
  const exported = await reviewer.reports.export({ reportId: firstReport.id, format: "json" });
  const exportedBody = JSON.parse(exported.content) as { snapshot: { case: { id: number }; evidence: Array<{ sha256: string }> } };
  assert.equal(exportedBody.snapshot.case.id, created.id);
  assert.equal(exportedBody.snapshot.evidence[0]?.sha256, evidence.sha256);

  stage = "concurrent report revisions";
  const concurrent = await Promise.all([analyst.reports.generate({ missionId: created.id }), analyst.reports.generate({ missionId: created.id })]);
  assert.deepEqual(concurrent.map((report) => report.revision).sort((a, b) => (a ?? 0) - (b ?? 0)), [2, 3]);
  assert.equal(new Set(concurrent.map((report) => report.id)).size, 2);
  const history = await reviewer.reports.history({ missionId: created.missionKey });
  assert.deepEqual(history.filter((report) => report.missionInternalId === created.id).map((report) => report.revision).sort((a, b) => (a ?? 0) - (b ?? 0)), [1, 2, 3]);
  assert.equal((await reviewer.missions.verifyActivity({ missionId: created.id }))?.valid, true);

  stage = "cross-case isolation and archive";
  const second = await outsider.missions.create({ missionKey: `${missionPrefix}-B`, title: "Isolation case", account: "synthetic-account", scope: "10.61.0.0/24", risk: "low" });
  await expectCode(outsider.reports.generate({ missionId: second.id, evidenceIds: [evidence.id] }), "BAD_REQUEST");
  await expectCode(outsider.missions.evidence({ attachmentId: evidence.id }), "NOT_FOUND");

  await owner.missions.archive({ missionId: created.id });
  assert.equal((await reviewer.missions.get({ missionId: created.id }))?.archived, true);
  assert.equal((await reviewer.reports.get({ reportId: firstReport.id }))?.id, firstReport.id);
  await expectCode(owner.missions.update({ missionId: created.id, scope: "changed after archive" }), "PRECONDITION_FAILED");
  await expectCode(analyst.reports.generate({ missionId: created.id }), "PRECONDITION_FAILED");
  await expectCode(analyst.missions.attachEvidence({ missionId: created.id, fileName: "late.txt", mimeType: "text/plain", contentBase64: Buffer.from("late").toString("base64") }), "PRECONDITION_FAILED");

  stage = "session revocation";
  const sessionToken = await sdk.createSessionToken(openId("owner"), { name: "MySQL owner" });
  const request = { headers: { cookie: `app_session_id=${sessionToken}` } } as unknown as TrpcContext["req"];
  assert.equal((await sdk.authenticateRequest(request)).openId, openId("owner"));
  assert.equal(await sdk.revokeRequestSession(request), true);
  await assert.rejects(sdk.authenticateRequest(request), /expired or revoked/i);

  console.log(JSON.stringify({ status: "passed", workflow: true, concurrentRevisions: [2, 3], crossCaseIsolation: true, archiveImmutable: true, sessionRevocation: true, durationMs: Date.now() - startedAt }));
}

main().catch((error) => {
  console.error(errorMessage(error));
  // GitHub Actions annotations remain readable through the checks API even
  // when the sandbox cannot download the raw Actions log archive.
  annotateError(error);
  process.exitCode = 1;
}).finally(async () => {
  try {
    stage = "cleanup";
    await cleanup(runId, missionPrefix);
  } catch (error) {
    console.error("Cleanup failed", error);
    annotateError(error);
    process.exitCode = 1;
  }
  await closeDatabaseClient(database?.$client).catch(() => undefined);
  if (connection) await connection.end().catch(() => undefined);
  if (storageDirectory) await fs.rm(storageDirectory, { recursive: true, force: true }).catch(() => undefined);
});
