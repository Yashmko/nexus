/**
 * NEXUS public domain contracts.
 *
 * A mission is the persisted assessment case. The numeric `id` is the canonical
 * relation key; `missionKey` is the stable, human-facing identifier retained for
 * compatibility with the original client. Synthetic demonstrations must use
 * local fixtures only and must never be submitted to these live procedures.
 */

export const MISSION_ROLES = ["analyst", "reviewer", "approver"] as const;
export const MISSION_STATUSES = ["active", "in_review", "paused", "complete", "archived"] as const;
export const REPORT_SOURCES = ["canonical", "legacy"] as const;
export const REPORT_EXPORT_FORMATS = ["json", "markdown"] as const;

export type MissionRole = (typeof MISSION_ROLES)[number];
export type MissionStatus = (typeof MISSION_STATUSES)[number];
export type ReportSource = (typeof REPORT_SOURCES)[number];
export type ReportExportFormat = (typeof REPORT_EXPORT_FORMATS)[number];

export type Actor = {
  id: number;
  role: "user" | "admin";
};

export type EvidenceReference = {
  id: number;
  missionId: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  uploadedById: number;
  createdAt: string;
};

export type CaseSnapshot = {
  id: number;
  missionKey: string;
  title: string;
  account: string;
  ownerId: number;
  scope: string;
  status: MissionStatus;
  risk: "critical" | "high" | "medium" | "low" | "info";
  stage: string;
  progress: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ParticipantSnapshot = {
  userId: number;
  name: string | null;
  email: string | null;
  role: MissionRole;
};

export type ApprovalSnapshot = {
  id: number;
  type: string;
  summary: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  requestedById: number;
  assignedApproverId: number | null;
  decisionNote: string | null;
  decidedById: number | null;
  decidedAt: string | null;
  createdAt: string;
};

export type ActivitySnapshot = {
  id: number;
  actorId: number | null;
  action: string;
  summary: string;
  createdAt: string;
  entryHash: string | null;
};

export type CanonicalReportSnapshot = {
  schemaVersion: 1;
  generatedAt: string;
  case: CaseSnapshot;
  participants: ParticipantSnapshot[];
  approvals: ApprovalSnapshot[];
  activity: ActivitySnapshot[];
  evidence: EvidenceReference[];
  /** Findings are intentionally not invented by the report generator. */
  findings: unknown[];
};

export type ReportExport = {
  format: ReportExportFormat;
  fileName: string;
  content: string;
  report: {
    id: number;
    missionId: string;
    missionInternalId: number | null;
    revision: number | null;
    source: ReportSource;
    contentHash: string | null;
  };
};

export const DEMO_DATA_MARKER = "NEXUS_SYNTHETIC_DEMO_ONLY" as const;

/** Local-only demonstration records carry this marker and have no API ID. */
export type SyntheticDemoRecord = {
  marker: typeof DEMO_DATA_MARKER;
  title: string;
  scope: string;
};
