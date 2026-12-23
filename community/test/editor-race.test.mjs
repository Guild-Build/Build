// Actual client source with deterministic DOM/fetch/timer doubles, NOT a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { escapeHTML as e, excerpt, markdown } from '../lib/core.mjs';
import { DEFAULT_MEMBER_LICENSE, LICENSE_CATALOG, scanForSecretsAndLeaks } from '../lib/ip-guard.mjs';
import { RARITY_TIERS, rarityMeta, rarityRank } from '../lib/rarity.mjs';

const source = await readFile(new URL('../public/app.mjs', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  for (let i = 0; i < 40; i++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('Expected client transition did not occur');
}

async function editor({ fresh = false } = {}) {
  const elements = {
    title: { value: 'Synthetic editor regression' },
    body: { value: 'Original' },
    tags: { value: 'test' },
    kind: { value: 'question', disabled: !fresh },
    license: { value: 'All-Rights-Reserved' },
    ai_assisted: { checked: false },
    scheduled_for: { value: '2030-01-15T12:00' },
  };
  const nodes = new Map([
    '#status', '#theme', '#account', '#logout', '#composer', '#preview', '#save-state',
    '#submit-draft', '#publish-draft', '#schedule-draft', '#download-draft', '#recover-draft',
  ].map(k => [k, { disabled: false }]));
  const saveButton = { disabled: false }, toolbar = { disabled: false, dataset: { insert: 'bold' } };
  const controls = [
    ...Object.values(elements),
    saveButton,
    ...['#submit-draft', '#publish-draft', '#schedule-draft', '#download-draft', '#recover-draft'].map(k => nodes.get(k)),
    toolbar,
  ];
  for (const control of controls) control.disabled ??= false;
  elements[Symbol.iterator] = function* () { yield* controls; };
  const form = { elements, reportValidity: () => true, querySelectorAll: () => controls };
  nodes.set('#draft-form', form);

  const storage = new Map(), events = {}, timers = new Map(), requests = [], pending = [];
  const sessionStorage = { setItem: (k, v) => storage.set(k, v), getItem: k => storage.get(k), removeItem: k => storage.delete(k) };
  const location = { href: 'http://127.0.0.1:55840/blog/' + (fresh ? 'new' : 'draft/101'), pathname: fresh ? '/blog/new' : '/blog/draft/101' };
  const initialURL = location.href;
  let d = { id: 101, author: 900001, kind: 'question', title: elements.title.value, body: 'Original', tags: ['test'], version: 1, state: 'private' };
  let timerId = 0, activeSaves = 0, maxActiveSaves = 0;
  const published = [];

  const fetch = async (path, options = {}) => {
    let data, status = 200;
    if (path === '/blog/api/session') data = { user: { id: 900001, name: 'Synthetic', role: 'member', unread_notifications: 0 }, csrf: 'synthetic-only' };
    else if (path.startsWith('/blog/api/query')) data = { ...d };
    else if (path === '/blog/api/command') {
      const command = JSON.parse(options.body);
      requests.push(command);
      const saving = command.op.startsWith('draft_');
      if (saving) { activeSaves++; maxActiveSaves = Math.max(maxActiveSaves, activeSaves); }
      const response = await new Promise(resolve => pending.push({ op: command.op, resolve }));
      if (saving) activeSaves--;
      if (response?.error) { status = response.status || 503; data = { error: response.error }; }
      else if (saving) {
        assert.equal(command.args.version ?? d.version, d.version, 'No stale/overlapping save');
        d = { ...d, ...command.args, version: d.version + 1 };
        data = { ...d };
      } else {
        assert.equal(command.args.version, d.version, 'Finalization uses acknowledged version');
        published.push({ ...d, op: command.op, args: command.args });
        const nextState = command.op === 'publish' ? 'published' : command.op === 'schedule' ? 'scheduled' : 'submitted';
        d = { ...d, state: nextState, version: d.version + 1 };
        data = command.op === 'publish' ? { id: 201, slug: 'synthetic-editor-regression', version: 1 } : { ...d };
      }
    } else throw Error('Unexpected path ' + path);
    return { ok: status === 200, status, json: async () => data };
  };

  const document = { querySelector: s => nodes.get(s) || null, querySelectorAll: s => s === '[data-insert]' ? [toolbar] : [], documentElement: { dataset: {} }, addEventListener: () => {} };
  const env = {
    document,
    window: { addEventListener: (event, handler) => events[event] = handler },
    fetch, location,
    history: { replaceState: () => {} },
    localStorage: { getItem: () => null },
    sessionStorage,
    crypto: { randomUUID },
    setTimeout: fn => { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    prompt: () => null,
    e, excerpt, markdown, DEFAULT_MEMBER_LICENSE, LICENSE_CATALOG, scanForSecretsAndLeaks, RARITY_TIERS, rarityMeta, rarityRank,
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction(...Object.keys(env), source.replace(/^(?:import[^\n]+\n)+/, ''))(...Object.values(env));

  function type(text, force = false) {
    if (elements.body.disabled && !force) return false;
    elements.body.value = text;
    form.oninput();
    return true;
  }
  function release(op, response) {
    const i = pending.findIndex(p => p.op === op);
    assert(i >= 0, 'Pending ' + op);
    pending.splice(i, 1)[0].resolve(response);
  }
  async function finish(promise) {
    let done = false;
    Promise.resolve(promise).finally(() => done = true);
    for (let i = 0; i < 40 && !done; i++) {
      while (pending.length) pending.shift().resolve();
      await tick();
    }
    assert(done, 'Action must settle');
    await promise;
  }

  return {
    elements, nodes, form, storage, events, timers, requests, pending, location, initialURL, published,
    type, release, finish, controls,
    action: op => nodes.get('#' + op + '-draft').onclick(),
    save: () => form.onsubmit({ preventDefault() {} }),
    autosave: () => { const callbacks = [...timers.values()]; timers.clear(); return Promise.all(callbacks.map(fn => fn())); },
    warning: () => { let warned = false; events.beforeunload({ preventDefault() { warned = true; } }); return warned; },
    recovery: () => [...storage.values()].map(x => JSON.parse(x).body),
    maxSaves: () => maxActiveSaves,
  };
}

for (const op of ['publish', 'submit', 'schedule']) {
  test(`${op}: later edit during delayed save is never finalized or discarded`, async () => {
    const h = await editor();
    h.type('First edit');
    const action = h.action(op);
    await until(() => h.pending.length === 1);
    h.type('LATEST edit typed while saving', true);
    await h.finish(action);
    assert.equal(h.published.length, 0, 'Changed generation must abort finalization');
    assert.equal(h.location.href, h.initialURL);
    assert(h.recovery().includes(h.elements.body.value));
    assert(h.warning());
    assert.equal(h.elements.body.disabled, false);
  });

  test(`${op}: pending manual save drains before commit; overlapping controls cannot race`, async () => {
    const h = await editor();
    h.type('Saved before finalization');
    h.save();
    await until(() => h.pending.length === 1);
    const action = h.action(op);
    await tick();
    assert.equal(h.requests.length, 1, 'Must not finalize an unacknowledged save');
    assert.equal(h.type('Blocked UI typing'), false, 'Editing locked during finalization');
    assert(h.warning());
    h.save();
    const duplicate = h.action(op === 'publish' ? 'submit' : 'publish');
    await h.autosave();
    await duplicate;
    assert.equal(h.requests.length, 1);
    h.release('draft_save');
    await until(() => h.pending.some(p => p.op === op));
    assert(h.warning(), 'In-flight finalization keeps unload warning');
    h.release(op);
    await action;
    assert.equal(h.published.length, 1);
    assert.equal(h.published[0].body, 'Saved before finalization');
    assert.equal(h.maxSaves(), 1);
    assert.equal(h.storage.size, 0);
    assert.equal(h.warning(), false);
    assert.equal(h.location.href, op === 'publish' ? '/blog/201/synthetic-editor-regression' : '/blog/writing');
  });

  test(`${op}: autosave in flight plus newer edit is serialized to latest snapshot`, async () => {
    const h = await editor();
    h.type('Autosave snapshot');
    const auto = h.autosave();
    await until(() => h.pending.length === 1);
    h.type('Latest before action');
    const action = h.action(op);
    h.release('draft_save');
    await auto;
    await until(() => h.pending.some(p => p.op === 'draft_save'));
    assert.equal(h.requests.at(-1).args.body, 'Latest before action');
    h.release('draft_save');
    await until(() => h.pending.some(p => p.op === op));
    h.release(op);
    await action;
    assert.equal(h.published[0].body, 'Latest before action');
    assert.equal(h.maxSaves(), 1);
    assert(!h.warning());
  });

  test(`${op}: queued manual and autosave waiters cannot sneak a save past the action barrier`, async () => {
    const h = await editor();
    h.type('First pending save');
    h.save();
    await until(() => h.pending.length === 1);
    h.type('Queued newest snapshot');
    h.save();
    const auto = h.autosave();
    const action = h.action(op);
    h.release('draft_save');
    await until(() => h.pending.some(p => p.op === 'draft_save'));
    await tick();
    assert.equal(h.requests.some(r => r.op === op), false);
    h.release('draft_save');
    await auto;
    await until(() => h.pending.some(p => p.op === op));
    h.release(op);
    await action;
    assert.equal(h.published[0].body, 'Queued newest snapshot');
    assert.equal(h.maxSaves(), 1);
    assert.equal(h.storage.size, 0);
    assert(!h.warning());
  });

  test(`${op}: failed save preserves text/recovery and unlocks retry`, async () => {
    const h = await editor();
    h.type('Recoverable failed save');
    const action = h.action(op);
    await until(() => h.pending.length === 1);
    h.release('draft_save', { error: 'Synthetic delayed failure' });
    await action;
    assert.equal(h.published.length, 0);
    assert(h.warning());
    assert(h.recovery().includes('Recoverable failed save'));
    assert.equal(h.elements.body.disabled, false);
    const retry = h.action(op);
    await h.finish(retry);
    assert.equal(h.published[0].body, 'Recoverable failed save');
    assert(!h.warning());
  });

  test(`${op}: rejected final command retains recovery and re-enables actions`, async () => {
    const h = await editor();
    h.type('Saved but not finalized');
    const action = h.action(op);
    await until(() => h.pending.length === 1);
    h.release('draft_save');
    await until(() => h.pending.some(p => p.op === op));
    h.release(op, { status: 409, error: 'Synthetic version conflict' });
    await action;
    assert.equal(h.location.href, h.initialURL);
    assert.equal(h.elements.body.disabled, false);
    assert(h.recovery().includes('Saved but not finalized'));
    assert.match(h.nodes.get('#status').textContent, /409/);
  });
}

test('manual/autosave overlap serializes saves and recovery input is a new generation', async () => {
  const h = await editor();
  h.type('First manual'); h.save();
  await until(() => h.pending.length === 1);
  h.type('Latest manual'); h.save();
  const auto = h.autosave();
  h.release('draft_save');
  await until(() => h.pending.some(p => p.op === 'draft_save'));
  h.release('draft_save');
  await auto;
  await tick();
  assert.equal(h.maxSaves(), 1);
  assert.equal(h.requests.filter(r => r.op === 'draft_save').length, 2);
  assert(!h.warning());
  h.storage.set('bg-recovery:900001:101', JSON.stringify({ title: 'Recovered', body: 'Recovered unsaved', tags: ['test'] }));
  h.nodes.get('#recover-draft').onclick();
  assert(h.warning());
  assert.equal(h.elements.body.value, 'Recovered unsaved');
  const action = h.action('publish');
  await h.finish(action);
  assert.equal(h.published[0].body, 'Recovered unsaved');
});

test('new draft interrupted during first save keeps recovery under its assigned ID', async () => {
  const h = await editor({ fresh: true });
  h.type('First new snapshot');
  const action = h.action('publish');
  await until(() => h.pending.length === 1);
  h.type('Newer new draft', true);
  await h.finish(action);
  assert.equal(h.published.length, 0);
  assert(h.warning());
  assert.equal(JSON.parse(h.storage.get('bg-recovery:900001:101')).body, 'Newer new draft');
});
