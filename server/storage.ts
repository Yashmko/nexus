import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ENV, configuredStorageProvider } from "./_core/env";

export type StorageProvider = "forge" | "s3" | "local";
export type StoragePutResult = { key: string; url: string; provider: StorageProvider; sha256: string };
export type StoredObject = { body: Buffer; contentType: string };

function normalizeKey(relKey: string): string {
  const key = relKey.replace(/^\/+/, "");
  if (!key || key.length > 1024 || key.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("Invalid storage key");
  }
  return key;
}

function appendHashSuffix(relKey: string): string {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${suffix}`;
  return `${relKey.slice(0, lastDot)}_${suffix}${relKey.slice(lastDot)}`;
}

function digest(data: Buffer | Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function forgeConfig() {
  if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
    throw new Error("Forge storage is not configured");
  }
  return { forgeUrl: ENV.forgeApiUrl.replace(/\/+$/, ""), forgeKey: ENV.forgeApiKey };
}

function s3Config() {
  if (!ENV.s3Bucket || !ENV.s3Region) throw new Error("S3 storage is not configured");
  return {
    bucket: ENV.s3Bucket,
    client: new S3Client({
      region: ENV.s3Region,
      endpoint: ENV.s3Endpoint || undefined,
      forcePathStyle: ENV.s3ForcePathStyle,
      credentials: ENV.s3AccessKeyId && ENV.s3SecretAccessKey
        ? { accessKeyId: ENV.s3AccessKeyId, secretAccessKey: ENV.s3SecretAccessKey }
        : undefined,
    }),
  };
}

function localRoot(): string {
  if (!ENV.localStorageDir) throw new Error("Local storage is not configured");
  return path.resolve(ENV.localStorageDir);
}

function localPath(key: string): string {
  const root = localRoot();
  const resolved = path.resolve(root, ...key.split("/"));
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) throw new Error("Storage key escapes its root");
  return resolved;
}

async function forgePresign(operation: "put" | "get", key: string): Promise<string> {
  const { forgeUrl, forgeKey } = forgeConfig();
  const url = new URL(`v1/storage/presign/${operation}`, `${forgeUrl}/`);
  url.searchParams.set("path", key);
  const response = await fetch(url, { headers: { Authorization: `Bearer ${forgeKey}` } });
  if (!response.ok) {
    const detail = await response.text().catch(() => response.statusText);
    throw new Error(`Storage presign failed (${response.status}): ${detail}`);
  }
  const body = (await response.json()) as { url?: string };
  if (!body.url) throw new Error("Storage backend returned an empty URL");
  return body.url;
}

export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<StoragePutResult> {
  const provider = configuredStorageProvider() ?? "forge";
  const key = appendHashSuffix(normalizeKey(relKey));
  const bytes = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
  const sha256 = digest(bytes);

  if (provider === "forge") {
    const signedUrl = await forgePresign("put", key);
    const response = await fetch(signedUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: new Blob([bytes], { type: contentType }),
    });
    if (!response.ok) throw new Error(`Storage upload failed (${response.status})`);
  } else if (provider === "s3") {
    const { client, bucket } = s3Config();
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }));
  } else {
    const destination = localPath(key);
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    await fs.writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
  }

  return { key, url: `/manus-storage/${key}`, provider, sha256 };
}

export async function storageGet(relKey: string): Promise<{ key: string; url: string; provider: StorageProvider }> {
  const key = normalizeKey(relKey);
  return { key, url: `/manus-storage/${key}`, provider: configuredStorageProvider() ?? "forge" };
}

export async function storageGetSignedUrl(relKey: string): Promise<string> {
  const key = normalizeKey(relKey);
  const provider = configuredStorageProvider() ?? "forge";
  if (provider === "local") return `/manus-storage/${key}`;
  if (provider === "s3") {
    const { client, bucket } = s3Config();
    return getSignedUrl(client, new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentDisposition: "attachment",
      ResponseContentType: "application/octet-stream",
    }), { expiresIn: 300 });
  }
  return forgePresign("get", key);
}

/** Reads through the private application boundary, never through a public URL. */
export async function storageRead(relKey: string): Promise<StoredObject> {
  const key = normalizeKey(relKey);
  const provider = configuredStorageProvider() ?? "forge";
  if (provider === "local") {
    return { body: await fs.readFile(localPath(key)), contentType: "application/octet-stream" };
  }
  if (provider === "s3") {
    const { client, bucket } = s3Config();
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const body = result.Body ? Buffer.from(await result.Body.transformToByteArray()) : Buffer.alloc(0);
    return { body, contentType: result.ContentType ?? "application/octet-stream" };
  }
  const signedUrl = await forgePresign("get", key);
  const response = await fetch(signedUrl);
  if (!response.ok) throw new Error(`Storage read failed (${response.status})`);
  return { body: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get("content-type") ?? "application/octet-stream" };
}

export async function storageDelete(relKey: string): Promise<void> {
  const key = normalizeKey(relKey);
  const provider = configuredStorageProvider() ?? "forge";
  if (provider === "local") {
    await fs.unlink(localPath(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    return;
  }
  if (provider === "s3") {
    const { client, bucket } = s3Config();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return;
  }
  // Forge has no universal delete contract. The metadata transaction is still
  // atomic; an orphaned object is never referenced by a database row.
  console.warn(`[Storage] Forge does not support automatic cleanup for ${key}`);
}

export function storageConfiguration() {
  const provider = configuredStorageProvider() ?? "forge";
  const configured = provider === "forge"
    ? Boolean(ENV.forgeApiUrl && ENV.forgeApiKey)
    : provider === "s3"
      ? Boolean(ENV.s3Bucket && ENV.s3Region)
      : Boolean(ENV.localStorageDir);
  return { provider, configured };
}
