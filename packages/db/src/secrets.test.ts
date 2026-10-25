import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, secretKeyFromEnv } from './secrets.ts';

const key = randomBytes(32);

describe('secrets', () => {
  it('round-trips a secret', () => {
    expect(decryptSecret(encryptSecret('whiskers-api-key', key), key)).toBe('whiskers-api-key');
  });

  it('produces different ciphertext for the same input', () => {
    expect(encryptSecret('same', key)).not.toBe(encryptSecret('same', key));
  });

  it('refuses the wrong key', () => {
    expect(() => decryptSecret(encryptSecret('secret', key), randomBytes(32))).toThrow();
  });

  it('refuses a tampered token', () => {
    const token = encryptSecret('secret', key);
    const parts = token.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });

  it('reads a 32-byte base64 key from the environment', () => {
    expect(secretKeyFromEnv({ PB_SECRET_KEY: key.toString('base64') })).toEqual(key);
    expect(() => secretKeyFromEnv({})).toThrow(/PB_SECRET_KEY/);
    expect(() => secretKeyFromEnv({ PB_SECRET_KEY: randomBytes(16).toString('base64') })).toThrow(
      /32 bytes/,
    );
  });

  it('refuses a truncated authentication tag', () => {
    const parts = encryptSecret('secret', key).split('.');
    parts[2] = Buffer.from(parts[2] ?? '', 'base64url')
      .subarray(0, 4)
      .toString('base64url');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
  });
});
