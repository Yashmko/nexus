/** NEXUS persistence helpers. All tenant relations are resolved server-side. */
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createHash } from "node:crypto";
import {
  authSessions,
  missionActivity,
  missionApprovals,
  missionAssignments,
  missionAttachments,
  missionNotifications,
  missions,
  reportRecords,
  users,
  type InsertUser,
  type Mission,
  type MissionActivity,
  type MissionAttachment,
  type ReportRecord,
} from "../drizzle/schema";
import type { Actor, CanonicalReportSnapshot, ReportExportFormat } from "../shared/contracts";
import { isDuplicateKeyError, NexusError } from "./errors";
import { ENV } from "./_core/env";
import { notifyOwner } from "./_core/notification";
import { storageDelete, storagePut } from "./storage";

let _db: ReturnType<typeof drizzle> | null = null;
let _testDb: ReturnType<typeof drizzle> | null = null;

type Database = ReturnType<typeof drizzle>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Transaction;
type MissionContext = { mission: Mission; assignment: { role: "analyst" | "reviewer" | "approver" } | null };
type Capability = "read" | "manage" | "evidence" | "review" | "report" | "decide";

/** Test-only seam; production code never calls this with a non-test database. */
export function __setTestDatabase(db: unknown): void {
  _testDb = (db as Database | null) ?? null;
}

export async function getDb(): Promise<Database | null> {
  if (_testDb) return _testDb;
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to initialize:", error instanceof Error ? error.message : String(error));
      _db = null;
    }
  }
  return _db;
}

async function requireDb(): Promise<Database> {
  const db = await getDb();
  if (!db) throw new NexusError("DATABASE_UNAVAILABLE", "Persistent storage is unavailable. Configure DATABASE_URL and try again.");
  return db;
}

async function withTransaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
  const db = await requireDb();
  try {
    return await db.transaction(work);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new NexusError("CONFLICT", "A record with that identity already exists.", { cause: error });
    }
    throw error;
  }
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new NexusError("VALIDATION_ERROR", "User openId is required.");
  const db = await requireDb();
  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  for (const field of ["name", "email", "loginMethod"] as const) {
    if (user[field] !== undefined) {
      values[field] = user[field] ?? null;
      updateSet[field] = user[field] ?? null;
    }
  }
  values.lastSignedIn = user.lastSignedIn ?? new Date();
  updateSet.lastSignedIn = values.lastSignedIn;
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await requireDb();
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function getUserById(userId: number, executor?: Executor) {
  const db = executor ?? await requireDb();
  const result = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return result[0];
}

/* ------------------------------------------------------------------ */
/* Server-side sessions                                                */
/* ------------------------------------------------------------------ */

export async function createAuthSession(input: { tokenId: string; userId: number; expiresAt: Date; revokedAt?: Date }): Promise<void> {
  const db = await requireDb();
  await db.insert(authSessions).values(input);
}

export async function getAuthSession(tokenId: string) {
  const db = await requireDb();
  const result = await db.select().from(authSessions).where(eq(authSessions.tokenId, tokenId)).limit(1);
  return result[0];
}

export async function touchAuthSession(tokenId: string): Promise<void> {
  const db = await requireDb();
  await db.update(authSessions).set({ lastSeenAt: new Date() }).where(eq(authSessions.tokenId, tokenId));
}

export async function revokeAuthSession(tokenId: string): Promise<void> {
  const db = await requireDb();
  await db.update(authSessions).set({ revokedAt: new Date() }).where(eq(authSessions.tokenId, tokenId));
}

/* ------------------------------------------------------------------ */
/* Mission identity and authorization                                  */
/* ------------------------------------------------------------------ */

function normalizeMission<T extends { archived: boolean | number }>(row: T): T {
  return { ...row, archived: Boolean(row.archived) };
}

async function missionRow(executor: Executor, missionId: number, lock = false): Promise<Mission | undefined> {
  if (lock) {
    const rows = await executor.select().from(missions).where(eq(missions.id, missionId)).for("update").limit(1);
    return rows[0] ? normalizeMission(rows[0]) : undefined;
  }
  const rows = await executor.select().from(missions).where(eq(missions.id, missionId)).limit(1);
  return rows[0] ? normalizeMission(rows[0]) : undefined;
}

async function assignmentRow(executor: Executor, missionId: number, userId: number) {
  const rows = await executor.select().from(missionAssignments).where(and(eq(missionAssignments.missionId, missionId), eq(missionAssignments.userId, userId))).limit(1);
  return rows[0];
}

async function missionContext(actor: Actor, missionId: number, executor?: Executor, lock = false): Promise<MissionContext | null> {
  const db = executor ?? await requireDb();
  const mission = await missionRow(db, missionId, lock);
  if (!mission) return null;
  if (actor.role === "admin" || mission.ownerId === actor.id) {
    return { mission, assignment: actor.role === "admin" ? null : (await assignmentRow(db, missionId, actor.id)) ?? null };
  }
  const assignment = await assignmentRow(db, missionId, actor.id);
  return assignment ? { mission, assignment: { role: assignment.role } } : null;
}

