// api/migrate.js
// Safe, idempotent one-shot data migration.
// Reads existing app_storage keys and distributes records to their
// respective new module databases.  Original records are preserved.
//
// POST /api/migrate          - requires admin session
// GET  /api/migrate/status   - returns migration status (admin only)
//
// Migration is idempotent: re-running it will not duplicate records.
// All writes use ON CONFLICT DO NOTHING or upserts.
'use strict';

const { getInventorySql, getClothingSql, getPayStoresSql, getJobCardsSql, getPersonnelSql, getSharedSql } = require('../lib/db/connections');
const { ensureSchema } = require('../lib/db/schema');
const { requireAdmin } = require('../lib/db/session');
const bcrypt = require('bcryptjs');

const BCRYPT_ROUNDS = 12;

function sendJson(res, status, body) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  res.status(status).send(JSON.stringify(body));
}

async function getStorageKey(sql, key) {
  const rows = await sql`SELECT storage_value FROM app_storage WHERE storage_key = ${key}`;
  if (!rows[0]) return null;
  try { return JSON.parse(rows[0].storage_value); } catch { return null; }
}

// ── Migrate users ─────────────────────────────────────────────────────────────
async function migrateUsers(inventorySql, sharedSql, report) {
  const users = await getStorageKey(inventorySql, 'dit_stores_users');
  if (!Array.isArray(users)) { report.users = { skipped: true, reason: 'No users found in app_storage' }; return; }

  let inserted = 0, skipped = 0, errors = 0;
  for (const u of users) {
    try {
      const existing = await sharedSql`SELECT id FROM users WHERE LOWER(email) = LOWER(${u.email || ''}) OR LOWER(username) = LOWER(${u.username || ''})`;
      if (existing.length) { skipped++; continue; }

      // Migrate only users with an existing password. Never assign a shared
      // default password; missing-password accounts require a controlled reset.
      if (typeof u.password !== 'string' || !u.password.trim()) {
        skipped++;
        continue;
      }
      const hashed = await bcrypt.hash(u.password, BCRYPT_ROUNDS);

      const role = /^(admin|administrator)$/i.test(String(u.role || '')) ? 'Admin' : 'User';

      await sharedSql`
        INSERT INTO users (full_name, username, email, password_hash, role, modules, dept_privileges, is_active, force_pw_change)
        VALUES (${u.fullName || u.username || 'User'}, ${u.username || u.email}, ${u.email || u.username},
                ${hashed}, ${role},
                ${JSON.stringify(u.modules || {})}::jsonb,
                ${JSON.stringify(u.departmentPrivileges || {})}::jsonb,
                TRUE, TRUE)
        ON CONFLICT DO NOTHING
      `;
      inserted++;
    } catch (e) { console.error('[migrate] user error:', e.message); errors++; }
  }
  report.users = { total: users.length, inserted, skipped, errors };
}

// ── Migrate personnel ─────────────────────────────────────────────────────────
async function migratePersonnel(inventorySql, personnelSql, report) {
  const list = await getStorageKey(inventorySql, 'dit_personnel_data');
  if (!Array.isArray(list)) { report.personnel = { skipped: true, reason: 'No personnel data found' }; return; }

  let inserted = 0, skipped = 0, errors = 0;
  for (const p of list) {
    try {
      const svcNo = String(p.no || p.svcNo || p.serviceNo || '').trim();
      if (!svcNo) { skipped++; continue; }

      await personnelSql`
        INSERT INTO personnel (id, svc_no, rank, full_name, sex, arm, location, cell, contact_no, status, personnel_type, source_module, added_by, created_at)
        VALUES (
          ${p.id || `migrated_${svcNo}`},
          ${svcNo},
          ${p.rank || ''},
          ${p.name || ''},
          ${p.sex || ''},
          ${p.arm || ''},
          ${p.loc || p.location || ''},
          ${p.cell || ''},
          ${p.contactNo || p.contact || ''},
          ${p.status || 'Active'},
          ${p.personnelType || 'military'},
          ${p.sourceModule || 'personnel'},
          ${p.addedBy || p.userId || ''},
          ${p.createdAt || new Date().toISOString()}
        )
        ON CONFLICT (svc_no) DO NOTHING
      `;
      inserted++;
    } catch (e) { console.error('[migrate] personnel error:', e.message, p); errors++; }
  }
  report.personnel = { total: list.length, inserted, skipped, errors };
}

