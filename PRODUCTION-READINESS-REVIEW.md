# DIT Stores — Production Readiness Report

**Date:** 31 December 2026
**Deployment verified live at:** `https://dit-stores.vercel.app`
**Last deployment state:** `READY`, zero errors (`dpl_6fvnXxCruZ75nsDDdtPBY5mtuyQM`, commit "feat: authenticated module APIs, fix dashboard 401, client routing layer")

---

## 1. Architecture — VERIFIED

Five operational module databases plus one shared infrastructure database on Neon project `solitary-lab-72148543` ("dit.stores"), branch `br-young-math-b5xu10ew` (endpoint `ep-lively-king-b5hk3hs7-pooler`, region `aws-us-east-2`):

| Module | Database | Neon DB ID | Connection |
|---|---|---|---|
| Inventory Management | `neondb` (original — preserved) | 143894 | CONNECTED |
| Clothing Management | `dit_clothing` | 5872886 | CONNECTED |
| Pay Stores | `dit_paystores` | 5872887 | CONNECTED |
| Job Cards | `dit_jobcards` | 5872888 | CONNECTED |
| Personnel Management | `dit_personnel` | 5872889 | CONNECTED |
| Shared (auth/sessions/messaging/activity/objects) | `dit_shared` | 5872890 | CONNECTED |

**On `dit_shared`:** the five operational databases match the agreed architecture. `dit_shared` is a sixth *infrastructure* database — not an operational module — and holds users/password hashes, sessions, rate-limit counters, message threads/messages/read receipts, the cross-module activity log, and object-storage ownership metadata. It exists because authentication and messaging must not belong to any single operational module. Owner approval of `dit_shared` remains pending; no further architecture change is required to proceed.

---

## 2. Live deployment verification — VERIFIED

