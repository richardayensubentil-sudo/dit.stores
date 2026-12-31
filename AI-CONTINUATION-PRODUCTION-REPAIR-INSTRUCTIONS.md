# DIT Stores — mandatory AI continuation instructions

**Purpose:** Continue the repair from this exact project folder and make it safe for a real DIT Stores deployment. Do not merely produce recommendations. Inspect, implement, test, and return a complete updated project ZIP plus a factual audit report.

## Non-negotiable rules

1. Preserve the existing Neon `neondb` data and all historical records. Never drop, truncate, reset, overwrite, or delete source records. Do not run migrations against production while developing.
2. Never expose, print, commit, or package populated `.env` files, database URLs, S3 credentials, session tokens, passwords, or private personnel data. Use server-side environment variables and `.env.example` placeholders only. Rotate any credentials that may have been exposed previously.
3. Do not claim production-ready, fully connected, secure, or tested unless the exact tests have actually passed. List every test, environment, and limitation.
4. Work on a copy. Keep a rollback path. Any database change must be additive and backward-compatible until verified.
5. Do not change the number of physical databases without an explicit architecture decision from the owner. Current code expects SIX connections: inventory, clothing, paystores, jobcards, personnel, and shared. The owner originally described five operational databases; `shared` is a sixth infrastructure database. Confirm whether the intended architecture is five physical databases or five operational databases plus `dit_shared` before changing connection topology. Do not silently collapse or create databases.
6. No deployment, live migration, or production writes without explicit owner approval and a verified backup/restore.

## Current known state from prior static audit

- Five operational areas: Inventory, Clothing, Pay Stores, Job Cards, Personnel. Reports aggregates those areas; it is not a sixth operational module.
- `lib/db/connections.js` currently expects `INVENTORY_DATABASE_URL` (fallback `DATABASE_URL`), `CLOTHING_DATABASE_URL`, `PAY_STORES_DATABASE_URL`, `JOBCARDS_DATABASE_URL`, `PERSONNEL_DATABASE_URL`, and `SHARED_DATABASE_URL`.
- Module API files exist (`api/clothing.js`, `api/paystores.js`, `api/jobcards.js`, `api/personnel.js`, `api/reports.js`) but operational HTML pages still call `window.neonStorage` extensively. Do not claim these APIs are live in the UI until each page is migrated and verified.
- `api/storage.js` is a generic legacy key/value API. It currently allows unauthenticated full-store reads and keyed reads/writes/deletes. `neon-storage.js` calls it without session headers. This is a critical exposure. Do not simply add auth to the endpoint: first migrate every caller to authenticated module APIs or implement a safe compatibility adapter with server-enforced per-module permissions and explicit key-to-module mapping. No arbitrary full-store dump. Preserve data and support an audited read-only transition where needed.
- `api/s3-storage.js` currently creates upload/download URLs without authentication, ownership checks, strict key validation, content validation, or file-size enforcement. Implement authenticated access, RBAC, opaque server-generated object keys, ownership metadata, content-type/size allowlists, safe filename handling, and short-lived download URLs. Do not trust a client-supplied owner ID or arbitrary object key. Define how existing objects are mapped to owners before enabling access; do not orphan or delete them.
- `api/migrate.js` legacy migration had swallowed errors and counters that could report attempts as successful inserts; some generated IDs/timestamps and conflict handling were unsafe. In this package, migration POST has deliberately been disabled (HTTP 423, no writes) to protect data. Keep it disabled until a replacement passes all checks below. Do not uncomment the retained legacy implementation.
- The previous repair fixed the dashboard health session flow, distinguishes auth infrastructure failure from invalid session, made DB health read-only, removed browser hardcoded default admin data, and removed the predictable bootstrap password. First-admin bootstrap requires `INITIAL_ADMIN_PASSWORD` (16+ chars) if that mechanism is retained. Check existing deployed accounts separately; source changes do not reset an already-created account.
- The populated `.env` is excluded from the ZIP. Keep it excluded.

## Required implementation work

### 1. Authentication, session and authorization
- Review every `/api/*` route, including auth, storage, migration, all module APIs, reports, messaging, DB health, and object storage.
- Require valid server-side sessions on every protected route. Handle OPTIONS safely without exposing data.
- Enforce module permissions on the server for every read and write. Do not trust browser-side role checks, hidden buttons, localStorage, or client-supplied user IDs.
- Ensure password changes revoke other sessions where appropriate; enforce account active status, force-password-change, session expiry, rate limits, and audit logging.
- Replace wildcard CORS with the actual configured production origin(s), while retaining local development only where explicitly needed.
- Never return password hashes or sensitive user fields.

