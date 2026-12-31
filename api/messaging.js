// api/messaging.js
// Persistent thread-based messaging — replaces shared dit_admin_messages JSON blob.
// Private messages are isolated per user. Admins can read all.
//
// GET    /api/messaging/threads            - list threads for current user
// POST   /api/messaging/threads            - start a new thread
// GET    /api/messaging/threads/:id        - get thread + messages
// POST   /api/messaging/threads/:id/reply  - reply to thread
// PATCH  /api/messaging/threads/:id/read   - mark thread messages as read
// POST   /api/messaging/broadcast          - admin: broadcast to all users
// GET    /api/messaging/unread             - unread count for current user
'use strict';

const { getSharedSql } = require('../lib/db/connections');
const { ensureSchema } = require('../lib/db/schema');
const { requireAuth, isAdmin } = require('../lib/db/session');

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

module.exports = requireAuth(async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  try { await ensureSchema('shared'); } catch (e) { return sendJson(res, 503, { error: 'Messaging database unavailable.' }); }

  const sql   = getSharedSql();
  const me    = req.user;
  const url   = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const parts = url.pathname.replace(/^\/api\/messaging\/?/, '').split('/').filter(Boolean);

  // ── GET /api/messaging/unread ─────────────────────────────────────────────
  if (parts[0] === 'unread' && req.method === 'GET') {
    const admin = isAdmin(me);
    let count;
    if (admin) {
      // Admin: unread user→admin messages
      count = await sql`
        SELECT COUNT(*) AS n FROM messages m
         JOIN message_threads t ON t.id = m.thread_id
        WHERE t.type = 'user_to_admin'
          AND NOT EXISTS (SELECT 1 FROM message_read_receipts r WHERE r.message_id = m.id AND r.user_id = ${me.id})
      `;
    } else {
      count = await sql`
        SELECT COUNT(*) AS n FROM messages m
         JOIN message_threads t ON t.id = m.thread_id
        WHERE (t.sender_id = ${me.id} OR t.recipient_id = ${me.id} OR t.is_broadcast = TRUE)
          AND m.sender_id <> ${me.id}
          AND NOT EXISTS (SELECT 1 FROM message_read_receipts r WHERE r.message_id = m.id AND r.user_id = ${me.id})
      `;
    }
    return sendJson(res, 200, { unread: Number(count[0].n) });
  }

  // ── Broadcast (admin only) ────────────────────────────────────────────────
  if (parts[0] === 'broadcast' && req.method === 'POST') {
    if (!isAdmin(me)) return sendJson(res, 403, { error: 'Admin only.' });
    const { body } = req.body || {};
    if (!body) return sendJson(res, 400, { error: 'body is required.' });
    const thread = await sql`
      INSERT INTO message_threads (subject, type, sender_id, is_broadcast)
      VALUES ('Announcement', 'admin_broadcast', ${me.id}, TRUE)
      RETURNING id
    `;
    const msg = await sql`
      INSERT INTO messages (thread_id, sender_id, body)
      VALUES (${thread[0].id}, ${me.id}, ${body})
      RETURNING *
    `;
    return sendJson(res, 201, { thread: thread[0], message: msg[0] });
  }

  // ── Threads ───────────────────────────────────────────────────────────────
  if (parts[0] === 'threads') {
    // List threads
    if (!parts[1] && req.method === 'GET') {
      const admin = isAdmin(me);
      const threads = admin
        ? await sql`
            SELECT t.*, (SELECT COUNT(*) FROM messages WHERE thread_id = t.id) AS message_count
              FROM message_threads t ORDER BY t.updated_at DESC LIMIT 100
          `
        : await sql`
            SELECT t.*, (SELECT COUNT(*) FROM messages WHERE thread_id = t.id) AS message_count
              FROM message_threads t
             WHERE t.sender_id = ${me.id} OR t.recipient_id = ${me.id} OR t.is_broadcast = TRUE
             ORDER BY t.updated_at DESC LIMIT 100
          `;
      return sendJson(res, 200, threads);
    }

    // Start new thread (user → admin)
    if (!parts[1] && req.method === 'POST') {
      const { subject, body, recipientId } = req.body || {};
      if (!body) return sendJson(res, 400, { error: 'body is required.' });

      // Find admin if no recipientId
      let recId = recipientId;
      if (!recId) {
        const admins = await sql`SELECT id FROM users WHERE role = 'Admin' LIMIT 1`;
        recId = admins[0]?.id;
      }

      const thread = await sql`
        INSERT INTO message_threads (subject, type, sender_id, recipient_id)
        VALUES (${subject || 'Message to Admin'}, 'user_to_admin', ${me.id}, ${recId || null})
        RETURNING *
      `;
      const msg = await sql`
        INSERT INTO messages (thread_id, sender_id, body) VALUES (${thread[0].id}, ${me.id}, ${body}) RETURNING *
      `;
      return sendJson(res, 201, { thread: thread[0], message: msg[0] });
    }

    const threadId = parts[1];

    // Get thread + messages — enforce privacy
    if (req.method === 'GET' && !parts[2]) {
      const threads = await sql`SELECT * FROM message_threads WHERE id = ${threadId} LIMIT 1`;
      if (!threads.length) return sendJson(res, 404, { error: 'Thread not found.' });
      const t = threads[0];
      const admin = isAdmin(me);
      if (!admin && t.sender_id !== me.id && t.recipient_id !== me.id && !t.is_broadcast) {
        return sendJson(res, 403, { error: 'Access denied.' });
      }
      const msgs = await sql`
        SELECT m.*, u.username AS sender_name, u.full_name AS sender_full_name
          FROM messages m JOIN users u ON u.id = m.sender_id
         WHERE m.thread_id = ${threadId} ORDER BY m.created_at
      `;
      // Mark as read
      for (const msg of msgs) {
        if (msg.sender_id !== me.id) {
          await sql`INSERT INTO message_read_receipts (message_id, user_id) VALUES (${msg.id}, ${me.id}) ON CONFLICT DO NOTHING`.catch(() => {});
        }
      }
      return sendJson(res, 200, { thread: t, messages: msgs });
    }

    // Reply
    if (req.method === 'POST' && parts[2] === 'reply') {
      const threads = await sql`SELECT * FROM message_threads WHERE id = ${threadId}`;
      if (!threads.length) return sendJson(res, 404, { error: 'Thread not found.' });
      const t = threads[0];
      const admin = isAdmin(me);
      if (!admin && t.sender_id !== me.id && t.recipient_id !== me.id) return sendJson(res, 403, { error: 'Cannot reply.' });
      const { body } = req.body || {};
      if (!body) return sendJson(res, 400, { error: 'body is required.' });
      const msg = await sql`
        INSERT INTO messages (thread_id, sender_id, body) VALUES (${threadId}, ${me.id}, ${body}) RETURNING *
      `;
      await sql`UPDATE message_threads SET updated_at = NOW() WHERE id = ${threadId}`;
      return sendJson(res, 201, msg[0]);
    }

    // Mark read
    if (req.method === 'PATCH' && parts[2] === 'read') {
      const msgs = await sql`SELECT id FROM messages WHERE thread_id = ${threadId}`;
      for (const m of msgs) {
        await sql`INSERT INTO message_read_receipts (message_id, user_id) VALUES (${m.id}, ${me.id}) ON CONFLICT DO NOTHING`.catch(() => {});
      }
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Route not found.' });
});
