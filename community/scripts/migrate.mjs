import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { root, sql, config } from './runtime.mjs';
import { createSqliteStore } from '../lib/sqlite-store.mjs';

export async function migrate({ backend = null, sqlitePath = null } = {}) {
  const targetBackend = backend || process.env.STORAGE_BACKEND || 'postgres';
  if (targetBackend === 'sqlite') {
    const c = sqlitePath ? { sqlitePath } : await config(true, { backend: 'sqlite' });
    const store = createSqliteStore({ dbPath: c.sqlitePath, seed: false });
    store.close();
    console.log('Verified SQLite schema at ' + c.sqlitePath);
    return;
  }
  const files = (await readdir(resolve(root, 'migrations'))).filter(n => /^\d+_[a-z_]+\.sql$/.test(n)).sort();
  for (const name of files) {
    const text = await readFile(resolve(root, 'migrations', name), 'utf8');
    const sha = createHash('sha256').update(text).digest('hex');
    const exists = (await sql("SELECT to_regclass('private.schema_migrations');")).trim();
    const prior = exists ? (await sql(`SELECT sha256 FROM private.schema_migrations WHERE name='${name}';`)).trim() : '';
    if (prior && prior !== sha) throw Error('Applied migration changed: ' + name);
    if (!prior) {
      await sql(text.replace(/COMMIT;\s*$/, `INSERT INTO private.schema_migrations(name,sha256) VALUES('${name}','${sha}');\nCOMMIT;`));
      console.log('Applied ' + name);
    }
  }
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/scripts/migrate.mjs')) {
  const idx = process.argv.indexOf('--backend');
  await migrate({ backend: idx >= 0 ? process.argv[idx + 1] : null });
}
