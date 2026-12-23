// Operator maintenance runner: publishes due scheduled drafts and purges expired sessions/receipts/rate rows.
import { config as loadLocalConfig } from './runtime.mjs';
import { validateConfig } from '../lib/core.mjs';
import { createStore } from '../lib/storage.mjs';

const demo = process.argv.includes('--demo');
const retentionDays = Number(process.env.RECEIPT_RETENTION_DAYS || 30);

const rawConfig = demo
  ? { ...await loadLocalConfig(), nodeEnv: process.env.NODE_ENV }
  : {
      mode: 'production',
      nodeEnv: process.env.NODE_ENV,
      storageBackend: process.env.STORAGE_BACKEND || 'postgres',
      origin: process.env.PUBLIC_ORIGIN,
      api: process.env.POSTGREST_URL,
      jwtSecret: process.env.JWT_SECRET,
      sessionSecret: process.env.SESSION_SECRET,
      githubClientId: process.env.GITHUB_CLIENT_ID,
      githubClientSecret: process.env.GITHUB_CLIENT_SECRET,
    };

const c = validateConfig(rawConfig);
const store = createStore(c, { seed: false });
try {
  const publish = await store.rpc('maintenance', { op: 'publish_due', args: {} }, null, true);
  const cleanup = await store.rpc('maintenance', { op: 'cleanup', args: { receipt_retention_days: retentionDays } }, null, true);
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), backend: store.backend, publish, cleanup }, null, 2));
} finally {
  store.close();
}
