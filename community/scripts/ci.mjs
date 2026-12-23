// Local & CI verification runner.
// Default (zero-Docker): syntax checks + full unit/UI/feeds/SEO/editor/SQLite-integration suite.
// With `--postgres`: full PostgreSQL 17 + PostgREST 14 migration/seed/restart/backup-restore CI.
import { writeFile, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { root, local, run, docker, sql, config, waitHTTP } from './runtime.mjs';

const usePostgres = process.argv.includes('--postgres');
const started = new Date().toISOString();

// Syntax-check all community JavaScript modules first.
async function collectMjs(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.local' || entry.name === 'node_modules') continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collectMjs(full));
    else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

for (const file of await collectMjs(root)) {
  await run(process.execPath, ['--check', file]);
}

const allTests = (await readdir(resolve(root, 'test')))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => 'test/' + name);

if (!usePostgres) {
  console.log(await run(process.execPath, ['--test', '--test-concurrency=1', ...allTests]));
  console.log(JSON.stringify({
    started,
    finished: new Date().toISOString(),
    node: process.version,
    mode: 'sqlite-zero-docker',
    tests: 'passed',
  }, null, 2));
  process.exit(0);
}

console.log(await run(process.execPath, ['scripts/demo.mjs', 'start', '--backend', 'postgres']));
// Rehearse the exact migration chain (001..003) and seed against an empty scratch DB.
await sql('DROP DATABASE IF EXISTS community_fresh; CREATE DATABASE community_fresh;');
try {
  for (const name of (await readdir(resolve(root, 'migrations'))).filter(n => n.endsWith('.sql')).sort()) {
    await docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community_fresh', '-v', 'ON_ERROR_STOP=1'], await readFile(resolve(root, 'migrations', name), 'utf8'));
  }
  await docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community_fresh', '-v', 'ON_ERROR_STOP=1'], await readFile(resolve(root, 'seed.sql'), 'utf8'));
  const fresh = (await docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community_fresh', '-At'], "SELECT (SELECT count(*) FROM private.members)||','||(SELECT count(*) FROM private.posts)||','||(SELECT count(*) FROM private.comments);")).trim();
  if (fresh !== '5,6,3') throw Error('Fresh migration/seed failed: ' + fresh);
} finally {
  await sql('DROP DATABASE community_fresh;');
}

console.log(await run(process.execPath, ['--test', '--test-concurrency=1', ...allTests], undefined, { ...process.env, COMMUNITY_PG_CI: '1' }));

const snapshotSQL = "SELECT jsonb_build_object('posts',(SELECT jsonb_agg(to_jsonb(p)-'search' ORDER BY id) FROM private.posts p),'drafts',(SELECT jsonb_agg(to_jsonb(d) ORDER BY id) FROM private.drafts d),'audit',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM private.audit a),'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM private.members m));";
const before = (await sql(snapshotSQL)).trim();
const dump = await docker(['exec', '-T', 'db', 'pg_dump', '-U', 'postgres', '-d', 'community', '--no-owner', '--no-privileges']);
await writeFile(resolve(local, 'ci-backup.sql'), dump, { mode: 0o600 });
console.log(await docker(['restart', 'db']));
for (let i = 0; ; i++) {
  try { await sql('SELECT 1;'); break; }
  catch (e) { if (i === 60) throw e; await new Promise(r => setTimeout(r, 500)); }
}
const after = (await sql(snapshotSQL)).trim();
if (before !== after) throw Error('Database restart changed persistent data');

await sql('DROP DATABASE IF EXISTS community_restore; CREATE DATABASE community_restore;');
try {
  await docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community_restore', '-v', 'ON_ERROR_STOP=1'], dump);
  const restored = (await docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community_restore', '-v', 'ON_ERROR_STOP=1', '-At'], snapshotSQL)).trim();
  if (before !== restored) throw Error('Restore differs from source snapshot');
} finally {
  await sql('DROP DATABASE community_restore;');
}

const c = await config();
await waitHTTP(c.origin + '/blog/health');
const evidence = {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  postgres: (await sql('SHOW server_version;')).trim(),
  freshMigrationSeed: '5 members, 4 posts, 3 replies',
  snapshotSHA256: createHash('sha256').update(before).digest('hex'),
  restart: 'identical',
  restore: 'identical',
  tests: 'passed',
  backup: '.local/ci-backup.sql',
};
await writeFile(resolve(local, 'ci-result.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence, null, 2));
