import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FarmSecretRepository } from './farm-secrets.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let secrets: FarmSecretRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  secrets = new FarmSecretRepository(test.db, randomBytes(32));
});

afterAll(async () => {
  await test?.drop();
});

describe('FarmSecretRepository', () => {
  it('keeps a secret encrypted and gives it back', async () => {
    const now = new Date('2026-10-27T10:00:00Z');
    expect(await secrets.get('github_token')).toBeNull();
    expect(await secrets.updatedAt('github_token')).toBeNull();
    await secrets.set('github_token', 'ghp_catnip', now);
    expect(await secrets.get('github_token')).toBe('ghp_catnip');
    expect(await secrets.updatedAt('github_token')).toEqual(now);
    const row = await test.db.selectFrom('farm_secrets').selectAll().executeTakeFirstOrThrow();
    expect(row.value_encrypted).not.toContain('catnip');

    await secrets.set('github_token', 'ghp_laser', new Date('2026-10-27T11:00:00Z'));
    expect(await secrets.get('github_token')).toBe('ghp_laser');
    await secrets.clear('github_token');
    expect(await secrets.get('github_token')).toBeNull();
  });
});
