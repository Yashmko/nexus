import { boolean, index, int, json, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

/** Core user table backing the configured OAuth/OIDC flow. */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

/**
 * Server-side session records make logout and revocation effective even when a
 * JWT has been copied. `tokenId` is the JWT `jti`, never the token itself.
 */
export const authSessions = mysqlTable(
  "auth_sessions",
  {
    id: int("id").autoincrement().primaryKey(),
    tokenId: varchar("tokenId", { length: 64 }).notNull().unique(),
    userId: int("userId").notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    revokedAt: timestamp("revokedAt"),
    lastSeenAt: timestamp("lastSeenAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("auth_sessions_user_idx").on(table.userId), index("auth_sessions_expiry_idx").on(table.expiresAt)],
);

/**
 * Report rows are append-only revisions. Existing rows have `source=legacy`
 * and NULL canonical relation fields; new rows always use a numeric mission
 * relation, a monotonically increasing revision, and a content digest.
 */
export const reportRecords = mysqlTable(
  "report_records",
  {
    id: int("id").autoincrement().primaryKey(),
    ownerId: int("ownerId").notNull(),
    missionId: varchar("missionId", { length: 128 }).notNull(),
    missionInternalId: int("missionInternalId"),
    createdById: int("createdById"),
    revision: int("revision"),
    source: varchar("source", { length: 16 }).default("legacy").notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    scope: text("scope").notNull(),
    status: varchar("status", { length: 64 }).notNull(),
    summary: text("summary").notNull(),
    findingSnapshot: json("findingSnapshot").notNull(),
    evidenceSnapshot: json("evidenceSnapshot").notNull(),
    snapshot: json("snapshot"),
    contentHash: varchar("contentHash", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index("report_records_owner_mission_idx").on(table.ownerId, table.missionId),
    index("report_records_mission_revision_idx").on(table.missionInternalId, table.revision),
    uniqueIndex("report_records_canonical_revision_unique").on(table.missionInternalId, table.revision),
  ],
);

/** Owner-bound assessment cases (the public API calls these missions). */
export const missions = mysqlTable(
  "missions",
  {
    id: int("id").autoincrement().primaryKey(),
    missionKey: varchar("missionKey", { length: 128 }).notNull().unique(),
    ownerId: int("ownerId").notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    account: varchar("account", { length: 255 }).notNull(),
    scope: text("scope").notNull(),
    status: mysqlEnum("status", ["active", "in_review", "paused", "complete", "archived"]).default("active").notNull(),
    risk: mysqlEnum("risk", ["critical", "high", "medium", "low", "info"]).default("info").notNull(),
    stage: varchar("stage", { length: 64 }).default("Target").notNull(),
    progress: int("progress").default(0).notNull(),
    evidenceCount: int("evidenceCount").default(0).notNull(),
    findingCount: int("findingCount").default(0).notNull(),
    archived: boolean("archived").default(false).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index("missions_owner_active_idx").on(table.ownerId, table.archived), index("missions_status_risk_idx").on(table.status, table.risk)],
);

/** Assignment ledger. A mission owner can be assisted by explicit operator roles. */
export const missionAssignments = mysqlTable(
  "mission_assignments",
  {
    id: int("id").autoincrement().primaryKey(),
    missionId: int("missionId").notNull(),
    userId: int("userId").notNull(),
    assignedById: int("assignedById").notNull(),
    role: mysqlEnum("role", ["analyst", "reviewer", "approver"]).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("mission_assignments_mission_user_idx").on(table.missionId, table.userId), index("mission_assignments_user_idx").on(table.userId)],
);

/** Approval requests enforce an explicit, auditable human review decision. */
export const missionApprovals = mysqlTable(
  "mission_approvals",
  {
    id: int("id").autoincrement().primaryKey(),
    missionId: int("missionId").notNull(),
    requestedById: int("requestedById").notNull(),
    assignedApproverId: int("assignedApproverId"),
    type: varchar("type", { length: 128 }).notNull(),
    summary: text("summary").notNull(),
    status: mysqlEnum("status", ["pending", "approved", "rejected", "cancelled"]).default("pending").notNull(),
    decisionNote: text("decisionNote"),
    decidedById: int("decidedById"),
    decidedAt: timestamp("decidedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index("mission_approvals_mission_status_idx").on(table.missionId, table.status), index("mission_approvals_approver_status_idx").on(table.assignedApproverId, table.status)],
);

/**
 * Operational history. New rows form a SHA-256 hash chain; legacy rows retain
 * NULL hash columns and are reported as legacy rather than silently verified.
 */
export const missionActivity = mysqlTable(
  "mission_activity",
  {
    id: int("id").autoincrement().primaryKey(),
    missionId: int("missionId").notNull(),
    actorId: int("actorId"),
    action: varchar("action", { length: 128 }).notNull(),
    summary: text("summary").notNull(),
    metadata: json("metadata"),
    previousHash: varchar("previousHash", { length: 64 }),
    entryHash: varchar("entryHash", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("mission_activity_mission_created_idx").on(table.missionId, table.createdAt)],
);

/** Evidence metadata and integrity digest; bytes remain in a private provider. */
export const missionAttachments = mysqlTable(
  "mission_attachments",
  {
    id: int("id").autoincrement().primaryKey(),
    missionId: int("missionId").notNull(),
    uploadedById: int("uploadedById").notNull(),
    fileName: varchar("fileName", { length: 512 }).notNull(),
    mimeType: varchar("mimeType", { length: 255 }).notNull(),
    fileKey: varchar("fileKey", { length: 1024 }).notNull(),
    url: varchar("url", { length: 2048 }).notNull(),
    sizeBytes: int("sizeBytes").notNull(),
    sha256: varchar("sha256", { length: 64 }),
    storageProvider: varchar("storageProvider", { length: 32 }).default("forge").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("mission_attachments_mission_created_idx").on(table.missionId, table.createdAt), index("mission_attachments_sha256_idx").on(table.sha256)],
);

/** Delivery ledger for owner/approver-facing pending-approval alerts. */
export const missionNotifications = mysqlTable(
  "mission_notifications",
  {
    id: int("id").autoincrement().primaryKey(),
    missionId: int("missionId").notNull(),
    approvalId: int("approvalId"),
    recipientId: int("recipientId"),
    title: varchar("title", { length: 255 }).notNull(),
    content: text("content").notNull(),
    status: mysqlEnum("status", ["queued", "sent", "failed"]).default("queued").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    deliveredAt: timestamp("deliveredAt"),
  },
  (table) => [index("mission_notifications_mission_created_idx").on(table.missionId, table.createdAt), index("mission_notifications_approval_idx").on(table.approvalId), index("mission_notifications_recipient_idx").on(table.recipientId)],
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type AuthSession = typeof authSessions.$inferSelect;
export type ReportRecord = typeof reportRecords.$inferSelect;
export type InsertReportRecord = typeof reportRecords.$inferInsert;
export type Mission = typeof missions.$inferSelect;
export type InsertMission = typeof missions.$inferInsert;
export type MissionAssignment = typeof missionAssignments.$inferSelect;
export type MissionApproval = typeof missionApprovals.$inferSelect;
export type MissionActivity = typeof missionActivity.$inferSelect;
export type MissionAttachment = typeof missionAttachments.$inferSelect;
export type MissionNotification = typeof missionNotifications.$inferSelect;