// ── Migrate clothing ──────────────────────────────────────────────────────────
async function migrateClothing(inventorySql, clothingSql, report) {
  const payload = await getStorageKey(inventorySql, 'military_clothing_db_v6');
  const records = payload && Array.isArray(payload.records) ? payload.records : [];
  const config  = await getStorageKey(inventorySql, 'military_clothing_config_v3');

  let inserted = 0, skipped = 0, errors = 0;
  for (const r of records) {
    try {
      const svcNo = String(r.svcNo || '').trim();
      if (!svcNo) { skipped++; continue; }
      const items = {};
      ['CAMO','BOOT','AVIATION_SHIRT','UNIT_INSIGMA','AIR_BLUE_MATERIAL','BADGES_CAP_GHAF','BERET','AIR_BLUE_BELT'].forEach(k => {
        const src = r[k] || r[k.toLowerCase()] || {};
        items[k] = { issued: !!src.issued, issueDate: src.issueDate || null, size: src.size || null };
      });
      await clothingSql`
        INSERT INTO clothing_records (svc_no, rank, name, unit, location, sex, dept, items)
        VALUES (${svcNo}, ${r.rank || ''}, ${r.name || ''}, ${r.unit || ''}, ${r.cloc || r.location || ''}, ${r.sex || ''}, ${r.dept || ''}, ${JSON.stringify(items)}::jsonb)
        ON CONFLICT DO NOTHING
      `;
      inserted++;
    } catch (e) { console.error('[migrate] clothing error:', e.message); errors++; }
  }

  if (config) {
    await clothingSql`INSERT INTO clothing_config (config_key, config_value) VALUES ('military_clothing_config_v3', ${JSON.stringify(config)}::jsonb) ON CONFLICT (config_key) DO NOTHING`.catch(() => {});
  }

  const issues = await getStorageKey(inventorySql, 'military_clothing_issues_v1');
  let issInserted = 0;
  if (Array.isArray(issues)) {
    for (const iss of issues) {
      await clothingSql`INSERT INTO clothing_issues (issue_key, issue_name, issue_date, personnel) VALUES (${iss.itemKey||''}, ${iss.itemName||''}, ${iss.date||null}, ${JSON.stringify(iss.personnel||[])}::jsonb) ON CONFLICT DO NOTHING`.catch(() => {});
      issInserted++;
    }
  }

  report.clothing = { total: records.length, inserted, skipped, errors, issuesMigrated: issInserted };
}

// ── Migrate pay stores ────────────────────────────────────────────────────────
async function migratePayStores(inventorySql, payStoresSql, report) {
  const registries = await getStorageKey(inventorySql, 'payStore.registries');
  const regList    = registries && Array.isArray(registries.registries) ? registries.registries : [];

  let regInserted = 0, txnInserted = 0, errors = 0;
  for (const reg of regList) {
    try {
      await payStoresSql`INSERT INTO pay_registries (id, name, color) VALUES (${reg.id}, ${reg.name}, ${reg.color || 'blue'}) ON CONFLICT (id) DO NOTHING`;
      regInserted++;

      const tableKey  = 'payStore.table.' + reg.id;
      const tableData = await getStorageKey(inventorySql, tableKey);
      if (!tableData || !Array.isArray(tableData.data)) continue;
      for (const row of tableData.data) {
        await payStoresSql`
          INSERT INTO pay_transactions (registry_id, row_id, txn_date, svc_no, rank, full_name, unit, unit_of_meas, qty_in, qty_out, balance, remarks, created_by)
          VALUES (${reg.id}, ${row.id||0}, ${row.date||null}, ${row.svcNo||''}, ${row.rank||''}, ${row.name||''}, ${row.unit||''}, ${row.um||''}, ${Number(row.qtyIn)||0}, ${Number(row.qtyOut)||0}, ${Number(row.balance)||0}, ${row.remarks||''}, ${row.user||''})
          ON CONFLICT DO NOTHING
        `;
        txnInserted++;
      }
    } catch (e) { console.error('[migrate] paystores error:', e.message); errors++; }
  }

  const activity = await getStorageKey(inventorySql, 'dit_pay_stores_activity_v1');
  let actInserted = 0;
  if (Array.isArray(activity)) {
    for (const a of activity) {
      await payStoresSql`INSERT INTO pay_activity_log (action, table_name, detail, quantity, created_by, created_at) VALUES (${a.action||''}, ${a.detail||''}, ${a.detail||''}, ${Number(a.quantity)||0}, ${a.user||''}, ${a.date||new Date().toISOString()}) ON CONFLICT DO NOTHING`.catch(() => {});
      actInserted++;
    }
  }

  report.paystores = { registries: regList.length, regInserted, txnInserted, activityMigrated: actInserted, errors };
}

