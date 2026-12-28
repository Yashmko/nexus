import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import type { ReportExportFormat } from "../shared/contracts";
import {
  archiveMission,
  assignMission,
  createMission,
  decideMissionApproval,
  exportReportRecord,
  generateReportRecord,
  getLatestReportRecord,
  getMission,
  getMissionAttachment,
  getReportHistory,
  getReportOwner,
  listAssignableUsers,
  listMissionActivity,
  listMissionApprovals,
  listMissionAssignments,
  listMissionAttachments,
  listMissionNotifications,
  listMissions,
  requestMissionApproval,
  saveReportRecord,
  updateMission,
  uploadMissionAttachment,
  verifyMissionActivity,
} from "./db";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { adminProcedure, protectedProcedure, publicProcedure, router } from "./_core/trpc";
import { sdk } from "./_core/sdk";

const missionKey = z.string().min(4).max(128).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens, or underscores only.");
const missionId = z.number().int().positive();
const missionInput = z.object({
  missionKey,
  title: z.string().trim().min(3).max(255),
  account: z.string().trim().min(2).max(255),
  scope: z.string().trim().min(3).max(10_000),
  risk: z.enum(["critical", "high", "medium", "low", "info"]),
});
const reportInput = z.object({
  missionId: missionKey,
  title: z.string().trim().min(1).max(255).optional(),
  scope: z.string().max(10_000).optional(),
  status: z.string().max(64).optional(),
  summary: z.string().trim().min(1).max(20_000).optional(),
  findingSnapshot: z.unknown().optional(),
  evidenceSnapshot: z.unknown().optional(),
});
const attachmentInput = z.object({
  missionId,
  fileName: z.string().trim().min(1).max(512),
  mimeType: z.string().regex(/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/, "Use a simple type/subtype MIME value."),
  contentBase64: z.string().min(1).max(7_000_000),
});
const missionActor = (user: { id: number; role: "user" | "admin" }) => ({ id: user.id, role: user.role });
const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Mission was not found or is outside your workspace." });

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(({ ctx }) => ctx.user),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      await sdk.revokeRequestSession(ctx.req).catch(() => undefined);
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),
  reports: router({
    latest: protectedProcedure.input(z.object({ missionId: missionKey })).query(({ ctx, input }) => getLatestReportRecord(missionActor(ctx.user), input.missionId)),
    history: protectedProcedure.input(z.object({ missionId: missionKey })).query(({ ctx, input }) => getReportHistory(missionActor(ctx.user), input.missionId)),
    owner: protectedProcedure.input(z.object({ reportId: missionId })).query(({ ctx, input }) => getReportOwner(missionActor(ctx.user), input.reportId)),
    get: protectedProcedure.input(z.object({ reportId: missionId })).query(async ({ ctx, input }) => {
      const { getReportById } = await import("./db");
      const report = await getReportById(missionActor(ctx.user), input.reportId);
      if (!report) throw new TRPCError({ code: "NOT_FOUND", message: "Report was not found or is outside your workspace." });
      return report;
    }),
    save: protectedProcedure.input(reportInput).mutation(({ ctx, input }) => saveReportRecord(missionActor(ctx.user), input as Parameters<typeof saveReportRecord>[1])),
    generate: protectedProcedure.input(z.object({ missionId, title: z.string().trim().min(1).max(255).optional(), summary: z.string().trim().min(1).max(20_000).optional(), evidenceIds: z.array(missionId).max(100).optional() })).mutation(({ ctx, input }) => generateReportRecord(missionActor(ctx.user), input.missionId, input)),
    export: protectedProcedure.input(z.object({ reportId: missionId, format: z.enum(["json", "markdown"]) })).query(({ ctx, input }) => exportReportRecord(missionActor(ctx.user), input.reportId, input.format as ReportExportFormat)),
  }),
  missions: router({
    list: protectedProcedure.input(z.object({ includeArchived: z.boolean().optional() }).optional()).query(({ ctx, input }) => listMissions(missionActor(ctx.user), input?.includeArchived ?? false)),
    create: protectedProcedure.input(missionInput).mutation(({ ctx, input }) => createMission(ctx.user.id, input)),
    get: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const mission = await getMission(missionActor(ctx.user), input.missionId);
      if (!mission) throw notFound();
      return mission;
    }),
    detail: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const actor = missionActor(ctx.user);
      const mission = await getMission(actor, input.missionId);
      if (!mission) throw notFound();
      const [assignments, approvals, activity, attachments] = await Promise.all([
        listMissionAssignments(actor, input.missionId),
        listMissionApprovals(actor, input.missionId),
        listMissionActivity(actor, input.missionId),
        listMissionAttachments(actor, input.missionId),
      ]);
      return { mission, assignments, approvals, activity, attachments };
    }),
    update: protectedProcedure.input(z.object({
      missionId,
      title: z.string().trim().min(3).max(255).optional(),
      account: z.string().trim().min(2).max(255).optional(),
      scope: z.string().trim().min(3).max(10_000).optional(),
      risk: z.enum(["critical", "high", "medium", "low", "info"]).optional(),
      status: z.enum(["active", "in_review", "paused", "complete"]).optional(),
    }).refine((input) => Object.keys(input).some((key) => key !== "missionId"), "No mission changes were supplied.")).mutation(({ ctx, input }) => updateMission(missionActor(ctx.user), input.missionId, input)),
    archive: protectedProcedure.input(z.object({ missionId })).mutation(async ({ ctx, input }) => {
      const result = await archiveMission(missionActor(ctx.user), input.missionId);
      if (!result) throw notFound();
      return result;
    }),
    assignments: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const result = await listMissionAssignments(missionActor(ctx.user), input.missionId);
      if (!result) throw notFound();
      return result;
    }),
    assign: protectedProcedure.input(z.object({ missionId, userId: missionId, role: z.enum(["analyst", "reviewer", "approver"]) })).mutation(async ({ ctx, input }) => {
      const result = await assignMission(missionActor(ctx.user), input.missionId, input.userId, input.role);
      if (!result) throw notFound();
      return result;
    }),
    users: adminProcedure.query(() => listAssignableUsers()),
    approvals: protectedProcedure.input(z.object({ missionId: missionId.optional() }).optional()).query(async ({ ctx, input }) => {
      const result = await listMissionApprovals(missionActor(ctx.user), input?.missionId);
      if (result === null) throw notFound();
      return result;
    }),
    requestApproval: protectedProcedure.input(z.object({ missionId, type: z.string().trim().min(3).max(128), summary: z.string().trim().min(3).max(10_000), assignedApproverId: missionId.nullable().optional() })).mutation(async ({ ctx, input }) => {
      const result = await requestMissionApproval(missionActor(ctx.user), input.missionId, input);
      if (!result) throw notFound();
      return result;
    }),
    decideApproval: protectedProcedure.input(z.object({ approvalId: missionId, decision: z.enum(["approved", "rejected"]), decisionNote: z.string().max(10_000).default("") })).mutation(async ({ ctx, input }) => {
      const result = await decideMissionApproval(missionActor(ctx.user), input.approvalId, input.decision, input.decisionNote);
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Approval request was not found." });
      return result;
    }),
    activity: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const result = await listMissionActivity(missionActor(ctx.user), input.missionId);
      if (!result) throw notFound();
      return result;
    }),
    verifyActivity: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const result = await verifyMissionActivity(missionActor(ctx.user), input.missionId);
      if (!result) throw notFound();
      return result;
    }),
    attachments: protectedProcedure.input(z.object({ missionId })).query(async ({ ctx, input }) => {
      const result = await listMissionAttachments(missionActor(ctx.user), input.missionId);
      if (!result) throw notFound();
      return result;
    }),
    evidence: protectedProcedure.input(z.object({ attachmentId: missionId })).query(async ({ ctx, input }) => {
      const result = await getMissionAttachment(missionActor(ctx.user), input.attachmentId);
      if (!result) throw new TRPCError({ code: "NOT_FOUND", message: "Evidence was not found or is outside your workspace." });
      return result;
    }),
    attachEvidence: protectedProcedure.input(attachmentInput).mutation(async ({ ctx, input }) => {
      const result = await uploadMissionAttachment(missionActor(ctx.user), input.missionId, input);
      if (!result) throw notFound();
      return result;
    }),
    notifications: protectedProcedure.input(z.object({ missionId: missionId.optional() }).optional()).query(async ({ ctx, input }) => {
      const result = await listMissionNotifications(missionActor(ctx.user), input?.missionId);
      if (result === null) throw notFound();
      return result;
    }),
  }),
});

export type AppRouter = typeof appRouter;
