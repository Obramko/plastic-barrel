import { githubTransport, OrcaCatalogSource } from '@plastic-barrel/catalog-orca';
import { FIXTURE, idexFixture, memoryTransport } from '@plastic-barrel/catalog-orca/testing';
import { CatalogRateLimitError, type CatalogSource } from '@plastic-barrel/core';
import { FILE_GRACE_MS } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

const MITTENS = `${FIXTURE.VENDOR}/${FIXTURE.MITTENS}`;
const TABBY = `${FIXTURE.VENDOR}/${FIXTURE.TABBY}`;
const BISCUIT = `${FIXTURE.OTHER}/${FIXTURE.BISCUIT}`;

/** A source that refuses with a rate limit while `limited` is set. */
function limitable(source: CatalogSource, retryAt: Date) {
  const state = { limited: false };
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (state.limited) throw new CatalogRateLimitError(retryAt, false);
      return call(...args);
    };
  const wrapped: CatalogSource = {
    id: source.id,
    release: guard(() => source.release()),
    vendors: guard(() => source.vendors()),
    models: guard((vendor: string) => source.models(vendor)),
    resolve: guard((key: string, variants: readonly string[]) => source.resolve(key, variants)),
    image: guard((key: string) => source.image(key)),
  };
  return { source: wrapped, state };
}