// ── Migrate job cards ─────────────────────────────────────────────────────────
async function migrateJobCards(inventorySql, jobCardsSql, report) {
  const jobs = await getStorageKey(inventorySql, 'dit_jobs_data');
  if (!Array.isArray(jobs)) { report.jobcards = { skipped: true }; return; }

  const counterRaw = await inventorySql`SELECT storage_value FROM app_storage WHERE storage_key = 'ditJobCounter'`;
  const counter    = counterRaw[0] ? Number(counterRaw[0].storage_value) || 1 : 1;
  const year       = new Date().getFullYear();
  await jobCardsSql`INSERT INTO job_counter (year, next_num) VALUES (${year}, ${counter}) ON CONFLICT (year) DO UPDATE SET next_num = GREATEST(job_counter.next_num, EXCLUDED.next_num)`;

  let inserted = 0, skipped = 0, errors = 0;
  for (const j of jobs) {
    try {
      await jobCardsSql`
        INSERT INTO job_cards (id, job_number, job_year, status, equipment, complainant, faults, work_done, signed_out_by, supervisor_name, date_in, date_out, created_by, created_at, updated_at)
        VALUES (${j.id||j.jobId||`job_${Date.now()}`}, ${j.jobNumber||j.number||''}, ${year}, ${j.status||'Pending'},
                ${JSON.stringify(j.equipment||{})}::jsonb, ${JSON.stringify(j.complainant||{})}::jsonb,
                ${JSON.stringify(j.faults||j.complaints||[])}::jsonb, ${j.workDone||''}, ${j.signedOutBy||''}, ${j.supName||j.supervisor||''},
                ${j.dateIn||j.eqDate||null}, ${j.dateOut||j.collectionDate||null},
                ${j.createdBy||j.user||''}, ${j.createdAt||new Date().toISOString()}, ${j.updatedAt||new Date().toISOString()})
        ON CONFLICT (id) DO NOTHING
      `;
      inserted++;
    } catch (e) { console.error('[migrate] jobcards error:', e.message); errors++; }
  }
  report.jobcards = { total: jobs.length, inserted, skipped, errors };
}

// ── Migrate activity log ──────────────────────────────────────────────────────
async function migrateActivityLog(inventorySql, sharedSql, report) {
  const log = await getStorageKey(inventorySql, 'dit_activity_log_v1');
  if (!Array.isArray(log)) { report.activity = { skipped: true }; return; }
  let inserted = 0;
  for (const e of log) {
    await sharedSql`
      INSERT INTO activity_log (module, action, detail, office, item_name, username, created_at)
      VALUES (${e.module||''}, ${e.action||''}, ${e.detail||''}, ${e.office||''}, ${e.itemName||''}, ${e.user||e.userId||''}, ${e.date||new Date().toISOString()})
    `.catch(() => {});
    inserted++;
  }
  report.activity = { total: log.length, inserted };
}

