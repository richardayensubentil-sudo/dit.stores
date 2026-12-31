// api/activity.js
// Shared activity log service backed by dit_shared.activity_log.
//
// GET  /api/activity?module=all|inventory|clothing|printing|jobscard|personnel
//                  &limit=&since=&until=&q=
//      → permission-filtered activity feed (viewers only see modules they may view).
// POST /api/activity  { module, action, detail, office, itemName }
//      → appends an audit entry attributed to the verified session user.
'use strict';

const { getSharedSql } = require('../lib/db/connections');
const { requireAuth, isAdmin, canAccess } = require('../lib/db/session');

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

function visibleModules(user) {
  if (isAdmin(user)) return Object.keys(MODULE_ALIASES);
  const out = [];
  for (const canonical of Object.keys(MODULE_ALIASES)) {
    for (const alias of MODULE_ALIASES[canonical]) {
      if (canAccess(user, alias, 'view')) { out.push(canonical); break; }
    }
  }
  return out;
}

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

module.exports = async function route(req, res) {
  applyCors(req, res, 'GET, POST');
  if (req.method === 'OPTIONS') return res.status(204).end();

  return requireAuth(async function handler(req2, res2) {
    const sql = getSharedSql();
    const url = new URL(req2.url, `https://${req2.headers.host || 'localhost'}`);

    if (req2.method === 'GET') {
      const rawModule = url.searchParams.get('module') || 'all';
      const limit  = Math.min(Number(url.searchParams.get('limit') || 500), 2000);
      const since  = url.searchParams.get('since') || null;
      const until  = url.searchParams.get('until') || null;
      const q      = (url.searchParams.get('q') || '').trim();

      const allowed = visibleModules(req2.user);
      if (!allowed.length) return sendJson(res2, 403, { error: 'No module access.' });

      let modules = allowed;
      if (rawModule !== 'all') {
        const canonical = normalizeModule(rawModule);
        if (!canonical || !allowed.includes(canonical)) {
          return sendJson(res2, 403, { error: 'No access to that module.' });
        }
        modules = [canonical];
      }

      const rows = await sql`
        SELECT id, module, action, detail, office, item_name, username, created_at
          FROM activity_log
         WHERE module = ANY(${modules}::text[])
           AND (${since}::timestamptz IS NULL OR created_at >= ${since}::timestamptz)
           AND (${until}::timestamptz IS NULL OR created_at <= ${until}::timestamptz)
           AND (${q} = '' OR detail ILIKE ${'%' + q + '%'} OR item_name ILIKE ${'%' + q + '%'} OR username ILIKE ${'%' + q + '%'})
         ORDER BY created_at DESC
         LIMIT ${limit}
      `;
      return sendJson(res2, 200, { activity: rows, modules });
    }

    if (req2.method === 'POST') {
      const b = req2.body || {};
      const canonical = normalizeModule(b.module);
      if (!canonical) return sendJson(res2, 400, { error: 'A known module is required.' });
      // Writers must hold view access to that module; stricter action checks are
      // enforced by the module APIs themselves. This endpoint only records audit.
      const allowedAliases = MODULE_ALIASES[canonical];
      const permitted = allowedAliases.some(alias => canAccess(req2.user, alias, 'view'));
      if (!permitted) return sendJson(res2, 403, { error: 'No access to that module.' });

      const rows = await sql`
        INSERT INTO activity_log (module, action, detail, office, item_name, user_id, username)
        VALUES (${canonical}, ${String(b.action || '').slice(0, 200)}, ${String(b.detail || '').slice(0, 2000)},
                ${String(b.office || '').slice(0, 200)}, ${String(b.itemName || '').slice(0, 300)},
                ${req2.user.id}, ${req2.user.username})
        ON CONFLICT DO NOTHING
        RETURNING id, module, action, detail, office, item_name, username, created_at
      `;
      if (!rows.length) {
        // An identical audit entry already exists (deduplicated by the natural-key
        // unique index). Report success with the pre-existing shape.
        return sendJson(res2, 200, { ok: true, deduplicated: true });
      }
      return sendJson(res2, 201, rows[0]);
    }

    return sendJson(res2, 405, { error: 'Method not allowed.' });
  })(req, res);
};
