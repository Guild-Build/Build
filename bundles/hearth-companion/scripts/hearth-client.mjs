#!/usr/bin/env node
// Standalone zero-dependency BuildGuild Hearth Agent Client.
// Bridges local coding-agent sessions, BuildGuild CLI evidence records, and The Hearth API.
// Strictly private-draft-only on writes; runs local ip-guard.mjs before any network upload.
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redactLocalPaths, scanText } from './ip-guard.mjs';

const VALID_LICENSES = new Set(['All-Rights-Reserved', 'CC-BY-4.0', 'Apache-2.0']);

function argValue(args, flag, fallback = '') {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
}

function parseSimpleFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(raw || '').replace(/^\uFEFF/, ''));
  if (!m) return { fm: {}, body: String(raw || '').trim() };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const val = kv[2].trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      fm[kv[1]] = val.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else {
      fm[kv[1]] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { fm, body: m[2].trim() };
}

export function formatEvidenceSection(ev) {
  if (!ev || typeof ev !== 'object') return { markdown: '', refs: [] };
  const refs = [];
  if (typeof ev.build === 'string' && ev.build) refs.push(`build:${ev.build.toLowerCase()}`);
  if (typeof ev.trial === 'string' && ev.trial) refs.push(`trial:${ev.trial.toLowerCase()}`);
  const r = ev.results || {};
  const scorePct = typeof r.overallScore === 'number' ? `${(r.overallScore * 100).toFixed(1)}%` : 'n/a';
  const deltaStr = typeof r.meanDelta === 'number'
    ? `${r.meanDelta >= 0 ? '+' : ''}${(r.meanDelta * 100).toFixed(1)} pts`
    : 'n/a';
  const passed = r.casesPassed !== undefined && r.casesTotal !== undefined ? `${r.casesPassed}/${r.casesTotal}` : 'n/a';
  const cost = typeof ev.cost?.usd === 'number' ? `$${ev.cost.usd.toFixed(2)}` : 'n/a';
  const model = ev.environment?.model || ev.model || 'unspecified';
  const md = [
    '## BuildGuild Trial Evidence Summary',
    '',
    '| Field | Observed |',
    '|---|---|',
    `| Build | ${ev.build ? `\`[[build:${ev.build}]]\`` : 'n/a'} |`,
    `| Trial | ${ev.trial ? `\`[[trial:${ev.trial}]]\`${ev.trialVersion ? ` (v${ev.trialVersion})` : ''}` : 'n/a'} |`,
    `| Model | ${model} |`,
    `| Cases passed | ${passed} |`,
    `| Overall score | ${scorePct} |`,
    `| Delta vs. bare runtime | ${deltaStr} |`,
    `| Estimated cost | ${cost} |`,
  ].join('\n');
  return { markdown: md, refs };
}

export async function runClient(argv, env = process.env) {
  const [cmd, ...rest] = argv;
  const origin = (argValue(rest, '--origin') || env.BUILDGUILD_HEARTH_ORIGIN || 'https://buildguild.gg').replace(/\/$/, '');
  const token = env.BUILDGUILD_HEARTH_TOKEN || '';
  const authHeaders = token ? { authorization: `Bearer ${token}` } : {};

  if (!cmd || cmd === '--help' || cmd === '-h') {
    return {
      code: 0,
      output: [
        'Usage: node hearth-client.mjs <command> [options]',
        '',
        'Commands:',
        '  draw   [--pool all|kn|guides|notes|assay|hall|grounded] [--count 1|3]',
        '  get    <id|KN-XX|url> [--json|--md]',
        '  search <query> [--source kn|guide|community] [--tag <tag>]',
        '  draft  --file <draft.md> [--title <t>] [--kind article|question|discussion]',
        '         [--license All-Rights-Reserved|CC-BY-4.0|Apache-2.0]',
        '         [--tags a,b] [--refs build:foo,trial:bar] [--from-evidence evidence.json]',
        '         [--redact-paths] [--local-only <out.md>]',
        '',
        'Env: BUILDGUILD_HEARTH_ORIGIN (default https://buildguild.gg), BUILDGUILD_HEARTH_TOKEN (bg_pat_...)',
      ].join('\n'),
    };
  }

  if (cmd === 'draw') {
    const pool = argValue(rest, '--pool', 'all');
    const count = argValue(rest, '--count', '1');
    const qs = new URLSearchParams({ pool, count });
    const res = await fetch(`${origin}/blog/api/agent/draw?${qs}`, { headers: authHeaders });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${data.error || 'Draw failed'}`);
    return { code: 0, output: JSON.stringify(data, null, 2), data };
  }

  if (cmd === 'search') {
    const q = rest.find(a => !a.startsWith('--')) || '';
    const source = argValue(rest, '--source');
    const tag = argValue(rest, '--tag');
    const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(source ? { source } : {}), ...(tag ? { tag } : {}) });
    const res = await fetch(`${origin}/blog/api/agent/feed?${qs}`, { headers: authHeaders });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${data.error || 'Search failed'}`);
    return { code: 0, output: JSON.stringify(data, null, 2), data };
  }

  if (cmd === 'get') {
    const target = rest.find(a => !a.startsWith('--'));
    if (!target) throw new Error('Target ID, KN-XX, or URL required');
    const wantJson = rest.includes('--json');
    let lookup = target;
    if (/^https?:\/\//.test(target)) {
      const u = new URL(target);
      const m = /^\/blog\/(\d+)/.exec(u.pathname);
      if (!m) throw new Error('URL must point to a /blog/<id> entry');
      lookup = m[1];
    }
    const res = await fetch(`${origin}/blog/api/agent/posts/${encodeURIComponent(lookup)}`, { headers: authHeaders });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${data.error || 'Lookup failed'}`);
    if (wantJson) return { code: 0, output: JSON.stringify(data, null, 2), data };
    const mdRes = await fetch(data.md_url, { headers: authHeaders });
    const mdText = await mdRes.text();
    if (!mdRes.ok) throw new Error(`${mdRes.status}: Failed to fetch Markdown`);
    return { code: 0, output: mdText, data };
  }

  if (cmd === 'draft') {
    const file = argValue(rest, '--file');
    if (!file) throw new Error('--file <draft.md> is required');
    const raw = readFileSync(resolve(file), 'utf8');
    const { fm, body: parsedBody } = parseSimpleFrontmatter(raw);
    let body = parsedBody;
    let title = argValue(rest, '--title') || fm.title || '';
    if (!title) {
      const h1 = /^#\s+(.+)$/m.exec(body);
      if (h1) {
        title = h1[1].trim();
        body = body.replace(/^#\s+.+\r?\n?/, '').trim();
      }
    }
    if (!title) throw new Error('Title required via --title, frontmatter title:, or leading # H1');

    const kind = argValue(rest, '--kind') || fm.kind || 'article';
    const license = argValue(rest, '--license') || fm.license || 'All-Rights-Reserved';
    if (!VALID_LICENSES.has(license)) {
      throw new Error('License must be All-Rights-Reserved, CC-BY-4.0, or Apache-2.0');
    }

    const tagsArg = argValue(rest, '--tags');
    const tags = tagsArg
      ? tagsArg.split(',').map(x => x.trim()).filter(Boolean)
      : (Array.isArray(fm.tags) ? fm.tags : []);
    const refsArg = argValue(rest, '--refs');
    const refs = new Set(
      refsArg
        ? refsArg.split(',').map(x => x.trim()).filter(Boolean)
        : (Array.isArray(fm.refs) ? fm.refs : [])
    );

    const evidencePath = argValue(rest, '--from-evidence');
    if (evidencePath) {
      const ev = JSON.parse(readFileSync(resolve(evidencePath), 'utf8'));
      const formatted = formatEvidenceSection(ev);
      for (const r of formatted.refs) refs.add(r);
      if (formatted.markdown && !body.includes('## BuildGuild Trial Evidence Summary')) {
        body = `${body}\n\n${formatted.markdown}`;
      }
    }

    if (rest.includes('--redact-paths')) {
      title = redactLocalPaths(title);
      body = redactLocalPaths(body);
    }

    // Local Personal IP & Secret Guard runs BEFORE anything leaves the machine.
    const scan = scanText(`${title}\n${body}`);
    if (!scan.ok) {
      throw new Error(`Blocked locally by ip-guard (${scan.blockers.map(b => b.label).join('; ')}). Redact before uploading.`);
    }

    const payload = { kind, title, body, tags, refs: [...refs], license };
    const localOut = argValue(rest, '--local-only');
    if (localOut) {
      const doc = [
        '---',
        `title: ${JSON.stringify(payload.title)}`,
        `kind: ${JSON.stringify(payload.kind)}`,
        `license: ${JSON.stringify(payload.license)}`,
        `ai_assisted: true`,
        `tags: [${payload.tags.map(t => JSON.stringify(t)).join(', ')}]`,
        `refs: [${payload.refs.map(r => JSON.stringify(r)).join(', ')}]`,
        '---',
        '',
        payload.body,
        '',
      ].join('\n');
      writeFileSync(resolve(localOut), doc, 'utf8');
      return {
        code: 0,
        output: JSON.stringify({ ok: true, mode: 'local-only', path: resolve(localOut), license, ip_warnings: scan.warnings }, null, 2),
      };
    }

    if (!token) {
      throw new Error('BUILDGUILD_HEARTH_TOKEN required to upload a private draft (create one in /blog/settings, or pass --local-only <file.md>)');
    }
    const res = await fetch(`${origin}/blog/api/agent/drafts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
        ...authHeaders,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${data.error || 'Draft upload failed'}`);
    return { code: 0, output: JSON.stringify(data, null, 2), data };
  }

  throw new Error(`Unknown command: ${cmd}`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  runClient(process.argv.slice(2))
    .then(r => { console.log(r.output); process.exit(r.code); })
    .catch(err => { console.error(err.message); process.exit(1); });
}
