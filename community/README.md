# BuildGuild Community Blog

The open-source Community Blog module of [BuildGuild](https://buildguild.gg/) inside `Guild-Build/Build`.

- **Architecture & full spec**: see [`DESIGN.md`](DESIGN.md).
- **Production deployment & operator handoff**: see [`DEPLOYMENT.md`](DEPLOYMENT.md).
- **Moving The Hearth to `Guild-Build/Guild`**: see [`GUILD-MIGRATION.md`](GUILD-MIGRATION.md).
- **Agent Companion Plugin (`Build`)**: see [`../bundles/hearth-companion/`](../bundles/hearth-companion/README.md) (`hearth-capture` + `hearth-apply` skills and `hearth-client.mjs` / `ip-guard.mjs`).
- **Zero npm dependencies**: Node 22.13+ built-ins only (`node:http`, `node:crypto`, `node:sqlite`, `node:test`).
- **Dual storage**:
  - **SQLite (`STORAGE_BACKEND=sqlite`)** — zero-Docker default for instant local development and `Build` CI.
  - **PostgreSQL 17 + PostgREST 14 (`STORAGE_BACKEND=postgres`)** — closed-RPC production backend with transactional SHA-256 migrations.
- **Collision-free mount seam**: every route, API, auth endpoint, feed, and asset is scoped under `/blog/*` so `buildguild.gg` can proxy `/blog` without colliding with existing Pages Functions or `/assets/*`.

## Quick start (zero Docker — SQLite)

Run from `community/`:

```sh
node scripts/demo.mjs start
node scripts/demo.mjs check
node scripts/ci.mjs
node scripts/demo.mjs stop
```

Open **http://127.0.0.1:55840/blog**.

In demo mode, a conspicuous banner lets you switch between five synthetic actors: River or Moss (`member`), Ellis (`editor`), Morgan (`moderator`), and Alex (`admin`). Demo mode is strictly loopback-only and refused in `NODE_ENV=production`.

## Quick start (PostgreSQL 17 + PostgREST 14 via Docker)

Requires Docker Engine + Compose v2+ with the pinned images in `compose.yaml`:

```sh
node scripts/demo.mjs start --backend postgres
node scripts/demo.mjs check
node scripts/ci.mjs --postgres
node scripts/demo.mjs stop --backend postgres
```

PostgreSQL is never host-published; PostgREST binds loopback-only on `127.0.0.1:55841`.

## Syncing Knowledge Notes (`Guild-Build/bunker`) & Guild Guides

Sync published/ready KNs from a local checkout of `Guild-Build/bunker` (and/or curated BuildGuild guides) into The Hearth without committing private content into `Guild-Build/Build`:

```sh
node scripts/sync-knowledge.mjs --bunker /path/to/bunker --dry-run
node scripts/sync-knowledge.mjs --bunker /path/to/bunker
node scripts/sync-knowledge.mjs --bunker /path/to/bunker --guides /path/to/guides
```

Re-running sync is idempotent: unchanged KNs are skipped, and updated KNs append a new revision while preserving all community votes, bookmarks, views, Forge Power, Collection entries, and replies.

## Core capabilities

1. **Unified *The Hearth* (Knowledge + Community)**: Merges curated **Knowledge Notes (`KN-*`)** from `Guild-Build/bunker` and **Guild Guides** with community **Field & Season Notes**, **Assays & Q&A**, and **Hall Discussions** under one 5-lane guildhall (`/blog`, with `/hearth` redirecting `301 -> /blog`).
2. **Hearth Draw & Living Collection**: Land on a pull-based **Hearth Draw** hero stage (`Draw 1 Card` or `Open 3-Card Pack`, shortcut `D`) with 3D card-flip reveals across selectable pools (*All Hearth*, *Knowledge (KN)*, *Guides*, *Field Notes*, *Assays & Q&A*, *Discussions*, *Grounded*). Every entry earns transparent **Forge Power (FP)** across 5 tiers (**Common → Rare → Epic → Legendary → Mythic**; KNs and Guides receive the `+4 FP` grounded/measured bonus) and enters **My Collection** (`/blog/collection`) automatically when you bookmark, mark useful, or reply — surfacing **Early Spotter `↑ Ascended`** upgrades over time.
3. **Record-grounded writing (`refs`)**: Attach or cite real BuildGuild catalog records (`build:*`, `trial:*`, `module:*`, `season:*` via composer picker or `[[build:runbook-first]]` Markdown syntax). Posts render deterministic **Referenced BuildGuild Records** cards + Record Linkage Flow SVG, `Cites N records` vs `Field hypothesis` badges, runnable **Equip & Verify** install/test commands, and a copyable **Cite this entry** box. Filter the feed by any record (`/blog?ref=build:runbook-first`) or Grounded-only (`/blog?cited=1`).
4. **Authoring, templates & editorial workflow**: Starter templates (*Field Note (Measured)*, *Trial Postmortem*, *Season Note*, *Assay Request*, *Blank*), live 4-pip Grounding HUD, private drafts with debounced autosave, tab-local recovery, plain-text export, and race-safe finalization. Questions, discussions, and answers publish directly; articles (Field Notes) require `editor`/`admin` approval (with editorial feedback notes on return).
5. **Scheduled publication & revisions**: Authorized drafts can be scheduled for a future UTC timestamp and promoted automatically via `scripts/maintenance.mjs` (`publish_due`). Editing a published post creates a separate draft preserving its `refs`; readers continue seeing the last published version while authors can inspect Publication history.
6. **Canonical URLs, safe rich Markdown, and discovery**: Canonical `/blog/<id>/<slug>` routes with `301` redirects from `/blog/<id>` or stale slugs; shared server/preview Markdown (headings with anchor IDs + article Table of Contents, lists, quotes, tables, fenced code blocks with `Copy` button, inline `[[...]]` citations, restricted `https://` links, raw HTML escaped); Atom 1.0 (`/blog/feed.xml`), RSS 2.0 (`/blog/rss.xml`), JSON Feed 1.1 (`/blog/feed.json`), XML Sitemap (`/blog/sitemap.xml`), `/blog/llms.txt`, `/blog/api/catalog`, OpenGraph, and JSON-LD.
7. **Community, moderation & data lifecycle**: Q&A answers with accepted answer, nested replies, voting (no self-votes), private saves + Living Collection, thread watches, author & tag subscriptions (`Following` feed), unread badge & bulk mark-read, reports, strict editor/moderator role separation, scoped pins with expiry, suspension, audit trail, authenticated JSON data export (`/blog/api/export`), and confirmed member account deletion (`delete_account`).

## Tests

From `community/`:

```sh
node --test --test-concurrency=1 test/*.test.mjs
```

From the `Build` repository root:

```sh
node --test community/test/*.test.mjs
```

All unit, security, UI provenance, editor-race, feeds/SEO, and SQLite end-to-end HTTP tests run with zero Docker and zero network access. `test/postgres-ci.test.mjs` runs automatically when `COMMUNITY_PG_CI=1` (invoked by `node scripts/ci.mjs --postgres`) and skips cleanly in Dockerless CI.