async function requireMissionContext(actor: Actor, missionId: number, executor?: Executor, lock = false): Promise<MissionContext> {
  const context = await missionContext(actor, missionId, executor, lock);
  if (!context) throw new NexusError("MISSION_NOT_FOUND", "Mission was not found or is outside your workspace.");
  return context;
}

function can(actor: Actor, context: MissionContext, capability: Capability): boolean {
  if (actor.role === "admin" || context.mission.ownerId === actor.id) return true;
  const role = context.assignment?.role;
  if (!role) return false;
  if (capability === "read" || capability === "report") return true;
  if (capability === "manage") return false;
  if (capability === "decide") return role === "approver";
  // Analysts and reviewers may contribute evidence and request human review;
  // an approver-only assignment is deliberately decision-only.
  return role === "analyst" || role === "reviewer";
}

function requireCapability(actor: Actor, context: MissionContext, capability: Capability): void {
  if (!can(actor, context, capability)) throw new NexusError("FORBIDDEN", "You do not have permission to perform this action.");
}

function requireMutable(mission: Mission): void {
  if (mission.archived || mission.status === "archived") {
    throw new NexusError("MISSION_ARCHIVED", "Archived missions are read-only.");
  }
}

async function getAccessibleMissionIds(userId: number): Promise<number[]> {
  const db = await requireDb();
  const assignments = await db.select({ missionId: missionAssignments.missionId }).from(missionAssignments).where(eq(missionAssignments.userId, userId));
  return assignments.map((assignment) => assignment.missionId);
}

function accessCondition(actor: Actor, assignedMissionIds: number[]) {
  if (actor.role === "admin") return undefined;
  if (!assignedMissionIds.length) return eq(missions.ownerId, actor.id);
  return or(eq(missions.ownerId, actor.id), inArray(missions.id, assignedMissionIds));
}

export async function listMissions(actor: Actor, includeArchived = false) {
  const db = await requireDb();
  const assignedMissionIds = await getAccessibleMissionIds(actor.id);
  const conditions = [accessCondition(actor, assignedMissionIds)];
  if (!includeArchived) conditions.push(eq(missions.archived, false));
  const rows = await db
    .select({
      id: missions.id,
      missionKey: missions.missionKey,
      ownerId: missions.ownerId,
      title: missions.title,
      account: missions.account,
      scope: missions.scope,
      status: missions.status,
      risk: missions.risk,
      stage: missions.stage,
      progress: missions.progress,
      evidenceCount: missions.evidenceCount,
      findingCount: missions.findingCount,
      archived: missions.archived,
      createdAt: missions.createdAt,
      updatedAt: missions.updatedAt,
      ownerName: users.name,
      ownerEmail: users.email,
    })
    .from(missions)
    .innerJoin(users, eq(missions.ownerId, users.id))
    .where(and(...conditions))
    .orderBy(desc(missions.updatedAt), desc(missions.id));
  return rows.map(normalizeMission);
}

export async function getMission(actor: Actor, missionId: number) {
  const context = await missionContext(actor, missionId);
  if (!context) return null;
  const db = await requireDb();
  const rows = await db.select({
    id: missions.id,
    missionKey: missions.missionKey,
    ownerId: missions.ownerId,
    title: missions.title,
    account: missions.account,
    scope: missions.scope,
    status: missions.status,
    risk: missions.risk,
    stage: missions.stage,
    progress: missions.progress,
    evidenceCount: missions.evidenceCount,
    findingCount: missions.findingCount,
    archived: missions.archived,
    createdAt: missions.createdAt,
    updatedAt: missions.updatedAt,
    ownerName: users.name,
    ownerEmail: users.email,
  }).from(missions).innerJoin(users, eq(missions.ownerId, users.id)).where(eq(missions.id, missionId)).limit(1);
  return rows[0] ? normalizeMission(rows[0]) : null;
}

export async function getMissionByKey(actor: Actor, missionKey: string): Promise<Mission | null> {
  const db = await requireDb();
  const rows = await db.select().from(missions).where(eq(missions.missionKey, missionKey)).limit(1);
  const mission = rows[0];
  if (!mission) return null;
  return (await missionContext(actor, mission.id)) ? normalizeMission(mission) : null;
}

export type CreateMissionInput = {
  missionKey: string;
  title: string;
  account: string;
  scope: string;
  risk: "critical" | "high" | "medium" | "low" | "info";
};

export async function createMission(ownerId: number, input: CreateMissionInput) {
  return withTransaction(async (tx) => {
    await tx.insert(missions).values({ ownerId, ...input });
    const rows = await tx.select().from(missions).where(eq(missions.missionKey, input.missionKey)).limit(1);
    const mission = rows[0] ? normalizeMission(rows[0]) : undefined;
    if (!mission) throw new NexusError("CONFLICT", "Mission could not be created.");
    await tx.insert(missionAssignments).values({ missionId: mission.id, userId: ownerId, assignedById: ownerId, role: "analyst" });
    await recordMissionActivity(mission.id, ownerId, "mission_created", `Created mission ${mission.missionKey}.`, { account: mission.account, scope: mission.scope, risk: mission.risk }, tx);
    return mission;
  });
}

export type UpdateMissionInput = {
  title?: string;
  account?: string;
  scope?: string;
  risk?: "critical" | "high" | "medium" | "low" | "info";
  status?: "active" | "in_review" | "paused" | "complete";
};

