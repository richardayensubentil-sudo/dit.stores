# Database Health and Performance Update — 31 December 2026

## Implemented in this package
- Dashboard database health now polls every 5 seconds, with manual refresh, focus/visibility refresh, and refresh after confirmed writes from same or other tabs.
- Health requests bypass browser caches and include a cache-busting query. A failed refresh displays an error rather than presenting stale counts as current.
- Clothing health now reads the live record count directly from Neon `app_storage` key `military_clothing_db_v6`, the key currently used by `clothing.html`.
- The separate `clothing_records` table count remains visible as `legacyClothingTableRecords`, so stale normalized-table rows are not confused with live UI records.
- `neon-storage.js` broadcasts a refresh event only after the API confirms a PUT or DELETE; optimistic local cache updates do not trigger it.
- AI handoff instructions updated with required delete/import durability, reconciliation, concurrency and performance tests.

## Important limitations
- No live Neon query was executed in this repair environment. The live count will be confirmed after deployment when an administrator opens the dashboard.
- This does not migrate the clothing module from key-value storage to the normalized clothing API. That requires a safe, resumable data reconciliation and coordinated UI rewrite.
- Five-second polling is near-live, not a guarantee of instantaneous updates. It is deliberately not one-second polling because every check currently queries multiple independent databases and excessive polling can increase Neon load.
- Upload throughput and full application performance require testing against the deployed Neon and object-storage services with realistic files and concurrent users.
