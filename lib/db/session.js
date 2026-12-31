// lib/db/session.js
// Server-side session verification and RBAC middleware helpers.
// Every protected API handler calls requireAuth() or requireAdmin() first.
// NOTE: this file lives outside api/ so Vercel does NOT build it as a serverless function.
'use strict';

const crypto = require('crypto');
const { getSharedSql } = require('./connections');
const { ensureSchema } = require('./schema');

const SESSION_HEADER = 'x-dit-session';
const TOKEN_BYTES    = 32; // 256-bit token

/**
 * Generate a cryptographically random session token.
 * Returns the token as a hex string.
 */
function generateToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('hex');
}

/**
 * Create a new session for a user.
 * @param {string} userId
 * @param {object} opts  - { userAgent, ip, ttlHours }
 * @returns {string} the session token
 */
async function createSession(userId, opts = {}) {
  await ensureSchema('shared');
  const sql   = getSharedSql();
  const token = generateToken();
  const ttl   = opts.ttlHours || 24;
  const exp   = new Date(Date.now() + ttl * 3600 * 1000);
  await sql`
    INSERT INTO sessions (token, user_id, user_agent, ip, expires_at)
    VALUES (${token}, ${userId}, ${opts.userAgent || ''}, ${opts.ip || ''}, ${exp.toISOString()})
  `;
  return token;
}

/**
 * Delete a session (logout).
 */
async function destroySession(token) {
  if (!token) return;
  await ensureSchema('shared');
  const sql = getSharedSql();
  await sql`DELETE FROM sessions WHERE token = ${token}`;
}

/**
 * Delete all sessions for a user (force-logout).
 */
async function destroyUserSessions(userId) {
  await ensureSchema('shared');
  const sql = getSharedSql();
  await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
}

/**
 * Purge expired sessions (called lazily on auth requests).
 */
async function purgeExpiredSessions() {
  const sql = getSharedSql();
  await sql`DELETE FROM sessions WHERE expires_at < NOW()`.catch(() => {});
}

/**
 * Resolve session token from an HTTP request.
 * Checks the x-dit-session header, then the Authorization: Bearer header.
 */
function extractToken(req) {
  const hdr = req.headers[SESSION_HEADER];
  if (hdr && hdr.length === TOKEN_BYTES * 2) return hdr;
  const auth = req.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim();
    if (t.length === TOKEN_BYTES * 2) return t;
  }
  return null;
}

/**
 * Verify a session token and return the user row.
 * Returns null if the session is invalid or expired.
 */
async function verifySession(token) {
  if (!token || typeof token !== 'string' || token.length !== TOKEN_BYTES * 2) return null;
  await ensureSchema('shared');
  const sql = getSharedSql();
  // Lazy purge — fire and forget
  purgeExpiredSessions();
  const rows = await sql`
    SELECT u.id, u.full_name, u.username, u.email, u.role, u.modules,
           u.dept_privileges, u.is_active, u.force_pw_change
      FROM sessions s
      JOIN users u ON u.id = s.user_id
     WHERE s.token = ${token}
       AND s.expires_at > NOW()
       AND u.is_active = TRUE
  `;
  return rows[0] || null;
}

function isAdmin(user) {
  return user && /^(admin|administrator)$/i.test(String(user.role || ''));
}

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.status(status).send(JSON.stringify(body));
}

/**
 * Express-style middleware that attaches req.user and calls next()
 * or returns 401 / 403.
 */
function requireAuth(handler) {
  return async function (req, res) {
    const token = extractToken(req);
    if (!token) return sendJson(res, 401, { error: 'Authentication required.' });
    let user;
    try {
      user = await verifySession(token);
    } catch (err) {
      // A database/schema outage is not an authentication failure. Keep it distinguishable.
      console.error('[auth] Session verification service unavailable:', err && err.message ? err.message : 'unknown error');
      return sendJson(res, 503, { error: 'Authentication service temporarily unavailable. Please try again.' });
    }
    if (!user) return sendJson(res, 401, { error: 'Session expired or invalid. Please log in again.' });
    req.user  = user;
    req.token = token;
    return handler(req, res);
  };
}

/**
 * Like requireAuth but also enforces Admin role.
 */
function requireAdmin(handler) {
  return requireAuth(async function (req, res) {
    if (!isAdmin(req.user)) return sendJson(res, 403, { error: 'Administrator access required.' });
    return handler(req, res);
  });
}

/**
 * Checks whether req.user has the given permission on a module.
 * @param {object} user
 * @param {string} mod   - module key e.g. 'inventory'
 * @param {'view'|'add'|'edit'|'delete'} action
 */
function canAccess(user, mod, action) {
  if (isAdmin(user)) return true;
  const perms = user.modules && user.modules[mod];
  if (!perms) return false;
  if (perms === true) return true;
  return !!perms[action];
}

module.exports = {
  generateToken,
  createSession,
  destroySession,
  destroyUserSessions,
  verifySession,
  extractToken,
  isAdmin,
  requireAuth,
  requireAdmin,
  canAccess,
  SESSION_HEADER,
};