export async function updateMission(actor: Actor, missionId: number, input: UpdateMissionInput) {
  return withTransaction(async (tx) => {
    const context = await requireMissionContext(actor, missionId, tx, true);
    requireCapability(actor, context, "manage");
    requireMutable(context.mission);
    const values = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    if (!Object.keys(values).length) throw new NexusError("VALIDATION_ERROR", "No mission changes were supplied.");
    await tx.update(missions).set(values).where(eq(missions.id, missionId));
    await recordMissionActivity(missionId, actor.id, "mission_updated", `Updated mission ${context.mission.missionKey}.`, { changes: Object.keys(values) }, tx);
    const rows = await tx.select().from(missions).where(eq(missions.id, missionId)).limit(1);
    return rows[0] ? normalizeMission(rows[0]) : undefined;
  });
}

export async function archiveMission(actor: Actor, missionId: number) {
  await withTransaction(async (tx) => {
    const context = await requireMissionContext(actor, missionId, tx, true);
    if (actor.role !== "admin" && context.mission.ownerId !== actor.id) throw new NexusError("FORBIDDEN", "You do not have permission to perform this action.");
    if (context.mission.archived || context.mission.status === "archived") return;
    await tx.update(missions).set({ archived: true, status: "archived" }).where(eq(missions.id, missionId));
    await recordMissionActivity(missionId, actor.id, "mission_archived", `Archived mission ${context.mission.missionKey}.`, undefined, tx);
  });
  return getMission(actor, missionId);
}

export async function listAssignableUsers() {
  const db = await requireDb();
  return db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).orderBy(users.name);
}

export async function listMissionAssignments(actor: Actor, missionId: number) {
  if (!await getMission(actor, missionId)) return null;
  const db = await requireDb();
  return db.select({ id: missionAssignments.id, missionId: missionAssignments.missionId, userId: missionAssignments.userId, role: missionAssignments.role, assignedById: missionAssignments.assignedById, createdAt: missionAssignments.createdAt, name: users.name, email: users.email })
    .from(missionAssignments).innerJoin(users, eq(missionAssignments.userId, users.id)).where(eq(missionAssignments.missionId, missionId)).orderBy(asc(missionAssignments.id));
}

export async function assignMission(actor: Actor, missionId: number, userId: number, role: "analyst" | "reviewer" | "approver") {
  await withTransaction(async (tx) => {
    const context = await requireMissionContext(actor, missionId, tx, true);
    requireCapability(actor, context, "manage");
    requireMutable(context.mission);
    if (!await getUserById(userId, tx)) throw new NexusError("VALIDATION_ERROR", "The selected user does not exist.");
    const existing = await assignmentRow(tx, missionId, userId);
    if (existing) {
      await tx.update(missionAssignments).set({ role, assignedById: actor.id }).where(eq(missionAssignments.id, existing.id));
    } else {
      await tx.insert(missionAssignments).values({ missionId, userId, assignedById: actor.id, role });
    }
    await recordMissionActivity(missionId, actor.id, "assignment_updated", `Updated ${role} assignment for user ${userId}.`, { userId, role }, tx);
  });
  return listMissionAssignments(actor, missionId);
}

/* ------------------------------------------------------------------ */
/* Approvals and notifications                                         */
/* ------------------------------------------------------------------ */

export async function requestMissionApproval(actor: Actor, missionId: number, input: { type: string; summary: string; assignedApproverId?: number | null }) {
  let notificationId: number | null = null;
  await withTransaction(async (tx) => {
    const context = await requireMissionContext(actor, missionId, tx, true);
    requireCapability(actor, context, "review");
    requireMutable(context.mission);
    if (input.assignedApproverId != null && input.assignedApproverId === actor.id) {
      throw new NexusError("SELF_APPROVAL", "An approval request cannot be assigned to its own requester.");
    }
    if (input.assignedApproverId != null) {
      const assignee = await getUserById(input.assignedApproverId, tx);
      const assignment = await assignmentRow(tx, missionId, input.assignedApproverId);
      if (!assignee || !assignment || assignment.role !== "approver") {
        throw new NexusError("APPROVER_NOT_ELIGIBLE", "The selected approver must be an existing mission approver.");
      }
    }
    const inserted = await tx.insert(missionApprovals).values({ missionId, requestedById: actor.id, type: input.type, summary: input.summary, assignedApproverId: input.assignedApproverId ?? null });
    void inserted;
    const rows = await tx.select().from(missionApprovals).where(and(eq(missionApprovals.missionId, missionId), eq(missionApprovals.requestedById, actor.id))).orderBy(desc(missionApprovals.id)).limit(1);
    const approval = rows[0];
    if (!approval) throw new NexusError("CONFLICT", "Approval request could not be created.");
    await recordMissionActivity(missionId, actor.id, "approval_requested", `Requested ${input.type} approval.`, { approvalId: approval.id, assignedApproverId: input.assignedApproverId ?? null }, tx);
    const recipientId = input.assignedApproverId ?? context.mission.ownerId;
    const title = `NEXUS approval pending: ${context.mission.missionKey}`;
    const content = `${input.type}: ${input.summary}`;
    await tx.insert(missionNotifications).values({ missionId, approvalId: approval.id, recipientId, title, content, status: "queued" });
    const notifications = await tx.select().from(missionNotifications).where(and(eq(missionNotifications.missionId, missionId), eq(missionNotifications.approvalId, approval.id))).orderBy(desc(missionNotifications.id)).limit(1);
    notificationId = notifications[0]?.id ?? null;
  });
  if (notificationId !== null) await deliverPendingApproval(notificationId);
  return listMissionApprovals(actor, missionId);
}

