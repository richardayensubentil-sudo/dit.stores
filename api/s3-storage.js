// api/s3-storage.js
// Neon Object Storage (S3-compatible) — hardened upload/download service.
//
// Security contract:
//   • Every request requires a valid server-side session.
//   • The object owner is derived from the verified session, never the request body.
//   • Object keys are opaque server-generated values; client-supplied keys and
//     arbitrary bucket access are rejected. Path traversal is impossible because
//     keys never contain client-controlled path segments.
//   • Uploads require edit permission on the referenced module; downloads require
//     view permission plus ownership (or admin).
//   • Content types are allowlisted; executable/HTML/SVG uploads are rejected.
//   • Size is enforced on the declared byte length and re-verified with a HEAD
//     after upload; oversized or mistyped objects are deleted immediately.
//   • Signed URLs are short-lived (10 minutes) and never logged.
//
// Routes:
//   POST /api/s3-storage            { module, recordRef, contentType, sizeBytes }
//        → { objectId, uploadUrl, uploadHeaders }  (client PUTs bytes to uploadUrl)
//   POST /api/s3-storage/confirm    { objectId, sha256Hex? }
//        → verifies the stored object and activates its metadata row
//   GET  /api/s3-storage?id=…       → { url } short-lived download URL
//   GET  /api/s3-storage/list?module=… → owner's object metadata for that module
//   DELETE /api/s3-storage?id=…     → deletes object + metadata (owner/admin)
'use strict';

const crypto = require('crypto');
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { getSharedSql } = require('../lib/db/connections');
const { ensureSchema } = require('../lib/db/schema');
const { requireAuth, isAdmin, canAccess } = require('../lib/db/session');

const BUCKET = process.env.S3_BUCKET || 'assets';
const UPLOAD_TTL_SECONDS = 600;   // signed PUT validity
const DOWNLOAD_TTL_SECONDS = 600; // signed GET validity
const MAX_SIZE_BYTES = 10 * 1024 * 1024;

// Allowlist: type → extensions we accept for that type.
const ALLOWED_TYPES = {
  'image/png':         ['png'],
  'image/jpeg':        ['jpg', 'jpeg'],
  'image/webp':        ['webp'],
  'application/pdf':   ['pdf'],
  'text/csv':          ['csv'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
};

const MODULE_ALIASES = {
  inventory: ['inventory', 'inventories'],
  clothing:  ['clothing'],
  paystores: ['paystores', 'payStores', 'printing'],
  jobcards:  ['jobcards', 'jobscard'],
  personnel: ['personnel'],
};

function normalizeModule(raw) {
  const v = String(raw || '').toLowerCase();
  for (const [canonical, aliases] of Object.entries(MODULE_ALIASES)) {
    if (aliases.includes(v)) return canonical;
  }
  return null;
}

const s3 = new S3Client({ forcePathStyle: true });

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).send(JSON.stringify(body));
}

function applyCors(req, res, methods) {
  const origin = process.env.ALLOWED_ORIGIN || '';
  if (origin && req.headers.origin === origin) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', methods + ', OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
}

function safeExtFor(contentType) {
  const exts = ALLOWED_TYPES[contentType];
  return exts ? exts[0] : 'bin';
}

async function signUpload(objectKey, contentType) {
  return getSignedUrl(s3, new PutObjectCommand({
    Bucket: BUCKET,
    Key: objectKey,
    ContentType: contentType,
  }), { expiresIn: UPLOAD_TTL_SECONDS });
}

async function signDownload(objectKey) {
  return getSignedUrl(s3, new GetObjectCommand({
    Bucket: BUCKET,
    Key: objectKey,
  }), { expiresIn: DOWNLOAD_TTL_SECONDS });
}

