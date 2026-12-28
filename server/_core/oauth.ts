import { COOKIE_NAME, OAUTH_STATE_COOKIE, decodeOAuthState, encodeOAuthState } from "@shared/const";
import { parse as parseCookieHeader } from "cookie";
import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import * as db from "../db";
import { getSessionCookieOptions, isSecureRequest } from "./cookies";
import { sdk } from "./sdk";
import { ENV } from "./env";
import { handleOidcCallback, startOidcLogin } from "./oidc";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

const HTTP_OAUTH_STATE_COOKIE = "nexus_oauth_state";

function oauthStateCookieName(req: Request): string {
  // __Host- cookies require Secure. Plain-HTTP local development needs a
  // non-prefixed fallback; HTTPS previews retain the host-only protection.
  return isSecureRequest(req) ? OAUTH_STATE_COOKIE : HTTP_OAUTH_STATE_COOKIE;
}

function publicOrigin(req: Request): string {
  const configured = ENV.appOrigin.split(",").map((value) => value.trim()).find(Boolean);
  if (configured) return new URL(configured).origin;
  return `${req.protocol}://${req.get("host")}`;
}

function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("\0")) return "/";
  try {
    const parsed = new URL(value, "https://nexus.invalid");
    return parsed.origin === "https://nexus.invalid" ? `${parsed.pathname}${parsed.search}${parsed.hash}` : "/";
  } catch {
    return "/";
  }
}

async function startManusLogin(req: Request, res: Response): Promise<void> {
  if (!ENV.oauthPortalUrl || !ENV.appId) {
    res.status(503).json({ error: "Configure AUTH_PROVIDER=oidc, or OAUTH_PORTAL_URL, VITE_APP_ID, and OAUTH_SERVER_URL for Manus OAuth" });
    return;
  }
  try {
    const nonce = randomUUID();
    const redirectUri = `${publicOrigin(req)}/api/oauth/callback`;
    const state = encodeOAuthState({ redirectUri, nonce });
    res.cookie(oauthStateCookieName(req), nonce, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: isSecureRequest(req),
      maxAge: 10 * 60 * 1000,
    });
    const authorizationUrl = new URL(`${ENV.oauthPortalUrl.replace(/\/+$/, "")}/app-auth`);
    authorizationUrl.searchParams.set("appId", ENV.appId);
    authorizationUrl.searchParams.set("redirectUri", redirectUri);
    authorizationUrl.searchParams.set("state", state);
    authorizationUrl.searchParams.set("type", "signIn");
    res.cookie("nexus_return_to", safeReturnTo(req.query.returnTo), { httpOnly: true, path: "/", sameSite: "lax", secure: isSecureRequest(req), maxAge: 10 * 60 * 1000 });
    res.redirect(302, authorizationUrl.toString());
  } catch (error) {
    console.error("[OAuth] Login initialization failed", error);
    res.status(503).json({ error: "OAuth login is unavailable" });
  }
}

export function registerOAuthRoutes(app: Express) {
  app.get("/api/auth/login", async (req: Request, res: Response) => {
    if (ENV.authProvider === "oidc" || ENV.oidcIssuer) {
      await startOidcLogin(req, res);
      return;
    }
    await startManusLogin(req, res);
  });

  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    if (ENV.authProvider === "oidc" || ENV.oidcIssuer) {
      await handleOidcCallback(req, res);
      return;
    }
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");

    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    // CSRF guard: the nonce in `state` must match the one-time cookie that
    // startLogin set in the browser that began this login. An attacker can
    // forge `state`, but cannot plant this cookie in the victim's browser.
    const { nonce } = decodeOAuthState(state);
    const expectedNonce = parseCookieHeader(req.headers.cookie ?? "")[oauthStateCookieName(req)];
    if (!nonce || nonce !== expectedNonce) {
      res.status(403).json({ error: "invalid oauth state" });
      return;
    }
    res.clearCookie(oauthStateCookieName(req), { httpOnly: true, path: "/", secure: isSecureRequest(req), sameSite: "lax" });
    const returnTo = safeReturnTo(parseCookieHeader(req.headers.cookie ?? "")["nexus_return_to"]);
    res.clearCookie("nexus_return_to", { path: "/", secure: isSecureRequest(req), sameSite: "lax" });

    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }

      await db.upsertUser({
        openId: userInfo.openId,
        name: userInfo.name || null,
        email: userInfo.email ?? null,
        loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
        lastSignedIn: new Date(),
      });

      const sessionToken = await sdk.createSessionToken(userInfo.openId, {
        name: userInfo.name || "Authenticated user",
        expiresInMs: ENV.sessionTtlMs,
      });

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, sessionToken, { ...cookieOptions, maxAge: ENV.sessionTtlMs });

      res.redirect(302, returnTo);
    } catch (error) {
      console.error("[OAuth] Callback failed", error);
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}
