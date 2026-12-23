// Pure renderer/source/provenance checks; not a substitute for rendered-browser visual acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { page, feedHTML } from '../lib/views.mjs';
import { assets } from '../lib/static-assets.mjs';

const read = p => readFile(new URL('../' + p, import.meta.url), 'utf8');

test('one account navigation lives below the main row inside the sticky header with collision-free /blog/* paths', () => {
  for (const mode of ['demo', 'production']) {
    const html = page('Community', feedHTML([]), mode);
    const header = html.match(/<header class="site-header">([\s\S]*?)<\/header>/)?.[1];
    assert(header);
    assert.match(header, /<nav class="wrap account" id="account"/);
    assert.equal((html.match(/id="account"/g) || []).length, 1);
    assert(header.indexOf('id="account"') > header.indexOf('id="site-menu"'));
    assert.match(header, /<\/div><\/div><nav class="wrap account"/);
    assert(html.indexOf('</header>') < html.indexOf('class="wrap community-shell"'));
    // Collision-free routes: no root /assets/, /api/, or /auth/ references in rendered HTML.
    assert(!/(?:src|href)="\/(?:assets|api|auth)\//.test(html), 'All local routes must be scoped under /blog/*');
    assert.match(html, /href="\/blog\/auth\/login"/);
    assert.match(html, /src="\/blog\/assets\/app\.mjs"/);
  }
});

test('account stack is right-aligned, wrapped, theme-solid and uses no guessed scroll offset', async () => {
  const css = await read('public/style.css'), site = await read('public/assets/css/site.css');
  assert.match(site, /\.site-header\{position:sticky;top:0;/);
  assert.match(css, /\.community \.site-header\{position:relative;background:var\(--bg\)\}/);
  assert.match(css, /html\.community-page\[data-community-header-measured\] \.site-header\{position:sticky\}/);
  assert.match(css, /\.site-header \.account\{[^}]*justify-content:flex-end;[^}]*flex-wrap:wrap;/);
  assert.match(css, /\.site-header \.account\{[^}]*padding:12px var\(--gutter\)/);
  assert.match(css, /\.community \.community-header\{position:static\}/);
  assert(!/(?:^|[;{])\s*(?:position:\s*fixed|top:\s*\d+px)/m.test(css));
});

test('fragment clearance follows initial and later header border-box heights without scrolling', async () => {
  const html = page('Community', 'content', 'demo'), css = await read('public/style.css');
  assert.match(html, /<html lang="en-CA" class="community-page">/);
  assert.match(html, /<script src="\/blog\/assets\/account-header\.js" defer><\/script>/);
  assert.match(css, /html\.community-page\{scroll-padding-top:0\}/);
  assert.match(css, /html\.community-page\[data-community-header-measured\]\{scroll-padding-top:var\(--community-header-height\)\}/);

  const code = await read('public/account-header.js');
  let height = 126.25, callback, observed;
  const values = [], attributes = [];
  const header = { getBoundingClientRect: () => ({ height }) };
  const document = {
    querySelector: s => { assert.equal(s, '.community .site-header'); return header; },
    documentElement: { style: { setProperty: (...v) => values.push(v) }, setAttribute: (...v) => attributes.push(v) },
  };
  class ResizeObserver { constructor(fn) { callback = fn; } observe(node, options) { observed = { node, options }; } }
  runInNewContext(code, { document, ResizeObserver });
  assert.equal(observed.node, header);
  assert.equal(observed.options.box, 'border-box');
  assert.deepEqual(values.at(-1), ['--community-header-height', '127px']);
  assert.deepEqual(attributes.at(-1), ['data-community-header-measured', '']);
  for (height of [218.5, 309, 112]) {
    callback();
    assert.deepEqual(values.at(-1), ['--community-header-height', Math.ceil(height) + 'px']);
  }
  const count = values.length;
  runInNewContext(code, { document });
  assert.equal(values.length, count);
  assert(!/addEventListener|scrollTo|scrollIntoView|onscroll|fetch\(/.test(code));
});

test('all account destinations, role/staff controls, export, and logout remain wired under /blog/*', async () => {
  const app = await read('public/app.mjs');
  for (const route of [
    '/blog/member/${u.id}', '/blog/collection', '/blog/writing', '/blog/saved', '/blog/notifications',
    '/blog/settings', '/blog/admin', '/blog/auth/logout', '/blog/api/session',
    '/blog/api/query', '/blog/api/command', '/blog/api/export',
  ]) {
    assert(app.includes(route), route);
  }
  assert(app.includes("u.role !== 'member'"));
  assert(app.includes("$('#logout').onclick"));
  assert(!/addEventListener\(['"]scroll|onscroll/.test(app));
});

test('actual site shell/wordmark, shared wrap, merged Hearth nav links, and single contextual New post CTA', () => {
  const html = page('Community', feedHTML([]), 'demo');
  const brand = '<a class="brand" href="https://buildguild.gg/" aria-label="BuildGuild home"><img class="crest-night" src="/blog/assets/brand/bg-crest.svg" alt="" width="27" height="30"><img class="crest-day" src="/blog/assets/brand/crest/bg-crest-light.svg" alt="" width="27" height="30"><span>BuildGuild</span></a>';
  assert.equal(html.split(brand).length - 1, 2);
  assert.match(html, /class="site-header"/);
  assert.match(html, /class="wrap community-shell"/);
  assert.equal((html.match(/>New post<\/a>/g) || []).length, 1);
  assert(html.indexOf('>New post</a>') < html.indexOf('<form class="filters'));
  const nav = html.match(/<nav class="nav" aria-label="Main">(.*?)<\/nav>/)[1];
  assert.equal((nav.match(/href="https:\/\/buildguild\.gg\//g) || []).length, 5);
  assert.equal((nav.match(/href="\/blog"/g) || []).length, 1);
});

test('all copied assets match ASSET-PROVENANCE.json SHA-256 and every CSS url() dependency exists and is allowlisted', async () => {
  const provenance = JSON.parse(await read('ASSET-PROVENANCE.json'));
  assert(provenance.assets.length >= 21);
  for (const a of provenance.assets) {
    const b = await readFile(new URL('../' + a.path, import.meta.url));
    assert.equal(b.length, a.bytes, a.path);
    assert.equal(createHash('sha256').update(b).digest('hex'), a.sha256, a.path);
  }
  const css = await read('public/assets/css/site.css');
  for (const match of css.matchAll(/url\(['"]?([^)'"\s]+)['"]?\)/g)) {
    assert(!/^(https?:|data:|\/\/)/.test(match[1]));
    await readFile(new URL('../public/assets/css/' + match[1], import.meta.url));
    const resolvedRoute = '/blog/assets/' + match[1].replace(/^\.\.\//, '');
    assert(assets.has(resolvedRoute), 'Missing asset allowlist entry for ' + resolvedRoute);
  }
});

test('reused site prepaint/control keeps theme, keyboard dialog, and accessible code-copy behavior', async () => {
  const prepaint = await read('public/assets/js/theme.js');
  const control = await read('public/assets/js/site-controls.js');
  assert(!/fetch\(|\/api\/|data-class-board|data-jump/.test(control));

  for (const denied of [false, true]) {
    const root = { dataset: {} };
    const meta = { setAttribute(k, v) { this[k] = v; } };
    const buttons = ['night', 'day'].map(x => ({
      dataset: { themeSet: x },
      setAttribute(k, v) { this[k] = v; },
      addEventListener(_, fn) { this.click = fn; },
    }));
    const saved = [];
    const env = {
      document: {
        documentElement: root,
        querySelector: s => s.startsWith('meta') ? meta : null,
        getElementById: () => null,
        querySelectorAll: s => s === '[data-theme-set]' ? buttons : [],
      },
      window: { addEventListener() {} },
      localStorage: {
        getItem: () => { if (denied) throw Error('Denied'); return 'day'; },
        setItem: (k, v) => { if (denied) throw Error('Denied'); saved.push([k, v]); },
      },
    };
    runInNewContext(prepaint, env);
    runInNewContext(control, env);
    assert.equal(buttons[denied ? 0 : 1]['aria-pressed'], 'true');
    buttons[0].click();
    assert.equal(root.dataset.theme, undefined);
    assert.equal(meta.content, '#0E0B09');
    buttons[1].click();
    assert.equal(root.dataset.theme, 'day');
    if (!denied) assert.deepEqual(saved.at(-1), ['bg-theme', 'day']);
  }

  // Test code-block Copy button wrapping & clipboard status feedback.
  const copied = [];
  const makeEl = tag => ({
    tag, className: '', textContent: '', attrs: {}, dataset: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    append(...items) { this.children.push(...items); },
    addEventListener(ev, fn) { this['on_' + ev] = fn; },
  });
  let insertedBefore = null;
  const pre = {
    parentElement: { classList: { contains: () => false } },
    querySelector: s => s === 'code' ? { textContent: 'node cli/buildguild.mjs list' } : null,
    before(node) { insertedBefore = node; },
  };
  runInNewContext(control, {
    document: {
      documentElement: { dataset: {} },
      querySelector: () => null,
      getElementById: () => null,
      querySelectorAll: s => s === 'pre' ? [pre] : [],
      createElement: makeEl,
    },
    window: { addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { clipboard: { writeText: async txt => { copied.push(txt); } } },
    setTimeout, clearTimeout,
  });
  assert(insertedBefore && insertedBefore.className === 'code-block');
  const [toolbar] = insertedBefore.children;
  const [statusEl, copyBtn] = toolbar.children;
  await copyBtn.on_click();
  assert.deepEqual(copied, ['node cli/buildguild.mjs list']);
  assert.equal(statusEl.textContent, 'Copied');
});

test('UTF-8 body parser retains chunk integrity and fatal byte validation without DB effects', async () => {
  const server = await read('server.mjs');
  const part = server.slice(server.indexOf('async function body('), server.indexOf('export function createApp('));
  const parse = runInNewContext(part + ';body', { Buffer, TextDecoder });
  async function* chunks(values) { yield* values; }
  for (const char of ['é', '☃', '🛠']) {
    const raw = Buffer.from(JSON.stringify({ body: char }));
    const at = raw.indexOf(Buffer.from(char));
    for (let split = 1; split < Buffer.byteLength(char); split++) {
      assert.equal((await parse(chunks([raw.subarray(0, at + split), raw.subarray(at + split)]))).body, char);
    }
  }
  await assert.rejects(parse(chunks([Buffer.from([0x80])])), err => err.status === 400);
  await assert.rejects(parse(chunks([Buffer.alloc(150001, 32)])), err => err.status === 413);
});