### 2. Remove legacy generic storage safely
- Search the entire project for `neonStorage`, `/api/storage`, legacy storage keys, synchronous XHR, and localStorage caches.
- Migrate each operational page to its authoritative module API and authenticated client. Preserve existing UI workflows and all record fields.
- Inventory must use Inventory API; Clothing uses Clothing API; Pay Stores uses Pay Stores API; Job Cards uses Job Cards API; Personnel uses Personnel API; Reports uses the aggregate Reports API.
- Migrate dashboard preferences/notifications/messages to explicit scoped services. Keep auth/user management in the shared auth service.
- Build an explicit mapping of every legacy key to its owning module/service. Import data idempotently and reconcile it before turning off old writes.
- Do not expose a generic endpoint that dumps all keys. Once all clients are migrated and verified, make the old endpoint read-only or return a clear retirement status; do not silently delete its table or data.
- Do not use stale browser cache as proof that a save succeeded. Show pending/failed save state and refresh from server after writes.

### 3. Object storage
- Authenticate upload and download signing requests.
- Derive owner from the verified session, never from request body/query.
- Store object metadata (owner, module, record reference, content type, size, checksum, created time) in a controlled database table.
- Validate module permission and record ownership before upload/download.
- Generate opaque object keys on the server; prevent path traversal, key guessing, overwrite of another user's object, and arbitrary bucket access.
- Allowlist required file types; inspect actual content where possible; enforce a conservative size limit; reject executable/HTML/SVG unless explicitly sanitized and required.
- Use short-lived signed download URLs and private objects. Do not log signed URLs or credentials.
- Create a compatibility plan for existing objects and verify all current references resolve before cutover.

### 4. Migration and reconciliation — never run on production first
- Create a verified backup and prove restore to a separate staging database.
- Provide dry-run mode that reads source and destination and reports exact planned operations without writes.
- Preserve original IDs, relationships, timestamps, audit history, and source references. No `Date.now()` IDs or guessed timestamps.
- Use stable deterministic source identifiers and unique constraints. Use per-record transaction boundaries where supported, durable checkpoints, and resumable batches.
- Record each source record's outcome: inserted, already-present-and-equal, conflict, invalid, or failed. A caught error must never count as inserted.
- Capture all exceptions with source key/record ID; do not swallow errors.
- Reconcile source and destination counts by entity, IDs, key fields, and deterministic checksums. Verify relationship integrity and all attachments.
- Stop cutover if any unexplained mismatch, duplicate, failed record, missing reference, or checksum discrepancy exists.
- Keep the original source intact and available for rollback. Do not delete it after migration.
- Because Neon does not provide a cross-database atomic transaction, use an explicit cutover/write-freeze or change-capture strategy. Document handling of writes that happen during migration.
- Require a separate explicit production confirmation gate; do not make a GET request or page load trigger schema mutations or migrations.

### 5. Module API and UI integration
- For every HTML page, identify all data reads/writes, filters, create/edit/delete flows, bulk actions, imports/exports, notifications, and cross-module lookups.
- Implement API adapters that preserve the exact UI data contract or deliberately transform it with tests.
- Add pagination and search for large data sets; do not silently truncate records at a fixed 200/2000 row limit.
- Validate payloads server-side, parameterize SQL, enforce uniqueness and foreign keys, and handle concurrent edits safely.
- Ensure report aggregation handles per-database availability transparently and never silently omits a module.
- Ensure cross-module lookups use stable IDs and authorized APIs, not direct cross-database SQL assumptions.

### 6. Database design, backups and operations
- Review schema creation for safe idempotency and migrations; no destructive DDL.
- Add indexes, constraints, timestamps, and audit trails where required.
- Provide independent scheduled backups for every physical database and object storage metadata. Verify a restore, not merely backup creation.
- Health endpoint must be read-only and disclose connection status without leaking credentials, row content, or personal data.
- Ensure secrets are only in deployment environment variables; provide a complete `.env.example` with names and descriptions but no real values.
- Confirm Vercel function routes, body-size limits, runtime compatibility, and deployment configuration.

## Required automated and manual test evidence

