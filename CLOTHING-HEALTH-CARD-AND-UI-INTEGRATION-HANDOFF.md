# Urgent continuation handoff — Clothing health card and live data integration

## What this package fixes locally
- `api/admin/db-health.js`: fixes an error-path scope bug (`backingModule` was declared inside `try` but referenced in `catch`).
- Clothing health reads the legacy clothing JSON keys from Neon `INVENTORY_DATABASE_URL` / `app_storage`, which is the data contract currently referenced by `clothing.html`.
- It separately reports `normalizedApiRecords` from `CLOTHING_DATABASE_URL` / `clothing_records`. These are intentionally separate counts; do not label them as the same store or claim synchronization.
- `dit-db-health.js`: compact, responsive detail rows prevent long source labels/values from overflowing or clipping the Clothing card. The dashboard refreshes every five seconds and bypasses browser cache.

## Critical finding: the AI did NOT complete the requested module migration
Inspection of this ZIP shows:
- `clothing.html` still initializes `window.neonStorage` and reads/writes `military_clothing_db_v6` through the legacy client. It does not call `/api/clothing`.
- `api/clothing.js` exists and writes to the separate `dit_clothing` database, but the UI is not wired to it.
- `api/storage.js` has retired the generic full-store GET and its key whitelist does not include the clothing keys. Therefore, the current legacy clothing page is not correctly integrated with this secured endpoint. A browser cache can make data appear even when server reads/writes fail.
- `neon-storage.js` has no session header in its `request()` function. Do not simply re-enable the generic dump or add clothing keys to inventory whitelist as a shortcut.
- The new API's `/state` and `/sync` paths are not proven safe for production. `/sync` performs broad replacement/deletion of normalized rows and issue/receipt tables; review transactionality, stable IDs, authorization, auditability, and data reconciliation before using it.

## Required AI work — do this before public launch
1. Inspect every clothing read/write/delete/import/export path in `clothing.html`; replace legacy local-cache data access with authenticated `/api/clothing/state` and deliberate CRUD/sync operations. Preserve the current UI contract and all historical data.
2. Decide and document the canonical clothing source of truth. The recommended target is `CLOTHING_DATABASE_URL` with `clothing_records`, `clothing_config`, `clothing_issues`, and `clothing_receipts`; do not leave the live UI dependent on an unauthenticated/retired generic store.
3. Build a non-destructive, resumable migration from `INVENTORY_DATABASE_URL.app_storage` keys (`military_clothing_db_v6`, `military_clothing_issues_v1`, `military_clothing_receipts_v1`) into the clothing DB. Preserve IDs and history; use checkpoints, duplicate detection, per-record outcomes, exact counts/checksums, retry, and a dry-run. Never delete source keys during migration.
4. Run migration only against a staging clone first. Compare source and destination records, issue/receipt totals, unique service numbers, duplicate IDs, null/invalid rows, and checksums. Do not cut over if any mismatch exists.
5. After successful cutover, make all clothing create/edit/delete/issue/receipt actions wait for API confirmation before showing success. On failure, restore UI state and show a clear error. Add post-write verification where appropriate.
6. Update the health endpoint to report canonical UI counts from the same clothing DB/API source after cutover. Retain legacy-source counts only as clearly marked migration diagnostics until the source is retired with explicit approval.
7. Add automated tests: create -> refresh -> count increases; delete -> refresh -> count decreases; delete all -> confirmed zero; failed API write -> no success toast and no false local mutation; multiple tabs -> consistent state; expired session -> denied; non-clothing user -> denied.
8. Verify all five modules and reports follow the same source-of-truth principle. Do not claim production-ready without deployed staging tests, backup restore, permission tests, and live database verification.

## Performance expectations
- Use indexed paginated reads for large tables; avoid downloading whole JSON blobs on every page load.
- Use bounded concurrency for uploads and batch inserts, with progress based on confirmed server responses, not optimistic UI state.
- Use object storage for files; keep only metadata and object keys in Neon. Validate file size/type, ownership, access rights, and cleanup of abandoned uploads.
- Add timing instrumentation for API, Neon query, serialization, upload, and rendering stages. Optimize measured bottlenecks, not by indiscriminately splitting databases or polling every second.
- Keep dashboard polling at five seconds unless measured load justifies a different interval. The health endpoint must use read-only queries and never create schemas or mutate data.

## Honesty / safety requirements
- This ZIP has not been connected to the user's live Neon or Vercel accounts. No live data count is certified here.
- Do not run destructive migration, table truncation, key deletion, or broad sync against production.
- Do not include `.env` or credentials in the returned archive. Use environment variables and `.env.example` only.
- Return a changed-file summary, test logs, unresolved blockers, and a fresh ZIP. Never label the system production-ready if any required test is unrun or failing.
