// api/auth.js
// Server-side authentication API.
// Replaces all browser-side password comparison.
// Routes:
//   POST /api/auth          - login → returns session token
//   DELETE /api/auth        - logout → destroys session
//   GET /api/auth           - whoami → returns current user (no password)
//   POST /api/auth/register - admin-only: create user
//   PATCH /api/auth/user    - admin-only: update user
//   PATCH /api/auth/password - change own password
'use strict';

const bcrypt   = require('bcryptjs');
const { getSharedSql } = require('../lib/db/connections');
const { ensureSchema } = require('../lib/db/schema');
const {
  createSession, destroySession, verifySession,
  extractToken, requireAuth, requireAdmin, isAdmin,
} = require('../lib/db/session');

const BCRYPT_ROUNDS = 12;
const MAX_ATTEMPTS  = 10;        // per 15-minute window per username
const WINDOW_MS     = 15 * 60 * 1000;

function sendJson(res, status, body) {
  res.setHeader('Content-Type',                 'application/json');
  res.setHeader('Cache-Control',                'no-store');
  res.setHeader('Access-Control-Allow-Origin',  '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

function safeUser(u) {
  const { password_hash, ...safe } = u; // eslint-disable-line no-unused-vars
  return safe;
}

// ── Seed default admin if users table is empty ────────────────────────────────
async function seedDefaultAdmin(sql) {
  const existing = await sql`SELECT COUNT(*) AS n FROM users`;
  if (Number(existing[0].n) > 0) return;

  // Never create an account with a published/default password. Bootstrap is
  // optional and requires a unique secret configured only in the deployment.
  const password = process.env.INITIAL_ADMIN_PASSWORD;
  if (!password || password.length < 16) {
    console.warn('[auth] No initial admin created: configure INITIAL_ADMIN_PASSWORD (16+ characters) securely, or provision the first admin through a controlled process.');
    return;
  }
  const username = process.env.INITIAL_ADMIN_USERNAME || 'admin';
  const email = process.env.INITIAL_ADMIN_EMAIL || 'admin@dit.local';
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await sql`
    INSERT INTO users (full_name, username, email, password_hash, role, modules, dept_privileges, force_pw_change)
    VALUES ('Administrator', ${username}, ${email}, ${hash}, 'Admin',
            ${{ inventory: true, clothing: true, paystores: true, jobcards: true, personnel: true, reports: true }}::jsonb,
            '{}'::jsonb, TRUE)
    ON CONFLICT DO NOTHING
  `;
}

// ── Rate-limit helper ─────────────────────────────────────────────────────────
async function checkRateLimit(sql, identifier, ip) {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const rows = await sql`
    SELECT COUNT(*) AS n FROM login_attempts
     WHERE identifier = ${identifier} AND success = FALSE AND created_at > ${since}
  `;
  return Number(rows[0].n) >= MAX_ATTEMPTS;
}

// ── Main handler ─────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control',                'no-store');
  res.setHeader('Access-Control-Allow-Origin',  '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await ensureSchema('shared');
  } catch (err) {
    return sendJson(res, 503, { error: 'Auth database unavailable: ' + String(err.message || err).slice(0, 200) });
  }

  const sql = getSharedSql();

  // ── Seed admin on first use ──
  await seedDefaultAdmin(sql).catch(e => console.warn('[auth] seed skipped:', e.message));

  const url    = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub    = url.pathname.replace(/^\/api\/auth\/?/, '') || '';
  const method = req.method.toUpperCase();

  // ── GET /api/auth — whoami ────────────────────────────────────────────────
  if (method === 'GET' && sub === '') {
    const token = extractToken(req);
    if (!token) return sendJson(res, 401, { error: 'Not authenticated.' });
    let user;
    try { user = await verifySession(token); }
    catch (err) {
      console.error('[auth] whoami verification failed:', err && err.message ? err.message : 'unknown error');
      return sendJson(res, 503, { error: 'Authentication service temporarily unavailable.' });
    }
    if (!user) return sendJson(res, 401, { error: 'Session expired.' });
    return sendJson(res, 200, { user: safeUser(user) });
  }

  // ── POST /api/auth — login ────────────────────────────────────────────────
  if (method === 'POST' && sub === '') {
    const { identifier, password } = req.body || {};
    if (!identifier || !password) return sendJson(res, 400, { error: 'Username/email and password are required.' });

    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';

    // Rate limit
    const limited = await checkRateLimit(sql, String(identifier).toLowerCase(), ip);
    if (limited) return sendJson(res, 429, { error: 'Too many failed login attempts. Try again in 15 minutes.' });

    const id = String(identifier).toLowerCase().trim();
    const rows = await sql`
      SELECT * FROM users
       WHERE (LOWER(email) = ${id} OR LOWER(username) = ${id})
         AND is_active = TRUE
       LIMIT 1
    `;
    const user = rows[0];

    const passwordOk = user && await bcrypt.compare(password, user.password_hash).catch(() => false);

    // Record attempt
    await sql`
      INSERT INTO login_attempts (identifier, success, ip)
      VALUES (${id}, ${!!passwordOk}, ${ip})
    `.catch(() => {});

    if (!passwordOk) return sendJson(res, 401, { error: 'Incorrect username or password.' });

    // Update last_login_at
    await sql`UPDATE users SET last_login_at = NOW() WHERE id = ${user.id}`.catch(() => {});

    const ua    = req.headers['user-agent'] || '';
    const token = await createSession(user.id, { userAgent: ua, ip, ttlHours: 24 });

    return sendJson(res, 200, {
      token,
      user: safeUser(user),
      forcePasswordChange: !!user.force_pw_change,
    });
  }

  // ── DELETE /api/auth — logout ─────────────────────────────────────────────
  if (method === 'DELETE' && sub === '') {
    const token = extractToken(req);
    if (token) await destroySession(token).catch(() => {});
    return sendJson(res, 200, { ok: true });
  }

  // ── POST /api/auth/register — admin creates user ──────────────────────────
  if (method === 'POST' && sub === 'register') {
    return requireAdmin(async (req2, res2) => {
      const { fullName, username, email, password, role, modules, deptPrivileges } = req2.body || {};
      if (!fullName || !username || !email || !password) {
        return sendJson(res2, 400, { error: 'fullName, username, email, and password are required.' });
      }
      if (password.length < 8) return sendJson(res2, 400, { error: 'Password must be at least 8 characters.' });

      const existing = await sql`
        SELECT id FROM users WHERE LOWER(email) = LOWER(${email}) OR LOWER(username) = LOWER(${username})
      `;
      if (existing.length) return sendJson(res2, 409, { error: 'Email or username already taken.' });

      const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const rows = await sql`
        INSERT INTO users (full_name, username, email, password_hash, role, modules, dept_privileges, force_pw_change)
        VALUES (${fullName}, ${username}, ${email}, ${hash},
                ${role || 'User'},
                ${JSON.stringify(modules || {})}::jsonb,
                ${JSON.stringify(deptPrivileges || {})}::jsonb,
                ${role !== 'Admin'})
        RETURNING id, full_name, username, email, role, modules, dept_privileges, is_active, created_at
      `;
      return sendJson(res2, 201, { user: rows[0] });
    })(req, res);
  }

  // ── PATCH /api/auth/user — admin updates a user ───────────────────────────
  if (method === 'PATCH' && sub === 'user') {
    return requireAdmin(async (req2, res2) => {
      const { userId, fullName, username, email, password, role, modules, deptPrivileges, isActive } = req2.body || {};
      if (!userId) return sendJson(res2, 400, { error: 'userId is required.' });

      const rows = await sql`SELECT * FROM users WHERE id = ${userId}`;
      if (!rows.length) return sendJson(res2, 404, { error: 'User not found.' });

      let hash = rows[0].password_hash;
      if (password && password.trim()) {
        if (password.length < 8) return sendJson(res2, 400, { error: 'Password must be at least 8 characters.' });
        hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      }

      const updated = await sql`
        UPDATE users
           SET full_name       = ${fullName       ?? rows[0].full_name},
               username        = ${username       ?? rows[0].username},
               email           = ${email          ?? rows[0].email},
               password_hash   = ${hash},
               role            = ${role           ?? rows[0].role},
               modules         = ${JSON.stringify(modules ?? rows[0].modules)}::jsonb,
               dept_privileges = ${JSON.stringify(deptPrivileges ?? rows[0].dept_privileges)}::jsonb,
               is_active       = ${isActive       ?? rows[0].is_active},
               force_pw_change = FALSE,
               updated_at      = NOW()
         WHERE id = ${userId}
        RETURNING id, full_name, username, email, role, modules, dept_privileges, is_active, updated_at
      `;
      return sendJson(res2, 200, { user: updated[0] });
    })(req, res);
  }

  // ── PATCH /api/auth/password — change own password ────────────────────────
  if (method === 'PATCH' && sub === 'password') {
    return requireAuth(async (req2, res2) => {
      const { currentPassword, newPassword } = req2.body || {};
      if (!currentPassword || !newPassword) return sendJson(res2, 400, { error: 'currentPassword and newPassword are required.' });
      if (newPassword.length < 8) return sendJson(res2, 400, { error: 'New password must be at least 8 characters.' });

      const rows = await sql`SELECT password_hash FROM users WHERE id = ${req2.user.id}`;
      const ok   = await bcrypt.compare(currentPassword, rows[0].password_hash).catch(() => false);
      if (!ok) return sendJson(res2, 401, { error: 'Current password is incorrect.' });

      const hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
      await sql`UPDATE users SET password_hash = ${hash}, force_pw_change = FALSE, updated_at = NOW() WHERE id = ${req2.user.id}`;
      // Revoke every OTHER session for this user; keep the current one alive.
      await sql`DELETE FROM sessions WHERE user_id = ${req2.user.id} AND token <> ${req2.token}`.catch(() => {});
      return sendJson(res2, 200, { ok: true });
    })(req, res);
  }

  // ── GET /api/auth/users — admin lists users ───────────────────────────────
  if (method === 'GET' && sub === 'users') {
    return requireAdmin(async (req2, res2) => {
      const users = await sql`
        SELECT id, full_name, username, email, role, modules, dept_privileges,
               is_active, force_pw_change, last_login_at, created_at
          FROM users ORDER BY created_at
      `;
      return sendJson(res2, 200, { users });
    })(req, res);
  }

  return sendJson(res, 404, { error: 'Auth route not found.' });
};