Run and report:
- `npm ci`, lint, syntax/type checks, and build/deployment checks supported by this repository.
- Unit tests for auth, RBAC, validation, key ownership, migration reconciliation, and API response handling.
- API integration tests against isolated staging databases, not production.
- Tests for unauthenticated access (must fail), wrong-role access (must fail), cross-module access (must fail), inactive users, expired sessions, and revoked sessions.
- Tests for each module's list/search/create/update/delete and all existing UI workflows.
- Object storage tests: cross-user download denied, wrong-module denied, path traversal denied, oversized/unsupported file denied, valid owner upload/download succeeds.
- Migration dry-run, repeated run (idempotency), interrupted/resumed run, duplicate/conflict case, malformed record, injected DB failure, and full reconciliation with exact zero unexplained mismatch.
- Reports tests proving all five operational modules are represented and permission filtering works.
- Mobile and desktop browser tests, including save failure and network interruption.
- Backup restore test for every database and storage metadata.

## Final deliverables

1. Complete updated ZIP with no `.env`, `node_modules`, `.vercel`, secrets, or temporary files.
2. `PRODUCTION-READINESS-REPORT.md` with implemented changes, exact tests and results, remaining blockers, and deployment steps.
3. `MIGRATION-RECONCILIATION-PLAN.md` with source/destination mapping and rollback/cutover steps.
4. `.env.example` containing all required variable names and clear descriptions, no secret values.
5. A concise launch checklist that identifies which checks must be done by the owner in Neon/Vercel and which require AI/code changes.

## Release gate

Do not label the system production-ready until all critical findings are closed, staging tests pass, backup restore is proven, migration reconciliation is exact, and owner-side Neon/Vercel checks are completed. If a same-day deadline conflicts with these gates, do not risk the existing records or expose personnel data to meet the deadline. Report the exact blockers honestly.


## NEW CRITICAL DASHBOARD HEALTH FIX (31 DEC 2026)
The Clothing Management page (`clothing.html`) still reads/writes its main dataset using `window.neonStorage` key `military_clothing_db_v6`. The `neon-storage.js` client calls `/api/storage`, and the current `api/storage.js` connects to `INVENTORY_DATABASE_URL`; therefore the authoritative clothing records are currently stored in the Neon `app_storage` table in the inventory database. The previous health endpoint incorrectly counted `clothing_records` in `CLOTHING_DATABASE_URL`, which is a different table/database and explains why the dashboard displayed 166 after the Clothing UI showed zero.

A code-level repair has now been applied in `api/admin/db-health.js`: Clothing health reads `military_clothing_db_v6`, `military_clothing_issues_v1`, and `military_clothing_receipts_v1` directly from Neon `app_storage` using the inventory connection, and reports the number of records in the exact `records` array used by the Clothing page. The separate `clothing_records` table is deliberately not used for the displayed Clothing count. `dit-db-health.js` now requests fresh server data with `cache: no-store` every 5 seconds, prevents overlapping refresh requests, and refreshes when the dashboard tab becomes visible.

### Required verification by the coding AI
1. Inspect the deployed `clothing.html` and confirm it still uses `military_clothing_db_v6`; if the module is migrated to `/api/clothing`, update the health endpoint in the same change to count the API's authoritative table instead. There must be exactly one declared source of truth.
2. Confirm `api/admin/db-health.js` uses the same Neon database and same key/table as the live module write path. Never show counts from a parallel unused table as if they were module records.
3. In a staging Neon database, create 2 clothing records, verify health=2; delete one, verify health=1; delete all, verify health=0 after the next poll. Also test add, update, bulk delete, malformed JSON, missing key, Neon outage, and expired session. No production data may be deleted for testing.
4. Inspect every clothing delete/clear flow: await the Neon write promise before showing “deleted/saved successfully”; if the write fails, restore the previous local value and show an error. A toast or UI update must never claim success before Neon confirms the write.
5. Audit the other four modules for the same source-of-truth mismatch between module UI persistence and health counters. Derive each count from the exact authoritative source the page/API uses, and label the backing database accurately.
6. Verify the dashboard health endpoint reads Neon directly with no-store semantics. Five-second polling is for the small health summary only; do not poll full datasets every second. Keep request overlap protection and pause polling in background tabs.
7. Do not run the old migration against production. Complete backup/restore, reconciliation, permissions, and end-to-end tests in staging before cutover.
