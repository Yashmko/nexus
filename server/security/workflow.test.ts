import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MISSIONS, USERS } from "./fixtures";
import { callerFor, resetTestDatabase, setupSecurityDatabase, testUser } from "./harness";

const owner = () => testUser(USERS.owner);
const analyst = () => testUser(USERS.analyst);
const reviewer = () => testUser(USERS.reviewer);
const approver = () => testUser(USERS.approver);
const outsider = () => testUser(USERS.outsider);

let harness: ReturnType<typeof setupSecurityDatabase>;

beforeEach(() => {
  harness = setupSecurityDatabase();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("presign/put")) {
      return new Response(JSON.stringify({ url: "https://s3.invalid/put-signed" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetTestDatabase();
});

describe("authenticated assessment-case workflow", () => {
  it("persists every primary step against one canonical case and locks it on archive", async () => {
    const created = await callerFor(owner()).missions.create({
      missionKey: "MIS-WORKFLOW",
      title: "Workflow assessment",
      account: "synthetic-account",
      scope: "10.20.0.0/24",
      risk: "medium",
    });
    const missionId = created.id;
    expect(created.ownerId).toBe(USERS.owner);

    const updated = await callerFor(owner()).missions.update({ missionId, scope: "10.20.0.0/24 and synthetic-app.internal" });
    expect(updated?.scope).toBe("10.20.0.0/24 and synthetic-app.internal");

    await callerFor(owner()).missions.assign({ missionId, userId: USERS.analyst, role: "analyst" });
    await callerFor(owner()).missions.assign({ missionId, userId: USERS.reviewer, role: "reviewer" });
    await callerFor(owner()).missions.assign({ missionId, userId: USERS.approver, role: "approver" });

    const attachments = await callerFor(analyst()).missions.attachEvidence({
      missionId,
      fileName: "synthetic-evidence.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from("synthetic evidence bytes").toString("base64"),
    });
    const attachment = attachments?.find((row) => row.fileName === "synthetic-evidence.txt");
    expect(attachment).toMatchObject({ missionId, uploadedById: USERS.analyst, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(attachment?.sha256).toHaveLength(64);

    const queue = await callerFor(owner()).missions.requestApproval({
      missionId,
      type: "human case review",
      summary: "Review the synthetic evidence and scope.",
      assignedApproverId: USERS.approver,
    });
    const approval = queue?.find((row) => row.missionId === missionId && row.status === "pending");
    expect(approval).toBeTruthy();
    const decided = await callerFor(approver()).missions.decideApproval({ approvalId: approval!.id, decision: "approved", decisionNote: "Reviewed synthetic evidence." });
    expect(decided).toMatchObject({ status: "approved", decidedById: USERS.approver });

    const report = await callerFor(analyst()).reports.generate({ missionId, evidenceIds: [attachment!.id] });
    expect(report).toMatchObject({ missionInternalId: missionId, revision: 1, source: "canonical", ownerId: USERS.owner, createdById: USERS.analyst });
    expect(report.snapshot).toMatchObject({ schemaVersion: 1, case: { id: missionId }, evidence: [{ id: attachment!.id, sha256: attachment!.sha256 }] });
    expect(report.snapshot).not.toHaveProperty("findings.0");

    const second = await callerFor(reviewer()).reports.generate({ missionId });
    expect(second.revision).toBe(2);
    expect(second.id).not.toBe(report.id);
    const history = await callerFor(reviewer()).reports.history({ missionId: created.missionKey });
    expect(history.filter((row) => row.missionInternalId === missionId).map((row) => row.revision)).toEqual([2, 1]);

    const exported = await callerFor(reviewer()).reports.export({ reportId: report.id, format: "markdown" });
    expect(exported.content).toContain("synthetic-evidence.txt");
    expect(exported.content).toContain(attachment!.sha256);
    const json = await callerFor(reviewer()).reports.export({ reportId: report.id, format: "json" });
    expect(JSON.parse(json.content).snapshot.case.id).toBe(missionId);

    const activity = await callerFor(reviewer()).missions.activity({ missionId });
    expect(activity.map((row) => row.action)).toEqual(expect.arrayContaining(["mission_created", "mission_updated", "assignment_updated", "evidence_attached", "approval_requested", "approval_approved", "report_generated"]));
    expect(await callerFor(reviewer()).missions.verifyActivity({ missionId })).toMatchObject({ valid: true, legacyCount: 0 });

    await expect(callerFor(outsider()).missions.detail({ missionId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(callerFor(outsider()).reports.get({ reportId: report.id })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await callerFor(owner()).missions.archive({ missionId });
    expect((await callerFor(reviewer()).missions.get({ missionId }))?.archived).toBe(true);
    expect(await callerFor(reviewer()).reports.get({ reportId: report.id })).toMatchObject({ id: report.id });
    await expect(callerFor(owner()).missions.update({ missionId, scope: "changed after archive" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(callerFor(analyst()).reports.generate({ missionId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(callerFor(analyst()).missions.attachEvidence({ missionId, fileName: "late.txt", mimeType: "text/plain", contentBase64: Buffer.from("late").toString("base64") })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("rejects a canonical export when its immutable snapshot has been altered", async () => {
    const created = await callerFor(owner()).missions.create({ missionKey: "MIS-TAMPER", title: "Tamper check", account: "synthetic-account", scope: "10.40.0.0/24", risk: "low" });
    const report = await callerFor(owner()).reports.generate({ missionId: created.id });
    const stored = harness.tables.report_records.find((row) => row.id === report.id);
    expect(stored).toBeTruthy();
    const snapshot = stored!.snapshot as { case: { title: string } };
    stored!.snapshot = { ...snapshot, case: { ...snapshot.case, title: "altered after insertion" } };
    await expect(callerFor(owner()).reports.export({ reportId: report.id, format: "json" })).rejects.toMatchObject({ code: "CONFLICT", nexusCode: "INTEGRITY_ERROR" });
  });

  it("keeps a second case and its evidence/reports isolated", async () => {
    const first = await callerFor(owner()).missions.create({ missionKey: "MIS-ISOLATION-A", title: "Case A", account: "account-a", scope: "10.30.0.0/24", risk: "low" });
    const second = await callerFor(outsider()).missions.create({ missionKey: "MIS-ISOLATION-B", title: "Case B", account: "account-b", scope: "10.31.0.0/24", risk: "low" });
    await callerFor(owner()).missions.assign({ missionId: first.id, userId: USERS.analyst, role: "analyst" });
    await callerFor(owner()).missions.assign({ missionId: first.id, userId: USERS.approver, role: "approver" });
    const uploaded = await callerFor(analyst()).missions.attachEvidence({ missionId: first.id, fileName: "a.txt", mimeType: "text/plain", contentBase64: Buffer.from("a").toString("base64") });
    const evidence = uploaded?.[0];
    await expect(callerFor(outsider()).reports.generate({ missionId: second.id, evidenceIds: [evidence!.id] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(callerFor(outsider()).missions.evidence({ attachmentId: evidence!.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(MISSIONS.owned).not.toBe(first.id);
  });
});
