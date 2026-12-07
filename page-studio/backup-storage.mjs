import { createHash } from "node:crypto";
import { addAbortSignal } from "node:stream";
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListPartsCommand, PutObjectCommand, S3Client, UploadPartCommand,
} from "@aws-sdk/client-s3";
import { BackupError, MIN_RETENTION, backupUploadKind, contentKey } from "./backup-policy.mjs";

const PART_SIZE = 8 * 1024 * 1024;

export const CONTENT_PART_SIZE = 32 * 1024 * 1024;
const MAX_PARTS = 10000;

async function* multipartChunks(source, partSize) {
  const part = Buffer.allocUnsafe(partSize);
  let used = 0;
  for await (const chunk of source) {
    for (let offset = 0; offset < chunk.length;) {
      const copied = chunk.copy(part, used, offset, offset + partSize - used);
      used += copied;
      offset += copied;
      if (used === partSize) {
        yield part;
        used = 0;
      }
    }
  }
  if (used) yield part.subarray(0, used);
}

export function createBackupStorage(config, client) {
  const { endpoint, bucket, prefix, region, accessKeyId, secretAccessKey } = config;
  client ??= new S3Client({
    endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { connectionTimeout: 5000, requestTimeout: 30000, throwOnRequestTimeout: true },
    maxAttempts: 2,
  });
  const send = (Command, input, signal) => client.send(new Command({ Bucket: bucket, ...input }), { abortSignal: signal });

  async function upload(key, body, assertHeld, signal, token, files = false) {
    const object = { Key: key };
    let uploadId;
    let bytes = 0;
    let stage = "storage_upload";
    let completed = false;
    const hash = files ? createHash("sha256") : null;
    try {
      ({ UploadId: uploadId } = await send(CreateMultipartUploadCommand, {
        ...object, ContentType: files ? "application/zip" : "application/gzip",
        ...(token ? { Metadata: { "backup-token": token } } : {}),
      }, signal));
      if (!uploadId) throw new BackupError(stage);
      const parts = [];
      for await (const part of multipartChunks(body, files ? CONTENT_PART_SIZE : PART_SIZE)) {
        signal.throwIfAborted();
        const PartNumber = parts.length + 1;
        if (PartNumber > MAX_PARTS) throw new BackupError("storage_too_large");
        const { ETag } = await send(UploadPartCommand, {
          ...object, UploadId: uploadId, PartNumber, Body: part, ContentLength: part.length,
        }, signal);
        if (!ETag) throw new BackupError(stage);
        parts.push({ PartNumber, ETag });
        hash?.update(part);
        bytes += part.length;
      }
      if (!parts.length) throw new BackupError(files ? "archive_failed" : "dump_failed");
      await assertHeld();
      signal.throwIfAborted();
      await send(CompleteMultipartUploadCommand, {
        ...object, UploadId: uploadId, MultipartUpload: { Parts: parts }, IfNoneMatch: "*",
      }, signal);
      completed = true;
      stage = "storage_verify";
      const result = await send(HeadObjectCommand, object, signal);
      if (!result.ContentLength || result.ContentLength !== bytes) throw new BackupError(stage);
      if (!token) return bytes;
      if (!result.ETag || result.Metadata?.["backup-token"] !== token) throw new BackupError(stage);
      if (!files) return { bytes, object: { key, etag: result.ETag, token } };
      const sha256 = hash.digest("hex");
      // S3-compatible providers do not all return a full-object SHA-256
      // for multipart uploads. Hash the stored bytes in a second stream.
      const { Body } = await send(GetObjectCommand, { ...object, IfMatch: result.ETag }, signal);
      const storedHash = createHash("sha256");
      let storedBytes = 0;
      for await (const chunk of addAbortSignal(signal, Body)) {
        storedHash.update(chunk);
        storedBytes += chunk.length;
        if (storedBytes > bytes) throw new BackupError(stage);
      }
      if (storedBytes !== bytes || storedHash.digest("hex") !== sha256) throw new BackupError(stage);
      return { bytes, sha256, archiveEtag: result.ETag };
    } catch (cause) {
      let warning;
      if (uploadId && !completed) {
        try { await abortUpload(key, uploadId, AbortSignal.timeout(10000)); }
        catch { warning = "storage_cleanup"; }
      }
      const error = signal.reason ?? cause;
      throw new BackupError(error instanceof BackupError ? error.code : stage, warning, error?.problemPath);
    }
  }

  async function abortUpload(key, uploadId, signal) {
    // An uncertain Complete may have committed already. Abort addresses only
    // the multipart ID and cannot remove a completed object.
    const input = { Key: key, UploadId: uploadId };
    try {
      await send(AbortMultipartUploadCommand, input, signal);
      await send(ListPartsCommand, { ...input, MaxParts: 1 }, signal);
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404) return;
      throw error;
    }
    throw new BackupError("storage_cleanup");
  }

  const keysFor = ({ id, token }) => [contentKey(prefix, id, "zip", token), contentKey(prefix, id, "json", token)];

  async function* multipart(prefix, signal) {
    let markers = {};
    for (;;) {
      const page = await send(ListMultipartUploadsCommand, { Prefix: prefix, ...markers }, signal);
      for (const upload of page.Uploads ?? []) if (upload.Key && upload.UploadId) yield upload;
      if (!page.IsTruncated) return;
      markers = { KeyMarker: page.NextKeyMarker, UploadIdMarker: page.NextUploadIdMarker };
    }
  }

  async function multipartIds(key, signal) {
    const ids = [];
    for await (const upload of multipart(key, signal)) if (upload.Key === key) ids.push(upload.UploadId);
    return ids;
  }

  async function sweepUploads(databases, cutoffs, assertHeld, signal) {
    // Some S3-compatible endpoints only apply Prefix to an exact upload
    // key. Walk the bucket's upload inventory and filter our keys locally.
    for await (const upload of multipart(undefined, signal)) {
      const kind = backupUploadKind(upload.Key, prefix, databases);
      if (!kind || !(new Date(upload.Initiated).getTime() < cutoffs[kind])) continue;
      await assertHeld();
      await abortUpload(upload.Key, upload.UploadId, signal);
    }
  }

  async function reconcileContent(attempt, assertHeld, signal) {
    const [key] = keysFor(attempt);
    for (const uploadId of await multipartIds(key, signal)) {
      await assertHeld();
      await abortUpload(key, uploadId, signal);
    }
    if ((await multipartIds(key, signal)).length) throw new BackupError("storage_cleanup");
  }

  async function owned(key, etag, token, signal) {
    try {
      const head = await send(HeadObjectCommand, { Key: key }, signal);
      return head.ETag === etag && head.Metadata?.["backup-token"] === token;
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404) return false;
      throw error;
    }
  }

  function recordedObjects(receipt) {
    if (receipt.objects) return receipt.objects;
    const [archive, manifest] = keysFor(receipt);
    return [
      { key: manifest, etag: receipt.manifestEtag, token: receipt.token },
      { key: archive, etag: receipt.archiveEtag, token: receipt.token },
    ];
  }

  async function matches(receipt, signal) {
    const objects = recordedObjects(receipt);
    const checks = await Promise.all(objects.map(({ key, etag, token }) => owned(key, etag, token, signal)));
    return checks.length > 0 && checks.every(Boolean);
  }

  async function retainVerified(receipts, keep, currentId, pruned, assertHeld, signal) {
    const current = receipts[0];
    if (current?.id !== currentId || !await matches(current, signal)) throw new BackupError("retention_failed");
    const retainCount = Number.isInteger(keep) ? Math.max(keep, MIN_RETENTION) : MIN_RETENTION;
    const verified = [current];
    for (const receipt of receipts.slice(1)) {
      if (await matches(receipt, signal)) verified.push(receipt);
    }
    // Delete oldest first. There is only one writer under this prefix.
    // Fresh reads reduce the window for out-of-band changes. No storage-side
    // operation makes checking the kept set and deleting another set atomic.
    const protectedSets = verified.slice(0, MIN_RETENTION);
    for (const receipt of verified.slice(retainCount).reverse()) {
      for (const { key, etag, token } of recordedObjects(receipt)) {
        await assertHeld();
        if (!await owned(key, etag, token, signal) ||
            !(await Promise.all(protectedSets.map((kept) => matches(kept, signal)))).every(Boolean)) {
          throw new BackupError("retention_failed");
        }
        signal.throwIfAborted();
        await send(DeleteObjectCommand, { Key: key }, signal);
      }
      await pruned(receipt.id);
    }
  }

  return {
    upload,
    uploadDatabase: upload,
    retainVerified,
    matches,
    async setExists(keys, signal) {
      const objects = await Promise.all(keys.map((Key) => send(HeadObjectCommand, { Key }, signal)));
      return objects.length > 0 && objects.every(({ ContentLength }) => ContentLength > 0);
    },
    sweepUploads,
    async uploadContent(attempt, stream, assertHeld, signal) {
      const { id, token } = attempt;
      const [archive, report] = keysFor(attempt);
      let stats;
      async function* eligibleCapture() {
        yield* stream.body;
        stats = stream.report();
        if (stats.skipped.unreadable || stats.skipped.directory_changed) {
          const path = stats.problemPath;
          const relative = typeof path === "string" && /^(images|media|files|themes|settings)(?:\/|$)/.test(path) &&
            path.split("/").every((part) => part && part !== "." && part !== "..");
          throw new BackupError("content_incomplete", undefined, relative ? path : undefined);
        }
        // A bound, untouched Ghost site can contain only directories and the
        // image's bundled theme links. Other omissions leave an empty capture suspect.
        if (!stats.fileCount && Object.keys(stats.skipped).some((reason) =>
          reason !== "excluded" && reason !== "bundled_theme")) throw new BackupError("content_empty");
      }
      const { bytes, sha256, archiveEtag } = await upload(archive, eligibleCapture(), assertHeld, signal, token, true);
      const { fileCount, skipped, examples } = stats;
      const manifest = { version: 1, id, bytes, sha256, fileCount, skipped, examples };
      let manifestEtag;
      try {
        await assertHeld();
        signal.throwIfAborted();
        const result = await send(PutObjectCommand, {
          Key: report, ContentType: "application/json", Metadata: { "backup-token": token },
          Body: JSON.stringify(manifest) + "\n", IfNoneMatch: "*",
        }, signal);
        if (!result.ETag) throw new BackupError("storage_manifest");
        manifestEtag = result.ETag;
      } catch (cause) {
        const error = signal.reason ?? cause;
        throw new BackupError(error instanceof BackupError ? error.code : "storage_manifest");
      }
      return { bytes, sha256, fileCount, fileBytes: stats.fileBytes, archiveEtag, manifestEtag,
        skipped: Object.values(skipped).reduce((total, count) => total + count, 0) };
    },
    reconcileContent,
  };
}
