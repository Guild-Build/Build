# BuildGuild Community Blog — Finalized Design Specification

This document specifies the finalized architecture, data model, security boundaries, and mounting contract for the **Blog** feature of the `community/` module in [Guild-Build/Build](https://github.com/Guild-Build/Build) (consumed by [Guild-Build/buildguild](https://github.com/Guild-Build/buildguild) via `vendor/build/community/`).

It evolves and finalizes the `Guild-Build/buildguild` `bb/blog` local candidate into an open-source, zero-dependency, mount-ready module.

---

## 1. Module Placement and Architectural Principles

1. **Self-contained inside `Guild-Build/Build`**: Everything needed to run, test, migrate, and deploy the Community Blog lives under `community/`. It never imports files outside `community/` so `Guild-Build/Build` remains a standalone Apache-2.0 public repository.
2. **Zero external npm dependencies**: Pure Node 22.13+ built-ins (`node:http`, `node:crypto`, `node:sqlite`, `node:fs/promises`, `node:test`) and standard Web APIs on the client. No framework, bundler, or third-party scripts/fonts.
3. **No coupling to Build tiers or billing**: Community votes, saves, follows, and editorial publication never grant a Build tier, medal, or billing entitlement. Build tiers remain strictly computed from accepted trial evidence records in `content/evidence/`.
4. **Synced BuildGuild visual shell**: The module bundles exact SHA-256-verified copies of `buildguild.gg`'s Modernist stylesheet (`site.css`), self-hosted Archivo & JetBrains Mono fonts, Night/Day theme script (`theme.js`), crest pair, referenced runes, and isolated menu/theme/keyboard/code-copy controls (`site-controls.js`), tracked in [`ASSET-PROVENANCE.json`](ASSET-PROVENANCE.json).

---

## 2. Product Model & Core Blog Features

### 2.1 Unified Guildhall Identity: **The Hearth** (Knowledge + Community)

**The Hearth** merges BuildGuild's curated knowledge layer (Knowledge Notes `KN-*` from `Guild-Build/bunker` and Guild Guides from `Guild-Build/Guild`) with community Field Notes, Season Notes, Assays & Q&A, and Hall Discussions under one collision-free mount path (`/blog`, with `/hearth` redirecting `301 -> /blog`), keeping the main site navbar at 4 guildhalls (*The Hearth*, *The Forge*, *Proving Grounds*, *Raid Finder*) plus *Downloads* and *Plans*:

| Lane | DB `kind` / `source_kind` | Rune | Authorship & Publishing | Special capabilities |
|---|---|---|---|---|
| **Knowledge (KN)** | `article` / `kn` | `r-book` | Git-synced (`Guild-Build/bunker/knowledge/KN-*.md` via `scripts/sync-knowledge.mjs`) | `KN-XX` badge, stage chip (`Measured`/`Built`/`Read`), reader-first digest callout, `+4 FP` grounded/measured bonus, open community replies |
| **Guild Guides** | `article` / `guide` | `r-flamekeeper` | Git-synced (`guides/*.md` via `scripts/sync-knowledge.mjs`) | Canonical `/guides/<slug>/` link, `Canon Guide` chip, `+4 FP` grounded/measured bonus, collectible & discussable |
| **Field & Season Notes** | `article` / `community` | `r-spark` | Member draft + `editor`/`admin` review | Auto Table of Contents (`>= 2` headings), `BlogPosting` JSON-LD, scheduled publication, composer templates |
| **Assays & Q&A** | `question` + `answer` | `r-lens` / `r-anvil` | Direct member publish | Accepts `answer` children, author can accept/clear one answer, `QAPage` JSON-LD |
| **Hall Discussions** | `discussion` / `community` | `r-party` | Direct member publish | Threaded replies, `DiscussionForumPosting` JSON-LD |

### 2.1.3 Git-Authoritative Knowledge Sync (`lib/knowledge-sync.mjs`, `scripts/sync-knowledge.mjs`)

- Official KNs (`Guild-Build/bunker/knowledge/*.md`) and Guild Guides (`GUIDES_DIR`) remain Git-authoritative and are synced idempotently via `maintenance('sync_knowledge')` keyed by immutable `source_id`.
- Multi-version KN files (`-v2`, `-v3`, ...) resolve to the highest eligible version; `status: Draft for review, not published` files are skipped unless `--include-drafts` is passed.
- Re-syncing updated KN text bumps `version` and appends a `revisions` record **while preserving all existing votes, bookmarks, views, Forge Power, Living Collection snapshots, and community replies**. Web composer edits on synced entries (`source_id IS NOT NULL`) are refused (`403`).

### 2.1.4 Agent-Friendly Read/Capture Loop & Personal IP Protection

The Hearth pairs with the official Apache-2.0 **`hearth-companion`** plugin bundle in `Guild-Build/Build` (`bundles/hearth-companion/`) to support a safe two-way agent loop (**context → private draft** and **knowledge → local practice**):

- **Personal IP Ownership First**:
  - Authors retain 100% copyright (`copyright_holder`). New member drafts default to **`All-Rights-Reserved`** (`license` selectable per draft: `All-Rights-Reserved`, `CC-BY-4.0`, or `Apache-2.0`) plus an optional `ai_assisted` provenance badge.
  - Every public post exposes machine-readable `ip_rights` (`copyright_holder`, `license`, `redistribution_allowed`, `ai_training_allowed`, `attribution_required`) in YAML frontmatter, Agent JSON responses, and Schema.org JSON-LD (`copyrightHolder`, `license`).
- **Private-Draft-Only Personal Agent Tokens (`bg_pat_...`)**:
  - Members mint and revoke named tokens in `/blog/settings` (`GET/POST /blog/api/tokens`, `POST /blog/api/tokens/revoke`, max 10 active, default 90-day expiry, SHA-256 HMAC hashed in `agent_tokens`, auto-revoked on suspension or account deletion).
  - Scopes are strictly enforced as `['read', 'draft:write']`. `POST /blog/api/agent/drafts` can **only** create or update a **`private` draft** — agents can never publish publicly, vote, comment, moderate, or delete.
- **Defense-in-Depth Secret & Leak Guard (`lib/ip-guard.mjs`)**:
  - Both `bundles/hearth-companion/scripts/ip-guard.mjs` (locally before upload) and `POST /blog/api/agent/drafts` (server-side) refuse drafts containing credentials, API keys, private keys, or Hearth tokens (`422`), and surface advisories for local home paths, emails, private IPs, and oversized code blocks.
- **Token-Efficient Agent Endpoints**:
  - `GET /blog/<id>/<slug>.md` (and `Accept: text/markdown` on canonical URLs) — clean YAML-frontmatter Markdown with IP rights, cited records, Equip & Verify commands, and replies.
  - `GET /blog/api/agent/posts/<id-or-KN-XX>`, `GET /blog/api/agent/draw`, `GET /blog/api/agent/feed` — compact JSON with `md_url` and `ip_rights`.
- **Portability to `Guild-Build/Guild`**: See [`GUILD-MIGRATION.md`](GUILD-MIGRATION.md) for relocating this self-contained module into `Guild-Build/Guild/hearth/` while keeping `bundles/hearth-companion/` inside `Guild-Build/Build`.

### 2.1.1 Record-Grounded Writing (`refs`, Equip & Verify, Cite This)

To differentiate BuildGuild's Chronicle from opinion-driven blogs and forums:

- **Typed Record Citations (`refs`)**: Drafts, posts, and revisions store up to 10 validated BuildGuild record references (`build:<slug>`, `trial:<slug>`, `module:<type>/<slug>`, `season:<slug>`), and Markdown supports inline `[[build:<slug>]]` / `[[trial:<slug>]]` / `[[module:<type>/<slug>]]` / `[[season:<slug>]]` links (outside code blocks/spans).
- **Read-only Catalog Loader (`lib/catalog.mjs`)**: Reads `CATALOG_DIR` (default sibling `../content` inside `Guild-Build/Build`) and degrades cleanly to an empty catalog if absent. Never invents or hand-computes Build tiers or scores.
- **Claim Transparency Badges**: Posts referencing real BuildGuild records display `Cites N records`; unlinked articles/discussions display `Field hypothesis`. Feed views support `?ref=<ref>` ("all Chronicle notes citing this build/trial/module") and `?cited=1` ("Grounded only").
- **Equip & Verify Strip**: Posts citing guild builds or trials automatically render copyable `claude plugin install <slug>@buildguild` and `node cli/buildguild.mjs test ...` commands plus direct links to `buildguild.gg` build sheets and `Fork in Planner`.
- **Cite This & Composer Templates**: Every root entry includes a copyable plain-text + Markdown `Cite this entry` box; `/blog/new` offers structured Chronicle starter templates (*Field Note (Measured)*, *Trial Postmortem*, *Season Note*, *Assay Request*, *Blank*) plus a catalog record picker (`/blog/api/catalog`) and live 4-pip Grounding HUD.
- **Keyboard Ergonomics**: Guarded single-key shortcuts (`D` draw a dispatch, `J`/`K` next/prev card or reply, `Enter` open focused card, `/` focus search, `N` new post, `T` Night/Day, `?` help dialog) respecting `bg-keys`.

### 2.1.2 Forge Draw, Forge Power Rarity & Living Collection

To solve landing-page overload without turning the Chronicle into an algorithmic infinite-scroll feed, `/blog` leads with a pull-based **Forge Draw** stage backed by transparent, living rarity tiers:

- **Forge Draw (`GET /blog/api/query?op=draw`)**: Supports both **Single Draw (`count=1`)** and **3-Card Forge Pack (`count=3`)** across selectable pools (`all`, `notes`, `assay`, `hall`, `grounded`). Uses weighted sampling without replacement (`lib/rarity.mjs`), avoids repeating posts seen in the current session (`exclude=...`) with automatic cycle reset when exhausted, and works both anonymously and signed in (boosting uncollected cards for signed-in members).
- **Transparent Forge Power (`FP`) & 5-Tier Rarity**: Deterministic across PostgreSQL, SQLite, and client (`lib/rarity.mjs`):
  - Formula: `max(0, score) × 3 + saves × 4 + replies × 2 + answers × 4 + (has refs ? 4 : 0) + (accepted answer ? 3 : 0) + min(8, floor(log2(views + 1)))`.
  - Tiers: **Common** (`0–4 FP`), **Rare** (`5–11 FP`), **Epic** (`12–24 FP`), **Legendary** (`25–49 FP`), **Mythic** (`50+ FP`).
  - Unique views are deduplicated in memory per visitor+post (1-hour TTL, bounded map) on canonical `GET /blog/<id>/<slug>` requests only (`HEAD` and `301` redirects never count).
  - Strictly governs Chronicle card rarity only — never grants Build tiers, medals, or billing entitlements.
- **Living Collection Vault (`/blog/collection`, `op=collection`)**: Any bookmark (`save`), upvote (`vote = 1`), reply (`comment`), or answer automatically collects the root post into `collections`, snapshotting `(collected_fp, collected_rarity)` at first interaction. As other guild members interact with that post over time, its live FP and rarity upgrade automatically — surfacing **Early Spotter `↑ Ascended`** badges in the member's Collection Vault (and firing live in-place ascension reveals directly on drawn cards when an interaction crosses a threshold). `/blog/saved` remains available for raw saved bookmarks.

### 2.2 Canonical URLs, Discovery, and SEO

- Every post maintains a deterministic ASCII slug derived from its title (`private.slugify(title)` in PostgreSQL; `slugify(title)` in JS/SQLite, max 80 chars, fallback `post`).
- Canonical URL format: `/blog/<id>/<slug>`.
- Requests to `/blog/<id>` or `/blog/<id>/<outdated-slug>` return HTTP `301` to `/blog/<id>/<current-slug>` (preserving query parameters such as `?offset=20`) **only for visible posts**; hidden or nonexistent posts return `404` without leaking slugs.
- `/blog/tag/<tag>` returns HTTP `301` to `/blog?tag=<tag>`.
- **Syndication & Discovery** (unauthenticated, non-personalized, `Cache-Control: public, max-age=300`):
  - `GET /blog/feed.xml` — Atom 1.0 (supports `?kind=` and `?tag=`)
  - `GET /blog/rss.xml` — RSS 2.0 (supports `?kind=` and `?tag=`)
  - `GET /blog/feed.json` — JSON Feed 1.1 (supports `?kind=` and `?tag=`)
  - `GET /blog/sitemap.xml` — Sitemap 0.9 covering `/blog` and canonical visible root posts
  - `GET /blog/llms.txt` — plain-text agent/LLM index mirroring `buildguild.gg/llms.txt`
  - `GET /blog/api/catalog` — compact read-only BuildGuild catalog JSON for the composer record picker
- **Structured metadata**: Every rendered page sets `<link rel="canonical">`, `<meta name="description">`, OpenGraph (`og:*`, `article:*`), Twitter summary card, alternate feed links, and escaped JSON-LD (`Blog`, `BlogPosting`, `QAPage`, `DiscussionForumPosting`, `ProfilePage`). Filtered views, private workspaces, and deleted profiles set `<meta name="robots" content="noindex">`.

### 2.3 Safe Rich Markdown

Shared verbatim between server rendering and browser preview (`lib/core.mjs`):
- Supported constructs: ATX headings (`#`–`####` shifted to `h2`–`h5` with deterministic unique anchor IDs), paragraphs, bold (`**`), italic (`*`), strikethrough (`~~`), inline code spans (lifted before inline formatting so code stays literal), fenced code blocks with safe language tag (`language-[a-z0-9_-]+`) and accessible `Copy` button, unordered/ordered lists, blockquotes, pipe tables (inside `.table-wrap`), horizontal rules, and restricted links (`[label](https://...)` with `rel="nofollow ugc noreferrer"`).
- Hard security invariants: raw HTML is always escaped; `javascript:`, `data:`, `http:`, quotes, angle brackets, and arbitrary embedded images are never rendered.
- Derived utilities: `extractHeadings()` (for Article Table of Contents), `excerpt()`, and `readingTime()`.

### 2.4 Authoring, Editorial Review, Scheduling, and Revisions

```
draft_create ──► [private] ──(submit)──► [submitted] ──(reject + review_note)──► [rejected]
                    │                         │                                       │
                    ├──(draft_save)───────────┴──────────(draft_save)─────────────────┘
                    │                         │
                    ├──(schedule)─────────────┴──(schedule)──► [scheduled] ──(unschedule)──► [private]
                    │                                               │
                    └──(publish*)────────────────(publish)──► [published] ◄──(maintenance publish_due)
```

- `*` Direct publish/schedule is permitted to the author for `question`, `answer`, and `discussion`; `article` and cross-author publication require `editor` or `admin`.
- **Optimistic concurrency**: Every draft edit, state transition, comment edit/withdraw, and profile update carries an expected `version`; stale writes fail with `409`.
- **Client editor safety (`public/app.mjs`)**: Debounced autosave starts after the first explicit save; final actions (`submit`, `publish`, `schedule`, `reject`) lock controls, drain any in-flight save, verify generation equality before dispatching, preserve tab-local `sessionStorage` recovery on failure, and offer a plain-text download.
- **Edits to published posts**: Creating an edit opens a separate draft pinned to `base_version`. Public readers continue seeing the last published snapshot until the edit publishes; stale edits fail with `409`. Every publication writes a snapshot to `revisions` (visible to the post author via Publication history while the post remains visible).
- **Scheduled publication**: Requires a future UTC timestamp (within 365 days), stores `scheduled_for` and `scheduled_by`, and is promoted atomically by `api.maintenance('publish_due')` (run on a schedule via `scripts/maintenance.mjs`, plus throttled checks on public feed/admin reads). If an author is suspended/deleted or a target post became locked/stale before the scheduled time, that draft transitions cleanly to `rejected` with an audit entry (`schedule_failed`) rather than blocking the queue.

### 2.5 Subscriptions, Notifications, Moderation, and Account Lifecycle

- **Author & tag subscriptions**: Members can follow/unfollow other members (`follow_author`) and tags (`follow_tag`), filter `/blog?following=1` to followed authors/tags, and receive deduplicated in-app notifications when new root posts publish.
- **Notifications**: Unread count badge in the account bar, individual `read_notification`, bulk `read_all_notifications`, and automatic projection filtering so hidden threads never leak into notifications or saves.
- **Role separation**:
  - `member`: author drafts, publish Q&A/discussions/answers, comment, vote (never on own content), save, watch, follow, report, export data, delete own account.
  - `editor`: review, publish, schedule, or return submitted drafts. No moderation or suspension powers.
  - `moderator`: hide/restore posts & replies, lock/unlock threads, scoped pins (`home`, `tag`, `thread`) with optional expiry, resolve reports, suspend/unsuspend `member` accounts (never staff), view audit log. No editorial publication powers.
  - `admin`: combines `editor` and `moderator`. Role grants are operator-only SQL; never self-service.
- **Data export & self-service account deletion**:
  - `GET /blog/api/export` downloads the member's own profile, drafts, posts, comments, saves, watches, subscriptions, and notifications as JSON (never tokens, CSRF secrets, or other members' private data).
  - `delete_account` (members only; requires exact case-sensitive `confirm_login` matching `me.login`): tombstones the member (`name = 'Former member'`, `bio = ''`, `website = ''`, `activity = false`, `notifications = false`, `deleted_at = now()`), immediately revokes all sessions, clears private drafts/saves/watches/follows/notifications, and preserves public post/comment referential integrity and audit records. Signing in again later restores the account with clean defaults.