async function deliverPendingApproval(notificationId: number): Promise<void> {
  const db = await requireDb();
  const rows = await db.select().from(missionNotifications).where(eq(missionNotifications.id, notificationId)).limit(1);
  const notification = rows[0];
  if (!notification) return;
  let delivered = false;
  try {
    delivered = await notifyOwner({ title: notification.title, content: notification.content });
  } catch (error) {
    console.warn("[Notification] Optional delivery failed", error instanceof Error ? error.message : String(error));
  }
  await db.update(missionNotifications).set({ status: delivered ? "sent" : "failed", deliveredAt: new Date() }).where(eq(missionNotifications.id, notificationId));
}

export async function listMissionApprovals(actor: Actor, missionId?: number) {
  if (missionId !== undefined && !await getMission(actor, missionId)) return null;
  const db = await requireDb();
  const assignedMissionIds = await getAccessibleMissionIds(actor.id);
  const actorMissionScope = accessCondition(actor, assignedMissionIds);
  const scope = missionId ? and(eq(missionApprovals.missionId, missionId), actorMissionScope) : actorMissionScope;
  return db.select({ id: missionApprovals.id, missionId: missionApprovals.missionId, missionKey: missions.missionKey, missionTitle: missions.title, requestedById: missionApprovals.requestedById, assignedApproverId: missionApprovals.assignedApproverId, type: missionApprovals.type, summary: missionApprovals.summary, status: missionApprovals.status, decisionNote: missionApprovals.decisionNote, decidedById: missionApprovals.decidedById, decidedAt: missionApprovals.decidedAt, createdAt: missionApprovals.createdAt, updatedAt: missionApprovals.updatedAt })
    .from(missionApprovals).innerJoin(missions, eq(missionApprovals.missionId, missions.id)).where(scope).orderBy(desc(missionApprovals.updatedAt), desc(missionApprovals.id));
}

export async function decideMissionApproval(actor: Actor, approvalId: number, decision: "approved" | "rejected", decisionNote: string) {
  return withTransaction(async (tx) => {
    const existing = await tx.select().from(missionApprovals).where(eq(missionApprovals.id, approvalId)).limit(1);
    const record = existing[0];
    if (!record) throw new NexusError("MISSION_NOT_FOUND", "Approval request was not found.");
    const context = await requireMissionContext(actor, record.missionId, tx, true);
    const locked = await tx.select().from(missionApprovals).where(eq(missionApprovals.id, approvalId)).for("update").limit(1);
    const current = locked[0];
    if (!current) throw new NexusError("MISSION_NOT_FOUND", "Approval request was not found.");
    requireMutable(context.mission);
    if (current.status !== "pending") throw new NexusError("APPROVAL_CONFLICT", "Only a pending approval can be decided.");
    if (current.requestedById === actor.id) throw new NexusError("SELF_APPROVAL", "An approval cannot be decided by its requester (separation of duties).");
    requireCapability(actor, context, "decide");
    if (actor.role !== "admin" && current.assignedApproverId !== actor.id) throw new NexusError("FORBIDDEN", "Only the assigned approver or an administrator can decide this request.");
    const updated = await tx.update(missionApprovals).set({ status: decision, decisionNote, decidedById: actor.id, decidedAt: new Date() }).where(and(eq(missionApprovals.id, approvalId), eq(missionApprovals.status, "pending")));
    const affectedRows = Array.isArray(updated)
      ? Number((updated[0] as { affectedRows?: number } | undefined)?.affectedRows ?? 0)
      : null;
    if (affectedRows === 0) throw new NexusError("APPROVAL_CONFLICT", "The approval state changed; reload and try again.");
    await recordMissionActivity(record.missionId, actor.id, `approval_${decision}`, `${decision === "approved" ? "Approved" : "Rejected"} ${record.type} request.`, { approvalId, decisionNote }, tx);
    const rows = await tx.select().from(missionApprovals).where(eq(missionApprovals.id, approvalId)).limit(1);
    return rows[0];
  });
}

/* ------------------------------------------------------------------ */
/* Activity ledger                                                     */
/* ------------------------------------------------------------------ */

function stableValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableValue(item)]));
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function activityHash(input: { previousHash: string | null; missionId: number; actorId: number | null; action: string; summary: string; metadata: unknown; createdAt: Date }): string {
  return createHash("sha256").update(stableStringify(input)).digest("hex");
}

