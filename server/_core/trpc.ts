import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from "@shared/const";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { asTRPCError, NexusError } from "../errors";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  errorFormatter({ error, shape }) {
    const nexusCode = error instanceof NexusError
      ? error.nexusCode
      : error.cause instanceof NexusError
        ? error.cause.nexusCode
        : undefined;
    return {
      ...shape,
      data: {
        ...shape.data,
        ...(nexusCode ? { nexusCode } : {}),
      },
    };
  },
});

export const router = t.router;

/** Convert domain failures at the API boundary without exposing internals. */
const errorBoundary = t.middleware(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    throw asTRPCError(error);
  }
});

export const publicProcedure = t.procedure.use(errorBoundary);

const requireUser = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const protectedProcedure = t.procedure.use(errorBoundary).use(requireUser);

export const adminProcedure = t.procedure
  .use(errorBoundary)
  .use(
    t.middleware(async ({ ctx, next }) => {
      if (!ctx.user || ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
      }
      return next({ ctx: { ...ctx, user: ctx.user } });
    }),
  );