---

## 3. Dual Storage & Closed-RPC Architecture

The HTTP layer communicates exclusively through four RPC entry points via `lib/storage.mjs`:

1. `query(op, args)` — public (`bg_public`) and authenticated (`bg_user`) read projections.
2. `command(op, args, key)` — authenticated (`bg_user`) atomic, idempotent, rate-limited mutations.
3. `session(op, args)` — auth-role-only (`bg_auth`) session lifecycle (`create`, `lookup`, `delete`).
4. `maintenance(op, args)` — auth-role-only (`bg_auth`) background tasks (`publish_due`, `cleanup`).

### 3.1 Production Backend: PostgreSQL 17 + PostgREST 14

- All tables live in schema `private` with `REVOKE ALL` from `PUBLIC`, `bg_public`, `bg_user`, and `bg_auth`.
- PostgREST exposes only schema `api`. The Node server signs 60-second HS256 internal JWTs (`bg_public`, `bg_user` with `sub`, or `bg_auth`); browsers never see JWT signing material or supply actor IDs.
- Forward-only SHA-256-verified transactional migrations:
  - `migrations/001_core.sql` — baseline tables, triggers, indexes, closed-RPC functions.
  - `migrations/002_publication_policy.sql` — publication history, scoped pin ordering, suspended-author guard.
  - `migrations/003_blog_core_features.sql` — canonical slugs, scheduled drafts + review notes, author/tag follows, unread counts, bulk read, data export, self-service account deletion, sitemap/tags queries, and `api.maintenance`.
  - `migrations/004_guild_chronicle.sql` — first-class BuildGuild record citations (`refs`) on posts, drafts, and revisions, plus `?ref=` and `?cited=1` feed filtering.
  - `migrations/005_forge_draw_collection.sql` — deduplicated `views` counter, `private.collections` Early Spotter snapshots, deterministic Forge Power & rarity functions, `draw` / `collection` queries, `stats.by_rarity`, and `maintenance('record_view')`.
  - `migrations/006_hearth_knowledge.sql` — `source_id`/`source_kind`/`source_stage`/`source_digest`/`source_url`/`source_version`/`source_hash` columns on `private.posts`, `+4 FP` grounded/measured bonus for KNs & guides, `pool=kn|guides` Hearth Draw pools, web-edit guard trigger on synced posts, and idempotent `maintenance('sync_knowledge')`.
  - `migrations/007_agent_ip_tokens.sql` — Personal IP `license` (`All-Rights-Reserved` default, `CC-BY-4.0`, `Apache-2.0`) and `ai_assisted` provenance on posts/drafts/revisions, plus `private.agent_tokens` (`read`, `draft:write` only) and auto-revocation trigger on member suspension/deletion.