export async function recordMissionActivity(missionId: number, actorId: number | null, action: string, summary: string, metadata?: unknown, executor?: Executor): Promise<void> {
  if (!executor) {
    await withTransaction((tx) => recordMissionActivity(missionId, actorId, action, summary, metadata, tx));
    return;
  }
  const latest = await executor.select().from(missionActivity).where(eq(missionActivity.missionId, missionId)).orderBy(desc(missionActivity.id)).limit(1);
  const previousHash = latest[0]?.entryHash ?? null;
  // MySQL timestamp columns in the existing schema have whole-second precision;
  // hash the same value that will be persisted so verification is stable.
  const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000);
  const entryHash = activityHash({ previousHash, missionId, actorId, action, summary, metadata: metadata ?? null, createdAt });
  await executor.insert(missionActivity).values({ missionId, actorId, action, summary, metadata: metadata ?? null, previousHash, entryHash, createdAt });
}

export async function listMissionActivity(actor: Actor, missionId: number) {
  if (!await getMission(actor, missionId)) return null;
  const db = await requireDb();
  const rows = await db.select({ id: missionActivity.id, missionId: missionActivity.missionId, actorId: missionActivity.actorId, action: missionActivity.action, summary: missionActivity.summary, metadata: missionActivity.metadata, previousHash: missionActivity.previousHash, entryHash: missionActivity.entryHash, createdAt: missionActivity.createdAt, actorName: users.name, actorEmail: users.email })
    .from(missionActivity).leftJoin(users, eq(missionActivity.actorId, users.id)).where(eq(missionActivity.missionId, missionId)).orderBy(asc(missionActivity.createdAt), asc(missionActivity.id));
  return rows.map(normalizeActivity);
}

export async function verifyMissionActivity(actor: Actor, missionId: number) {
  const rows = await listMissionActivity(actor, missionId);
  if (!rows) return null;
  let previousHash: string | null = null;
  let legacyCount = 0;
  let firstInvalidId: number | null = null;
  for (const row of rows) {
    if (!row.entryHash) {
      legacyCount += 1;
      previousHash = null;
      continue;
    }
    const expected = activityHash({ previousHash: row.previousHash, missionId, actorId: row.actorId, action: row.action, summary: row.summary, metadata: row.metadata, createdAt: row.createdAt });
    if (row.previousHash !== previousHash || row.entryHash !== expected) {
      firstInvalidId ??= row.id;
    }
    previousHash = row.entryHash;
  }
  return { valid: firstInvalidId === null, checked: rows.length - legacyCount, legacyCount, firstInvalidId };
}

/* ------------------------------------------------------------------ */
/* Evidence                                                            */
/* ------------------------------------------------------------------ */

type AttachmentInput = { fileName: string; mimeType: string; contentBase64: string };

function decodeEvidence(input: AttachmentInput): Buffer {
  const encoded = input.contentBase64.replace(/\s/g, "");
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new NexusError("INVALID_EVIDENCE", "Evidence must be valid base64 content.");
  }
  const content = Buffer.from(encoded, "base64");
  if (!content.length) throw new NexusError("INVALID_EVIDENCE", "Evidence attachment is empty.");
  if (content.byteLength > 5 * 1024 * 1024) throw new NexusError("INVALID_EVIDENCE", "Evidence attachments are limited to 5 MB.");
  if (content.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) {
    throw new NexusError("INVALID_EVIDENCE", "Evidence must be valid base64 content.");
  }
  return content;
}

function safeFileName(fileName: string): string {
  return fileName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 180) || "evidence.bin";
}

function safeMimeType(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalized)) {
    throw new NexusError("INVALID_EVIDENCE", "Evidence MIME type must be a simple type/subtype value.");
  }
  return normalized;
}

export async function uploadMissionAttachment(actor: Actor, missionId: number, input: AttachmentInput) {
  const initial = await requireMissionContext(actor, missionId);
  requireCapability(actor, initial, "evidence");
  requireMutable(initial.mission);
  const content = decodeEvidence(input);
  const fileName = safeFileName(input.fileName);
  const mimeType = safeMimeType(input.mimeType);
  const sha256 = createHash("sha256").update(content).digest("hex");
  let stored: Awaited<ReturnType<typeof storagePut>> | null = null;
  try {
    stored = await storagePut(`missions/${missionId}/evidence/${fileName}`, content, mimeType);
    await withTransaction(async (tx) => {
      const context = await requireMissionContext(actor, missionId, tx, true);
      requireCapability(actor, context, "evidence");
      requireMutable(context.mission);
      const inserted = await tx.insert(missionAttachments).values({ missionId, uploadedById: actor.id, fileName, mimeType, fileKey: stored!.key, url: stored!.url, sizeBytes: content.byteLength, sha256, storageProvider: stored!.provider });
      void inserted;
      const rows = await tx.select().from(missionAttachments).where(and(eq(missionAttachments.missionId, missionId), eq(missionAttachments.fileKey, stored!.key))).limit(1);
      const attachment = rows[0];
      if (!attachment) throw new NexusError("CONFLICT", "Evidence metadata could not be created.");
      await tx.update(missions).set({ evidenceCount: context.mission.evidenceCount + 1 }).where(eq(missions.id, missionId));
      await recordMissionActivity(missionId, actor.id, "evidence_attached", `Attached evidence file ${fileName}.`, { attachmentId: attachment.id, fileName, mimeType, sizeBytes: content.byteLength, sha256 }, tx);
    });
  } catch (error) {
    if (stored) await storageDelete(stored.key).catch((cleanupError) => console.warn("[Storage] cleanup failed", cleanupError instanceof Error ? cleanupError.message : String(cleanupError)));
    throw error;
  }
  return listMissionAttachments(actor, missionId);
}

