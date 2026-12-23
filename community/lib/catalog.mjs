// Read-only loader for BuildGuild catalog records (builds, trials, modules, seasons).
// Reads from `CATALOG_DIR` or sibling `../content` inside Guild-Build/Build when present,
// and gracefully falls back to an empty catalog when running completely standalone.
// Never invents or hand-computes Build tiers or trial scores.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractInlineRefs, normalizeRef } from './core.mjs';

const moduleRoot = fileURLToPath(new URL('../', import.meta.url));

function readJsonDir(dir) {
  if (!existsSync(dir)) return [];
  const items = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    try {
      items.push(JSON.parse(readFileSync(join(dir, name), 'utf8')));
    } catch {
      // Ignore unreadable/malformed record files rather than crashing startup.
    }
  }
  return items;
}

export function loadCatalog({ contentDir = process.env.CATALOG_DIR || resolve(moduleRoot, '../content') } = {}) {
  const seasons = new Map();
  const builds = new Map();
  const trials = new Map();
  const modules = new Map();

  if (contentDir && existsSync(contentDir)) {
    const seasonList = readJsonDir(join(contentDir, 'seasons'));
    const rankedSet = new Set();
    for (const s of seasonList) {
      if (!s?.slug) continue;
      for (const t of s.rankedTrials || []) rankedSet.add(t);
      seasons.set(s.slug, {
        ref: `season:${s.slug}`,
        type: 'season',
        slug: s.slug,
        name: s.name || s.slug,
        start: s.start || '',
        end: s.end || '',
        rankedTrials: Array.isArray(s.rankedTrials) ? s.rankedTrials : [],
        url: 'https://buildguild.gg/seasons/',
      });
    }

    for (const b of readJsonDir(join(contentDir, 'builds'))) {
      if (!b?.slug) continue;
      builds.set(b.slug, {
        ref: `build:${b.slug}`,
        type: 'build',
        slug: b.slug,
        name: b.name || b.slug,
        kind: b.kind || 'community',
        category: b.category || '',
        version: b.version || '',
        summary: b.summary || '',
        bundle: b.bundle || null,
        modules: Array.isArray(b.modules) ? b.modules : [],
        branches: Array.isArray(b.branches) ? b.branches : [],
        url: `https://buildguild.gg/builds/${b.slug}/`,
        plannerUrl: `https://buildguild.gg/planner/?from=${encodeURIComponent(b.slug)}`,
      });
    }

    for (const t of readJsonDir(join(contentDir, 'trials'))) {
      if (!t?.slug) continue;
      trials.set(t.slug, {
        ref: `trial:${t.slug}`,
        type: 'trial',
        slug: t.slug,
        name: t.name || t.slug,
        version: t.version || '',
        kind: t.kind || 'community',
        summary: t.summary || '',
        casesCount: Array.isArray(t.cases) ? t.cases.length : 0,
        ranked: rankedSet.has(t.slug),
        command: t.command || `node cli/buildguild.mjs test <build> --trial ${t.slug} --model claude-sonnet-5-5`,
        url: `https://buildguild.gg/trials/${t.slug}/`,
      });
    }

    const modRoot = join(contentDir, 'modules');
    if (existsSync(modRoot)) {
      for (const mtype of readdirSync(modRoot).sort()) {
        const sub = join(modRoot, mtype);
        for (const m of readJsonDir(sub)) {
          if (!m?.slug) continue;
          const key = `${mtype}/${m.slug}`;
          modules.set(key, {
            ref: `module:${key}`,
            type: 'module',
            moduleType: mtype,
            slug: m.slug,
            name: m.name || m.slug,
            status: m.status || 'available',
            summary: m.summary || '',
            bundle: m.bundle || null,
            url: `https://buildguild.gg/modules/${key}/`,
          });
        }
      }
    }
  }

  const activeSeason = [...seasons.values()].at(-1) || null;

  function resolveRef(raw) {
    const ref = normalizeRef(raw);
    if (!ref) return null;
    const [kind, target] = ref.split(':');
    if (kind === 'build') return builds.get(target) || null;
    if (kind === 'trial') return trials.get(target) || null;
    if (kind === 'module') return modules.get(target) || null;
    if (kind === 'season') return seasons.get(target) || null;
    return null;
  }

  function resolvePostRefs(post) {
    const combined = [...(post?.refs || []), ...extractInlineRefs(post?.body || '')];
    const seen = new Set();
    const resolved = [];
    for (const r of combined) {
      const clean = normalizeRef(r);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      const record = resolveRef(clean);
      if (record) resolved.push(record);
    }
    return resolved;
  }

  function equipCommands(resolvedRefs) {
    const buildRecs = resolvedRefs.filter(r => r.type === 'build' && r.bundle && r.kind !== 'baseline');
    const trialRecs = resolvedRefs.filter(r => r.type === 'trial');
    const lines = [];
    if (buildRecs.length) {
      lines.push('# Install cited guild build');
      lines.push('claude plugin marketplace add https://buildguild.gg/.claude-plugin/marketplace.json');
      for (const b of buildRecs.slice(0, 2)) {
        lines.push(`claude plugin install ${b.slug}@buildguild`);
      }
    }
    if (trialRecs.length) {
      const targetBuild = buildRecs[0]?.slug || '<build-slug>';
      lines.push('# Reproduce locally on the cited trial (from a Guild-Build/Build checkout)');
      for (const t of trialRecs.slice(0, 2)) {
        lines.push(`node cli/buildguild.mjs test ${targetBuild} --trial ${t.slug} --model claude-sonnet-5-5 --max-cost-usd 5`);
      }
    }
    return lines.join('\n');
  }

  function toPublicJSON() {
    return {
      season: activeSeason,
      builds: [...builds.values()].map(({ ref, slug, name, kind, category, version }) => ({ ref, slug, name, kind, category, version })),
      trials: [...trials.values()].map(({ ref, slug, name, version, ranked, casesCount }) => ({ ref, slug, name, version, ranked, casesCount })),
      modules: [...modules.values()].map(({ ref, moduleType, slug, name, status }) => ({ ref, moduleType, slug, name, status })),
    };
  }

  return {
    activeSeason,
    seasons,
    builds,
    trials,
    modules,
    resolveRef,
    resolvePostRefs,
    equipCommands,
    toPublicJSON,
  };
}