- Domain writes acquire `pg_advisory_xact_lock(7291029)` for deterministic ordering and full rollback on rejected writes.

### 3.2 Zero-Docker Local & CI Backend: Built-in Node SQLite (`lib/sqlite-store.mjs`)

- Uses Node's native `node:sqlite` (`DatabaseSync`) with `PRAGMA foreign_keys = ON`, `WAL` mode for file persistence, and `BEGIN IMMEDIATE` serialized transactions.
- Implements the exact same RPC surface, validation constraints, error codes, idempotency receipts, rate limiting, and maintenance operations as PostgreSQL.
- Enables instant zero-Docker developer setup (`node scripts/demo.mjs start`) and full integration testing in `Guild-Build/Build` CI (`node --test community/test/*.test.mjs`).
- `validateConfig()` strictly rejects `STORAGE_BACKEND=sqlite` in `production` mode so production always runs on PostgreSQL + PostgREST.

---

## 4. Collision-Free `/blog/*` Mount Seam & Auth Bridge

To mount safely on `https://buildguild.gg` without colliding with `buildguild.gg`'s existing static assets (`/assets/*`), Pages Functions (`/api/*`, `/api/auth/*`, `/api/health`), or member pages (`/m/*`, `/me`), **every** community endpoint is namespaced under `/blog`:

| Route group | Paths | Notes |
|---|---|---|
| Public pages | `/blog`, `/blog/<id>/<slug>`, `/blog/tag/<tag>`, `/blog/member/<id>` | `/` redirects `303 -> /blog` in standalone mode |
| Feeds & discovery | `/blog/feed.xml`, `/blog/rss.xml`, `/blog/feed.json`, `/blog/sitemap.xml`, `/blog/llms.txt` | Public `max-age=300` |
| Workspaces | `/blog/new`, `/blog/draft/<id>`, `/blog/collection`, `/blog/writing`, `/blog/saved`, `/blog/notifications`, `/blog/settings`, `/blog/admin` | Authenticated, `noindex` |
| Static assets | `/blog/assets/*` | Explicit allowlist in `lib/static-assets.mjs` |
| API | `/blog/api/catalog`, `/blog/api/session`, `/blog/api/query`, `/blog/api/command`, `/blog/api/export` | `no-store` (except `/blog/api/catalog` `max-age=300`); commands require Origin + CSRF + Idempotency-Key |
| Auth | `/blog/auth/login`, `/blog/auth/callback`, `/blog/auth/logout`, `/blog/auth/demo` (dev-only) | GitHub OAuth PKCE S256; `__Host-bg_community` cookie (`Path=/; Secure; HttpOnly; SameSite=Lax`) |
| Health | `/blog/health` (plus `/health` internal container probe) | Runs live DB query; returns `{ status, mode, backend }` |

