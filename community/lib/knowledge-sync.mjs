// Zero-dependency Knowledge Catalogue (Guild-Build/bunker) & Guild Guides Markdown parser
// and idempotent sync engine for BuildGuild · The Hearth.
// Keeps Git repositories as the single authoring source of truth while syncing KNs and guides
// into Hearth posts with preserved votes, bookmarks, views, Collection snapshots, and replies.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { extractInlineRefs, slugify } from './core.mjs';

const TAG_RE = /^[a-z0-9][a-z0-9-]{0,29}$/;

const DOMAIN_TAG_RULES = [
  ['hooks', /\b(hook|guard|pretooluse|posttooluse|deny rule|permission)\b/i],
  ['cost', /\b(cost|token|price|bill|spend|budget|economics|tax|cache)\b/i],
  ['compaction', /\b(compact|compaction|size cap|truncat)\b/i],
  ['context', /\b(context|memory|recall|index line|resident|load)\b/i],
  ['effort', /\b(effort|thinking|xhigh|medium|high effort)\b/i],
  ['models', /\b(opus|sonnet|haiku|codex|claude|model)\b/i],
  ['handoff', /\b(handoff|handover|obligation|delegate|delegation)\b/i],
  ['governance', /\b(governance|constitution|authority|consent|order|correction)\b/i],
  ['orchestration', /\b(orchestrat|subagent|fleet|swarm|worker|factory|team)\b/i],
  ['skills', /\b(skill|playbook|prompt|instruction|card)\b/i],
  ['config', /\b(setting|config|schema|plugin|harness)\b/i],
  ['trials', /\b(trial|bench|benchmark|measur|audit|stage|grade|tier)\b/i],
];

function stripQuotes(s) {
  const v = String(s || '').trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).trim();
  }
  return v;
}

export function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { frontmatter: {}, body: text.trim() };

  const fm = {};
  const lines = m[1].split(/\r?\n/);
  let currentListKey = null;
  for (const line of lines) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && currentListKey) {
      fm[currentListKey].push(stripQuotes(listItem[1]));
      continue;
    }
    const kv = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();
    currentListKey = null;
    if (val === '') {
      fm[key] = [];
      currentListKey = key;
    } else if (val.startsWith('[') && val.endsWith(']')) {
      fm[key] = val.slice(1, -1).split(',').map(stripQuotes).filter(Boolean);
    } else {
      fm[key] = stripQuotes(val);
    }
  }
  return { frontmatter: fm, body: m[2].trim() };
}

function extractLeadingH1(body) {
  const lines = String(body || '').split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i < lines.length && /^#\s+(.+)$/.test(lines[i])) {
    const h1 = lines[i].replace(/^#\s+/, '').trim();
    const rest = lines.slice(i + 1).join('\n').trim();
    return { h1, body: rest || body };
  }
  return { h1: '', body: String(body || '').trim() };
}

function normalizeStage(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^measured\b/i.test(s)) return 'Measured';
  if (/^built\b/i.test(s)) return 'Built';
  if (/^read\b/i.test(s)) return 'Read';
  if (/^ready\b/i.test(s)) return 'Ready';
  if (/^canon\b/i.test(s)) return 'Canon';
  if (/^draft\b/i.test(s)) return 'Draft';
  return s.split(/[;,.]/)[0].trim().slice(0, 24);
}

export function parseBunkerCatalogue(bunkerDir) {
  const map = new Map();
  const file = join(resolve(bunkerDir), 'catalogue', 'J-blogpost.md');
  if (!existsSync(file)) return map;
  const raw = readFileSync(file, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cols = line.split('|').slice(1, -1).map(c => c.trim());
    if (cols.length < 3) continue;
    const idMatch = /\b(KN-\d+)\b/i.exec(cols[0]);
    if (!idMatch) continue;
    const id = idMatch[1].toUpperCase();
    map.set(id, {
      id,
      name: cols[1] || '',
      stage: normalizeStage(cols[2] || ''),
      evidence: cols[3] || '',
    });
  }
  return map;
}

