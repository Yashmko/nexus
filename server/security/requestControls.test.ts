import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV } from "../_core/env";
import { requestControls, securityHeaders } from "../_core/requestControls";
import { listen, request } from "./httpClient";

let server: { port: number; close: () => Promise<void> };
let originalRateLimit: number;
let originalEvidenceRateLimit: number;
let requestSequence = 0;

beforeEach(async () => {
  originalRateLimit = ENV.rateLimitMax;
  originalEvidenceRateLimit = ENV.evidenceRateLimitMax;
  ENV.rateLimitMax = 100;
  ENV.evidenceRateLimitMax = 100;
  const app = express();
  app.set("trust proxy", true);
  app.use(securityHeaders);
  app.use("/api/trpc", requestControls);
  app.post("/api/trpc/test", (_req, res) => res.status(204).end());
  server = await listen(app);
});

afterEach(async () => {
  ENV.rateLimitMax = originalRateLimit;
  ENV.evidenceRateLimitMax = originalEvidenceRateLimit;
  await server.close();
});

function headers(extra: Record<string, string> = {}) {
  requestSequence += 1;
  return { "content-type": "application/json", "x-forwarded-for": `203.0.113.${requestSequence}`, ...extra };
}

describe("request controls", () => {
  it("rejects non-JSON mutations before the handler", async () => {
    const response = await request(server.port, { method: "POST", path: "/api/trpc/test", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(response.status).toBe(415);
  });

  it("rejects a cross-site mutation even with a JSON content type", async () => {
    const response = await request(server.port, { method: "POST", path: "/api/trpc/test", headers: headers({ origin: "https://attacker.invalid", "sec-fetch-site": "cross-site" }), body: "{}" });
    expect(response.status).toBe(403);
  });

  it("rejects lookalike JSON media types", async () => {
    for (const contentType of ["text/application/json", "application/jsonp"]) {
      const response = await request(server.port, {
        method: "POST",
        path: "/api/trpc/test",
        headers: { ...headers(), "content-type": contentType },
        body: "{}",
      });
      expect(response.status).toBe(415);
    }
  });

  it("fails closed for cross-site metadata and null origins", async () => {
    const crossSite = await request(server.port, {
      method: "POST",
      path: "/api/trpc/test",
      headers: { ...headers(), "sec-fetch-site": "cross-site" },
      body: "{}",
    });
    expect(crossSite.status).toBe(403);
    const nullOrigin = await request(server.port, {
      method: "POST",
      path: "/api/trpc/test",
      headers: headers({ origin: "null" }),
      body: "{}",
    });
    expect(nullOrigin.status).toBe(403);
  });

  it("allows a same-origin JSON mutation and emits baseline security headers", async () => {
    const origin = `http://127.0.0.1:${server.port}`;
    const response = await request(server.port, { method: "POST", path: "/api/trpc/test", headers: headers({ origin, "sec-fetch-site": "same-origin" }), body: "{}" });
    expect(response.status).toBe(204);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("rate-limits mutations by client and operation class", async () => {
    ENV.rateLimitMax = 2;
    const clientHeaders = headers();
    for (let index = 0; index < 2; index += 1) {
      const response = await request(server.port, { method: "POST", path: "/api/trpc/test", headers: clientHeaders, body: "{}" });
      expect(response.status).toBe(204);
    }
    const limited = await request(server.port, { method: "POST", path: "/api/trpc/test", headers: clientHeaders, body: "{}" });
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("60");
  });
});
