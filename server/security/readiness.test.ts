import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV } from "../_core/env";
import { getReadiness } from "../_core/readiness";
import { resetTestDatabase, setupSecurityDatabase } from "./harness";

const original = {
  databaseUrl: process.env.DATABASE_URL,
  storageProvider: ENV.storageProvider,
  oidcIssuer: ENV.oidcIssuer,
  oauthPortalUrl: ENV.oauthPortalUrl,
  oAuthServerUrl: ENV.oAuthServerUrl,
};

beforeEach(() => {
  setupSecurityDatabase();
  process.env.DATABASE_URL = "mysql://synthetic.invalid/nexus_test";
  ENV.storageProvider = "forge";
  ENV.oidcIssuer = "";
  ENV.oauthPortalUrl = "https://portal.invalid";
  ENV.oAuthServerUrl = "https://oauth.invalid";
});

afterEach(() => {
  if (original.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original.databaseUrl;
  ENV.storageProvider = original.storageProvider;
  ENV.oidcIssuer = original.oidcIssuer;
  ENV.oauthPortalUrl = original.oauthPortalUrl;
  ENV.oAuthServerUrl = original.oAuthServerUrl;
  resetTestDatabase();
});

describe("readiness", () => {
  it("reports ready only when database, authentication, and storage are usable", async () => {
    const readiness = await getReadiness();
    expect(readiness.status).toBe("ready");
    expect(readiness.checks.database).toEqual({ configured: true, reachable: true });
    expect(readiness.checks.authentication.configured).toBe(true);
    expect(readiness.checks.storage.configured).toBe(true);
  });

  it("reports degraded rather than throwing for an invalid storage provider", async () => {
    ENV.storageProvider = "not-a-provider";
    const readiness = await getReadiness();
    expect(readiness.status).toBe("degraded");
    expect(readiness.checks.storage.configured).toBe(false);
  });

  it("does not report Manus authentication ready without its portal URL", async () => {
    ENV.oauthPortalUrl = "";
    const readiness = await getReadiness();
    expect(readiness.status).toBe("degraded");
    expect(readiness.checks.authentication.configured).toBe(false);
  });
});
