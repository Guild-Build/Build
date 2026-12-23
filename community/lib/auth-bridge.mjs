// Pluggable external-session SSO bridge seam for future buildguild.gg single-session integration.
// Fail-closed by default: when mode is 'disabled' (default), no external cookie is trusted.
// Never trusts raw browser actor IDs, emails, or unsigned headers.
import { createHmac } from 'node:crypto';
import { equal } from './auth.mjs';

export function parseCookies(header = '') {
  const out = new Map();
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && !out.has(key)) out.set(key, val);
  }
  return out;
}

/**
 * Verifies a signed buildguild.gg session cookie (`<session-id>.<hmac-sha256-base64url>`).
 * Returns the verified session ID string, or null on any mismatch/malformed token.
 */
export function verifySignedSessionCookie(rawValue, secret) {
  if (typeof rawValue !== 'string' || typeof secret !== 'string' || secret.length < 32) return null;
  const dot = rawValue.indexOf('.');
  if (dot <= 0 || dot !== rawValue.lastIndexOf('.')) return null;
  const sessionId = rawValue.slice(0, dot);
  const sig = rawValue.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(sessionId) || !/^[A-Za-z0-9_-]{32,128}$/.test(sig)) return null;
  const expected = createHmac('sha256', secret).update(sessionId).digest('base64url');
  return equal(sig, expected) ? sessionId : null;
}

/**
 * Creates a fail-closed auth bridge resolver.
 * - mode: 'disabled' (default) -> always returns null.
 * - mode: 'signed-cookie' -> verifies external HMAC cookie and invokes caller-provided `resolveSessionId(sessionId)`
 *   callback (for example, an audited server-to-server lookup returning `{ id, login, csrf }` or null).
 */
export function createAuthBridge(options = {}) {
  const mode = options.mode || 'disabled';
  const cookieName = options.cookieName || 'bg_session';
  const secret = options.secret || '';
  const resolveSessionId = options.resolveSessionId || null;

  if (!['disabled', 'signed-cookie'].includes(mode)) {
    throw Error('Unsupported auth bridge mode: ' + mode);
  }
  if (mode === 'signed-cookie' && (secret.length < 32 || typeof resolveSessionId !== 'function')) {
    throw Error('signed-cookie auth bridge requires a >=32-byte secret and a server-side session resolver');
  }

  return {
    mode,
    cookieName,
    async resolve(req) {
      if (mode === 'disabled') return null;
      const cookies = parseCookies(req.headers.cookie || '');
      const raw = cookies.get(cookieName);
      if (!raw) return null;
      const sessionId = verifySignedSessionCookie(raw, secret);
      if (!sessionId) return null;
      const resolved = await resolveSessionId(sessionId);
      if (!resolved || !Number.isSafeInteger(resolved.id) || resolved.id <= 0 || typeof resolved.csrf !== 'string') {
        return null;
      }
      return { id: resolved.id, csrf: resolved.csrf, bridged: true };
    },
  };
}
