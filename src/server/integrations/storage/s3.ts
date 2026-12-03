/**
 * Object storage adapter (E-71): one private S3 bucket, or any S3-compatible service (Cloudflare R2, MinIO …).
 * The app reads and writes with its own keys; the browser never gets a bucket URL, so every download still passes
 * the access check in src/server/services/files.ts. Nothing here deletes: the keys need only PutObject and GetObject.
 */
import type { S3Client } from "@aws-sdk/client-s3";
import { StorageError } from "@/server/errors";
import { logger } from "@/server/logger";

export interface ObjectStore {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export interface S3Config {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
}

/** Retries included. Files are written inside the record's transaction, which ends after 20 s (E-55). */
const REQUEST_TIMEOUT_MS = 12_000;

/**
 * The bucket settings, or null when S3_BUCKET is empty (files then stay in Postgres). A half-filled configuration is
 * an error: saving to the database instead would go unnoticed. The names are S3_*, not AWS_*, which serverless hosts
 * such as Netlify reserve for themselves.
 */
export function s3Config(env: Record<string, string | undefined> = process.env): S3Config | null {
  const value = (name: string) => env[name]?.trim() ?? "";
  if (!value("S3_BUCKET")) return null;
  const missing = ["S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].filter((n) => !value(n));
  if (missing.length > 0) {
    logger.error({ missing }, "S3_BUCKET is set but the configuration is incomplete");
    throw new StorageError("File storage isn't set up completely. Ask an administrator to check it.");
  }
  return {
    bucket: value("S3_BUCKET"),
    region: value("S3_REGION"),
    accessKeyId: value("S3_ACCESS_KEY_ID"),
    secretAccessKey: value("S3_SECRET_ACCESS_KEY"),
    endpoint: value("S3_ENDPOINT") || undefined,
  };
}

/** Only the error's name and status: the SDK's error objects carry the signed request. */
function logFailure(op: string, key: string, e: unknown) {
  const err = e as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  logger.error(
    { op, key, error: err.name, status: err.$metadata?.httpStatusCode, detail: err.message },
    "object storage failed",
  );
}

/** Loaded on first use, so without a bucket no page depends on the S3 client (E-72). */
const loadSdk = () => import("@aws-sdk/client-s3");

export function s3Store(c: S3Config): ObjectStore {
  let client: S3Client | null = null;
  async function connect() {
    const sdk = await loadSdk();
    client ??= new sdk.S3Client({
      region: c.region,
      endpoint: c.endpoint,
      // S3-compatible services are addressed as endpoint/bucket/key; AWS itself as bucket.s3.region.amazonaws.com.
      forcePathStyle: !!c.endpoint,
      credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
      maxAttempts: 2,
      // Not every S3-compatible service accepts the SDK's newer checksums; files.ts checks the sha-256 itself.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    return { client, PutObjectCommand: sdk.PutObjectCommand, GetObjectCommand: sdk.GetObjectCommand };
  }
  return {
    async put(key, bytes, contentType) {
      try {
        const { client, PutObjectCommand } = await connect();
        await client.send(
          new PutObjectCommand({
            Bucket: c.bucket,
            Key: key,
            Body: bytes,
            ContentType: contentType,
            ContentLength: bytes.length,
          }),
          { abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
        );
      } catch (e) {
        logFailure("put", key, e);
        throw new StorageError("The file couldn't be saved, so nothing was changed. Please try again.");
      }
    },
    async get(key) {
      try {
        const { client, GetObjectCommand } = await connect();
        const res = await client.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }), {
          abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.Body) throw new Error("empty response");
        return Buffer.from(await res.Body.transformToByteArray());
      } catch (e) {
        logFailure("get", key, e);
        throw new StorageError("The file couldn't be read from storage. Please try again.");
      }
    },
  };
}

let current: { id: string; store: ObjectStore } | null = null;

/** The configured bucket, or null when there is none. The client (and its connections) is kept between calls. */
export function configuredObjectStore(): ObjectStore | null {
  const c = s3Config();
  if (!c) return null;
  const id = JSON.stringify(c);
  if (current?.id !== id) current = { id, store: s3Store(c) };
  return current.store;
}