### 4.1 Future SSO Bridge (`lib/auth-bridge.mjs`)

- Default mode is `disabled` (fail-closed): only the community app's own server-side sessions are accepted.
- Optional `signed-cookie` mode verifies a `buildguild.gg` `<session-id>.<hmac-sha256>` cookie using constant-time comparison and delegates to an audited server-side session resolver callback. Raw browser headers, emails, or unverified IDs are never trusted.

---

## 5. Security Controls & Explicit Non-Goals

- **Transport & Proxy**: Exact `Host === origin.host` enforcement; any `Forwarded` or `X-Forwarded-*` header is rejected with `403`. Reverse proxy terminates TLS and forwards the canonical `Host`.
- **Input bounds**: 4096-byte URL limit (`414`), 150,000-byte raw JSON body ceiling (`413`), fatal single-pass UTF-8 decoding (`400` on malformed sequences across arbitrary TCP chunk boundaries), 128 KiB post body, 16 KiB reply body.
- **CSP**: `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`.
- **Rate limits**: 600 POST/auth requests/minute per socket address in Node; 120 commands/minute per member in SQL.
- **Explicit boundaries (deferred to separate authorization)**: binary media/avatar uploads, outbound email delivery, realtime WebSockets, distributed multi-node OAuth state store, and automated appeal workflows.
