# DIT Stores — Launch Checklist

## Completed and live-verified (no action needed)
- [x] Six Neon databases exist and connect (neondb + 5 module/shared DBs) — health endpoint reports 6/6 healthy.
- [x] Module APIs deployed and authenticated; RBAC enforced server-side.
- [x] Unauthenticated full-store dump retired (410); keyed reads session-gated.
- [x] Server-side bcrypt auth with rate limiting; insecure browser login fallbacks removed.
- [x] S3 upload/download hardened with ownership metadata, allowlists, size caps, opaque keys.
- [x] Migration POST disabled (423) to protect records; unique guards prevent duplicate data.
- [x] Vercel production deployment READY with zero build errors; all 12 functions within Hobby limit.
- [x] 14/14 live endpoint/security tests passed (login, whoami, health, module reads, 401s, logout revocation).

## Owner actions in Neon / Vercel / GitHub
- [ ] Approve or reject `dit_shared` as the sixth infrastructure database.
- [ ] Rotate shared credentials: Neon DB password (`npg_…`), Neon API keys (`napi_…`), Vercel tokens (`vcp_…`), GitHub token (`ghp_…`), S3 credential (`nsk_live_…`).
- [ ] Log in once in the browser after this deploy to establish the secure session token.
- [ ] Walk through each module page in the browser (clothing, pay-stores, jobcards, personnel, inventories) and confirm saves/loads render correctly.
- [ ] Configure scheduled Neon backups for each of the six databases and prove one restore.
- [ ] Optionally set `INITAL_ADMIN_PASSWORD` (16+ chars) only if users table is ever empty.

## Future code-side work (not blocking internal use)
- [ ] Browser-automation test suite for module CRUD flows.
- [ ] Resumable dry-run migration endpoint per MIGRATION-RECONCILIATION-PLAN.md before any future bulk migration.
- [ ] Tighten CORS from `*` to explicit origin(s) via `ALLOWED_ORIGIN` env var on all module APIs.
