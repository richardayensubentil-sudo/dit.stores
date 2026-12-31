# DIT Stores — repair status and handoff

Date: 2026-12-31

## What this package includes

- Carries forward the previous targeted fixes for the dashboard authentication/health check, 401-versus-503 distinction, read-only database health, removal of the browser-side default admin record, and safer first-admin bootstrap.
- Excludes the populated `.env`; `.env.example` is included instead.
- **New safety fix:** disables `POST /api/migrate` with HTTP 423 and `writesPerformed: false`. The legacy migration implementation is retained only as commented reference. This prevents the known unreliable migration from writing partial/inaccurate results into the new databases. `GET /api/migrate/status` remains available to inspect source-key metadata for an authenticated administrator.
- Adds `AI-CONTINUATION-PRODUCTION-REPAIR-INSTRUCTIONS.md`, a detailed handoff prompt for the next coding AI to continue from this exact project and complete the remaining engineering work.

## What is not fixed and must not be represented as fixed

1. `api/storage.js` remains a legacy unauthenticated generic endpoint; operational pages still call it through `neon-storage.js`. It needs coordinated page/API migration. A quick auth wrapper would break current clients.
2. `api/s3-storage.js` still needs authentication, module permissions, ownership metadata, key restrictions, content validation, and size limits.
3. The five operational HTML pages and reports are not yet fully wired to the new module APIs. Legacy storage calls remain in multiple pages.
4. Migration is intentionally blocked, not completed. A new dry-run/resumable/reconciled migration must be implemented and tested on a restored staging copy.
5. The six configured DB connections (five operational + shared) have not been verified against the user's active Neon branch. The owner must confirm the intended physical DB count before changing architecture.
6. No live Neon/Vercel access, live writes, staging integration, full browser test, or backup restore test was performed in this environment.
7. Existing deployed accounts are not changed by source-code edits. Review and reset any account that may have used an exposed/published default credential.

## Static verification performed for this handoff

- `node --check api/migrate.js` passed after adding the migration safety gate.
- Previous archive static checks remain documented in `REPAIR-AUDIT-2026-12-31.md`: 21 standalone JS/MJS syntax checks and 31 inline HTML script checks passed; package/vercel JSON parsed.
- These checks do not certify runtime behaviour or production readiness.

## Release status

**NOT PRODUCTION READY. DO NOT DEPLOY THIS PACKAGE AS A COMPLETED PRODUCTION RELEASE.**

The ZIP is the latest safe repair/handoff package. It is deliberately more conservative: it prevents the known unsafe migration from running, but it does not pretend the remaining security and integration work has been completed.


## Additional dashboard health correction
The dashboard previously counted `clothing_records` in the separate clothing database, but the current Clothing Management page persists its records in Neon `app_storage` through `/api/storage` using key `military_clothing_db_v6` on the inventory database. The health endpoint now counts the `records` array from that exact Neon key, plus issue/receipt arrays from their corresponding keys. Dashboard polling is now every 5 seconds with `cache: no-store`, overlap protection, and a refresh when the tab becomes visible. This fixes the known source mismatch in code; staging verification against a safe Neon test database is still required.
