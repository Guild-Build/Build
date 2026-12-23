import { readFile, writeFile, open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { root, local, config, docker, sql, waitHTTP, run } from './runtime.mjs';
import { migrate } from './migrate.mjs';

const args = process.argv.slice(2);
const action = args.find(a => !a.startsWith('-')) || 'check';
const backendIdx = args.indexOf('--backend');
const requestedBackend = backendIdx >= 0 ? args[backendIdx + 1] : null;
const c = await config(action === 'start', { backend: requestedBackend });
const backend = requestedBackend || c.storageBackend || 'sqlite';

const health = () => fetch(c.origin + '/blog/health', { signal: AbortSignal.timeout(3000) }).then(r => r.json());
async function unused(port) {
  await new Promise((ok, no) => {
    const s = createServer();
    s.once('error', no);
    s.listen(port, '127.0.0.1', () => s.close(ok));
  });
}

if (action === 'start') {
  let running;
  try { running = await health(); } catch {}
  if (running?.instance === c.instance && running?.backend === backend) {
    console.log(`Already running (${backend}) ${c.origin}/blog`);
    process.exit(0);
  }
  await unused(55840);

  if (backend === 'postgres') {
    const owned = await docker(['ps', '-a', '--format', 'json']);
    if (owned.trim()) {
      const rows = owned.trim().split('\n').map(x => JSON.parse(x));
      for (const r of rows) {
        const inspect = JSON.parse(await run('docker', ['inspect', r.ID]));
        const wd = inspect[0].Config.Labels['com.docker.compose.project.working_dir'];
        if (wd?.replaceAll('\\', '/').toLowerCase() !== root.replaceAll('\\', '/').replace(/\/$/, '').toLowerCase()) {
          throw Error('Compose project belongs to another directory');
        }
      }
    } else {
      await unused(55841);
    }
    console.log(await docker(['up', '-d', 'db']));
    for (let i = 0; ; i++) {
      try { await sql('SELECT 1;'); break; }
      catch (e) { if (i === 60) throw e; await new Promise(r => setTimeout(r, 500)); }
    }
    const fresh = (await sql("SELECT to_regclass('private.members');")).trim() === '';
    await migrate({ backend: 'postgres' });
    if (fresh) {
      await sql(`CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '${c.apiPassword}'; GRANT bg_public,bg_user,bg_auth TO authenticator;`);
      console.log(await sql(await readFile(resolve(root, 'seed.sql'), 'utf8')));
    }
    console.log(await docker(['up', '-d', 'api']));
    await waitHTTP(c.api + '/');
  } else {
    await migrate({ backend: 'sqlite', sqlitePath: c.sqlitePath });
  }

  const log = await open(resolve(local, 'server.log'), 'a');
  const child = spawn(process.execPath, [resolve(root, 'server.mjs'), '--demo'], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log.fd, log.fd],
    env: { ...process.env, NODE_ENV: 'development', STORAGE_BACKEND: backend },
  });
  child.unref();
  await log.close();
  await writeFile(resolve(local, 'server.json'), JSON.stringify({ pid: child.pid, instance: c.instance, backend }));
  const h = await waitHTTP(c.origin + '/blog/health');
  if (h.instance !== c.instance) throw Error('Unexpected application instance');
  console.log(JSON.stringify({ url: c.origin + '/blog', backend, pid: child.pid, health: h }));
} else if (action === 'check') {
  const h = await health();
  if (h.status !== 'ready' || h.instance !== c.instance) throw Error('Not ready');
  console.log(JSON.stringify(h));
  if (h.backend === 'postgres') console.log(await docker(['ps']));
} else if (action === 'stop') {
  let h;
  try { h = await health(); } catch {}
  const record = JSON.parse(await readFile(resolve(local, 'server.json'), 'utf8').catch(() => '{}'));
  if (h?.instance === c.instance && h.pid === record.pid) process.kill(record.pid);
  else if (h) throw Error('Refusing to stop an unrecognized process');
  if ((record.backend || backend) === 'postgres') {
    console.log(await docker(['stop']));
    console.log('Stopped; PostgreSQL database retained in .local/pgdata');
  } else {
    console.log('Stopped; SQLite database retained in .local/community.sqlite');
  }
} else {
  throw Error('Use start, check, or stop [--backend sqlite|postgres]');
}
