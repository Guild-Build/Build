// Unified storage adapter selecting between PostgreSQL+PostgREST (production / Docker)
// and built-in Node SQLite (zero-Docker local dev & CI).
import { jwt } from './auth.mjs';
import { createSqliteStore } from './sqlite-store.mjs';

export function createPostgrestStore(c) {
  return {
    backend: 'postgres',
    async rpc(name, payload, user = null, auth = false) {
      const role = auth ? 'bg_auth' : user ? 'bg_user' : 'bg_public';
      const r = await fetch(`${c.api}/rpc/${name}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + jwt(c.jwtSecret, role, user?.id),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      let data;
      try { data = await r.json(); } catch { data = {}; }
      if (!r.ok) {
        const err = new Error(data.message || 'Database request failed');
        err.status = r.status;
        if (r.status >= 500) err.message = 'Database unavailable';
        throw err;
      }
      return data;
    },
    close() {},
  };
}

export function createStore(c, options = {}) {
  if (c.storageBackend === 'sqlite') {
    return createSqliteStore({
      dbPath: options.sqlitePath || c.sqlitePath || ':memory:',
      seed: options.seed ?? (c.mode === 'demo'),
      nowFn: options.nowFn,
    });
  }
  return createPostgrestStore(c);
}
