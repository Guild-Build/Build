import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const repo = new URL('../', import.meta.url);
const bundle = 'bundles/long-running-seat/';
const read = path => readFileSync(new URL(path, repo), 'utf8');
const json = path => JSON.parse(read(path));

test('the installed skills and playbook instructions match their owning bundles', () => {
  execFileSync(process.execPath, ['scripts/sync-long-running-seat.mjs', '--check'], { cwd: repo });
});

test('the public record describes the modules and agent that ship', () => {
  const record = json('content/builds/long-running-seat.json');
  const manifest = json(bundle + 'buildguild.json');
  const plugin = json(bundle + '.claude-plugin/plugin.json');
  assert.equal(record.trial, null);
  assert.equal(manifest.trial, undefined);
  for (const key of ['slug', 'name', 'version', 'modules', 'agentProfiles', 'summary', 'branches', 'license']) {
    assert.deepEqual(record[key], manifest[key], key);
  }
  assert.equal(plugin.name, record.bundle);
  assert.equal(plugin.version, record.version);
  for (const ref of record.modules) {
    const { type, slug } = json('content/modules/' + ref + '.json');
    assert.equal(type + '/' + slug, ref);
  }
  const agent = read(bundle + 'agents/errand-seat.md');
  assert.match(agent, /^model: haiku$/m);
  assert.equal(record.agentProfiles.find(p => p.role === 'errand seat').model, 'haiku');
  assert.deepEqual(json(bundle + 'hooks/hooks.json').hooks, { PreToolUse: [{
    matcher: 'Bash', hooks: [{ type: 'command', command: 'bash "${CLAUDE_PLUGIN_ROOT}/scripts/one-reviewed-door.sh"', timeout: 5 }],
  }] });
});
