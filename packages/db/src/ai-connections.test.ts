import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiConnectionError, AiConnectionRepository } from './ai-connections.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let connections: AiConnectionRepository;
const now = new Date('2026-12-21T10:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  connections = new AiConnectionRepository(test.db, randomBytes(32));
});

afterAll(async () => {
  await test?.drop();
});

const tabby = {
  name: 'Tabby (Cat AI)',
  preset: 'openrouter',
  kind: 'openai' as const,
  baseUrl: 'https://ai.example/v1',
  model: 'tabby-1',
  acceptsImages: false,
  key: 'sk-catnip',
};

describe('AiConnectionRepository', () => {
  it('stores the key encrypted and lists connections without it', async () => {
    const created = await connections.create(tabby, now);
    expect(created).toMatchObject({ name: 'Tabby (Cat AI)', hasKey: true, checkedAt: null });
    expect(JSON.stringify(await connections.list())).not.toContain('catnip');
    const row = await test.db
      .selectFrom('ai_connections')
      .selectAll()
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(row.key_encrypted).not.toContain('catnip');
    expect(await connections.config(created.id)).toEqual({
      kind: 'openai',
      baseUrl: 'https://ai.example/v1',
      model: 'tabby-1',
      key: 'sk-catnip',
    });
  });

  it('keeps the key when an update leaves it out and drops it when told', async () => {
    const created = await connections.create({ ...tabby, name: 'Calico' }, now);
    await connections.update(created.id, { name: 'Calico 2', model: 'calico-2' });
    expect(await connections.config(created.id)).toMatchObject({
      model: 'calico-2',
      key: 'sk-catnip',
    });
    await connections.update(created.id, { key: null });
    expect(await connections.config(created.id)).toMatchObject({ key: null });
    expect((await connections.list()).find((c) => c.id === created.id)).toMatchObject({
      name: 'Calico 2',
      hasKey: false,
    });
    await connections.markChecked(created.id, now);
    expect((await connections.list()).find((c) => c.id === created.id)?.checkedAt).toEqual(now);
  });

  it('gives a use its connection and empties the use when the connection goes', async () => {
    const created = await connections.create({ ...tabby, name: 'Siamese' }, now);
    expect(await connections.connectionFor('colour_suggestions')).toBeNull();
    await connections.setUse('colour_suggestions', created.id);
    expect(await connections.uses()).toEqual(new Map([['colour_suggestions', created.id]]));
    expect(await connections.connectionFor('colour_suggestions')).toMatchObject({
      id: created.id,
      config: { model: 'tabby-1', key: 'sk-catnip' },
    });
    expect(await connections.remove(created.id)).toBe(true);
    expect(await connections.uses()).toEqual(new Map());
    await connections.setUse('colour_suggestions', null);
    expect(await connections.remove(created.id)).toBe(false);
  });

  it('refuses a connection without images for a use that needs them', async () => {
    const withPhotos = new AiConnectionRepository(test.db, randomBytes(32), [
      { id: 'colour_suggestions', needs: ['text', 'images'] },
    ]);
    const blind = await withPhotos.create({ ...tabby, name: 'Blind cat', key: null }, now);
    await expect(withPhotos.setUse('colour_suggestions', blind.id)).rejects.toMatchObject({
      code: 'needs_images',
    });
    const seeing = await withPhotos.create(
      { ...tabby, name: 'Seeing cat', acceptsImages: true },
      now,
    );
    await withPhotos.setUse('colour_suggestions', seeing.id);
    await withPhotos.setUse('colour_suggestions', null);
  });

  it('refuses an unknown connection for a use', async () => {
    await expect(
      connections.setUse('colour_suggestions', '00000000-0000-4000-8000-000000000000'),
    ).rejects.toBeInstanceOf(AiConnectionError);
  });
});