module.exports = async function route(req, res) {
  applyCors(req, res, 'GET, POST, DELETE');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (!process.env.AWS_ENDPOINT_URL_S3 || !process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
    return sendJson(res, 503, { error: 'Object storage is not configured.' });
  }

  return requireAuth(async function handler(req2, res2) {
    try { await ensureSchema('shared'); }
    catch (e) { return sendJson(res2, 503, { error: 'Object metadata database unavailable.' }); }

    const sql = getSharedSql();
    const url = new URL(req2.url, `https://${req2.headers.host || 'localhost'}`);
    const sub = url.pathname.replace(/^\/api\/s3-storage\/?/, '');

    // ── POST /api/s3-storage — request an upload slot ────────────────────────
    if (req2.method === 'POST' && (sub === '' || sub === '/')) {
      const b = req2.body || {};
      const module = normalizeModule(b.module);
      const contentType = String(b.contentType || '');
      const sizeBytes = Number(b.sizeBytes) || 0;

      if (!module) return sendJson(res2, 400, { error: 'A known module is required.' });
      const permitted = MODULE_ALIASES[module].some(a => canAccess(req2.user, a, 'edit') || canAccess(req2.user, a, 'add'));
      if (!permitted) return sendJson(res2, 403, { error: 'No write permission for that module.' });
      if (!ALLOWED_TYPES[contentType]) {
        return sendJson(res2, 415, { error: 'Unsupported file type. Allowed: ' + Object.keys(ALLOWED_TYPES).join(', ') });
      }
      if (sizeBytes <= 0 || sizeBytes > MAX_SIZE_BYTES) {
        return sendJson(res2, 413, { error: 'File size must be between 1 byte and 10 MB.' });
      }

      const objectId = crypto.randomUUID();
      const ext = safeExtFor(contentType);
      const objectKey = `${module}/${objectId}.${ext}`;

      const rows = await sql`
        INSERT INTO objects (owner_id, module, record_ref, bucket, object_key, content_type, size_bytes, checksum_sha256, status)
        VALUES (${req2.user.id}, ${module}, ${String(b.recordRef || '').slice(0, 300)}, ${BUCKET}, ${objectKey},
                ${contentType}, ${sizeBytes}, ${String(b.sha256Hex || '').slice(0, 64)}, 'pending')
        RETURNING id, object_key
      `;
      const uploadUrl = await signUpload(objectKey, contentType);
      return sendJson(res2, 201, {
        objectId: rows[0].id,
        uploadUrl,
        uploadHeaders: { 'Content-Type': contentType },
        maxSizeBytes: MAX_SIZE_BYTES,
      });
    }

    // ── POST /api/s3-storage/confirm — verify and activate ──────────────────
    if (req2.method === 'POST' && sub === 'confirm') {
      const b = req2.body || {};
      if (!b.objectId) return sendJson(res2, 400, { error: 'objectId is required.' });
      const rows = await sql`SELECT * FROM objects WHERE id = ${b.objectId} LIMIT 1`;
      const obj = rows[0];
      if (!obj) return sendJson(res2, 404, { error: 'Object not found.' });
      if (obj.owner_id !== req2.user.id && !isAdmin(req2.user)) return sendJson(res2, 403, { error: 'Not your upload.' });

      let head;
      try { head = await s3.send(new HeadObjectCommand({ Bucket: obj.bucket, Key: obj.object_key })); }
      catch (e) { return sendJson(res2, 409, { error: 'Uploaded object was not found. Retry the upload.' }); }

      if (Number(head.ContentLength || 0) > MAX_SIZE_BYTES) {
        await s3.send(new DeleteObjectCommand({ Bucket: obj.bucket, Key: obj.object_key })).catch(() => {});
        await sql`DELETE FROM objects WHERE id = ${obj.id}`;
        return sendJson(res2, 413, { error: 'Stored file exceeds the size limit and was removed.' });
      }
      const storedType = String(head.ContentType || '').split(';')[0].trim();
      if (storedType && !ALLOWED_TYPES[storedType]) {
        await s3.send(new DeleteObjectCommand({ Bucket: obj.bucket, Key: obj.object_key })).catch(() => {});
        await sql`DELETE FROM objects WHERE id = ${obj.id}`;
        return sendJson(res2, 415, { error: 'Stored file type is not allowed and was removed.' });
      }

      await sql`UPDATE objects SET status = 'active', size_bytes = ${Number(head.ContentLength || obj.size_bytes)}, updated_at = NOW() WHERE id = ${obj.id}`;
      return sendJson(res2, 200, { ok: true, objectId: obj.id });
    }

    // ── GET /api/s3-storage?id=… — short-lived download URL ─────────────────
    if (req2.method === 'GET' && url.searchParams.get('id')) {
      const id = url.searchParams.get('id');
      const rows = await sql`SELECT * FROM objects WHERE id = ${id} AND status = 'active' LIMIT 1`;
      const obj = rows[0];
      if (!obj) return sendJson(res2, 404, { error: 'Object not found.' });
      const ownerOk = obj.owner_id === req2.user.id || isAdmin(req2.user);
      const moduleOk = MODULE_ALIASES[obj.module].some(a => canAccess(req2.user, a, 'view'));
      if (!ownerOk || !moduleOk) return sendJson(res2, 403, { error: 'Access denied.' });
      const dl = await signDownload(obj.object_key);
      return sendJson(res2, 200, { url: dl, contentType: obj.content_type, sizeBytes: Number(obj.size_bytes), module: obj.module, recordRef: obj.record_ref });
    }

    // ── GET /api/s3-storage/list?module=… — owner's metadata ────────────────
    if (req2.method === 'GET' && sub === 'list') {
      const module = normalizeModule(url.searchParams.get('module'));
      if (!module) return sendJson(res2, 400, { error: 'A known module is required.' });
      const rows = await sql`
        SELECT id, module, record_ref, content_type, size_bytes, status, created_at
          FROM objects
         WHERE owner_id = ${req2.user.id} AND module = ${module}
         ORDER BY created_at DESC LIMIT 200
      `;
      return sendJson(res2, 200, { objects: rows });
    }

    // ── DELETE /api/s3-storage?id=… — remove object + metadata ───────────────
    if (req2.method === 'DELETE' && url.searchParams.get('id')) {
      const id = url.searchParams.get('id');
      const rows = await sql`SELECT * FROM objects WHERE id = ${id} LIMIT 1`;
      const obj = rows[0];
      if (!obj) return sendJson(res2, 404, { error: 'Object not found.' });
      if (obj.owner_id !== req2.user.id && !isAdmin(req2.user)) return sendJson(res2, 403, { error: 'Access denied.' });
      await s3.send(new DeleteObjectCommand({ Bucket: obj.bucket, Key: obj.object_key })).catch(() => {});
      await sql`DELETE FROM objects WHERE id = ${obj.id}`;
      return sendJson(res2, 200, { ok: true });
    }

    return sendJson(res2, 405, { error: 'Method not allowed.' });
  })(req, res);
};
