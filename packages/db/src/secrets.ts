import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

/**
 * Every column that holds a secret encrypted with `PB_SECRET_KEY`, with the column that names its
 * row. A restore with another key re-encrypts each of them (backup and restore design, 6.3), so a
 * new encrypted column must be added here; a test fails until it is.
 */
export const ENCRYPTED_COLUMNS = [
  { table: 'farm_secrets', column: 'value_encrypted', id: 'key' },
  { table: 'printers', column: 'api_key_encrypted', id: 'id' },
  { table: 'ai_connections', column: 'key_encrypted', id: 'id' },
] as const;

/** Encrypts a printer secret at rest with AES-256-GCM (spec 5.2.5). */
export function encryptSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

export function decryptSecret(token: string, key: Buffer): string {
  const [version, iv, tag, ciphertext] = token.split('.');
  if (version !== VERSION || iv === undefined || tag === undefined || ciphertext === undefined) {
    throw new Error('Unsupported secret format');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

/** Reads the encryption key: `PB_SECRET_KEY`, 32 bytes, base64. */
export function secretKeyFromEnv(env: NodeJS.ProcessEnv): Buffer {
  const value = env.PB_SECRET_KEY;
  if (value === undefined || value === '') {
    throw new Error('PB_SECRET_KEY is not set. Generate one with: openssl rand -base64 32');
  }
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) {
    throw new Error(`PB_SECRET_KEY must decode to 32 bytes, got ${key.length}`);
  }
  return key;
}
