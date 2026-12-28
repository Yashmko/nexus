import { z } from "zod";
import { notifyOwner } from "./notification";
import { getReadiness } from "./readiness";
import { adminProcedure, publicProcedure, router } from "./trpc";

export const systemRouter = router({
  health: publicProcedure
    .input(z.object({ timestamp: z.number().min(0).optional() }).optional())
    .query(() => ({ ok: true })),

  readiness: publicProcedure.query(() => getReadiness()),

  notifyOwner: adminProcedure
    .input(z.object({ title: z.string().min(1).max(1200), content: z.string().min(1).max(20_000) }))
    .mutation(async ({ input }) => ({ success: await notifyOwner(input) })),
});
