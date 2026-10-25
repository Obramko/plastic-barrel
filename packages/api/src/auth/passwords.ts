import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const argon2Async = promisify(argon2);

/** OWASP minimum for argon2id: 19 MiB, 2 passes, 1 lane. */
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };

async function derive(password: string, nonce: Buffer, params: typeof PARAMS): Promise<Buffer> {
  return argon2Async('argon2id', { message: password, nonce, ...params });
}

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const hash = await derive(password, nonce, PARAMS);
  const encoded = `m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}`;
  return `argon2id$${encoded}$${nonce.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, encoded, salt, expected] = stored.split('$');
  if (
    algorithm !== 'argon2id' ||
    encoded === undefined ||
    salt === undefined ||
    expected === undefined
  ) {
    return false;
  }
  const params = Object.fromEntries(encoded.split(',').map((pair) => pair.split('=')));
  const memory = Number(params.m);
  const passes = Number(params.t);
  const parallelism = Number(params.p);
  if (![memory, passes, parallelism].every(Number.isInteger)) return false;
  const expectedHash = Buffer.from(expected, 'base64url');
  const actual = await derive(password, Buffer.from(salt, 'base64url'), {
    memory,
    passes,
    parallelism,
    tagLength: expectedHash.length,
  });
  return actual.length === expectedHash.length && timingSafeEqual(actual, expectedHash);
}

/** A valid hash of a random password, used to spend the same time when the user does not exist. */
export const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));
