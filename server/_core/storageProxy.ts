import type { Express, Request, Response } from "express";
import { getMission, missionAttachmentKeyExists } from "../db";
import { configuredStorageProvider } from "./env";
import { sdk } from "./sdk";
import { storageGetSignedUrl, storageRead } from "../storage";

const MISSION_KEY_PREFIX = "missions/";

export function isWellFormedStorageKey(key: string): boolean {
  if (!key || key.length > 1024 || key.startsWith("/") || key.includes("\\") || key.includes("\0")) return false;
  return key.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function parseMissionScopedKey(key: string): number | null {
  const match = /^missions\/(\d+)\/(.+)$/.exec(key);
  if (!match) return null;
  const missionId = Number(match[1]);
  return Number.isSafeInteger(missionId) && missionId > 0 ? missionId : null;
}

export function registerStorageProxy(app: Express) {
  app.get("/manus-storage/*", async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }
    if (!isWellFormedStorageKey(key)) {
      res.status(400).send("Invalid storage key");
      return;
    }

    const provider = configuredStorageProvider() ?? "forge";
    // Private providers never expose arbitrary non-mission objects. Forge keeps
    // its original public-artwork behavior for backward compatibility.
    if (provider !== "forge" && !key.startsWith(MISSION_KEY_PREFIX)) {
      res.status(404).send("Storage object not found");
      return;
    }

    if (key.startsWith(MISSION_KEY_PREFIX)) {
      const authorized = await authorizeMissionObject(req, res, key);
      if (!authorized) return;
    }

    try {
      if (provider === "local") {
        const object = await storageRead(key);
        res.set({
          "Cache-Control": "no-store",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
        });
        res.send(object.body);
        return;
      }

      const url = await storageGetSignedUrl(key);
      res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.redirect(307, url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("[StorageProxy] failed:", message);
      res.status(message.includes("not configured") ? 503 : 502).send("Storage proxy error");
    }
  });
}

async function authorizeMissionObject(req: Request, res: Response, key: string): Promise<boolean> {
  const missionId = parseMissionScopedKey(key);
  if (missionId === null) {
    res.status(404).send("Storage object not found");
    return false;
  }

  let actor: Awaited<ReturnType<typeof sdk.authenticateRequest>>;
  try {
    actor = await sdk.authenticateRequest(req);
  } catch {
    res.status(401).send("Authentication required");
    return false;
  }

  try {
    const [mission, registeredAttachment] = await Promise.all([
      getMission({ id: actor.id, role: actor.role }, missionId),
      missionAttachmentKeyExists(missionId, key),
    ]);
    if (!mission || !registeredAttachment) {
      res.status(404).send("Storage object not found");
      return false;
    }
  } catch (error) {
    console.error("[StorageProxy] authorization check failed:", error instanceof Error ? error.message : String(error));
    res.status(503).send("Storage authorization unavailable");
    return false;
  }
  return true;
}
