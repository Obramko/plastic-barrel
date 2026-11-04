import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExternalServiceError, ExternalServiceRepository } from './external-services.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let services: ExternalServiceRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  services = new ExternalServiceRepository(test.db);
});

afterAll(async () => {
  await test?.drop();
});

describe('ExternalServiceRepository', () => {
  it('a second Spoolman is refused spoolman_exists', async () => {
    expect(await services.spoolman()).toBeNull();
    const shelf = await services.create({
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: 'http://10.0.0.5:7912',
      username: 'whiskers',
    });
    expect(shelf).toEqual({
      id: expect.any(String),
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: 'http://10.0.0.5:7912',
      username: 'whiskers',
    });
    await expect(
      services.create({ type: 'spoolman', name: 'Attic', url: 'http://10.0.0.6:7912' }),
    ).rejects.toMatchObject({ code: 'spoolman_exists' });
    await expect(
      services.create({ type: 'spoolman', name: 'Attic', url: 'http://10.0.0.6:7912' }),
    ).rejects.toBeInstanceOf(ExternalServiceError);
    expect(await services.spoolman()).toEqual(shelf);
  });

  it('changes and deletes a service', async () => {
    const current = await services.spoolman();
    if (current === null) throw new Error('no Spoolman');
    const changed = await services.update(current.id, { url: 'http://10.0.0.9:7912' });
    expect(changed).toEqual({ ...current, url: 'http://10.0.0.9:7912' });
    expect(await services.list()).toEqual([changed]);
    expect(await services.delete(current.id)).toBe(true);
    expect(await services.delete(current.id)).toBe(false);
    expect(await services.update(current.id, { name: 'Gone' })).toBeNull();
    expect(await services.spoolman()).toBeNull();
  });
});
