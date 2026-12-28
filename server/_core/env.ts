export const ENV = {
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  oauthPortalUrl: process.env.OAUTH_PORTAL_URL ?? process.env.VITE_OAUTH_PORTAL_URL ?? "",
  authProvider: process.env.AUTH_PROVIDER ?? "",
  oidcIssuer: process.env.OIDC_ISSUER ?? "",
  oidcClientId: process.env.OIDC_CLIENT_ID ?? "",
  oidcClientSecret: process.env.OIDC_CLIENT_SECRET ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? "",
  storageProvider: process.env.STORAGE_PROVIDER ?? "",
  localStorageDir: process.env.LOCAL_STORAGE_DIR ?? "",
  s3Bucket: process.env.S3_BUCKET ?? "",
  s3Region: process.env.S3_REGION ?? "",
  s3Endpoint: process.env.S3_ENDPOINT ?? "",
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
  s3ForcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
  appOrigin: process.env.APP_ORIGIN ?? "",
  cookieSameSite: process.env.COOKIE_SAME_SITE ?? "none",
  sessionTtlMs: Number(process.env.SESSION_TTL_MS ?? 1000 * 60 * 60 * 8),
  notificationProvider: process.env.NOTIFICATION_PROVIDER ?? "",
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 120),
  evidenceRateLimitMax: Number(process.env.EVIDENCE_RATE_LIMIT_MAX ?? 20),
};

export function configuredStorageProvider(): "forge" | "s3" | "local" | null {
  if (ENV.storageProvider) {
    const provider = ENV.storageProvider.toLowerCase();
    if (provider !== "forge" && provider !== "s3" && provider !== "local") {
      throw new Error("STORAGE_PROVIDER must be forge, s3, or local");
    }
    return provider;
  }
  if (ENV.forgeApiUrl && ENV.forgeApiKey) return "forge";
  if (ENV.s3Bucket && ENV.s3Region) return "s3";
  if (ENV.localStorageDir) return "local";
  // Preserve the original template default so a missing configuration produces
  // an explicit readiness error rather than silently writing public storage.
  return "forge";
}
