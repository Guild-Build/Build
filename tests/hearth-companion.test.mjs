// Tests for the official BuildGuild hearth-companion plugin bundle, Build catalog records,
// local ip-guard.mjs, and hearth-client.mjs (including --from-evidence and private-draft-only capture).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../cli/manifest.mjs';
import { redactLocalPaths, scanText } from '../bundles/hearth-companion/scripts/ip-guard.mjs';
import { formatEvidenceSection, runClient } from '../bundles/hearth-companion/scripts/hearth-client.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const readJson = rel => JSON.parse(readFileSync(join(repo, rel), 'utf8'));

test('hearth-companion bundle manifest, Claude plugin metadata, skills, and catalog records are valid and aligned', () => {
  const manifest = readJson('bundles/hearth-companion/buildguild.json');
  assert.deepEqual(validateManifest(manifest), []);

  const plugin = readJson('bundles/hearth-companion/.claude-plugin/plugin.json');
  assert.equal(plugin.name, 'hearth-companion');
  assert.equal(plugin.license, 'Apache-2.0');

  const buildRecord = readJson('content/builds/hearth-companion.json');
  assert.equal(buildRecord.slug, manifest.slug);
  assert.equal(buildRecord.bundle, 'hearth-companion');
  assert.deepEqual(buildRecord.modules, manifest.modules);

  for (const modRef of manifest.modules) {
    const modPath = `content/modules/${modRef}.json`;
    assert(existsSync(join(repo, modPath)), `Missing catalog module record: ${modPath}`);
    const mod = readJson(modPath);
    const [type, slug] = modRef.split('/');
    assert.equal(mod.type, type);
    assert.equal(mod.slug, slug);
    assert.equal(mod.bundle, 'hearth-companion');
  }

  for (const rel of [
    'bundles/hearth-companion/LICENSE',
    'bundles/hearth-companion/README.md',
    'bundles/hearth-companion/skills/hearth-capture/SKILL.md',
    'bundles/hearth-companion/skills/hearth-apply/SKILL.md',
    'bundles/hearth-companion/scripts/ip-guard.mjs',
    'bundles/hearth-companion/scripts/hearth-client.mjs',
  ]) {
    assert(existsSync(join(repo, rel)), `Missing bundle file: ${rel}`);
  }
});

test('hearth-companion ip-guard blocks secrets and redacts local home paths', () => {
  const bad = scanText('export ANTHROPIC_API_KEY=sk-ant-api03-1234567890abcdef1234567890');
  assert.equal(bad.ok, false);
  assert.equal(bad.blockers[0].code, 'anthropic_key');

  const warn = scanText('Tested in /Users/builder/client-app/run.sh');
  assert.equal(warn.ok, true);
  assert.equal(warn.warnings[0].code, 'local_unix_path');
  assert.equal(redactLocalPaths('Tested in /Users/builder/client-app/run.sh'), 'Tested in ~/client-app/run.sh');
});

test('hearth-client supports draw, get, --from-evidence, --local-only, secret blocking, and private draft upload', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-hearth-companion-'));
  const received = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/blog/api/agent/draw') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ pool: url.searchParams.get('pool'), cards: [{ id: 7, source_id: 'KN-01', title: 'Guards vs prose' }] }));
    }
    if (req.method === 'GET' && url.pathname === '/blog/api/agent/posts/KN-01') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        post: { id: 7, source_id: 'KN-01', title: 'Guards vs prose' },
        ip_rights: { license: 'CC-BY-4.0', copyright_holder: 'GuildBuild' },
        md_url: `http://127.0.0.1:${server.address().port}/blog/7/guards-vs-prose.md`,
      }));
    }
    if (req.method === 'GET' && url.pathname === '/blog/7/guards-vs-prose.md') {
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
      return res.end('---\nsource_id: "KN-01"\nlicense: "CC-BY-4.0"\n---\n\n# Guards vs prose\n');
    }
    if (req.method === 'POST' && url.pathname === '/blog/api/agent/drafts') {
      let body = '';
      for await (const ch of req) body += ch;
      const parsed = JSON.parse(body);
      received.push({ auth: req.headers.authorization, parsed });
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 42, version: 1, state: 'private', license: parsed.license, edit_url: 'http://127.0.0.1/blog/draft/42' }));
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const env = { BUILDGUILD_HEARTH_ORIGIN: origin, BUILDGUILD_HEARTH_TOKEN: 'bg_pat_' + 'x'.repeat(40) };

    // Draw & Get
    const drawn = await runClient(['draw', '--pool', 'kn', '--count', '1'], env);
    assert.equal(drawn.data.cards[0].source_id, 'KN-01');
    const gotMd = await runClient(['get', 'KN-01'], env);
    assert(gotMd.output.includes('source_id: "KN-01"'));

    // Format BuildGuild evidence + upload private draft with --redact-paths.
    const evPath = join(dir, 'evidence.json');
    writeFileSync(evPath, JSON.stringify({
      schema: 'buildguild.evidence.v1',
      build: 'runbook-first',
      trial: 'client-deployment-v1',
      trialVersion: '1.0.0',
      environment: { model: 'claude-sonnet-5-5' },
      results: { overallScore: 0.92, meanDelta: 0.14, casesPassed: 11, casesTotal: 12 },
      cost: { usd: 1.45 },
    }));
    const evFmt = formatEvidenceSection(JSON.parse(readFileSync(evPath, 'utf8')));
    assert.deepEqual(evFmt.refs, ['build:runbook-first', 'trial:client-deployment-v1']);
    assert(evFmt.markdown.includes('+14.0 pts'));

    const draftPath = join(dir, 'note.md');
    writeFileSync(draftPath, '# Preflight hook trial check\n\nRan from /Users/alice/workspace/test.\n');

    // Offline local-only export works without network or token.
    const localOut = join(dir, 'offline.md');
    const offline = await runClient(['draft', '--file', draftPath, '--from-evidence', evPath, '--redact-paths', '--local-only', localOut], {});
    assert.equal(offline.code, 0);
    const offlineText = readFileSync(localOut, 'utf8');
    assert(offlineText.includes('license: "All-Rights-Reserved"'));
    assert(offlineText.includes('~/workspace/test'));
    assert(!offlineText.includes('/Users/alice/'));

    // Upload private draft to Hearth API.
    const uploaded = await runClient(['draft', '--file', draftPath, '--from-evidence', evPath, '--redact-paths', '--tags', 'field-notes,hooks'], env);
    assert.equal(uploaded.data.state, 'private');
    assert.equal(received.length, 1);
    assert.equal(received[0].parsed.license, 'All-Rights-Reserved');
    assert.deepEqual(received[0].parsed.refs, ['build:runbook-first', 'trial:client-deployment-v1']);
    assert(received[0].parsed.body.includes('## BuildGuild Trial Evidence Summary'));
    assert(!received[0].parsed.body.includes('/Users/alice/'));

    // Local secret blocker prevents upload before hitting the server.
    const leakyPath = join(dir, 'leaky.md');
    writeFileSync(leakyPath, '# Bad note\n\nToken ghp_abcdefghijklmnopqrstuvwxyz123456\n');
    await assert.rejects(() => runClient(['draft', '--file', leakyPath], env), /Blocked locally by ip-guard/);
    assert.equal(received.length, 1, 'Blocked secret draft must never hit the network');
  } finally {
    await new Promise(ok => server.close(ok));
    rmSync(dir, { recursive: true, force: true });
  }
});
