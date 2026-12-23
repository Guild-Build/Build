# Migrating The Hearth (`community/`) to `Guild-Build/Guild`

This module was intentionally engineered with **zero imports outside `community/`** and zero npm dependencies so it can be relocated cleanly from `Guild-Build/Build/community/` into `Guild-Build/Guild/hearth/` as a single directory move when the team is ready.

## Recommended Ecosystem Split

| Repository | Role | License | Contents |
|---|---|---|---|
| **`Guild-Build/Guild`** | Knowledge, community, governance (**The Hearth**) | Prose `CC BY 4.0`, code `hearth/LICENSE` = `Apache-2.0` | `guides/*.md`, `oaths.md`, `code-of-conduct.md`, `governance/`, and `hearth/` (moved from `Build/community/`) |
| **`Guild-Build/Build`** | Agent craft, CLI, bundles, trials, evidence (**The Forge & Proving Grounds**) | `Apache-2.0` | `cli/buildguild.mjs`, `bundles/hearth-companion/` (`hearth-capture`, `hearth-apply`, `hearth-client`), `content/{builds,modules,trials,seasons,evidence}` |
| **`Guild-Build/buildguild`** | Production site & reverse proxy | Private | Consumes `vendor/guild/` and `vendor/build/` as git submodules; proxies `/blog/*` and `/hearth` to `vendor/guild/hearth/` |

## Migration Checklist (Single PR per Repo)

1. **In `Guild-Build/Guild`**:
   - Copy `Build/community/` → `Guild/hearth/` (preserving git history if desired via `git subtree` or clean commit).
   - Add `hearth/LICENSE` containing the Apache-2.0 license text so executable app code is cleanly Apache-2.0 while `guides/*.md`, `oaths.md`, and `code-of-conduct.md` stay CC BY 4.0.
   - Add a CI workflow `.github/workflows/hearth.yml` running `node --test --test-concurrency=1 hearth/test/*.test.mjs`.
   - Sync `Guild`'s own guides automatically via `node hearth/scripts/sync-knowledge.mjs --guides ./guides` (and `--bunker <path>` in release/operator sync for private `Guild-Build/bunker` KNs).
   - Point `CATALOG_DIR` at `../build/content` (in `buildguild`'s `vendor/` layout) so Referenced BuildGuild Record cards and Equip & Verify commands resolve `Build`'s catalog read-only.
2. **In `Guild-Build/Build`**:
   - Keep `bundles/hearth-companion/`, `content/builds/hearth-companion.json`, `content/modules/{skill/hearth-capture,skill/hearth-apply,tool/hearth-client}.json`, and `tests/hearth-companion.test.mjs` permanently in `Build`.
   - Remove `community/` once `Guild/hearth/` is live and update root `README.md` to point to `Guild-Build/Guild/hearth/`.
3. **In `Guild-Build/buildguild`**:
   - Update `git submodule update --remote vendor/guild vendor/build`.
   - Proxy `/blog` and `/blog/*` (plus `/hearth` `301 -> /blog`) to the Hearth container (`vendor/guild/hearth/Dockerfile`).
