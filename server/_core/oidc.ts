import * as client from "openid-client";
import { parse as parseCookieHeader } from "cookie";
import { createHash, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import * as db from "../db";
import { COOKIE_NAME } from "../../shared/const";
import { ENV } from "./env";
import { isSecureRequest } from "./cookies";
import { sdk } from "./sdk";

const STATE_COOKIE = "nexus_oidc_state";
const NONCE_COOKIE = "nexus_oidc_nonce";
const PKCE_COOKIE = "nexus_oidc_pkce";
const RETURN_COOKIE = "nexus_oidc_return";
let configurationPromise: Promise<client.Configuration> | null = null;

function cookieOptions(req: Request) {
  return { httpOnly: true, path: "/", sameSite: "lax" as const, secure: isSecureRequest(req), maxAge: 10 * 60 * 1000 };
}

function clearCookies(req: Request, res: Response) {
  for (const name of [STATE_COOKIE, NONCE_COOKIE, PKCE_COOKIE, RETURN_COOKIE]) {
    res.clearCookie(name, { ...cookieOptions(req), maxAge: -1 });
  }
}

function publicOrigin(req: Request): string {
  const configured = ENV.appOrigin.split(",").map((value) => value.trim()).find(Boolean);
  if (configured) return new URL(configured).origin;
  return `${req.protocol}://${req.get("host")}`;
}

function callbackUrl(req: Request): string {
  return `${publicOrigin(req)}/api/oauth/callback`;
}

function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("\0")) return "/";
  try {
    const parsed = new URL(value, "https://nexus.invalid");
    return parsed.origin === "https://nexus.invalid" ? `${parsed.pathname}${parsed.search}${parsed.hash}` : "/";
  } catch {
    return "/";
  }
}

function configuration(): Promise<client.Configuration> {
  if (!ENV.oidcIssuer || !(ENV.oidcClientId || ENV.appId)) {
    return Promise.reject(new Error("OIDC is not configured"));
  }
  if (!configurationPromise) {
    const clientId = ENV.oidcClientId || ENV.appId;
    const metadata: client.ClientMetadata = {
      client_id: clientId,
      client_name: "NEXUS",
      token_endpoint_auth_method: ENV.oidcClientSecret ? "client_secret_basic" : "none",
      ...(ENV.oidcClientSecret ? { client_secret: ENV.oidcClientSecret } : {}),
    };
    configurationPromise = client.discovery(new URL(ENV.oidcIssuer), clientId, metadata);
    configurationPromise.catch(() => { configurationPromise = null; });
  }
  return configurationPromise;
}

export function openIdForSubject(subject: string, issuer = ENV.oidcIssuer): string {
  // Subject identifiers are only unique within an issuer, never globally.
  const identity = `${issuer}\0${subject}`;
  return `oidc_${createHash("sha256").update(identity).digest("hex").slice(0, 59)}`;
}

export async function startOidcLogin(req: Request, res: Response): Promise<void> {
  try {
    const config = await configuration();
    const state = randomUUID();
    const nonce = randomUUID();
    const verifier = client.randomPKCECodeVerifier();
    const challenge = await client.calculatePKCECodeChallenge(verifier);
    const options = cookieOptions(req);
    res.cookie(STATE_COOKIE, state, options);
    res.cookie(NONCE_COOKIE, nonce, options);
    res.cookie(PKCE_COOKIE, verifier, options);
    res.cookie(RETURN_COOKIE, safeReturnTo(typeof req.query.returnTo === "string" ? req.query.returnTo : undefined), options);
    const authorizationUrl = client.buildAuthorizationUrl(config, {
      redirect_uri: callbackUrl(req),
      scope: "openid profile email",
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    res.redirect(302, authorizationUrl.toString());
  } catch (error) {
    console.error("[OIDC] Login initialization failed", error instanceof Error ? error.message : String(error));
    res.status(503).json({ error: "OIDC login is unavailable" });
  }
}

export async function handleOidcCallback(req: Request, res: Response): Promise<void> {
  const code = typeof req.query.code === "string" ? req.query.code : undefined;
  const state = typeof req.query.state === "string" ? req.query.state : undefined;
  const cookies = parseCookieHeader(req.headers.cookie ?? "");
  const readCookie = (name: string) => cookies[name];
  const expectedState = readCookie(STATE_COOKIE);
  const nonce = readCookie(NONCE_COOKIE);
  const verifier = readCookie(PKCE_COOKIE);
  const returnTo = safeReturnTo(readCookie(RETURN_COOKIE));
  clearCookies(req, res);
  if (!code || !state || !expectedState || state !== expectedState || !nonce || !verifier) {
    res.status(403).json({ error: "invalid oidc state" });
    return;
  }
  try {
    const config = await configuration();
    const currentUrl = new URL(req.originalUrl, publicOrigin(req));
    const tokens = await client.authorizationCodeGrant(config, currentUrl, {
      expectedState: state,
      expectedNonce: nonce,
      pkceCodeVerifier: verifier,
    });
    let claims: Record<string, unknown>;
    if (tokens.id_token) {
      claims = tokens.claims() as Record<string, unknown>;
    } else {
      if (!tokens.access_token) throw new Error("OIDC access token is missing");
      claims = await client.fetchUserInfo(config, tokens.access_token, client.skipSubjectCheck) as Record<string, unknown>;
    }
    const subject = typeof claims.sub === "string" ? claims.sub : undefined;
    if (!subject) throw new Error("OIDC subject is missing");
    const openId = openIdForSubject(subject);
    const name = typeof claims.name === "string" && claims.name ? claims.name : typeof claims.email === "string" ? claims.email : "OIDC user";
    const email = typeof claims.email === "string" ? claims.email : null;
    await db.upsertUser({ openId, name, email, loginMethod: "oidc", lastSignedIn: new Date() });
    const sessionToken = await sdk.createSessionToken(openId, { name });
    res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions(req), sameSite: ENV.cookieSameSite === "lax" ? "lax" : "none", secure: isSecureRequest(req), maxAge: ENV.sessionTtlMs });
    res.redirect(302, returnTo);
  } catch (error) {
    console.error("[OIDC] Callback failed", error instanceof Error ? error.message : String(error));
    res.status(502).json({ error: "OIDC authentication failed" });
  }
}
