# AI continuation instructions — DIT Stores module data flow

Continue from this exact project. Do not rebuild from scratch and do not remove or reset existing Neon data.

## First: inspect this audit
Read `MODULE-DATA-FLOW-AUDIT-2026-12-31.md` and `PRODUCTION-READINESS-REVIEW.md`. Preserve the changes to `dit-module-client.js`, `pay-stores.html`, `jobscard.html`, `personnel.html`, and the existing Clothing prefetch gate.

## Required completion work
1. Trace every read and write in all six pages: `inventories.html`, `clothing.html`, `pay-stores.html`, `jobscard.html`, `personnel.html`, `reports.html`. Map every storage key to exactly one authoritative source. Remove hidden fallback to stale localStorage for authoritative business records.
2. For every add/edit/delete/delete-all/import/export/attachment action, ensure the UI awaits the correct API response. A success toast, modal close, row removal or count change must happen only after Neon confirms the operation. On failure, retain/restore server-confirmed state and show a clear error.
3. Review the module API sync handlers. Make each multi-statement operation transactional. Do not use a full snapshot to delete rows unless it includes an expected revision and is known complete. Add idempotency, optimistic concurrency and exact inserted/updated/deleted counts. Keep audit trails for destructive operations.
4. Verify Clothing, Pay Stores, Job Cards and Personnel state endpoints return the same canonical records the pages display. Verify normalized reporting tables reconcile exactly with canonical payloads.
5. Inventory must continue to preserve its existing data. Verify auth, inventory-key allowlist, CAS, revision conflicts, and all writes in `api/storage.js`.
6. Verify `api/reports.js` reports partial failures clearly and calculates counts from the same authoritative sources. Never represent a failed DB query as zero.
7. Secure `api/s3-storage.js`: authenticated upload/download, authorization by module and owner, strict key generation, MIME/extension/size limits, and audit log.
8. Remove only proven-unused files after searching all imports, script tags, deployment references and docs. Keep lockfiles, manifests, env example, migrations, security/audit notes and shared scripts. Do not delete historical data or migration records.
9. Add tests for read-after-write, read-after-delete, delete-all, stale cache, network failure, permission denial, two simultaneous editors, duplicate submissions, partial DB outage, upload/download ownership and report reconciliation.
10. Use staging databases first. Back up and test restore. Reconcile exact record counts and stable IDs before any production cutover. Do not run migration on production until the owner approves.

## Required deliverable
Return a complete ZIP and a report listing each file changed, each test actually executed and its result, each remaining blocker, and exact environment variables required by name (never print their values). Do not claim production-ready if live/staging DB tests or restore tests were not run. No destructive operation without explicit approval.
