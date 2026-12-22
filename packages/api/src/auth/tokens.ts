import { createHash, randomBytes } from 'node:crypto';

/** Random bearer tokens and session ids. Only the SHA-256 hash is ever stored. */
export function newToken(): { value: string; hash: string } {
  const value = `pb_${randomBytes(32).toString('base64url')}`;
  return { value, hash: hashToken(value) };
}

/**
 * Whether a text holds one of these tokens, whole or cut short: an access token, or the link that
 * sets a new password. An upper-case letter tells a token from a name such as `pb_wand_handle.gcode`.
 */
export function holdsToken(text: string): boolean {
  return /pb_(?=[\w-]*[A-Z])[\w-]{16,}/.test(text);
}

export function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
