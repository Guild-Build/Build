// Run the shipped hook with the same payload and project root Claude Code supplies.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hook = fileURLToPath(new URL('../bundles/long-running-seat/scripts/one-reviewed-door.sh', import.meta.url));
const door = './ops/release --live';
const policy = `door ${door}\nmatch --live\nmatch service publish\n`;
const reason = `Run production commands through ${door} or confirm this command.`;
const malformed = 'The .reviewed-door file is malformed, so confirm this command before running it.';

function fixture(t, config) {
  const root = mkdtempSync(join(tmpdir(), 'reviewed door-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (config !== undefined) writeFileSync(join(root, '.reviewed-door'), config);
  function run(command, { cwd = root, path = process.env.PATH, input } = {}) {
    const r = spawnSync('/bin/bash', [hook], {
      cwd, encoding: 'utf8', timeout: 5000, env: { PATH: path, CLAUDE_PROJECT_DIR: root },
      input: input ?? JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, tool_input: { command } }),
    });
    assert.equal(r.status, 0, r.error?.message || r.stderr);
    assert.equal(r.stderr, '');
    return r.stdout;
  }
  return { root, run };
}

function asked(output, expected) {
  assert.deepEqual(JSON.parse(output), { hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: expected,
  } });
}

test('a production match asks and names the door', t => {
  const { run } = fixture(t, policy);
  asked(run('service publish staging'), reason);
  asked(run('service update --live'), reason);
});

test('the exact reviewed command follows normal permissions', t => {
  assert.equal(fixture(t, policy).run(door), '');
});

test('ordinary commands stay silent in a configured project', t => {
  assert.equal(fixture(t, policy).run('service status'), '');
});

test('a project without a policy stays silent even without a JSON reader', t => {
  assert.equal(fixture(t).run('service publish', { path: '', input: 'unreadable input' }), '');
});

test('invalid policies ask even about an ordinary command', t => {
  for (const invalid of ['', 'door tool', 'match --live', policy + 'door other', policy + 'match  ',
    'door ./ops/release && service publish\nmatch --live', policy + 'unknown line',
    policy + '\0', policy + '#'.repeat(8193)]) {
    asked(fixture(t, invalid).run('service status'), malformed);
  }
});

test('a broken symlink is a malformed policy', t => {
  const { root, run } = fixture(t);
  symlinkSync('absent', join(root, '.reviewed-door'));
  asked(run('service status'), malformed);
});

test('quotes, newlines and shell metacharacters stay data', t => {
  const { root, run } = fixture(t, policy);
  asked(run("printf '%s' \"$(touch unexpected)\";\nservice publish 'a|b' &"), reason);
  assert.equal(existsSync(join(root, 'unexpected')), false);
});

test('mentioning the door or chaining it with another command still asks', t => {
  const { run } = fixture(t, policy);
  for (const command of [`echo "${door}"`, `${door} && service publish`, `service publish\n${door}`,
    `${door}more`, `${door} "$(service publish)"`]) asked(run(command), reason);
});

test('a relative door in a different working directory still asks', t => {
  const { root, run } = fixture(t, policy);
  const cwd = join(root, 'other');
  mkdirSync(cwd);
  asked(run(door, { cwd }), reason);
});

test('comments, CRLF and a final line without a newline work', t => {
  const { run } = fixture(t, `# Project commands\r\n\r\ndoor ${door}\r\nmatch --live`);
  asked(run('service update --live'), reason);
});

test('undecodable shell requests ask when there is a policy', t => {
  const { run } = fixture(t, policy);
  const unreadable = `Could not read the shell request for the reviewed door ${door}.`;
  asked(run('', { input: '{' }), unreadable);
  asked(run('', { input: '{}' }), unreadable);
  asked(run(door + '\0service publish'), unreadable);
  asked(run(door, { path: '' }), unreadable);
});

test('the Node fallback preserves literal command text without jq or Python', t => {
  const { root, run } = fixture(t, policy);
  const path = join(root, 'bin');
  mkdirSync(path);
  symlinkSync(process.execPath, join(path, 'node'));
  asked(run("echo 'service publish'\ntrue", { path }), reason);
  assert.equal(run(door, { path }), '');
});

test('the Python fallback preserves the command and its working directory', t => {
  const python = spawnSync('which', ['python3'], { encoding: 'utf8' });
  if (python.status !== 0) return t.skip('Python is unavailable');
  const { root, run } = fixture(t, policy);
  const path = join(root, 'bin');
  mkdirSync(path);
  symlinkSync(python.stdout.trim(), join(path, 'python3'));
  assert.equal(run(door, { path }), '');
  asked(run('service publish "café"\n' + door, { path }), reason);
});