describe('catalog routes', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  const transport = memoryTransport();
  const retryAt = new Date('2026-10-26T04:00:00Z');
  const orca = limitable(new OrcaCatalogSource(transport), retryAt);

  beforeAll(async () => {
    t = await createTestApp({ catalogs: () => [orca.source] });
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    await t.createUser('tiger', 'roar-roar', ['operator']);
    admin = await t.login('whiskers', 'purr-purr');
    operator = await t.login('tiger', 'roar-roar');
  });

  afterAll(async () => {
    await t?.close();
  });

  async function call(method: 'GET' | 'POST', url: string, payload?: object, cookie = admin) {
    return t.app.inject({
      method,
      url,
      cookies: { pb_session: cookie },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  it('lists vendors and their models for printers.manage only', async () => {
    const vendors = await call('GET', '/api/catalog/orca/vendors');
    expect(vendors.statusCode).toBe(200);
    expect(vendors.json()).toMatchObject({
      release: { name: 'OrcaSlicer', label: 'v9.9.9', license: 'AGPL-3.0' },
      vendors: [{ id: FIXTURE.OTHER }, { id: FIXTURE.VENDOR }],
    });
    const models = await call(
      'GET',
      `/api/catalog/orca/vendors/${encodeURIComponent(FIXTURE.VENDOR)}/models`,
    );
    expect(models.json().models.map((m: { name: string }) => m.name)).toEqual([
      FIXTURE.HAIRBALL,
      FIXTURE.MITTENS,
      FIXTURE.TABBY,
    ]);
    expect((await call('GET', '/api/catalog/orca/vendors', undefined, operator)).statusCode).toBe(
      403,
    );
    expect((await call('GET', '/api/catalog/prusa/vendors')).json().code).toBe(
      'catalog_source_not_found',
    );
    expect((await call('GET', '/api/catalog/orca/vendors/Nobody/models')).json().code).toBe(
      'catalog_entry_not_found',
    );
  });

  it('serves a model’s picture for the picker before it is imported', async () => {
    const cover = await call('GET', `/api/catalog/orca/image?key=${encodeURIComponent(MITTENS)}`);
    expect(cover.statusCode).toBe(200);
    expect(cover.headers['content-type']).toBe('image/png');
    expect(cover.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    const none = await call('GET', `/api/catalog/orca/image?key=${encodeURIComponent(TABBY)}`);
    expect(none.json().code).toBe('image_not_found');
  });

  it('previews an import, stores it, and then previews it as unchanged', async () => {
    const picks = {
      models: [
        { key: MITTENS, variants: ['0.4', '0.8'] },
        { key: TABBY, variants: ['0.4'] },
      ],
    };
    const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().models).toMatchObject([
      {
        key: MITTENS,
        action: 'create',
        bed: { shape: 'rectangle', width: 220, maxHeight: 250 },
        profiles: [
          { variant: '0.4', action: 'create', ownBed: false },
          { variant: '0.8', action: 'create', ownBed: true, bed: { maxHeight: 240 } },
        ],
      },
      { key: TABBY, action: 'create', bed: { shape: 'circle' } },
    ]);
    expect(await t.models.listModels()).toEqual([]);

    const done = await call('POST', '/api/catalog/orca/import', picks);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({
      failed: [],
      stopped: null,
      imported: [
        { key: MITTENS, created: true, profiles: [{ created: true }, { created: true }] },
        { key: TABBY, created: true },
      ],
    });
    const [mittens, tabby] = await t.models.listModels();
    expect(mittens).toMatchObject({
      name: FIXTURE.MITTENS,
      vendor: FIXTURE.VENDOR,
      variants: ['0.4', '0.6', '0.8'],
      imageId: expect.stringMatching(/^[0-9a-f]{64}$/),
      source: {
        id: 'orca',
        key: MITTENS,
        ref: { sourceName: 'OrcaSlicer', release: 'v9.9.9', license: 'AGPL-3.0' },
      },
    });
    expect(tabby?.imageId).toBeNull();
    // The imported model holds its picture, which the picture route then serves.
    const held = { consumers: ['printer_model'], role: 'photo' };
    expect(await t.files.isUsed(mittens?.imageId ?? '', held)).toBe(true);
    const served = await call('GET', `/api/images/${mittens?.imageId}`);
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    const profiles = await t.models.listProfiles();
    expect(profiles.find((p) => p.variant === '0.8')?.bed?.maxHeight).toBe(240);
    expect(profiles.find((p) => p.variant === '0.4' && p.modelId === mittens?.id)?.bed).toBeNull();

    const again = await call('POST', '/api/catalog/orca/import/preview', picks);
    expect(again.json().models.map((m: { action: string }) => m.action)).toEqual([
      'unchanged',
      'unchanged',
    ]);
    const listed = await call(
      'GET',
      `/api/catalog/orca/vendors/${encodeURIComponent(FIXTURE.VENDOR)}/models`,
    );
    const marked = listed.json().models.find((m: { key: string }) => m.key === MITTENS);
    expect(marked.imported).toEqual({ modelId: mittens?.id, variants: ['0.4', '0.8'] });
  });

  it('previews and imports a printer’s copy and mirror modes as profiles of its one model', async () => {
    for (const [path, bytes] of idexFixture()) transport.files.set(path, bytes);
    const picks = { models: [{ key: `${FIXTURE.TOWERS}/${FIXTURE.TOWER}`, variants: ['0.4'] }] };
    const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
    expect(
      preview
        .json()
        .models[0].profiles.map((profile: { mode: string; ownBed: boolean }) => [
          profile.mode,
          profile.ownBed,
        ]),
    ).toEqual([
      ['single', false],
      ['copy', true],
      ['mirror', true],
    ]);
    const done = await call('POST', '/api/catalog/orca/import', picks);
    expect(done.json().imported[0].profiles).toHaveLength(3);
    const tower = (await t.models.listModels()).filter((model) => model.vendor === FIXTURE.TOWERS);
    expect(tower.map((model) => model.name)).toEqual([FIXTURE.TOWER]);
    const modes = (await t.models.listProfiles())
      .filter((profile) => profile.modelId === tower[0]?.id)
      .map((profile) => profile.mode)
      .sort();
    expect(modes).toEqual(['copy', 'mirror', 'single']);
  });

  it('writes the thumbnails of a preset to the imported profiles', async () => {
    const profiles = await t.models.listProfiles();
    const sizesOfVariant = async (variant: string, model: string) => {
      const found = profiles.find(
        (p) => p.variant === variant && p.name.startsWith(model) && p.source !== null,
      );
      return (await t.settings.overrides('profile', found?.id ?? '')).serviceThumbnails;
    };
    expect(await sizesOfVariant('0.4', FIXTURE.MITTENS)).toBe('380x380/COLPIC,210x210/COLPIC');
    expect(await sizesOfVariant('0.8', FIXTURE.MITTENS)).toBe('380x380/COLPIC,210x210/COLPIC');
    expect(await sizesOfVariant('0.4', FIXTURE.TABBY)).toBeUndefined();
  });

  it('shows what changed upstream and updates the stored model', async () => {
    const path = `${FIXTURE.VENDOR}/machine/fdm_whiskers_common.json`;
    const base = JSON.parse(new TextDecoder().decode(transport.files.get(path)));
    transport.files.set(
      path,
      new TextEncoder().encode(JSON.stringify({ ...base, printable_height: '260' })),
    );
    const picks = { models: [{ key: MITTENS, variants: ['0.4'] }] };
    const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
    expect(preview.json().models[0]).toMatchObject({
      action: 'update',
      changes: ['bed'],
      profiles: [{ variant: '0.4', action: 'unchanged' }],
    });
    await call('POST', '/api/catalog/orca/import', picks);
    const mittens = (await t.models.listModels()).find((m) => m.source?.key === MITTENS);
    expect(mittens?.bed.maxHeight).toBe(260);
    // The 0.8 profile was not picked again and stays.
    expect((await t.models.listProfiles()).filter((p) => p.modelId === mittens?.id)).toHaveLength(
      2,
    );
  });

  it('imports what it can and names what failed', async () => {
    const response = await call('POST', '/api/catalog/orca/import', {
      models: [
        { key: BISCUIT, variants: ['0.2', '0.4'] },
        { key: `${FIXTURE.VENDOR}/Nobody`, variants: ['0.4'] },
      ],
    });
    expect(response.json()).toMatchObject({
      imported: [{ key: BISCUIT, profiles: [{ created: true }] }],
      failed: [
        { key: BISCUIT, variant: '0.4', reason: expect.stringMatching(/cycle/) },
        { key: `${FIXTURE.VENDOR}/Nobody`, variant: null },
      ],
    });
  });

  it('keeps a picture uploaded for an imported model that has no cover in the source', async () => {
    const tabby = (await t.models.listModels()).find((m) => m.source?.key === TABBY);
    expect(tabby?.imageId).toBeNull();
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printer-models/${tabby?.id}/image`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('89504e470d0a1a0a7461626279', 'hex'),
    });
    const picture: string = uploaded.json().imageId;
    expect(picture).toMatch(/^[0-9a-f]{64}$/);

    const picks = { models: [{ key: TABBY, variants: ['0.4'] }] };
    const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
    expect(preview.json().models[0]).toMatchObject({ action: 'unchanged', changes: [] });
    await call('POST', '/api/catalog/orca/import', picks);
    expect((await t.models.getModel(tabby?.id ?? ''))?.imageId).toBe(picture);
    expect(await t.files.stat(picture)).not.toBeNull();
  });

  it('does not promise a new picture for a cover that is not really a PNG', async () => {
    const path = `${MITTENS}_cover.png`;
    const cover = transport.files.get(path) as Uint8Array;
    const before = (await t.models.listModels()).find((m) => m.source?.key === MITTENS);
    transport.files.set(path, new TextEncoder().encode('<svg onload="alert(1)"/>'));
    try {
      const picks = { models: [{ key: MITTENS, variants: ['0.4'] }] };
      const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
      expect(preview.json().models[0]).toMatchObject({ action: 'unchanged', changes: [] });
      await call('POST', '/api/catalog/orca/import', picks);
      expect((await t.models.getModel(before?.id ?? ''))?.imageId).toBe(before?.imageId);
    } finally {
      transport.files.set(path, cover);
    }
  });

  it('releases the old picture when the source brings a new one', async () => {
    const path = `${MITTENS}_cover.png`;
    const cover = transport.files.get(path) as Uint8Array;
    const before = (await t.models.listModels()).find((m) => m.source?.key === MITTENS);
    const newCover = new Uint8Array([...cover, ...new TextEncoder().encode('new fur')]);
    const started = t.clock.now();
    transport.files.set(path, newCover);
    try {
      const picks = { models: [{ key: MITTENS, variants: ['0.4'] }] };
      const preview = await call('POST', '/api/catalog/orca/import/preview', picks);
      expect(preview.json().models[0]).toMatchObject({ action: 'update', changes: ['picture'] });

      t.clock.advance(FILE_GRACE_MS + 1000);
      await call('POST', '/api/catalog/orca/import', picks);
      const after = (await t.models.listModels()).find((m) => m.source?.key === MITTENS);
      expect(after?.imageId).toMatch(/^[0-9a-f]{64}$/);
      expect(after?.imageId).not.toBe(before?.imageId);
      expect(await t.files.isUsed(after?.imageId ?? '', { consumers: ['printer_model'] })).toBe(
        true,
      );
      expect(await t.files.stat(before?.imageId ?? '')).toBeNull();
    } finally {
      // The rate limit test after this one counts on the clock where the file started.
      t.clock.set(started);
      transport.files.set(path, cover);
    }
  });

  it('answers a rate limit with when to retry, and tells the farm once', async () => {
    orca.state.limited = true;
    try {
      const first = await call('GET', '/api/catalog/orca/vendors');
      expect(first.statusCode).toBe(429);
      expect(first.headers['retry-after']).toBe('3600');
      expect(first.json()).toEqual({
        code: 'catalog_rate_limited',
        error: expect.any(String),
        retryAt: retryAt.toISOString(),
        tokenUsed: false,
      });
      const second = await call('POST', '/api/catalog/orca/import', {
        models: [{ key: MITTENS, variants: ['0.4'] }],
      });
      expect(second.statusCode).toBe(429);
      const notes = await t.notifications.list({
        userId: (await t.accounts.findUserByUsername('whiskers'))?.id ?? '',
        limit: 50,
        unreadOnly: false,
      });
      expect(
        notes.filter((n) => n.kind === 'catalog_rate_limited').map((n) => [n.printerId, n.reason]),
      ).toEqual([[null, 'anonymous']]);
    } finally {
      orca.state.limited = false;
    }
  });
});

describe('a rate limit partway through', () => {
  let t: TestApp;
  let admin: string;
  const transport = memoryTransport();
  const read = transport.read.bind(transport);
  const retryAt = new Date('2026-10-26T04:00:00Z');
  const limit = { after: Number.POSITIVE_INFINITY, reads: 0 };
  transport.read = async (snapshot, path) => {
    limit.reads += 1;
    if (limit.reads > limit.after) throw new CatalogRateLimitError(retryAt, false);
    return read(snapshot, path);
  };

  beforeAll(async () => {
    t = await createTestApp({ catalogs: () => [new OrcaCatalogSource(transport)] });
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    admin = await t.login('whiskers', 'purr-purr');
  });

  afterAll(async () => {
    await t?.close();
  });

  it('answers 429 for the models list and the preview, and tells the farm once', async () => {
    // The vendor index goes through; the first model file is refused.
    limit.reads = 0;
    limit.after = 1;
    const models = await t.app.inject({
      method: 'GET',
      url: `/api/catalog/orca/vendors/${encodeURIComponent(FIXTURE.VENDOR)}/models`,
      cookies: { pb_session: admin },
    });
    expect(models.statusCode).toBe(429);
    expect(models.json()).toMatchObject({
      code: 'catalog_rate_limited',
      retryAt: retryAt.toISOString(),
    });

    // Index and model file go through; the first preset is refused.
    limit.reads = 0;
    limit.after = 2;
    const preview = await t.app.inject({
      method: 'POST',
      url: '/api/catalog/orca/import/preview',
      cookies: { pb_session: admin },
      payload: { models: [{ key: MITTENS, variants: ['0.4', '0.8'] }] },
    });
    expect(preview.statusCode).toBe(429);
    expect(limit.reads).toBe(3);

    const notes = await t.notifications.list({
      userId: (await t.accounts.findUserByUsername('whiskers'))?.id ?? '',
      limit: 50,
      unreadOnly: false,
    });
    expect(notes.filter((n) => n.kind === 'catalog_rate_limited')).toHaveLength(1);
  });
});

describe('the GitHub token', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;
  const sent: Array<string | null> = [];

  beforeAll(async () => {
    t = await createTestApp({
      catalogs: ({ secrets, clock }) => [
        new OrcaCatalogSource(
          githubTransport({
            clock,
            token: () => secrets.get('github_token'),
            fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
              sent.push(new Headers(init?.headers).get('authorization'));
              return new Response('{}', {
                status: 403,
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1793000000' },
              });
            }) as typeof fetch,
          }),
        ),
      ],
    });
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    await t.createUser('tiger', 'roar-roar', ['operator']);
    admin = await t.login('whiskers', 'purr-purr');
    operator = await t.login('tiger', 'roar-roar');
  });

  afterAll(async () => {
    await t?.close();
  });

  it('is set and removed by settings.manage and never sent back', async () => {
    const put = (token: string | null, cookie = admin) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/github-token',
        cookies: { pb_session: cookie },
        payload: { token },
      });
    expect((await put('ghp_catnip', operator)).statusCode).toBe(403);
    const set = await put('ghp_catnip');
    expect(set.json()).toEqual({ configured: true, updatedAt: '2026-10-26T03:00:00.000Z' });
    expect(set.body).not.toContain('catnip');
    expect(await t.secrets.get('github_token')).toBe('ghp_catnip');
    expect((await put('has spaces')).statusCode).toBe(400);

    const vendors = await t.app.inject({
      method: 'GET',
      url: '/api/catalog/orca/vendors',
      cookies: { pb_session: admin },
    });
    expect(vendors.statusCode).toBe(429);
    expect(vendors.json().tokenUsed).toBe(true);
    expect(sent).toEqual(['Bearer ghp_catnip']);

    expect((await put(null)).json()).toEqual({ configured: false, updatedAt: null });
    const read = await t.app.inject({
      method: 'GET',
      url: '/api/settings/github-token',
      cookies: { pb_session: admin },
    });
    expect(read.json()).toEqual({ configured: false, updatedAt: null });
  });
});
