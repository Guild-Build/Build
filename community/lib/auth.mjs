import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const random = () => randomBytes(32).toString('base64url');
export const hash = s => createHash('sha256').update(s).digest('hex');
export const challenge = s => createHash('sha256').update(s).digest('base64url');

export function equal(a, b) {
  return typeof a === 'string' &&
    typeof b === 'string' &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function jwt(secret, role, sub) {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ role, ...(sub ? { sub: String(sub) } : {}), exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url');
  return `${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`;
}

export class OAuthStates {
  constructor() {
    this.states = new Map();
  }
  create(next) {
    const state = random();
    const verifier = random();
    for (const [k, v] of this.states) if (v.expires < Date.now()) this.states.delete(k);
    if (this.states.size >= 1000) throw Error('Login capacity reached');
    this.states.set(state, { verifier, next, expires: Date.now() + 600000 });
    return { state, challenge: challenge(verifier) };
  }
  consume(state, cookie) {
    const entry = this.states.get(state);
    this.states.delete(state);
    if (!equal(state, cookie) || !entry || entry.expires < Date.now()) {
      throw Error('Login state expired or invalid');
    }
    return entry;
  }
}
