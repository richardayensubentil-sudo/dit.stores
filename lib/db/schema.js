// lib/db/schema.js
// Idempotent schema bootstrap for all 6 databases.
// Safe to run on every cold-start — uses CREATE TABLE IF NOT EXISTS throughout.
// Also performs ALTER TABLE … ADD COLUMN IF NOT EXISTS for safe migrations.
// NOTE: this file lives outside api/ so Vercel does NOT build it as a serverless function.
'use strict';

const {
  getInventorySql,
  getClothingSql,
  getPayStoresSql,
  getJobCardsSql,
  getPersonnelSql,
  getSharedSql,
} = require('./connections');

// ── Inventory (neondb) ────────────────────────────────────────────────────────
async function ensureInventorySchema() {
  const sql = getInventorySql();
  await sql`
    CREATE TABLE IF NOT EXISTS app_storage (
      storage_key   TEXT PRIMARY KEY,
      storage_value TEXT NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revision      BIGINT NOT NULL DEFAULT 1
    )
  `;
  await sql`ALTER TABLE app_storage ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1`;
}

// ── Clothing (dit_clothing) ───────────────────────────────────────────────────
async function ensureClothingSchema() {
  const sql = getClothingSql();
  await sql`
    CREATE TABLE IF NOT EXISTS clothing_records (
      id            BIGSERIAL PRIMARY KEY,
      svc_no        TEXT NOT NULL,
      rank          TEXT NOT NULL DEFAULT '',
      name          TEXT NOT NULL,
      unit          TEXT NOT NULL DEFAULT '',
      location      TEXT NOT NULL DEFAULT '',
      sex           TEXT NOT NULL DEFAULT '',
      dept          TEXT NOT NULL DEFAULT '',
      items         JSONB NOT NULL DEFAULT '{}',
      record_json   JSONB NOT NULL DEFAULT '{}',
      source_module TEXT NOT NULL DEFAULT 'clothing',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE clothing_records ADD COLUMN IF NOT EXISTS record_json JSONB NOT NULL DEFAULT '{}'`;
  await sql`CREATE INDEX IF NOT EXISTS idx_clothing_svc_no ON clothing_records (svc_no)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_clothing_name   ON clothing_records (name)`;
  // Stable natural key: one clothing record per service number. Blocks duplicate
  // migration reruns and concurrent duplicate writes.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_clothing_records_svc_no ON clothing_records (svc_no)`;

  await sql`
    CREATE TABLE IF NOT EXISTS clothing_config (
      config_key   TEXT PRIMARY KEY,
      config_value JSONB NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS clothing_issues (
      id           BIGSERIAL PRIMARY KEY,
      issue_key    TEXT NOT NULL,
      issue_name   TEXT NOT NULL,
      issue_date   DATE,
      personnel    JSONB NOT NULL DEFAULT '[]',
      created_by   TEXT NOT NULL DEFAULT '',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_clothing_issues_key ON clothing_issues (issue_key)`;
  // Stable natural key: one issue event per clothing item key.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_clothing_issues_key ON clothing_issues (issue_key)`;

  await sql`
    CREATE TABLE IF NOT EXISTS clothing_receipts (
      id          BIGSERIAL PRIMARY KEY,
      receipt_ref TEXT NOT NULL,
      items       JSONB NOT NULL DEFAULT '[]',
      received_by TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

// ── Pay Stores (dit_paystores) ────────────────────────────────────────────────
async function ensurePayStoresSchema() {
  const sql = getPayStoresSql();
  await sql`
    CREATE TABLE IF NOT EXISTS pay_registries (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      color      TEXT NOT NULL DEFAULT 'blue',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS pay_transactions (
      id           BIGSERIAL PRIMARY KEY,
      registry_id  TEXT NOT NULL REFERENCES pay_registries(id) ON DELETE CASCADE,
      row_id       INT NOT NULL,
      txn_date     DATE,
      svc_no       TEXT NOT NULL DEFAULT '',
      rank         TEXT NOT NULL DEFAULT '',
      full_name    TEXT NOT NULL DEFAULT '',
      unit         TEXT NOT NULL DEFAULT '',
      unit_of_meas TEXT NOT NULL DEFAULT '',
      qty_in       NUMERIC NOT NULL DEFAULT 0,
      qty_out      NUMERIC NOT NULL DEFAULT 0,
      balance      NUMERIC NOT NULL DEFAULT 0,
      remarks      TEXT NOT NULL DEFAULT '',
      created_by   TEXT NOT NULL DEFAULT '',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_pay_txn_registry ON pay_transactions (registry_id)`;
  // Stable natural key: one ledger row per (registry, row_id).
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_txn_reg_row ON pay_transactions (registry_id, row_id)`;

  // Authoritative canonical pay-store payload (exact UI contract).
  await sql`
    CREATE TABLE IF NOT EXISTS pay_config (
      config_key   TEXT PRIMARY KEY,
      config_value JSONB NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS pay_dept_history (
      dept_name  TEXT PRIMARY KEY,
      used_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS pay_activity_log (
      id         BIGSERIAL PRIMARY KEY,
      action     TEXT NOT NULL,
      table_name TEXT NOT NULL,
      detail     TEXT NOT NULL DEFAULT '',
      quantity   NUMERIC NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_pay_activity_date ON pay_activity_log (created_at DESC)`;
  // Stable natural key excluding volatile timestamps — blocks duplicate inserts.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_pay_activity_row ON pay_activity_log (action, table_name, md5(detail), quantity, created_by)`;
}

// ── Job Cards (dit_jobcards) ──────────────────────────────────────────────────
async function ensureJobCardsSchema() {
  const sql = getJobCardsSql();
  await sql`
    CREATE TABLE IF NOT EXISTS job_cards (
      id              TEXT PRIMARY KEY,
      job_number      TEXT NOT NULL UNIQUE,
      job_year        INT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'Pending',
      equipment       JSONB NOT NULL DEFAULT '{}',
      complainant     JSONB NOT NULL DEFAULT '{}',
      faults          JSONB NOT NULL DEFAULT '[]',
      work_done       TEXT NOT NULL DEFAULT '',
      signed_out_by   TEXT NOT NULL DEFAULT '',
      supervisor_name TEXT NOT NULL DEFAULT '',
      date_in         DATE,
      date_out        DATE,
      created_by      TEXT NOT NULL DEFAULT '',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_job_status    ON job_cards (status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_job_year      ON job_cards (job_year)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_job_number    ON job_cards (job_number)`;

  await sql`
    CREATE TABLE IF NOT EXISTS job_counter (
      year        INT PRIMARY KEY,
      next_num    INT NOT NULL DEFAULT 1
    )
  `;

  // Authoritative canonical job-card payload (exact UI contract).
  await sql`
    CREATE TABLE IF NOT EXISTS jobcard_config (
      config_key   TEXT PRIMARY KEY,
      config_value JSONB NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

// ── Personnel (dit_personnel) ─────────────────────────────────────────────────
async function ensurePersonnelSchema() {
  const sql = getPersonnelSql();
  await sql`
    CREATE TABLE IF NOT EXISTS personnel (
      id              TEXT PRIMARY KEY,
      svc_no          TEXT NOT NULL UNIQUE,
      rank            TEXT NOT NULL DEFAULT '',
      full_name       TEXT NOT NULL,
      sex             TEXT NOT NULL DEFAULT '',
      arm             TEXT NOT NULL DEFAULT '',
      location        TEXT NOT NULL DEFAULT '',
      cell            TEXT NOT NULL DEFAULT '',
      contact_no      TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'Active',
      personnel_type  TEXT NOT NULL DEFAULT 'military',
      source_module   TEXT NOT NULL DEFAULT 'personnel',
      added_by        TEXT NOT NULL DEFAULT '',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_personnel_svc_no    ON personnel (svc_no)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_personnel_name      ON personnel (full_name)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_personnel_status    ON personnel (status)`;

  await sql`
    CREATE TABLE IF NOT EXISTS personnel_config (
      config_key   TEXT PRIMARY KEY,
      config_value JSONB NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS personnel_notifications (
      id          TEXT PRIMARY KEY,
      type        TEXT NOT NULL,
      module      TEXT NOT NULL DEFAULT 'Personnel Management',
      record      JSONB NOT NULL DEFAULT '{}',
      actor_name  TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'pending',
      read        BOOLEAN NOT NULL DEFAULT FALSE,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_personnel_notif_status ON personnel_notifications (status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_personnel_notif_read   ON personnel_notifications (read)`;
}

// ── Shared / Auth / Messaging (dit_shared) ────────────────────────────────────
async function ensureSharedSchema() {
  const sql = getSharedSql();

  // ── Users ──
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      full_name        TEXT NOT NULL,
      username         TEXT NOT NULL UNIQUE,
      email            TEXT NOT NULL UNIQUE,
      password_hash    TEXT NOT NULL,
      role             TEXT NOT NULL DEFAULT 'User',
      modules          JSONB NOT NULL DEFAULT '{}',
      dept_privileges  JSONB NOT NULL DEFAULT '{}',
      is_active        BOOLEAN NOT NULL DEFAULT TRUE,
      force_pw_change  BOOLEAN NOT NULL DEFAULT FALSE,
      last_login_at    TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_users_email    ON users (email)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_users_username ON users (username)`;

  // ── Sessions ──
  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      token       TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_agent  TEXT NOT NULL DEFAULT '',
      ip          TEXT NOT NULL DEFAULT '',
      expires_at  TIMESTAMPTZ NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_user_id    ON sessions (user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at)`;

  // ── Login attempts (rate limiting) ──
  await sql`
    CREATE TABLE IF NOT EXISTS login_attempts (
      id          BIGSERIAL PRIMARY KEY,
      identifier  TEXT NOT NULL,
      success     BOOLEAN NOT NULL DEFAULT FALSE,
      ip          TEXT NOT NULL DEFAULT '',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_login_attempts_id_time ON login_attempts (identifier, created_at DESC)`;

  // ── Messaging threads ──
  await sql`
    CREATE TABLE IF NOT EXISTS message_threads (
      id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      subject      TEXT NOT NULL DEFAULT 'General',
      type         TEXT NOT NULL DEFAULT 'user_to_admin',
      sender_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id TEXT,
      is_broadcast BOOLEAN NOT NULL DEFAULT FALSE,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_threads_sender    ON message_threads (sender_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_threads_recipient ON message_threads (recipient_id)`;

  // ── Messages ──
  await sql`
    CREATE TABLE IF NOT EXISTS messages (
      id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      thread_id  TEXT NOT NULL REFERENCES message_threads(id) ON DELETE CASCADE,
      sender_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body       TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_messages_thread   ON messages (thread_id, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_messages_sender   ON messages (sender_id)`;

  // ── Message read receipts ──
  await sql`
    CREATE TABLE IF NOT EXISTS message_read_receipts (
      message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (message_id, user_id)
    )
  `;

  // ── Departments ──
  await sql`
    CREATE TABLE IF NOT EXISTS departments (
      name       TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  // ── Activity log ──
  await sql`
    CREATE TABLE IF NOT EXISTS activity_log (
      id         BIGSERIAL PRIMARY KEY,
      module     TEXT NOT NULL,
      action     TEXT NOT NULL,
      detail     TEXT NOT NULL DEFAULT '',
      office     TEXT NOT NULL DEFAULT '',
      item_name  TEXT NOT NULL DEFAULT '',
      user_id    TEXT NOT NULL DEFAULT '',
      username   TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_activity_module ON activity_log (module)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_activity_date   ON activity_log (created_at DESC)`;
  // Stable natural key excluding volatile timestamps — blocks duplicate inserts.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS uq_activity_row ON activity_log (module, action, md5(detail), username)`;

  // ── Object storage metadata (ownership registry for uploads/downloads) ──
  await sql`
    CREATE TABLE IF NOT EXISTS objects (
      id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
      owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      module         TEXT NOT NULL,
      record_ref     TEXT NOT NULL DEFAULT '',
      bucket         TEXT NOT NULL,
      object_key     TEXT NOT NULL UNIQUE,
      content_type   TEXT NOT NULL,
      size_bytes     BIGINT NOT NULL DEFAULT 0,
      checksum_sha256 TEXT NOT NULL DEFAULT '',
      status         TEXT NOT NULL DEFAULT 'pending',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_objects_owner   ON objects (owner_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_objects_module ON objects (module)`;
}

// ── Bootstrap all schemas ─────────────────────────────────────────────────────
const _done = { inventory: false, clothing: false, paystores: false, jobcards: false, personnel: false, shared: false };

async function ensureSchema(module) {
  if (_done[module]) return;
  switch (module) {
    case 'inventory': await ensureInventorySchema();  break;
    case 'clothing':  await ensureClothingSchema();   break;
    case 'paystores': await ensurePayStoresSchema();  break;
    case 'jobcards':  await ensureJobCardsSchema();   break;
    case 'personnel': await ensurePersonnelSchema();  break;
    case 'shared':    await ensureSharedSchema();     break;
    default: throw new Error(`Unknown module for schema: ${module}`);
  }
  _done[module] = true;
}

module.exports = { ensureSchema };
