# DIT Stores — focused production-readiness review

Review base: `DIT-Stores-Personnel-Action-Column-Fix.zip`

## Changes included in this update

1. **Personnel Add/Edit dialog layout**
   - Increased the dialog width while keeping it within the viewport.
   - Constrained the dialog to the viewport height.
   - Made the form area scroll internally, keeping the title/close control visible.
   - Kept the contact field and save/cancel controls inside the white dialog on short screens.
2. **Messaging notifications**
   - Admin inbox control is now available on module pages, not only the dashboard.
   - Admin receives an in-app toast when a new user message is detected.
   - Users receive an in-app toast when an administrator reply is detected.
   - Notifications are checked every four seconds while the page is open.
   - Polling refreshes only the message storage key rather than downloading every Neon key on each poll.

## Static checks performed

- JavaScript syntax checks passed for the standalone project JavaScript files.
- JavaScript syntax checks passed for all non-empty inline scripts extracted from the HTML pages.
- ZIP archive integrity check passed.
- These checks do not replace a browser test or a live Neon/Vercel integration test.

## Findings that remain production blockers

### Critical: Neon storage API has no server-side authentication
`api/storage.js` exposes full-keyspace reads (`GET /api/storage`) and keyed reads/writes/deletes without verifying a logged-in user or administrator on the server. CORS is also configured as `*`. Client-side role checks are not a security boundary. A user who can reach the API can bypass UI restrictions. Do not enable database-wide wipe/restore or consider the app production-secure until server-side authentication and authorization are implemented.

### Critical: Neon Object Storage route is not protected
`api/s3-storage.js` accepts uploads and signed-URL requests without checking user identity or role. The current package manifest also does not declare the AWS SDK packages imported by that route. Verify whether this route is used; if it is, add the required dependencies and server-side access control before production use.

### High: Messaging uses one shared JSON array
Messages and replies are stored as one JSON value under `dit_admin_messages`. Two people writing at nearly the same time can read the same old array and overwrite one another's updates. Polling improves notification speed but does not eliminate this write race. Reliable multi-user messaging should use separate database rows and transactional writes.

### High: Browser storage writes still use synchronous XHR
`neon-storage.js` uses synchronous XHR for first-load fallback and writes. This can freeze the browser during slow requests. The notification poll added here is asynchronous and fetches only the message key, but the rest of the storage client still needs a staged async migration.

### High: Compression does not automatically reclaim Neon storage
The current app stores JSON strings in `app_storage.storage_value`. PostgreSQL already applies TOAST storage compression where appropriate. Gzipping a backup file reduces the downloaded archive size, not live Neon usage. A real archive workflow needs a verified external archive, a restore-tested format, an explicit retention policy, and deletion of archived live records. Database row deletion may not immediately return all disk allocation until PostgreSQL vacuum/reclamation. Do not run a destructive compression/wipe operation on production data until authentication and restore validation are in place.

## Recommended next engineering phase

1. Implement server-side authentication and role checks for both administrator accounts and ordinary users.
2. Move messages to normalized message/reply/recipient records with atomic writes and unread state.
3. Convert the storage client to asynchronous operations with bounded retries and visible error handling.
4. Add storage metrics and a verified external backup/archive/restore workflow.
5. Only then add protected module purge and full reset operations with audit logs and two-step confirmation.
6. Test the full workflow against a staging Neon branch before deploying to the live branch.

## Scope limitation

This is a static code review and targeted front-end/messaging update. No production Neon database was modified, no live data was compressed or deleted, and no end-to-end browser test against the live Vercel deployment was performed.
