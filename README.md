# DIT Stores Inventory System

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to the Neon connection string. This is the only application-data storage backend.
3. Run `npm install` once.
4. Use `vercel dev` to preview the static pages and serverless API locally.

## Direct Neon connection

`pg.neon.tech` is not a complete Neon endpoint. Use the full `DATABASE_URL` from the Neon dashboard. In PowerShell, load the local value and connect without another password prompt:

```powershell
$env:DATABASE_URL = (Get-Content .env | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1) -replace '^DATABASE_URL=', ''
psql $env:DATABASE_URL
```

For repeated connections, store the credentials in your user's PostgreSQL password file instead of adding them to the repository. On Windows, use `%APPDATA%\postgresql\pgpass.conf` with one line in this format:

```text
host:5432:database:user:password
```

Neon requires SSL; keep `sslmode=require` in the connection settings.

The serverless API creates the `app_storage` table when it receives its first storage request. Keep `.env` private and configure the same variables in the hosting provider's environment settings; do not put database credentials in HTML or JavaScript files.

## Hosting

For Vercel, import this folder as a project and add `DATABASE_URL` under Project Settings > Environment Variables. The static HTML pages are served from the project root and `/api/storage` is provided by `api/storage.js`. Vercel does not store application records locally.

## Storage model

The browser uses `/api/storage` as a small key/value API. Application records are serialized JSON values stored in the Neon `app_storage` table. The browser keeps only a temporary in-memory cache for the current page; it does not use `localStorage` or IndexedDB. Login state in `sessionStorage` is temporary session metadata, not application data.


## Consolidated update (11 December 2026)

This release consolidates the latest available Personnel fixes, the inventory brand/type update, and messaging updates. It includes:

- User-to-admin messaging for all ordinary accounts; users cannot address other ordinary users.
- Admin private messages to a selected account and broadcast announcements to all ordinary accounts, using the existing `dit_stores_users` account list.
- Admin replies remain attached to the originating user's message. User views are filtered to their own messages, direct messages, and announcements.
- Message controls and notifications load on the existing application modules that already include `message-admin.js`.
- An admin-only Clothing review queue for new Personnel Management submissions. Approval adds the person to the existing Clothing roster; the existing Personnel sync imports Clothing roster entries back into Personnel Management. Duplicate service numbers are checked before adding.
- Inventory brand detection from the existing brand catalogue, conservative migration of recognised legacy descriptions into the brand field, and category Types based on distinct recognised brands rather than item rows or quantities. Unknown descriptions are left unclassified instead of guessed.
- Existing Personnel presentation, search, modal, roster and parade fixes from the latest available Personnel release.

### Important operational notes

- The application continues to use its existing Neon-backed shared storage approach and schema. This release does not introduce a new normalized messaging database or server-side message authorization. The UI applies account-based routing, but a production-grade security boundary requires authenticated server-side authorization and concurrency-safe message records.
- The Clothing approval queue and messaging flows require testing against the live Neon/Vercel deployment with the actual admin and ordinary accounts. The ZIP has been checked for archive integrity and JavaScript syntax, but no live database or multi-account deployment test has been performed.
- Back up the live Neon database before deployment. Test with one admin and two ordinary test accounts before using the workflow with operational records.