export async function listMissionAttachments(actor: Actor, missionId: number) {
  if (!await getMission(actor, missionId)) return null;
  const db = await requireDb();
  return db.select({ id: missionAttachments.id, missionId: missionAttachments.missionId, uploadedById: missionAttachments.uploadedById, fileName: missionAttachments.fileName, mimeType: missionAttachments.mimeType, url: missionAttachments.url, sizeBytes: missionAttachments.sizeBytes, sha256: missionAttachments.sha256, storageProvider: missionAttachments.storageProvider, createdAt: missionAttachments.createdAt, uploaderName: users.name, uploaderEmail: users.email })
    .from(missionAttachments).innerJoin(users, eq(missionAttachments.uploadedById, users.id)).where(eq(missionAttachments.missionId, missionId)).orderBy(desc(missionAttachments.createdAt), desc(missionAttachments.id));
}

export async function missionAttachmentKeyExists(missionId: number, fileKey: string): Promise<boolean> {
  const db = await requireDb();
  const rows = await db.select({ id: missionAttachments.id }).from(missionAttachments).where(and(eq(missionAttachments.missionId, missionId), eq(missionAttachments.fileKey, fileKey))).limit(1);
  return rows.length > 0;
}

export async function getMissionAttachment(actor: Actor, attachmentId: number) {
  const db = await requireDb();
  const rows = await db.select().from(missionAttachments).where(eq(missionAttachments.id, attachmentId)).limit(1);
  const attachment = rows[0] as MissionAttachment | undefined;
  if (!attachment) return null;
  const attachments = await listMissionAttachments(actor, attachment.missionId);
  return attachments?.find((item) => item.id === attachmentId) ?? null;
}

export async function listMissionNotifications(actor: Actor, missionId?: number) {
  if (missionId !== undefined && !await getMission(actor, missionId)) return null;
  const db = await requireDb();
  const assignedMissionIds = await getAccessibleMissionIds(actor.id);
  const actorMissionScope = accessCondition(actor, assignedMissionIds);
  const conditions = [actorMissionScope];
  if (missionId) conditions.push(eq(missionNotifications.missionId, missionId));
  if (actor.role !== "admin") conditions.push(eq(missionNotifications.recipientId, actor.id));
  return db.select({ id: missionNotifications.id, missionId: missionNotifications.missionId, approvalId: missionNotifications.approvalId, recipientId: missionNotifications.recipientId, title: missionNotifications.title, content: missionNotifications.content, status: missionNotifications.status, createdAt: missionNotifications.createdAt, deliveredAt: missionNotifications.deliveredAt })
    .from(missionNotifications).innerJoin(missions, eq(missionNotifications.missionId, missions.id)).where(and(...conditions)).orderBy(desc(missionNotifications.createdAt), desc(missionNotifications.id));
}

/* ------------------------------------------------------------------ */
/* Canonical, mission-linked report revisions                          */
/* ------------------------------------------------------------------ */

export type ReportRecordInput = {
  missionId: string;
  title: string;
  scope: string;
  status: string;
  summary: string;
  findingSnapshot: unknown;
  evidenceSnapshot: unknown;
};

export type GenerateReportInput = { title?: string; summary?: string; evidenceIds?: number[] };

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/** mysql2/drivers may expose JSON columns as text; the public contract is typed JSON. */
function jsonColumn<T>(value: T): T {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as T;
  } catch {
    return value;
  }
}

function normalizeReport<T extends ReportRecord>(row: T): T {
  return {
    ...row,
    findingSnapshot: jsonColumn(row.findingSnapshot),
    evidenceSnapshot: jsonColumn(row.evidenceSnapshot),
    snapshot: jsonColumn(row.snapshot),
  };
}

function normalizeActivity<T extends { metadata: unknown }>(row: T): T {
  return { ...row, metadata: jsonColumn(row.metadata) };
}