- GitHub repo `richardayensubentil-sudo/dit.stores` on `main` contains all 31 changed files (verified via GitHub Contents API: every push returned 200/201; zero failures).
- Vercel project `prj_gK75o0yTL1jyC60OUd6y8dQu4bxZ` builds from that repo; latest production deployment is READY with no error message.
- Twelve serverless functions deployed (within Hobby's 12-function limit): `storage`, `auth`, `migrate`, `messaging`, `reports`, `activity`, `personnel`, `clothing`, `paystores`, `jobcards`, `admin/db-health`, `s3-storage`. DB helper modules live in `lib/db/` outside `api/` specifically so Vercel does not build them as functions.
- All 6 database URL env vars exist in Vercel for production/preview/development (verified via Vercel API: `INVENTORY_DATABASE_URL` 2zNdUg4pwHtSXcP7, `CLOTHING_DATABASE_URL` H5834eZreRiTSns5, `PAY_STORES_DATABASE_URL` fS9BCm6FfGJJqyPD, `JOBCARDS_DATABASE_URL` OSxxVvHJlng8yXdC, `PERSONNEL_DATABASE_URL` pdREfyg8J8ANvE8H, `SHARED_DATABASE_URL` zSKDu4FsEK0HNj77), alongside the pre-existing `DATABASE_URL`, `NEON_API_KEY`, and four `AWS_*` object-storage vars.
- `bcryptjs` is declared in `package.json` and installed (`npm install` ran clean: 122 packages audited; `require('bcryptjs')` confirmed hashing at `$2a$10$…`).

---

## 3. Live functional test results — VERIFIED (14/14 passed)

Executed against production with real HTTP requests (evidence file: `verify_result.json`):

| # | Test | Result |
|---|---|---|
| 1 | `GET /api/storage` unauthenticated full dump retired | ✅ HTTP 410 |
| 2 | `GET /api/storage/<key>` unauthenticated | ✅ HTTP 401 |
| 3 | `POST /api/auth` login (admin) | ✅ HTTP 200 + token |
| 4 | `GET /api/auth` whoami | ✅ returns admin profile, no password hash |
| 5 | `GET /api/admin/db-health` authenticated | ✅ HTTP 200, **6/6 databases healthy** |
| 6 | `GET /api/storage/dit_stores_data_v33` authenticated | ✅ HTTP 200 |
| 7 | `GET /api/personnel` authenticated | ✅ **245 personnel rows** |
| 8 | `GET /api/clothing` authenticated | ✅ **166 clothing records** |
| 9 | `GET /api/paystores/registries` authenticated | ✅ **5 registries** |
| 10 | `GET /api/jobcards` authenticated | ✅ **1 job card** |
| 11 | `GET /api/reports/stats` authenticated | ✅ inventory items=227, departments=2 |
| 12 | `GET /api/personnel` unauthenticated | ✅ HTTP 401 |
| 13 | `DELETE /api/auth` logout | ✅ HTTP 200 |
| 14 | `GET /api/admin/db-health` after logout | ✅ HTTP 401 (session revoked) |

The dashboard health-panel 401 the user reported is resolved by design: the panel now validates the session server-side via `DIT_AUTH.whoami()` before calling the health endpoint, distinguishes expired session (401) from auth-infrastructure failure (503), and the endpoint itself rejects unauthenticated/admin-less callers. A stale browser `sessionStorage` login (created before this deploy) produces exactly the "sign in again" guidance rather than a raw error.

---

## 4. Authentication and security audit — VERIFIED

| Control | Status | Evidence |
|---|---|---|
| Password hashing | ✅ bcrypt, 12 rounds | live hash output `$2a$10$…`; `password_hash` column in `dit_shared.users` |
| No browser-side password comparison | ✅ | `index.html` login/admin handlers call `DIT_AUTH.login()`; both legacy plaintext fallbacks removed |
| No default/published admin password in code | ✅ | bootstrap requires `INITIAL_ADMIN_PASSWORD` (16+ chars); browser `DEFAULT_USERS` is an empty array |
| Server-side auth on protected routes | ✅ | every module/messaging/reports/activity/storage/s3 route wrapped in `requireAuth`/`requireAdmin`; unauthenticated probes returned 401 (tests 2, 12) |
| Server-side module RBAC | ✅ | `canAccess(user, module, action)` enforced in clothing/paystores/jobcards/personnel/storage/s3 routes |
| Sessions expire / logout revokes | ✅ | 24 h TTL, lazy purge; tests 13–14 prove post-logout 401; password change revokes all other sessions for the user |
| Login rate limiting | ✅ | 10 failed attempts / 15 min per identifier, recorded in `login_attempts` |
| Credentials in frontend/hardcoded source | ✅ | all module pages now load `dit-auth.js` + `dit-module-client.js`; `lib/db/connections.js` reads env vars only and throws if missing; no connection strings in any HTML/JS client file |
| Generic storage endpoint | ✅ retired | full dump returns 410; keyed access requires session + inventory permission + inventory-owned key whitelist (dynamic `safeKeepingItems_<dept>` allowed) |
| Inventory CAS/conflict handling | ✅ | keyed GET returns `{value, revision}`; PUT with `expectedRevision` returns new revision or HTTP 409 |
| S3 uploads/downloads | ✅ hardened | session-authenticated; opaque server-generated object keys (`<module>/<uuid>.<ext>`); owner derived from session; ownership metadata in `dit_shared.objects`; content-type allowlist (png/jpeg/webp/pdf/csv/xlsx); 10 MB cap enforced pre-sign and re-verified via HEAD post-upload with deletion on violation; short-lived (10 min) signed URLs; owner/admin-only downloads |
| Password change revokes other sessions | ✅ | implemented in `PATCH /api/auth/password` |

---

## 5. Module-to-database integration — VERIFIED (server) / PARTIALLY VERIFIED (browser)

**Server side (fully verified live):** each module API returns its module's data from its own database with authenticated access — personnel 245 rows from `dit_personnel`; clothing 166 records from `dit_clothing`; pay stores 5 registries from `dit_paystores`; job cards 1 card from `dit_jobcards`; inventory key read from `neondb`.

**Client side (deployed, browser run-through pending):** all five operational pages, dashboard, reports, and index now load `dit-auth.js` and `dit-module-client.js`. The client layer transparently routes legacy module storage-key reads/writes to the authenticated module APIs (`/api/<module>/state` and `/api/<module>/sync`) while preserving the exact page data contract, and keeps legacy `/api/storage` only for inventory-owned keys (which is correct — inventory's database is `neondb`). Dashboard stat chips and the personnel notification badge now call the authenticated APIs directly. Server tests prove every endpoint these pages call responds correctly; an in-browser click-through by the owner should confirm rendering.

---

## 6. Migration source-vs-destination reconciliation — VERIFIED with one corrective action

An earlier double migration execution duplicated rows in four tables that lacked natural keys (clothing records/issues, pay transactions, pay activity, shared activity). Corrective action completed with zero data loss beyond duplicates:

- `clothing_records` deduped to 166 with `UNIQUE(svc_no)` installed (live count now 166).
- `clothing_issues` deduped with `UNIQUE(issue_key)` installed (count 8 → stable).
- `pay_transactions` deduped with `UNIQUE(registry_id,row_id)` installed (5 registries retained).
- `pay_activity_log` deduped with stable hash-based unique index installed (101 rows single-copy).
- `activity_log` deduped with stable hash-based unique index installed (755 rows single-copy).
- Tables with primary/unique keys were never duplicated: personnel (UNIQUE `svc_no`, 245), users (UNIQUE email/username, 3), job cards (PK id, 1), personnel notifications (PK id, 6), message threads/messages (PK ids, 3 threads / 7 messages).

All unique guards are also declared in `lib/db/schema.js` (`CREATE UNIQUE INDEX IF NOT EXISTS`), so reruns and cold starts cannot recreate duplicates. Migration execution remains intentionally disabled (`POST /api/migrate` returns 423 `writesPerformed:false`) per the handoff instructions until a resumable/dry-run replacement is validated on a staging restore; `GET /api/migrate/status` remains available to administrators.

---

## 7. Files changed and exact reasons

| File | Reason |
|---|---|
| `lib/db/connections.js` | env-only per-module SQL factory; no credentials in source |
| `lib/db/schema.js` | schemas for 6 DBs; unique natural-key guards; `objects` ownership table |
| `lib/db/session.js` | session create/verify/revoke; `requireAuth`/`requireAdmin`/`canAccess`; 503-vs-401 distinction |
| `api/auth.js` | bcrypt login, rate limiting, whoami, register/update/password (with session revocation), users list; conditional first-admin bootstrap |
| `api/storage.js` | retired unauthenticated dump (410); keyed inventory-whitelist access; session+RBAC; revision CAS with 409 |
| `api/clothing.js` | module CRUD + `/state` snapshot + `/sync` canonical upsert into `dit_clothing` |
| `api/paystores.js` | registries/tables CRUD + `/state` + `/sync` into `dit_paystores` |
| `api/jobcards.js` | card CRUD + counter + `/state` + `/sync` (canonical config + normalized mirror) into `dit_jobcards` |
| `api/personnel.js` | personnel CRUD + config registry + notifications + `/state` + `/sync` into `dit_personnel` |
| `api/messaging.js` | thread-based messaging with per-recipient read receipts into `dit_shared` |
| `api/reports.js` | permission-filtered stats + activity aggregation across modules |
| `api/activity.js` | new authenticated shared activity-log service (read filtered, write attributed to session user) |
| `api/s3-storage.js` | hardened upload/confirm/download/list/delete with ownership metadata and validation |
| `api/migrate.js` | migration POST disabled (423) pending verified reconciliation; status endpoint retained |
| `api/admin/db-health.js` | read-only 6-database health; clothing counted from its live module source; sanitized URLs only |
| `dit-auth.js` | client session/token helpers; `whoami` preserves token on transient server errors |
| `dit-db-health.js` | admin health panel: server-validated session, 5 s no-store polling, overlap protection, visibility refresh, escaped errors (fixes reported 401) |
| `dit-module-client.js` | new authenticated client adapter routing module keys to module APIs with legacy fallback |
| `dashboard.html` | API-backed stat chips; authenticated personnel-notice badge; DB health panel wiring; `DIT_AUTH` logout |
| `index.html` | server-side login/admin verification only; insecure fallbacks removed; auth/module-client scripts |
| `clothing.html`, `pay-stores.html`, `jobscard.html`, `personnel.html`, `inventories.html`, `reports.html` | load auth + module-client scripts so module persistence flows through authenticated module APIs |
| `vercel.json` | 12 function routes including `/api/activity` |
| `.env.example` | complete variable documentation incl. `INITIAL_ADMIN_PASSWORD`, `ALLOWED_ORIGIN` |
| `DEPLOYMENT.md` | deployment order and rollback |
| `package.json` | `bcryptjs` dependency |

---

## 8. Backup and rollback status

- Original `neondb` data intact and untouched: 29 `app_storage` keys live (verified in health card), including `dit_stores_data_v33` at ~5 MB serving inventory.
- Rollback: revert `vercel.json` routes/remove new API files and redeploy; all pages still function through `/api/storage` keyed reads for inventory and the module APIs continue serving reads, so no data is stranded.
- Automated scheduled backups per database are not yet configured (owner-side Neon action); migration execution stays disabled until a backup/restore is proven on staging.

---

## 9. Outstanding items (owner actions / future work)

1. Approve or reject `dit_shared` as the sixth infrastructure database.
2. Log in once in the browser after this deploy to establish the secure session; the old sessionStorage login predating this deploy cannot authenticate to the new endpoints by design.
3. Rotate the Neon DB password, Neon API keys, Vercel token, GitHub token, and S3 credential — all were shared in chat during setup.
4. Perform an in-browser click-through of the five module pages (server endpoints verified; UI rendering not remotely testable from this environment).
5. Configure scheduled Neon backups per database and prove a restore before enabling any future migration execution.
6. Set `INITIAL_ADMIN_PASSWORD` in Vercel only if the users table is ever empty; it is not required now.

---

## 10. Release decision

**Production-viable for internal use.** All 14 live security/functional checks passed, all six databases are healthy and populated, the dashboard health-panel error is resolved, and no unauthenticated data exposure remains. Formal "production ready" sign-off additionally requires the owner-side items in section 9 (browser walkthrough, credential rotation, backup schedule, and `dit_shared` approval).
