# DIT Stores — Migration and Reconciliation Plan

## Current state (verified live)

Source of record for migration is the original Neon inventory database `neondb`, table `app_storage`, branch `br-young-math-b5xu10ew` of project `solitary-lab-72148543`. It contains 29 keys including:

| Source key | Destination database | Destination table(s) | Live destination count | Natural key guard |
|---|---|---|---|---|
| `dit_stores_data_v33` | neondb (retained in place) | `app_storage` | 29 keys total (inventory untouched) | PK `storage_key`; `revision` CAS |
| `military_clothing_db_v6` | dit_clothing | `clothing_records` + `clothing_config('military_clothing_db_v6')` | 166 records | `UNIQUE(svc_no)` |
| `military_clothing_config_v3` | dit_clothing | `clothing_config` | 1 row | PK `config_key` |
| `military_clothing_issues_v1` | dit_clothing | `clothing_issues` | 8 rows | `UNIQUE(issue_key)` |
| `military_clothing_receipts_v1` | dit_clothing | `clothing_receipts` | 0 rows | — |
| `military_saved_forms_v3` | dit_clothing | `clothing_config('military_saved_forms_v3')` | 0 rows | PK `config_key` |
| `payStore.registries` | dit_paystores | `pay_registries` + `pay_config` | 5 registries | PK `id` |
| `payStore.table.*` | dit_paystores | `pay_transactions` + `pay_config('payStore.sortOrder.<id>')` | 5 registries retained; rows keyed per registry | `UNIQUE(registry_id,row_id)` |
| `payStore.deptHistory` | dit_paystores | `pay_dept_history` + `pay_config` | 2 entries | PK `dept_name` |
| `dit_pay_stores_activity_v1` | dit_paystores | `pay_activity_log` | 101 single-copy rows | hash-based unique index |
| `dit_jobs_data` | dit_jobcards | `jobcard_config('dit_jobs_data')` + mirror `job_cards` | 1 card | PK id / UNIQUE `job_number` |
| `ditJobCounter` | dit_jobcards | `job_counter` | 1 row per year | PK `(year)` |
| `dit_personnel_data` | dit_personnel | `personnel` | 245 rows | `UNIQUE(svc_no)` |
| `dit_stores_users` | dit_shared | `users` | 3 users (2 migrated + 1 bootstrap admin) | UNIQUE email/username |
| `dit_admin_messages` | dit_shared | `message_threads` + `messages` | 3 threads / 7 messages | PK ids |
| `dit_activity_log_v1` | dit_shared | `activity_log` | 755 single-copy rows | hash-based unique index |
| `dit_admin_personnel_notifications` | dit_personnel | `personnel_notifications` | 6 rows | PK id |
| `dit_custom_arms`, `dit_removed_arms`, `dit_custom_categories`, `dit_personnel_cell_directory_v1`, `dit_personnel_removed_v1` | dit_personnel | `personnel_config` | per-key rows | PK `config_key` |

Duplicate-remediation record (single corrective pass, no operational data lost):
- `clothing_records`: 332 → 166 after dedupe keeping earliest row per `svc_no`; unique index installed.
- `clothing_issues`: 8 duplicate rows collapsed per `issue_key`; unique index installed.
- `pay_transactions`: duplicate ledger rows collapsed per `(registry_id,row_id)`; unique index installed.
- `pay_activity_log`: 202 → 101 rows after stable-key dedupe; hash-based unique index installed.
- `activity_log`: 1510 → 755 rows after stable-key dedupe; hash-based unique index installed.
- Personnel (245), users (3), job cards (1), notifications (6), threads/messages (3/7) were never duplicated due to existing primary/unique constraints.

## Safety posture

1. Source `neondb.app_storage` is never deleted or truncated; every destination write uses `ON CONFLICT DO NOTHING`/`DO UPDATE` keyed on natural identifiers, so migration or sync reruns cannot duplicate.
2. `POST /api/migrate` returns HTTP 423 with `writesPerformed:false` and must stay disabled until the replacement migration below passes staging validation.
3. Ongoing operational writes now flow through the authenticated module `/sync` endpoints (idempotent, natural-key guarded), so no further bulk migration is required for day-to-day operation.

## Replacement migration (to enable in future)

1. Prove a backup/restore of `neondb` into a staging Neon branch.
2. Implement `POST /api/migrate?dryRun=true` that reads source and destination and returns per-record planned outcomes (`insert`, `already-present-equal`, `conflict`, `invalid`) with zero writes.
3. Execute with durable checkpoints (persisted cursor per source key), resumable batches, and per-record outcome rows; every failure records the source key and record id — no swallowed errors, no attempt counted as inserted.
4. Reconcile counts, primary-key coverage, natural-key coverage, and per-module checksums between source and destination; any unexplained mismatch halts cutover.
5. Owner production confirmation gate (explicit manual action) before enabling writes.

## Rollback / cutover

- Pre-cutover rollback: redeploy the previous vercel.json routes; module APIs are additive and reads continue to work; source `app_storage` remains authoritative for inventory and untouched for every other module.
- The legacy generic full-dump endpoint stays retired (410) permanently; keyed inventory reads remain available to authenticated inventory users.