async function canonicalSnapshot(tx: Transaction, mission: Mission, evidenceIds?: number[]): Promise<CanonicalReportSnapshot> {
  // A transaction uses one connection; keep its reads sequential rather than
  // relying on driver-specific concurrent query behavior.
  const assignmentRows = await tx.select({ userId: missionAssignments.userId, name: users.name, email: users.email, role: missionAssignments.role }).from(missionAssignments).innerJoin(users, eq(missionAssignments.userId, users.id)).where(eq(missionAssignments.missionId, mission.id)).orderBy(asc(missionAssignments.id));
  const approvalRows = await tx.select().from(missionApprovals).where(eq(missionApprovals.missionId, mission.id)).orderBy(asc(missionApprovals.id));
  const activityRows = await tx.select().from(missionActivity).where(eq(missionActivity.missionId, mission.id)).orderBy(asc(missionActivity.createdAt), asc(missionActivity.id));
  const attachmentRows = await tx.select().from(missionAttachments).where(eq(missionAttachments.missionId, mission.id)).orderBy(asc(missionAttachments.id));
  const requestedIds = evidenceIds ? Array.from(new Set(evidenceIds)) : null;
  const evidenceRows = requestedIds ? attachmentRows.filter((row) => requestedIds.includes(row.id)) : attachmentRows;
  if (requestedIds && evidenceRows.length !== requestedIds.length) {
    throw new NexusError("EVIDENCE_CASE_MISMATCH", "Evidence does not belong to the selected mission.");
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    case: {
      id: mission.id,
      missionKey: mission.missionKey,
      title: mission.title,
      account: mission.account,
      ownerId: mission.ownerId,
      scope: mission.scope,
      status: mission.status,
      risk: mission.risk,
      stage: mission.stage,
      progress: mission.progress,
      archived: mission.archived,
      createdAt: iso(mission.createdAt),
      updatedAt: iso(mission.updatedAt),
    },
    participants: assignmentRows.map((row) => ({ userId: row.userId, name: row.name, email: row.email, role: row.role })),
    approvals: approvalRows.map((row) => ({ id: row.id, type: row.type, summary: row.summary, status: row.status, requestedById: row.requestedById, assignedApproverId: row.assignedApproverId, decisionNote: row.decisionNote, decidedById: row.decidedById, decidedAt: row.decidedAt ? iso(row.decidedAt) : null, createdAt: iso(row.createdAt) })),
    activity: activityRows.map((row) => ({ id: row.id, actorId: row.actorId, action: row.action, summary: row.summary, createdAt: iso(row.createdAt), entryHash: row.entryHash })),
    evidence: evidenceRows.map((row) => ({ id: row.id, missionId: row.missionId, fileName: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes, sha256: row.sha256, uploadedById: row.uploadedById, createdAt: iso(row.createdAt) })),
    // Independent findings management is outside this release. Never turn
    // browser fixture rows into canonical findings.
    findings: [],
  };
}

export async function generateReportRecord(actor: Actor, missionId: number, input: GenerateReportInput = {}): Promise<ReportRecord> {
  return withTransaction(async (tx) => {
    const context = await requireMissionContext(actor, missionId, tx, true);
    requireCapability(actor, context, "report");
    requireMutable(context.mission);
    const mission = context.mission;
    const snapshot = await canonicalSnapshot(tx, mission, input.evidenceIds);
    // Serialize report creation per case. The migration also has a unique
    // (missionInternalId, revision) constraint as a final defense.
    await tx.select({ id: missions.id }).from(missions).where(and(eq(missions.id, missionId), eq(missions.ownerId, mission.ownerId))).for("update").limit(1);
    const latest = await tx.select({ revision: reportRecords.revision }).from(reportRecords).where(eq(reportRecords.missionInternalId, missionId)).orderBy(desc(reportRecords.revision)).limit(1);
    const revision = (latest[0]?.revision ?? 0) + 1;
    const now = new Date();
    const title = input.title?.trim() || mission.title;
    const summary = input.summary?.trim() || `Canonical report for ${mission.missionKey}.`;
    const contentHash = createHash("sha256").update(stableStringify(snapshot)).digest("hex");
    await tx.insert(reportRecords).values({
      ownerId: mission.ownerId,
      missionId: mission.missionKey,
      missionInternalId: mission.id,
      createdById: actor.id,
      revision,
      source: "canonical",
      title,
      scope: mission.scope,
      status: mission.status,
      summary,
      findingSnapshot: { findings: snapshot.findings },
      evidenceSnapshot: snapshot.evidence,
      snapshot,
      contentHash,
      createdAt: now,
      updatedAt: now,
    });
    const inserted = await tx.select().from(reportRecords).where(and(eq(reportRecords.missionInternalId, missionId), eq(reportRecords.revision, revision))).limit(1);
    const report = inserted[0];
    if (!report) throw new NexusError("CONFLICT", "Report revision could not be read after insertion.");
    await recordMissionActivity(missionId, actor.id, "report_generated", `Generated report revision ${revision}.`, { reportId: report.id, revision, contentHash }, tx);
    return normalizeReport(report);
  });
}

/** Backward-compatible endpoint: client snapshots are deliberately ignored. */
export async function saveReportRecord(actor: Actor, input: ReportRecordInput): Promise<ReportRecord> {
  const mission = await getMissionByKey(actor, input.missionId);
  if (!mission) throw new NexusError("MISSION_NOT_FOUND", "Mission was not found or is outside your workspace.");
  return generateReportRecord(actor, mission.id);
}

async function reportRowsForMission(actor: Actor, missionKey: string): Promise<ReportRecord[]> {
  const db = await requireDb();
  const rows = await db.select().from(reportRecords).where(eq(reportRecords.missionId, missionKey)).orderBy(desc(reportRecords.updatedAt), desc(reportRecords.id));
  const normalized = rows.map(normalizeReport);
  if (actor.role === "admin") return normalized;
  const mission = await getMissionByKey(actor, missionKey);
  if (!mission) return [];
  return normalized.filter((row) => row.missionInternalId === mission.id || (row.missionInternalId === null && row.ownerId === actor.id));
}