function inferTags(baseTags, text, maxTags = 6) {
  const out = [];
  const push = t => {
    const clean = String(t || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
    if (clean && TAG_RE.test(clean) && !out.includes(clean)) out.push(clean);
  };
  for (const t of baseTags) push(t);
  for (const [tag, re] of DOMAIN_TAG_RULES) {
    if (out.length >= maxTags) break;
    if (re.test(text)) push(tag);
  }
  return out.slice(0, Math.min(10, maxTags));
}

function computeSourceHash(item) {
  return createHash('sha256').update(JSON.stringify({
    source_id: item.source_id,
    source_kind: item.source_kind,
    source_stage: item.source_stage,
    source_digest: item.source_digest,
    source_url: item.source_url,
    source_version: item.source_version,
    title: item.title,
    body: item.body,
    tags: item.tags,
    refs: item.refs,
  })).digest('hex');
}

function isDraftStatus(status) {
  const s = String(status || '').trim();
  if (!s) return false;
  if (/^(ready|published|approved)$/i.test(s)) return false;
  return /draft|not published|wip|internal/i.test(s);
}

function versionFromMeta(fm, filename) {
  const fmVer = Number(fm.version);
  const fileVer = /-v(\d+)\.md$/i.exec(filename);
  const fNum = fileVer ? Number(fileVer[1]) : 1;
  return Math.max(1, Number.isSafeInteger(fmVer) && fmVer > 0 ? fmVer : 1, Number.isSafeInteger(fNum) && fNum > 0 ? fNum : 1);
}

/**
 * Loads Knowledge Notes (KN-*) from a Guild-Build/bunker repository checkout.
 * Deduplicates multi-version KN files by picking the highest eligible version per KN ID.
 */
export function loadBunkerKnowledge(bunkerDir, {
  includeDrafts = false,
  repoBlobBase = 'https://github.com/Guild-Build/bunker/blob/main/knowledge/',
} = {}) {
  const rootDir = resolve(bunkerDir);
  const knDir = existsSync(join(rootDir, 'knowledge')) ? join(rootDir, 'knowledge') : rootDir;
  if (!existsSync(knDir)) return { items: [], skippedDrafts: 0 };

  const catalogue = parseBunkerCatalogue(rootDir);
  const files = readdirSync(knDir).filter(f => f.endsWith('.md')).sort();
  const candidatesById = new Map();
  let skippedDrafts = 0;

  for (const filename of files) {
    const full = join(knDir, filename);
    const raw = readFileSync(full, 'utf8');
    const { frontmatter: fm, body: rawBody } = parseFrontmatter(raw);
    const idMatch = /^(KN-\d+)/i.exec(String(fm.id || filename));
    if (!idMatch) continue;
    const knId = idMatch[1].toUpperCase();
    const draft = isDraftStatus(fm.status);
    if (draft && !includeDrafts) {
      skippedDrafts++;
      continue;
    }
    const ver = versionFromMeta(fm, filename);
    const prev = candidatesById.get(knId);
    if (!prev || ver > prev.ver || (ver === prev.ver && !draft && prev.draft)) {
      candidatesById.set(knId, { knId, filename, full, fm, rawBody, ver, draft });
    }
  }

  const items = [];
  const sorted = [...candidatesById.values()].sort((a, b) => {
    const na = Number(a.knId.slice(3)) || 0;
    const nb = Number(b.knId.slice(3)) || 0;
    return na - nb || a.knId.localeCompare(b.knId);
  });

  // Preserve intuitive ordering (newest/higher KN number slightly newer timestamp if no published date).
  const baseMs = Date.parse('2026-10-01T12:00:00.000Z');
  for (let idx = 0; idx < sorted.length; idx++) {
    const { knId, filename, full, fm, rawBody, ver, draft } = sorted[idx];
    const { h1, body } = extractLeadingH1(rawBody);
    const title = (h1 || fm.title || knId).trim().slice(0, 180);
    const digest = String(fm.digest || '').trim().slice(0, 1000);
    const cat = catalogue.get(knId);
    const stage = draft
      ? 'Draft'
      : (cat?.stage || (/^ready$/i.test(String(fm.status || '')) ? 'Ready' : 'Measured'));
    const stageTag = stage.toLowerCase() === 'measured' ? 'measured' : stage.toLowerCase() === 'built' ? 'field-case' : stage.toLowerCase();
    const extraTags = Array.isArray(fm.tags) ? fm.tags : [];
    const tags = inferTags(['kn', stageTag, ...extraTags], `${title} ${digest} ${fm.title || ''}`, 6);
    const refs = extractInlineRefs(body).slice(0, 10);
    const mtimeIso = (() => {
      try {
        if (fm.published && Number.isFinite(Date.parse(fm.published))) return new Date(fm.published).toISOString();
        const knNum = Number(knId.slice(3)) || idx + 1;
        return new Date(baseMs + knNum * 86400000).toISOString();
      } catch {
        return new Date(statSync(full).mtimeMs).toISOString();
      }
    })();

    const item = {
      source_id: knId,
      source_kind: 'kn',
      source_stage: stage,
      source_digest: digest,
      source_url: repoBlobBase ? repoBlobBase + encodeURIComponent(filename) : '',
      source_version: ver,
      title,
      body: body || digest || title,
      tags,
      refs,
      published_at: mtimeIso,
    };
    item.source_hash = computeSourceHash(item);
    items.push(item);
  }

  return { items, skippedDrafts };
}

/**
 * Loads curated BuildGuild Hearth Guides (vendor/guild/guides/*.md format).
 */
export function loadGuildGuides(guidesDir, {
  siteOrigin = 'https://buildguild.gg',
} = {}) {
  const dir = resolve(guidesDir);
  if (!existsSync(dir)) return { items: [] };
  const files = readdirSync(dir).filter(f => f.endsWith('.md')).sort();
  const items = [];

  for (const filename of files) {
    const raw = readFileSync(join(dir, filename), 'utf8');
    const { frontmatter: fm, body: rawBody } = parseFrontmatter(raw);
    const slug = slugify(basename(filename, '.md'));
    const section = String(fm.section || 'guild').trim().toLowerCase();
    const { h1, body } = extractLeadingH1(rawBody);
    const title = String(fm.title || h1 || slug).trim().slice(0, 180);
    const digest = String(fm.digest || '').trim().slice(0, 1000);
    const isMeasured = section === 'measured';
    const isSeason = section === 'seasons' || section === 'season';
    const sourceKind = isMeasured ? 'kn' : 'guide';
    const sourceId = fm.sourceId
      ? String(fm.sourceId).trim().toUpperCase()
      : `${sourceKind === 'kn' ? 'KN' : 'GUIDE'}:${slug}`.slice(0, 64);
    const stage = isMeasured ? 'Measured' : isSeason ? 'Season' : 'Canon';
    const fmTags = Array.isArray(fm.tags) ? fm.tags : (typeof fm.tags === 'string' ? fm.tags.split(',') : []);
    const baseTags = [
      sourceKind === 'kn' ? 'kn' : 'guide',
      ...(isSeason ? ['season-notes'] : []),
      ...fmTags,
    ];
    const tags = inferTags(baseTags, `${title} ${digest}`, 6);
    const refs = extractInlineRefs(body).slice(0, 10);
    const publishedAt = fm.published && Number.isFinite(Date.parse(fm.published))
      ? new Date(fm.published).toISOString()
      : new Date().toISOString();

    const item = {
      source_id: sourceId,
      source_kind: sourceKind,
      source_stage: stage,
      source_digest: digest,
      source_url: `${siteOrigin.replace(/\/$/, '')}/guides/${slug}/`,
      source_version: Math.max(1, Number(fm.version) || 1),
      title,
      body: body || digest || title,
      tags,
      refs,
      published_at: publishedAt,
    };
    item.source_hash = computeSourceHash(item);
    items.push(item);
  }

  return { items };
}

export async function syncKnowledgeToStore(store, items, { dryRun = false } = {}) {
  const summary = { created: 0, updated: 0, unchanged: 0, total: items.length, results: [] };
  for (const item of items) {
    if (dryRun) {
      summary.results.push({ action: 'dry-run', source_id: item.source_id, source_kind: item.source_kind, stage: item.source_stage, title: item.title });
      continue;
    }
    const res = await store.rpc('maintenance', { op: 'sync_knowledge', args: item }, null, true);
    if (res.action === 'created') summary.created++;
    else if (res.action === 'updated') summary.updated++;
    else summary.unchanged++;
    summary.results.push(res);
  }
  return summary;
}
