import { randomBytes } from 'node:crypto';
import { FakeClock } from '@plastic-barrel/core';
import { FarmSecretRepository } from '@plastic-barrel/db';
import { createTestDatabase, type TestDatabase } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PushKeys } from './keys.ts';
import { resultOf } from './send.ts';

let test: TestDatabase;

beforeAll(async () => {
  test = await createTestDatabase();
});

afterAll(async () => {
  await test?.drop();
});

describe('PushKeys', () => {
  it('makes one pair for the farm, keeps it encrypted and finds it after a restart', async () => {
    const clock = new FakeClock(new Date('2026-12-22T09:00:00Z'));
    const secrets = new FarmSecretRepository(test.db, randomBytes(32));
    const keys = new PushKeys({ secrets, clock });
    const [first, second] = await Promise.all([keys.pair(), keys.pair()]);
    expect(second).toBe(first);
    expect(Buffer.from(first.publicKey, 'base64url')).toHaveLength(65);
    expect(await new PushKeys({ secrets, clock }).pair()).toEqual(first);
    const row = await test.db.selectFrom('farm_secrets').selectAll().executeTakeFirstOrThrow();
    expect(row.value_encrypted).not.toContain(first.privateKey);
  });

  it('tries again after a failure instead of keeping it', async () => {
    let up = false;
    const kept = new Map<string, string>();
    const keys = new PushKeys({
      clock: new FakeClock(new Date('2026-12-22T09:00:00Z')),
      secrets: {
        get: async (key) => {
          if (!up) throw new Error('the database is away');
          return kept.get(key) ?? null;
        },
        set: async (key, value) => void kept.set(key, value),
      },
    });
    await expect(keys.pair()).rejects.toThrow();
    up = true;
    expect((await keys.pair()).publicKey).not.toBe('');
  });
});

describe('a push service’s answer', () => {
  it('tells an ended subscription from a refusal and from trouble that passes', () => {
    expect([404, 410].map(resultOf)).toEqual(['gone', 'gone']);
    expect([400, 401, 403, 413].map(resultOf)).toEqual(Array(4).fill('refused'));
    expect([429, 500, 503].map(resultOf)).toEqual(Array(3).fill('failed'));
  });
});