export async function getLatestReportRecord(actor: Actor | number, missionId: string) {
  if (typeof actor === "number") {
    const db = await requireDb();
    const rows = await db.select().from(reportRecords).where(and(eq(reportRecords.ownerId, actor), eq(reportRecords.missionId, missionId))).orderBy(desc(reportRecords.updatedAt), desc(reportRecords.id)).limit(1);
    return rows[0] ? normalizeReport(rows[0]) : null;
  }
  return (await reportRowsForMission(actor, missionId))[0] ?? null;
}

export async function getReportHistory(actor: Actor | number, missionId: string) {
  if (typeof actor === "number") {
    const db = await requireDb();
    const rows = await db.select().from(reportRecords).where(and(eq(reportRecords.ownerId, actor), eq(reportRecords.missionId, missionId))).orderBy(desc(reportRecords.updatedAt), desc(reportRecords.id));
    return rows.map(normalizeReport);
  }
  return reportRowsForMission(actor, missionId);
}

export async function getReportById(actor: Actor, reportId: number): Promise<ReportRecord | null> {
  const db = await requireDb();
  const rows = await db.select().from(reportRecords).where(eq(reportRecords.id, reportId)).limit(1);
  const report = rows[0] ? normalizeReport(rows[0]) : undefined;
  if (!report) return null;
  if (actor.role === "admin") return report;
  if (report.missionInternalId !== null) {
    return await missionContext(actor, report.missionInternalId) ? report : null;
  }
  return report.ownerId === actor.id ? report : null;
}

export async function getReportOwner(actor: Actor, reportId: number) {
  const report = await getReportById(actor, reportId);
  if (!report) return null;
  const db = await requireDb();
  const owners = await db.select({ reportId: reportRecords.id, ownerId: users.id, name: users.name, email: users.email, role: users.role }).from(reportRecords).innerJoin(users, eq(reportRecords.ownerId, users.id)).where(eq(reportRecords.id, reportId)).limit(1);
  return owners[0] ?? null;
}

function verifiedReportSnapshot(report: ReportRecord): CanonicalReportSnapshot | null {
  if (report.source === "legacy") return null;
  if (report.source !== "canonical") throw new NexusError("INTEGRITY_ERROR", "Report source is not recognized.");
  const snapshot = report.snapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) || !report.contentHash || report.revision === null || report.missionInternalId === null) {
    throw new NexusError("INTEGRITY_ERROR", "Canonical report snapshot is incomplete.");
  }
  const actualHash = createHash("sha256").update(stableStringify(snapshot)).digest("hex");
  if (actualHash !== report.contentHash) throw new NexusError("INTEGRITY_ERROR", "Canonical report snapshot failed its integrity check.");
  return snapshot as CanonicalReportSnapshot;
}

export async function exportReportRecord(actor: Actor, reportId: number, format: ReportExportFormat) {
  const report = await getReportById(actor, reportId);
  if (!report) throw new NexusError("MISSION_NOT_FOUND", "Report was not found or is outside your workspace.");
  const snapshot = verifiedReportSnapshot(report);
  const baseName = `nexus-${report.missionId.replace(/[^a-zA-Z0-9_-]/g, "_")}-r${report.revision ?? "legacy"}-${report.id}`;
  if (format === "json") {
    const content = JSON.stringify({ schemaVersion: 1, exportedAt: new Date().toISOString(), report: { id: report.id, missionId: report.missionId, missionInternalId: report.missionInternalId, revision: report.revision, source: report.source, contentHash: report.contentHash }, snapshot: snapshot ?? { legacy: true, title: report.title, scope: report.scope, status: report.status, summary: report.summary, findings: report.findingSnapshot, evidence: report.evidenceSnapshot } }, null, 2);
    return { format, fileName: `${baseName}.json`, content, report: { id: report.id, missionId: report.missionId, missionInternalId: report.missionInternalId, revision: report.revision, source: report.source as "canonical" | "legacy", contentHash: report.contentHash } };
  }
  const lines = [
    `# ${report.title}`,
    "",
    `Mission: ${report.missionId}${report.missionInternalId ? ` (case ${report.missionInternalId})` : ""}`,
    `Revision: ${report.revision ?? "legacy"} · Source: ${report.source}`,
    `Status: ${report.status}`,
    "",
    "## Scope",
    report.scope,
    "",
    "## Summary",
    report.summary,
  ];
  if (snapshot) {
    lines.push("", "## Evidence", ...snapshot.evidence.map((item) => `- ${item.fileName} (${item.sizeBytes} bytes) · SHA-256 ${item.sha256 ?? "legacy"}`), "", "## Review decisions", ...snapshot.approvals.map((item) => `- ${item.type}: ${item.status}${item.decisionNote ? ` — ${item.decisionNote}` : ""}`), "", "## Activity", ...snapshot.activity.map((item) => `- ${item.createdAt} · ${item.action}: ${item.summary}`));
  } else {
    lines.push("", "> Legacy report snapshot; canonical mission relations and integrity hashes are unavailable.");
  }
  return { format, fileName: `${baseName}.md`, content: lines.join("\n"), report: { id: report.id, missionId: report.missionId, missionInternalId: report.missionInternalId, revision: report.revision, source: report.source as "canonical" | "legacy", contentHash: report.contentHash } };
}