// ── Migrate admin messages ────────────────────────────────────────────────────
async function migrateMessages(inventorySql, sharedSql, report) {
  const msgs = await getStorageKey(inventorySql, 'dit_admin_messages');
  if (!Array.isArray(msgs)) { report.messages = { skipped: true }; return; }

  // Find or create admin user
  const admins = await sharedSql`SELECT id FROM users WHERE role = 'Admin' LIMIT 1`;
  if (!admins.length) { report.messages = { skipped: true, reason: 'Admin user not migrated yet' }; return; }
  const adminId = admins[0].id;

  let inserted = 0, errors = 0;
  for (const m of msgs) {
    try {
      // Find sender
      const senders = await sharedSql`SELECT id FROM users WHERE LOWER(username) = LOWER(${m.senderId||''}) OR LOWER(email) = LOWER(${m.senderId||''}) LIMIT 1`;
      const senderId = senders[0]?.id || adminId;

      // Create thread
      const threads = await sharedSql`
        INSERT INTO message_threads (id, subject, type, sender_id, recipient_id)
        VALUES (${m.id||`migrated_${Date.now()}_${Math.random()}`}, 'Migrated Message', 'user_to_admin', ${senderId}, ${adminId})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      const threadId = threads[0]?.id || m.id;

      // Create original message
      await sharedSql`
        INSERT INTO messages (id, thread_id, sender_id, body, created_at)
        VALUES (${m.id + '_msg'}, ${threadId}, ${senderId}, ${m.message||''}, ${m.createdAt||new Date().toISOString()})
        ON CONFLICT DO NOTHING
      `.catch(() => {});

      // Create replies
      for (const r of (m.replies || [])) {
        await sharedSql`
          INSERT INTO messages (id, thread_id, sender_id, body, created_at)
          VALUES (${r.id||`reply_${Date.now()}`}, ${threadId}, ${adminId}, ${r.message||''}, ${r.createdAt||new Date().toISOString()})
          ON CONFLICT DO NOTHING
        `.catch(() => {});
      }
      inserted++;
    } catch (e) { console.error('[migrate] messages error:', e.message); errors++; }
  }
  report.messages = { total: msgs.length, inserted, errors };
}

// ── Migrate personnel notifications ──────────────────────────────────────────
async function migratePersonnelNotifications(inventorySql, personnelSql, report) {
  const notifs = await getStorageKey(inventorySql, 'dit_admin_personnel_notifications');
  if (!Array.isArray(notifs)) { report.personnel_notifs = { skipped: true }; return; }
  let inserted = 0;
  for (const n of notifs) {
    await personnelSql`
      INSERT INTO personnel_notifications (id, type, module, record, actor_name, status, read, created_at)
      VALUES (${n.id||`notif_${Date.now()}`}, ${n.type||''}, ${n.module||'Personnel Management'}, ${JSON.stringify(n.record||{})}::jsonb, ${n.actorName||''}, ${n.status||'pending'}, ${!!n.read}, ${n.createdAt||new Date().toISOString()})
      ON CONFLICT (id) DO NOTHING
    `.catch(() => {});
    inserted++;
  }
  report.personnel_notifs = { total: notifs.length, inserted };
}

// ── Main handler ─────────────────────────────────────────────────────────────
module.exports = requireAdmin(async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dit-session, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  const sub = url.pathname.replace(/^\/api\/migrate\/?/, '') || '';

  // ── GET /api/migrate/status ───────────────────────────────────────────────
  if (req.method === 'GET' && sub === 'status') {
    try {
      await ensureSchema('inventory');
      const sql   = getInventorySql();
      const rows  = await sql`SELECT storage_key, LENGTH(storage_value) as size, updated_at FROM app_storage ORDER BY updated_at DESC`;
      return sendJson(res, 200, {
        source: 'neondb (app_storage)',
        keyCount: rows.length,
        keys: rows.map(r => ({ key: r.storage_key, size: r.size, updatedAt: r.updated_at })),
      });
    } catch (e) {
      return sendJson(res, 500, { error: String(e.message) });
    }
  }

  // ── POST /api/migrate — intentionally blocked pending verified reconciliation ──
  // The legacy migration below is retained for engineering reference, but must
  // not run against operational databases: its counters can overstate successful
  // inserts, some errors are swallowed, and several source IDs/timestamps are
  // not preserved consistently. Fail closed until the replacement migration has
  // a dry-run, durable checkpoints, stable source IDs, per-record outcomes and
  // source/destination reconciliation. This endpoint performs no writes.
  if (req.method === 'POST') {
    return sendJson(res, 423, {
      ok: false,
      code: 'MIGRATION_RECONCILIATION_REQUIRED',
      error: 'Migration is temporarily disabled to protect existing records. Complete and verify the reconciliation migration before enabling it.',
      safe: true,
      writesPerformed: false
    });

    /* RETAINED LEGACY IMPLEMENTATION — DO NOT UNCOMMENT OR RUN IN PRODUCTION.
    const start = Date.now();
    const report = {};

    try {
      // Ensure all schemas exist first
      await Promise.all(['inventory','clothing','paystores','jobcards','personnel','shared'].map(m => ensureSchema(m)));
    } catch (e) {
      return sendJson(res, 503, { error: 'Schema init failed: ' + e.message });
    }

    const iSql  = getInventorySql();
    const cSql  = getClothingSql();
    const pSql  = getPayStoresSql();
    const jSql  = getJobCardsSql();
    const peSql = getPersonnelSql();
    const sSql  = getSharedSql();

    // Run in dependency order
    await migrateUsers(iSql, sSql, report);
    await migratePersonnel(iSql, peSql, report);
    await migrateClothing(iSql, cSql, report);
    await migratePayStores(iSql, pSql, report);
    await migrateJobCards(iSql, jSql, report);
    await migrateActivityLog(iSql, sSql, report);
    await migrateMessages(iSql, sSql, report);
    await migratePersonnelNotifications(iSql, peSql, report);

    return sendJson(res, 200, {
      ok: true,
      durationMs: Date.now() - start,
      report,
      note: 'Original records in neondb app_storage are PRESERVED. Run /api/migrate/status to verify source counts.',
    });
  }

    */
  }

  return sendJson(res, 405, { error: 'Use GET /api/migrate/status to inspect source data. Migration execution is disabled pending reconciliation.' });
});
