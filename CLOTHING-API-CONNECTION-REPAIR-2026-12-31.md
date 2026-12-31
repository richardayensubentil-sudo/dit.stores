# Clothing API Connection Repair — 31 December 2026

## Changes in this package

1. `clothing.html` now waits for an authenticated, fresh `GET /api/clothing/state` before loading Clothing records/configuration. If the API/database cannot be reached, the page displays a blocking error and does not initialise from browser cache or write an empty state over the database.
2. `dit-module-client.js` has an explicit force-refresh method for module state. The Clothing page uses it at startup.
3. Clothing writes are routed to `POST /api/clothing/sync` and no longer also write to the legacy generic `/api/storage` endpoint. The adapter refuses Clothing writes if authoritative state has not loaded.
4. Clothing sync requests now return a promise, require a successful HTTP response and `{ ok: true }` confirmation, and reject on API/database failure rather than silently logging and pretending success. Rapid changes are coalesced over 200ms.
5. Clothing API state remains sourced from the `dit_clothing` database through `getClothingSql()`.

## Important limitations / next required work

- The page's existing UI save functions mostly call `memoryStore.setItem()` without awaiting its returned promise. The API adapter now returns a meaningful promise, but the AI must update all Clothing save/delete/import/restore actions to await it and show success only after confirmation. On failure, restore the last server-confirmed UI state and show an actionable error.
- Review `/api/clothing/sync` for transactionality and concurrency. It currently replaces issue/receipt collections and reconciles `clothing_records` from the submitted full snapshot. Implement one atomic transaction, stable event IDs, and optimistic revision/version checks before public launch. Do not run destructive migration against production until backed up and reconciled.
- Check that `ensureClothingSchema()` creates the unique constraints successfully in the deployed `dit_clothing` database; existing duplicate `svc_no` or `issue_key` values could make index creation fail.
- Test with a separate staging Neon branch/database: login, initial load, add, edit, delete one, delete all, receipts, issues, saved forms, import, export, backup restore, two concurrent sessions, API outage, expired session, and reload. Verify counts and exact records directly in Neon after every operation.
- The project ZIP does not prove live Neon credentials, Vercel environment variables, or production deployment. No live database was accessed or modified in this repair.

## Instructions for the coding AI

Continue from this exact package; do not revert the Clothing startup gate or route Clothing back through generic storage. Complete the UI promise handling described above, make `/api/clothing/sync` transactional and concurrency-safe, and reconcile dashboard health to the exact same authoritative `dit_clothing` data. Add automated tests for the scenarios above. Never display a successful save/delete message until Neon confirms the committed write. Preserve all existing records; back up and reconcile before any migration or cleanup. Return a complete ZIP and a factual test report distinguishing local tests from live staging tests. Do not claim production readiness without successful staging deployment and verified Neon read/write/restore tests.
