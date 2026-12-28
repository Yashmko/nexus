import type { NextFunction, Request, Response } from "express";
import { ENV } from "./env";

const buckets = new Map<string, { count: number; resetAt: number }>();

function allowedOrigin(req: Request): boolean {
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = req.headers.origin;
  // Browser navigations and same-origin API clients do not always send Origin.
  // A cross-site fetch metadata hint is nevertheless sufficient to reject them.
  if (!origin) return true;
  if (origin === "null") return false;
  try {
    const requestOrigin = new URL(origin).origin;
    if (requestOrigin !== origin) return false;
    const configured = ENV.appOrigin
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => {
        try { return new URL(value).origin; } catch { return null; }
      })
      .filter((value): value is string => Boolean(value));
    const hostOrigin = new URL(`${req.protocol}://${req.get("host")}`).origin;
    return configured.includes(requestOrigin) || requestOrigin === hostOrigin;
  } catch {
    return false;
  }
}

function isJsonContentType(value: string): boolean {
  return value.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

function positiveLimit(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** Explicit CSRF and abuse controls for the JSON tRPC boundary. */
export function requestControls(req: Request, res: Response, next: NextFunction): void {
  res.set("X-Content-Type-Options", "nosniff");
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    next();
    return;
  }
  if (!isJsonContentType(String(req.headers["content-type"] ?? ""))) {
    res.status(415).json({ error: { message: "Mutations require a JSON request body." } });
    return;
  }
  if (!allowedOrigin(req)) {
    res.status(403).json({ error: { message: "Cross-origin mutations are not allowed." } });
    return;
  }

  const isEvidence = req.path.includes("attachEvidence");
  const limit = isEvidence
    ? positiveLimit(ENV.evidenceRateLimitMax, 20)
    : positiveLimit(ENV.rateLimitMax, 120);
  const key = `${req.ip ?? "unknown"}:${isEvidence ? "evidence" : "mutation"}`;
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + 60_000 });
  } else {
    bucket.count += 1;
    if (bucket.count > limit) {
      res.set("Retry-After", "60");
      res.status(429).json({ error: { message: "Too many requests; try again later." } });
      return;
    }
  }
  // Bound the in-process limiter without allowing an unbounded attacker map.
  if (buckets.size > 10_000) {
    for (const [candidate, value] of Array.from(buckets)) if (value.resetAt <= now) buckets.delete(candidate);
  }
  next();
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (ENV.isProduction) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
}
