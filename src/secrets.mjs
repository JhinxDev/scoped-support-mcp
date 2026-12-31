import { createHash, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(String(value)).digest();

/** Constant-time comparison; hashing first makes the two sides the same length. */
export const safeEqual = (a, b) => timingSafeEqual(digest(a), digest(b));

/** True when an Authorization header carries exactly this bearer token. */
export function hasBearer(header, token) {
  if (!token || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice(7), token);
}
