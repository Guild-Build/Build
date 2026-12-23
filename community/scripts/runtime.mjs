import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const local = resolve(root, '.local');
export const hex = () => randomBytes(32).toString('hex');

export async function run(cmd, args, input, env = process.env) {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env });
    let out = '', err = '';
    p.stdout.on('data', d => out += d);
    p.stderr.on('data', d => err += d);
    p.on('error', no);
    p.on('close', code => code === 0 ? ok(out) : no(Error(`${cmd} failed (${code}): ${err || out}`)));
    p.stdin.end(input);
  });
}

export const docker = (args, input) =>
  run('docker', ['compose', '--env-file', '.local/compose.env', '-p', 'buildguild-community', ...args], input);

export const sql = input =>
  docker(['exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'community', '-v', 'ON_ERROR_STOP=1', '-At'], input);

export async function config(create = false, { backend = null } = {}) {
  try {
    const existing = JSON.parse(await readFile(resolve(local, 'config.json'), 'utf8'));
    if (backend && existing.storageBackend !== backend) {
      return { ...existing, storageBackend: backend };
    }
    return existing;
  } catch (e) {
    if (!create || e.code !== 'ENOENT') throw e;
  }
  await mkdir(local, { recursive: true });
  const storageBackend = backend || process.env.STORAGE_BACKEND || 'sqlite';
  const c = {
    mode: 'demo',
    nodeEnv: 'development',
    storageBackend,
    sqlitePath: resolve(local, 'community.sqlite'),
    origin: 'http://127.0.0.1:55840',
    api: 'http://127.0.0.1:55841',
    jwtSecret: hex(),
    sessionSecret: hex(),
    instance: hex(),
    dbPassword: hex(),
    apiPassword: hex(),
  };
  await writeFile(resolve(local, 'config.json'), JSON.stringify(c, null, 2), { mode: 0o600, flag: 'wx' });
  await writeFile(resolve(local, 'compose.env'), `DB_PASSWORD=${c.dbPassword}\nAPI_PASSWORD=${c.apiPassword}\nJWT_SECRET=${c.jwtSecret}\n`, { mode: 0o600, flag: 'wx' });
  return c;
}

export async function waitHTTP(url, n = 60) {
  for (let i = 0; i < n; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw Error(`Readiness timeout: ${url}`);
}
