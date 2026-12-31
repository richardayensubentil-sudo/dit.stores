# Database Health Card regression fix

The previous second and third packages regressed the corrected card UI by replacing `dit-db-health.js` with a generic `Object.entries()` renderer and removing fixed table layout/overflow wrapping. This package restores the corrected renderer from the first (visually correct) package.

The Clothing page now uses `/api/clothing` backed by `CLOTHING_DATABASE_URL`; therefore the health endpoint now queries `clothing_records`, `clothing_issues`, and `clothing_receipts` from the same `dit_clothing` database. It no longer counts legacy `app_storage` keys for Clothing. Counts are read-only and refreshed by the dashboard every five seconds with `cache: no-store`.

Do not replace `dit-db-health.js` with a generic details renderer or remove the fixed table layout/overflow wrapping. Do not point Clothing health counts at the inventory database. If the Clothing schema is unavailable, show the card as Error rather than falling back to legacy counts.

This is a code-level correction only. Live Neon counts, role access, and browser layout still require deployment/staging verification.
