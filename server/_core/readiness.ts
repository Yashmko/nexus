import { users } from "../../drizzle/schema";
import { ENV } from "./env";
import { getDb } from "../db";
import { storageConfiguration } from "../storage";

export type Readiness = {
  status: "ready" | "degraded";
  checks: {
    database: { configured: boolean; reachable: boolean };
    authentication: { configured: boolean };
    storage: { provider: string; configured: boolean };
  };
};

/** Returns configuration state only; no credentials or connection strings. */
export async function getReadiness(): Promise<Readiness> {
  let databaseReachable = false;
  let databaseConfigured = Boolean(process.env.DATABASE_URL);
  try {
    const db = await getDb();
    if (db) {
      databaseConfigured = true;
      await db.select({ id: users.id }).from(users).limit(1);
      databaseReachable = true;
    }
  } catch {
    databaseReachable = false;
  }
  let storage: { provider: string; configured: boolean } = { provider: "unknown", configured: false };
  try {
    storage = storageConfiguration();
  } catch {
    // Invalid provider configuration is reported as degraded, never as ready.
  }
  const oidcConfigured = Boolean(ENV.oidcIssuer && (ENV.oidcClientId || ENV.appId));
  const manusConfigured = Boolean(ENV.appId && ENV.oauthPortalUrl && ENV.oAuthServerUrl);
  const authenticationConfigured = Boolean(ENV.cookieSecret && ((ENV.authProvider === "oidc" || ENV.oidcIssuer) ? oidcConfigured : manusConfigured));
  const ready = databaseConfigured && databaseReachable && storage.configured && authenticationConfigured;
  return {
    status: ready ? "ready" : "degraded",
    checks: {
      database: { configured: databaseConfigured, reachable: databaseReachable },
      authentication: { configured: authenticationConfigured },
      storage,
    },
  };
}
