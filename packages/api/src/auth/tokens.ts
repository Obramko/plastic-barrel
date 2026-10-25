import { createHash, randomBytes } from 'node:crypto';

/** Random bearer tokens and session ids. Only the SHA-256 hash is ever stored. */
export function newToken(): { value: string; hash: string } {
  const value = `pb_${randomBytes(32).toString('base64url')}`;
  return { value, hash: hashToken(value) };
}

export function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
