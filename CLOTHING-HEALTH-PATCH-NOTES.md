# Clothing health card patch notes — 31 December 2026

- Fixed `backingModule` scope in `api/admin/db-health.js` so database failures can be returned as structured per-database errors rather than causing a secondary ReferenceError.
- Kept the live legacy app_storage clothing counts and separately added a count from the new normalized Clothing database. The two values are intentionally distinct because the current UI is not integrated with `/api/clothing`.
- Reworked dashboard detail rows into concise labels and responsive fixed-layout table cells to prevent the Clothing card overflowing/clipping.
- Five-second server refresh remains enabled with `cache: no-store`.

No live Neon query or deployment was run. See `CLOTHING-HEALTH-CARD-AND-UI-INTEGRATION-HANDOFF.md` for the outstanding critical work.
