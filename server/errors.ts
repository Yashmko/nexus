import { TRPCError } from "@trpc/server";

export type NexusErrorCode =
  | "MISSION_NOT_FOUND"
  | "MISSION_ARCHIVED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "APPROVAL_CONFLICT"
  | "SELF_APPROVAL"
  | "APPROVER_NOT_ELIGIBLE"
  | "EVIDENCE_NOT_FOUND"
  | "EVIDENCE_CASE_MISMATCH"
  | "INVALID_EVIDENCE"
  | "INTEGRITY_ERROR"
  | "STORAGE_UNAVAILABLE"
  | "DATABASE_UNAVAILABLE"
  | "CONFIGURATION_ERROR"
  | "RATE_LIMITED"
  | "VALIDATION_ERROR";

type TrpcCode = "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "PRECONDITION_FAILED" | "BAD_REQUEST" | "INTERNAL_SERVER_ERROR" | "TOO_MANY_REQUESTS";

const trpcCodes: Record<NexusErrorCode, TrpcCode> = {
  MISSION_NOT_FOUND: "NOT_FOUND",
  MISSION_ARCHIVED: "PRECONDITION_FAILED",
  FORBIDDEN: "FORBIDDEN",
  CONFLICT: "CONFLICT",
  APPROVAL_CONFLICT: "CONFLICT",
  SELF_APPROVAL: "FORBIDDEN",
  APPROVER_NOT_ELIGIBLE: "FORBIDDEN",
  EVIDENCE_NOT_FOUND: "NOT_FOUND",
  EVIDENCE_CASE_MISMATCH: "BAD_REQUEST",
  INVALID_EVIDENCE: "BAD_REQUEST",
  INTEGRITY_ERROR: "CONFLICT",
  STORAGE_UNAVAILABLE: "INTERNAL_SERVER_ERROR",
  DATABASE_UNAVAILABLE: "INTERNAL_SERVER_ERROR",
  CONFIGURATION_ERROR: "INTERNAL_SERVER_ERROR",
  RATE_LIMITED: "TOO_MANY_REQUESTS",
  VALIDATION_ERROR: "BAD_REQUEST",
};

/**
 * Domain error is also a TRPCError at construction time. This prevents tRPC's
 * outer unknown-error wrapper from turning an authorization denial into a 500.
 */
export class NexusError extends TRPCError {
  constructor(
    public readonly nexusCode: NexusErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super({ code: trpcCodes[nexusCode], message, cause: options?.cause });
    this.name = "NexusError";
  }
}

export function asTRPCError(error: unknown): TRPCError {
  let current = error;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    if (current instanceof NexusError) return current;
    seen.add(current);
    current = current instanceof Error ? current.cause : undefined;
  }
  if (error instanceof TRPCError) return error;
  console.error("[NEXUS] Unhandled server error", error instanceof Error ? error.message : String(error));
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "An unexpected server error occurred." });
}

export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errno?: unknown; cause?: { code?: unknown; errno?: unknown } };
  return candidate.code === "ER_DUP_ENTRY" || candidate.errno === 1062 || candidate.cause?.code === "ER_DUP_ENTRY" || candidate.cause?.errno === 1062;
}
