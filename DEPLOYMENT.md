# DIT Stores — Deployment Guide
## Five-Database Architecture

---

## 1. Architecture Overview

```
Vercel (serverless functions)
  ├── api/storage.js         → neondb         (Inventory — ORIGINAL DATABASE PRESERVED)
  ├── api/auth.js            → dit_shared     (Authentication & Sessions)
  ├── api/clothing.js        → dit_clothing   (Clothing Management)
  ├── api/paystores.js       → dit_paystores  (Pay Stores)
  ├── api/jobcards.js        → dit_jobcards   (Job Cards)
  ├── api/personnel.js       → dit_personnel  (Personnel Management)
  ├── api/messaging.js       → dit_shared     (Thread-based Messaging)
  ├── api/reports.js         → all 6 DBs      (Cross-module reporting)
  ├── api/admin/db-health.js → all 6 DBs      (Admin health checks)
  ├── api/migrate.js         → all 6 DBs      (One-shot safe migration)
  └── api/s3-storage.js      → Neon Object Storage (file uploads)

Neon Project: solitary-lab-72148543  (dit.stores)
Branch: br-young-math-b5xu10ew  (vercel-dev — active/live)
  ├── Database: neondb         → Inventory (original, preserved)
  ├── Database: dit_clothing   → Clothing records
  ├── Database: dit_paystores  → Pay store ledgers
  ├── Database: dit_jobcards   → Job cards & counters
  ├── Database: dit_personnel  → Personnel roster
  └── Database: dit_shared     → Users, sessions, messages, activity log
```

---

## 2. Environment Variables (Vercel)

All 6 have been set in Vercel project `dit-stores` (prj_gK75o0yTL1jyC60OUd6y8dQu4bxZ).

| Variable | Database | Status |
|---|---|---|
| `DATABASE_URL` | neondb (inventory) | ✅ Existing |
| `INVENTORY_DATABASE_URL` | neondb (inventory) | ✅ Set |
| `CLOTHING_DATABASE_URL` | dit_clothing | ✅ Set |
| `PAY_STORES_DATABASE_URL` | dit_paystores | ✅ Set |
| `JOBCARDS_DATABASE_URL` | dit_jobcards | ✅ Set |
| `PERSONNEL_DATABASE_URL` | dit_personnel | ✅ Set |
| `SHARED_DATABASE_URL` | dit_shared | ✅ Set |
| `NEON_API_KEY` | — | ✅ Existing |
| `AWS_ENDPOINT_URL_S3` | Neon Object Storage | ✅ Existing |
| `AWS_REGION` | Neon Object Storage | ✅ Existing |
| `AWS_ACCESS_KEY_ID` | Neon Object Storage | ✅ Existing |
| `AWS_SECRET_ACCESS_KEY` | Neon Object Storage | ✅ Existing |

---

## 3. Deployment Order

### Step 1 — Push to GitHub (you do this)
```bash
git add .
git commit -m "feat: five-database architecture, server-side auth, module APIs"
git push origin main
```
Vercel auto-deploys from main. The new env vars are already set.

### Step 2 — Verify schemas bootstrap
On first cold-start, `ensureSchema()` runs for each module and creates all tables
with `CREATE TABLE IF NOT EXISTS`. This is safe and idempotent.

Check health after deploy:
```
GET https://dit-stores.vercel.app/api/admin/db-health
Header: x-dit-session: <admin token>
```

### Step 3 — Run data migration (ONCE)
Login as admin, then:
```
POST https://dit-stores.vercel.app/api/migrate
Header: x-dit-session: <admin token>
```
Returns a migration report. Original records in `neondb.app_storage` are **preserved**.

Check migration status:
```
GET https://dit-stores.vercel.app/api/migrate/status
Header: x-dit-session: <admin token>
```

### Step 4 — Verify via admin panel
Navigate to `dashboard.html` → Database Health panel shows 6 cards.
All should show **● Healthy** with record counts.

---

## 4. New npm dependency

`bcryptjs` has been added to `package.json`.
Run `npm install` once to regenerate `package-lock.json` before pushing:
```bash
npm install
```

---

## 5. Authentication migration

### Before (insecure)
- Passwords stored in plaintext in `dit_stores_users` JSON blob in Neon
- Comparison done in browser JavaScript
- Session was just a `sessionStorage` string

### After (secure)
- Passwords hashed with bcrypt (12 rounds) in `dit_shared.users`
- Login hits `POST /api/auth` → returns session token
- Token stored in `sessionStorage` as `dit_session_token`
- Every protected API checks the token server-side via `requireAuth()`
- Admin actions require `requireAdmin()` — RBAC enforced server-side

### Password migration
When `/api/migrate` runs, all 3 existing plaintext passwords are automatically
hashed and stored in `dit_shared.users`. All 3 users are set to `force_pw_change = true`
so they are prompted to set a new password on first use.

Credentials after migration:
| User | Email | Temporary Password |
|---|---|---|
| ayensu (Admin) | — | original password (now hashed) |
| techcell (User) | — | original password (now hashed) |
| nsiah (User) | — | original password (now hashed) |

The fallback path in `index.html` still works against `app_storage` if the new
auth API hasn't been reached yet, so the system stays operational during transition.

---

## 6. API Reference

### Authentication
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/auth` | Login — `{identifier, password}` → `{token, user}` |
| `DELETE` | `/api/auth` | Logout |
| `GET` | `/api/auth` | Whoami (current user) |
| `POST` | `/api/auth/register` | Admin: create user |
| `PATCH` | `/api/auth/user` | Admin: update user |
| `PATCH` | `/api/auth/password` | Change own password |
| `GET` | `/api/auth/users` | Admin: list users |

### Module APIs (all require `x-dit-session` header)
| Endpoint | Database | Module |
|---|---|---|
| `/api/storage/*` | neondb | Inventory (backward compat) |
| `/api/personnel/*` | dit_personnel | Personnel |
| `/api/clothing/*` | dit_clothing | Clothing |
| `/api/paystores/*` | dit_paystores | Pay Stores |
| `/api/jobcards/*` | dit_jobcards | Job Cards |
| `/api/messaging/*` | dit_shared | Messaging |
| `/api/reports/*` | all 6 | Reports |
| `/api/admin/db-health` | all 6 | DB health (admin) |
| `/api/migrate` | all 6 | Migration (admin) |

---

## 7. Rollback Procedure

The original database (`neondb`) and all data in `app_storage` are **never deleted**.

To roll back to the pre-migration state:
1. The existing frontend pages (inventories.html, clothing.html, etc.) still use
   `neon-storage.js` → `/api/storage` → `neondb.app_storage`. They continue working.
2. Remove the new API route files and revert `vercel.json` to the original two routes.
3. `app_storage` is intact; no data is lost.

---

## 8. Checklist

- [ ] `npm install` run locally to add `bcryptjs`
- [ ] `git push origin main` to trigger Vercel deploy
- [ ] All 6 database health cards show ● Healthy
- [ ] `POST /api/migrate` run once and report reviewed
- [ ] Admin login tested through new server-side path
- [ ] User login tested through new server-side path
- [ ] Dashboard DB health panel visible for admin
- [ ] Personnel, Clothing, Pay Stores, Job Cards module APIs respond
- [ ] Reports endpoint returns data from all modules
- [ ] Original records in `app_storage` confirmed intact
