#!/usr/bin/env node
// Idempotent CLI to sync Knowledge Notes (Guild-Build/bunker) and/or BuildGuild Guides
// into The Hearth (SQLite locally or PostgreSQL + PostgREST in production).
// Usage:
//   node scripts/sync-knowledge.mjs --bunker /path/to/bunker [--guides /path/to/guides] [--include-drafts] [--dry-run]
import { resolve } from 'node:path';
import { config as loadLocalConfig } from './runtime.mjs';
import { validateConfig } from '../lib/core.mjs';
import { createStore } from '../lib/storage.mjs';
import { loadBunkerKnowledge, loadGuildGuides, syncKnowledgeToStore } from '../lib/knowledge-sync.mjs';

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : '';
}

const bunkerDir = argValue('--bunker') || process.env.BUNKER_DIR || '';
const guidesDir = argValue('--guides') || process.env.GUIDES_DIR || '';
const includeDrafts = process.argv.includes('--include-drafts');
const dryRun = process.argv.includes('--dry-run');
const prod = process.argv.includes('--production') || process.env.NODE_ENV === 'production';

if (!bunkerDir && !guidesDir) {
  console.error('Usage: node scripts/sync-knowledge.mjs --bunker <path> [--guides <path>] [--include-drafts] [--dry-run]');
  console.error('Or set BUNKER_DIR and/or GUIDES_DIR environment variables.');
  process.exit(2);
}

const collected = [];
let skippedDrafts = 0;

if (bunkerDir) {
  const b = loadBunkerKnowledge(resolve(bunkerDir), { includeDrafts });
  collected.push(...b.items);
  skippedDrafts += b.skippedDrafts;
}

if (guidesDir) {
  const g = loadGuildGuides(resolve(guidesDir));
  // If a guide shares a KN source_id already loaded from bunker, let bunker win (or deduplicate by source_id).
  const seen = new Set(collected.map(x => x.source_id));
  for (const item of g.items) {
    if (!seen.has(item.source_id)) {
      collected.push(item);
      seen.add(item.source_id);
    }
  }
}

let store = null;
try {
  if (!dryRun) {
    const rawConfig = prod
      ? {
          mode: 'production',
          nodeEnv: 'production',
          storageBackend: process.env.STORAGE_BACKEND || 'postgres',
          origin: process.env.PUBLIC_ORIGIN,
          api: process.env.POSTGREST_URL,
          jwtSecret: process.env.JWT_SECRET,
          sessionSecret: process.env.SESSION_SECRET,
          githubClientId: process.env.GITHUB_CLIENT_ID,
          githubClientSecret: process.env.GITHUB_CLIENT_SECRET,
        }
      : {
          ...await loadLocalConfig(),
          nodeEnv: process.env.NODE_ENV,
          ...(process.env.STORAGE_BACKEND ? { storageBackend: process.env.STORAGE_BACKEND } : {}),
        };
    store = createStore(validateConfig(rawConfig));
  }

  const res = await syncKnowledgeToStore(store, collected, { dryRun });
  console.log(JSON.stringify({
    ok: true,
    dryRun,
    includeDrafts,
    skippedDrafts,
    created: res.created,
    updated: res.updated,
    unchanged: res.unchanged,
    total: res.total,
    ...(dryRun ? { preview: res.results.slice(0, 10) } : {}),
  }, null, 2));
} finally {
  if (store) store.close();
}
