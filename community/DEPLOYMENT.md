# Deployment & Operator Handoff — BuildGuild Community Blog

## 1. Runtime & Qualification Checklist

1. **Production stack**: Node 22.13+ (tested on Node 24/26, `Dockerfile` uses `node:24.14.1-alpine`), PostgreSQL 17 (`postgres:17-alpine`, pinned digest in `compose.production.yaml`), PostgREST 14.17 (pinned digest). Production mode enforces `STORAGE_BACKEND=postgres` and refuses `sqlite` or `--demo`.
2. **Pre-launch operator gates**:
   - Independent exact-head code review and passing `node scripts/ci.mjs --postgres` on an authorized Docker CI runner.
   - Real browser, keyboard, zoom, and mobile visual acceptance (HTTP/source tests do not replace rendered-browser QA).
   - Real GitHub OAuth app registration and end-to-end login/callback/logout/rename verification.
   - Provisioned secrets, TLS termination, encrypted off-host PostgreSQL backup schedule, and fresh-cluster restore rehearsal.
   - Recurring schedule for `node scripts/maintenance.mjs` (publishes due scheduled drafts and purges expired sessions/receipts/rate rows).

## 2. Topology & Collision-Free `/blog/*` Mount Seam

1. **Topology**: `HTTPS reverse proxy -> Node app (127.0.0.1:55840) -> private PostgREST (api:3000) -> private PostgreSQL (db:5432)`. Only the reverse proxy is publicly reachable.
2. **Host & Proxy headers**:
   - Set `PUBLIC_ORIGIN` to the exact HTTPS public origin without path or trailing slash (e.g. `https://buildguild.gg`).
   - Preserve the canonical `Host` header to Node and strip `Forwarded` and all `X-Forwarded-*` headers at the proxy edge; Node rejects forwarding headers with `403`.
   - Enforce request-body limits (`>= 150 KiB`, e.g. `256 KiB`) and timeouts at the proxy.
3. **Mounting on `https://buildguild.gg`**:
   - Every community endpoint is scoped under `/blog` so it does not collide with `buildguild.gg`'s `/assets/*`, `/api/*`, `/api/auth/*`, `/api/health`, `/m/*`, or `/me`:
     - Proxy `/blog` and `/blog/*` to `http://127.0.0.1:55840`.
     - That single prefix covers public pages, feeds & discovery (`/blog/feed.xml`, `/blog/rss.xml`, `/blog/feed.json`, `/blog/sitemap.xml`, `/blog/llms.txt`), scoped assets (`/blog/assets/*`), API (`/blog/api/*`), OAuth (`/blog/auth/*`), and internal health (`/blog/health`, keep internal or rate-limited).
   - Optional: mount `Guild-Build/Build`'s `content/` folder read-only and set `CATALOG_DIR=/path/to/content` so Referenced BuildGuild Record cards, Season stamps, and Equip & Verify commands stay synced with accepted catalog records.
   - Preserve exact MIME types and binary bytes for `/blog/assets/fonts/*.woff2` and SVG crests/runes.
4. **Session boundary & SSO bridge**:
   - By default, Community manages its own server-side 8-hour sessions via `__Host-bg_community` (`HttpOnly; SameSite=Lax; Path=/; Secure`).
   - Do not cross-write between PostgreSQL and `buildguild.gg`'s D1 database.
   - `lib/auth-bridge.mjs` provides a fail-closed seam for future single-session integration (`signed-cookie` mode requires an explicit server-side session lookup callback and `>= 32`-byte HMAC secret).

## 3. Secrets & Authentication

1. Provision fresh random hex values via your secret manager:
   - `DB_PASSWORD`, `API_PASSWORD`
   - `JWT_SECRET` (`>= 32` random bytes)
   - `SESSION_SECRET` (`>= 32` random bytes)
2. Register an owner-approved GitHub OAuth app with callback URL exactly `${PUBLIC_ORIGIN}/blog/auth/callback` and supply `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
3. Never promote `.local/config.json`, demo SQLite files, or `seed.sql` to production.
4. **Staff bootstrap (operator-only SQL)**: after the real member signs in once and you verify their numeric GitHub ID out of band:
   ```sql
   BEGIN;
   UPDATE private.members SET role = 'admin' WHERE id = <verified_numeric_id> AND NOT suspended AND deleted_at IS NULL;
   COMMIT;
   ```
   Record the grant in the operator log. Role changes are never exposed to self-service APIs.

## 4. Provision, Migrate, Start

1. Start only `db` using `compose.production.yaml` with externally provided secrets. Do **not** run `seed.sql` in production.
2. Apply migrations `migrations/001_core.sql`, `002_publication_policy.sql`, `003_blog_core_features.sql`, `004_guild_chronicle.sql`, `005_forge_draw_collection.sql`, `006_hearth_knowledge.sql`, and `007_agent_ip_tokens.sql` in lexical order via `psql -v ON_ERROR_STOP=1` as the schema owner, recording each filename and SHA-256 in `private.schema_migrations` inside the same transaction. Never edit an already-applied migration.
   - Optional knowledge sync: after starting `api`, run `node scripts/sync-knowledge.mjs --production --bunker <path> [--guides <path>]` (or trigger from your release pipeline) to idempotently upsert published KNs and Guild Guides into The Hearth while preserving community interactions.
3. Create the PostgREST login role with zero table/schema ownership:
   ```sql
   CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '<API_PASSWORD>';
   GRANT bg_public, bg_user, bg_auth TO authenticator;
   ```
4. Start `api`, run `NOTIFY pgrst, 'reload schema';`, then build and start `app`.
5. Verify readiness over the controlled internal network:
   ```sh
   curl -fsS -H "Host: buildguild.gg" http://127.0.0.1:55840/blog/health
   ```
6. Schedule `node scripts/maintenance.mjs` every 1–5 minutes (e.g. systemd timer or cron) with production env vars so scheduled drafts publish promptly and expired sessions/receipts/rate rows are pruned (`RECEIPT_RETENTION_DAYS`, default 30).

## 5. Backup, Restore & Retention

1. Run encrypted, off-host `pg_dump` backups on a regular schedule. Backups contain private drafts, revisions, session hashes, CSRF tokens, reports, receipts, and member settings — never treat them as public artifacts.
2. Rehearse full new-cluster recovery (schema migrations + role grants + data restore) before production launch.
3. Never use `docker compose down -v` against a retained database. Never overwrite the live database during a rollback; restore into an isolated database, verify snapshots, then cut over under operator approval.

## 6. Capacity & Policy Defaults

- Write serialization uses a transaction-level advisory lock (`7291029`) for strict policy/visibility consistency.
- Bounds: API page max 50, feed offset max 10,000, post source max 128 KiB, reply max 16 KiB, HTTP JSON body max 150,000 bytes, staff queues max 50, sitemap max 1,000 URLs.
- Rate limits: 600 POST/auth requests/min per socket in Node (behind a single proxy this is a shared bucket; add per-client edge rate limiting at the proxy) + 120 commands/min per member in SQL.
- Self-service account deletion is available to `member` accounts; staff accounts require operator demotion first.
