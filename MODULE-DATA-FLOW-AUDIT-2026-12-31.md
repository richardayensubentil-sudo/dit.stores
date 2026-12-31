# DIT Stores — Module Read/Write Audit and Handoff

Date: 2026-12-31

## What was changed in this pass

- `dit-module-client.js`: module-owned keys no longer fall back to stale browser/local storage when the module API read fails; failure is surfaced as a module-load error. Module-owned writes now use only their module API (not a duplicate generic-storage write), and the returned promise now represents the module sync for Clothing, Pay Stores, Job Cards and Personnel.
- `pay-stores.html`: waits for the authoritative Pay Stores API state before loading registries and displays a blocking error if the database cannot be read.
- `jobscard.html`: waits for authoritative Job Cards state before reading page data and displays a blocking error if unavailable.
- `personnel.html`: waits for authoritative Personnel state before reading page data and displays a blocking error if unavailable.
- Clothing already had a prefetch-before-initialization gate in the supplied project; retained it.
- Inventory continues to use its inventory-owned Neon storage API and compare-and-set write path; it is not routed through the four module sync APIs.
- Reports uses `/api/reports` aggregation and must be validated against all five source databases.

## Current read/write map (code-level, not live Neon verification)

| Module | Page | Intended authoritative source | Read path | Write path | Assessment |
|---|---|---|---|---|---|
| Inventory | `inventories.html` | Inventory Neon DB via `api/storage.js` | `neon-storage.js` server fetch | `api/storage.js` with revision/CAS support where used | Separate legacy key-value design; audit every handler for awaited writes and error rollback |
| Clothing | `clothing.html` | `dit_clothing` | `/api/clothing/state` via module client | `/api/clothing/sync` | Prefetch gate present; API sync has multi-step delete/reinsert/update behavior requiring transaction/reconciliation review |
| Pay Stores | `pay-stores.html` | `dit_paystores` | `/api/paystores/state` via module client | `/api/paystores/sync` | Prefetch gate added; sync deletes absent rows/registries and needs transactional safeguards |
| Job Cards | `jobscard.html` | `dit_jobcards` | `/api/jobcards/state` via module client | `/api/jobcards/sync` | Prefetch gate added; sync deletes absent normalized rows and needs transactional safeguards |
| Personnel | `personnel.html` | `dit_personnel` | `/api/personnel/state` via module client | `/api/personnel/sync` | Prefetch gate added; sync can delete records listed as removed and needs explicit, audited delete semantics |
| Reports | `reports.html` | Five operational DBs | `/api/reports/stats` and `/api/reports` | Read-only aggregation | Verify partial-source failures are visibly reported, not presented as complete reports |

## Critical findings that must be fixed before production

1. **Full-snapshot sync is not a safe general mutation protocol yet.** The module sync handlers perform several SQL statements and some delete rows absent from the submitted snapshot. They must be wrapped in database transactions where supported, validate complete snapshots and version/revision, and return confirmed affected counts. A partial or stale browser snapshot must never delete valid records.
2. **The adapter's UI calls are not uniformly awaited.** Search each module's add/edit/delete/import/bulk-delete/attachment handlers. Every user-visible success toast/modal close must wait for server confirmation. On failure, restore the last server-confirmed state and show an actionable error.
3. **Inventory remains on the key-value API.** Verify `/api/storage` enforces authentication and inventory-only key allowlisting for every method; verify CAS and all inventory operations against Neon. Do not migrate it casually because inventory contains the original source records.
4. **Personnel auxiliary keys need complete parity.** Verify notification queue, removed personnel, custom arms/categories, cell directory and activity data are read from/written to the intended endpoints. Do not silently keep sensitive personnel data in a generic key-value store.
5. **Object storage must be audited independently.** Confirm authentication, role/module authorization, owner checks, safe object keys, size/type limits, and signed download authorization in `api/s3-storage.js`.
6. **Reports must report source health per database.** If one source DB fails, show a partial/incomplete report and identify the unavailable module; do not silently convert query errors into zero records.
7. **Schema creation at request time:** Review `ensureSchema` usage and move schema changes to controlled deployment migrations. Ordinary read endpoints should be read-only.
8. **Cross-database consistency:** No distributed transaction exists across the separate Neon databases. Use durable outbox/event records, idempotency keys and reconciliation jobs for cross-module workflows.
9. **Security:** Review wildcard CORS, all RBAC checks, ownership checks, session validation, audit logging, file upload validation, and secrets handling. Never include `.env` in release archives.

## Files not removed

Historical update notes, migration plans, audit reports and launch checklists were retained because they document previous repairs and data-safety decisions. They are not runtime dependencies, but deleting them would remove useful provenance. `package-lock.json`, `package.json`, `vercel.json`, `eslint.config.mjs`, `.env.example`, CSS, shared client scripts and API files are required or operationally useful and were retained. No unverified file was deleted merely because its name looked temporary.

## Verification performed

- Static syntax checks are to be run on all standalone JS/MJS and extracted inline HTML scripts in this release.
- JSON parsing checks for package and deployment manifests.
- No live Neon credentials or database were accessed; no live writes, deletions, migrations, uploads or deployment were performed.
- Therefore this archive is an audited integration candidate, **not a certified production release** until the live/staging tests in the handoff pass.
