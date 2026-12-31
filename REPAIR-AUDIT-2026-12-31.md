# DIT Stores — Repair and Production Readiness Audit

Date: 2026-12-31

## Scope and safety

- Reviewed the uploaded project archive statically.
- Original uploaded archive was not modified.
- No live Neon, Vercel, or GitHub account was accessed.
- No production database migration or write was executed.
- Secret values from the populated `.env` file were not copied into this report or the repaired archive. The populated `.env` file is excluded from the repaired archive; configure secrets in the hosting provider and keep a private local copy outside source control.

## Repairs applied in this archive

1. Database health panel now validates the server-side session with `/api/auth` before requesting `/api/admin/db-health`.
2. Health panel distinguishes expired sessions, missing administrator privileges, and unavailable authentication service.
3. Health panel safely HTML-escapes error messages before rendering.
4. Session middleware now returns HTTP 503 when session verification infrastructure fails, rather than incorrectly reporting every infrastructure failure as HTTP 401.
5. `/api/auth` whoami endpoint also distinguishes service failure (503) from an expired/invalid session (401).
6. Client-side `DIT_AUTH.whoami()` preserves a potentially valid token during temporary server/network errors; it clears the session only for 401/403.
7. Database health checks are read-only. They no longer create/alter schemas as a side effect of opening the dashboard.
8. CORS preflight is handled before administrator authentication on the health endpoint.
9. Removed the published default administrator password from automatic bootstrap. Optional first-admin bootstrap now requires `INITIAL_ADMIN_PASSWORD` (16+ characters) supplied securely as a deployment environment variable.
10. Removed the browser-side hardcoded default administrator record.
11. User migration no longer assigns a shared known default password to legacy users whose password is missing; those accounts are skipped for controlled password recovery.
12. `.gitignore` now excludes `.env`, other `.env.*` files (except `.env.example`), Vercel local files and logs.
13. The populated `.env` file is not included in this repaired archive.

## Static checks performed

- `node --check` passed for all standalone `.js` and `.mjs` files.
- Node syntax checking passed for 31 non-empty inline scripts extracted from the HTML pages.
- `vercel.json` and `package.json` were parsed as JSON successfully.
- These are static checks only. They do not prove live deployment, browser behaviour, database connectivity, permissions, or production readiness.

## Critical blockers — not resolved by this repair pass

### A. Legacy storage API is unauthenticated

`api/storage.js` still permits unauthenticated full-store reads and keyed reads/writes/deletes. It must be secured together with every client that uses it. Simply adding authentication to this endpoint without migrating/updating the clients would break existing workflows, so this needs a coordinated change.

### B. Module pages still use legacy storage

`inventories.html`, `clothing.html`, `pay-stores.html`, `jobscard.html`, `personnel.html`, and `reports.html` still use `window.neonStorage` in operational flows. The new module APIs exist, but the pages have not been fully moved to those APIs. Do not claim the five-database architecture is fully integrated yet.

### C. Object storage is not protected

`api/s3-storage.js` has no authentication, authorization, user ownership checks, or sufficiently strict upload validation. Upload/download signing must be restricted before production use.

### D. Migration integrity is not proven

The migration has incomplete failure accounting and reconciliation. Some paths catch and ignore errors, and some counters represent attempts rather than confirmed inserts. It must be rewritten/tested with stable source IDs, unique constraints, resumable checkpoints, per-record outcomes, counts/checksums, and a verified backup/restore before use.

### E. Live environment remains unverified

The archive cannot establish whether six databases physically exist in the active Neon branch or whether Vercel has the correct environment variables. The live health panel must be checked after deployment. A successful health endpoint alone does not prove data migration correctness.

### F. Existing seeded account needs review

Removing the default password from source does not alter an account already created in the live database. Verify and reset any account that may have been created using the previously published default. Do not share its password or session token.

## Release decision

**NOT PRODUCTION READY — do not use this archive as final staff deployment.**

This archive contains targeted repairs for the reported database-health authentication error and removes several unsafe default-secret behaviours. The critical blockers above remain. A production release requires coordinated storage/API integration, object-storage authorization, migration reconciliation, live Neon/Vercel verification, and end-to-end tests using a safe staging copy.
