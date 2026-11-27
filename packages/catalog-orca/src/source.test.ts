import { CatalogNotFoundError, CatalogRateLimitError, describeBed } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { OrcaCatalogSource } from './source.ts';
import { FIXTURE, idexFixture, memoryTransport } from './testing.ts';

const MITTENS_KEY = `${FIXTURE.VENDOR}/${FIXTURE.MITTENS}`;

describe('OrcaCatalogSource', () => {
  it('lists the vendors with a machine folder and the models that have a cover', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    expect(await source.vendors()).toEqual([
      { id: FIXTURE.OTHER, name: FIXTURE.OTHER, models: [FIXTURE.BISCUIT] },
      { id: FIXTURE.VENDOR, name: FIXTURE.VENDOR, models: [FIXTURE.HAIRBALL, FIXTURE.MITTENS] },
    ]);
  });

  it('lists a vendor’s models with their nozzles, technology and pictures', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    expect(await source.models(FIXTURE.VENDOR)).toEqual([
      {
        key: `${FIXTURE.VENDOR}/${FIXTURE.HAIRBALL}`,
        vendor: FIXTURE.VENDOR,
        name: FIXTURE.HAIRBALL,
        technology: 'fgf',
        variants: ['1.0'],
        hasImage: true,
      },
      expect.objectContaining({ name: FIXTURE.MITTENS, variants: ['0.4', '0.6', '0.8'] }),
      expect.objectContaining({ name: FIXTURE.TABBY, hasImage: false }),
    ]);
    await expect(source.models('Nobody')).rejects.toBeInstanceOf(CatalogNotFoundError);
  });

  it('resolves a model and the chosen nozzles, each profile with its own bed', async () => {
    const transport = memoryTransport();
    const source = new OrcaCatalogSource(transport);
    const { model, profiles, failed } = await source.resolve(MITTENS_KEY, ['0.4', '0.8']);
    expect(model).toMatchObject({
      key: MITTENS_KEY,
      name: FIXTURE.MITTENS,
      variants: ['0.4', '0.6', '0.8'],
      bed: { maxHeight: 250, exclude: [] },
      ref: {
        vendor: FIXTURE.VENDOR,
        vendorVersion: '01.02.00.03',
        path: `resources/profiles/${FIXTURE.VENDOR}/machine/${FIXTURE.MITTENS}.json`,
        release: 'v9.9.9',
        commit: 'c0ffee0000000000000000000000000000000000',
        model: FIXTURE.MITTENS,
        modelId: 'Whiskers-Mittens-220',
      },
    });
    expect(model.ref.blobSha).toMatch(/^[0-9a-f]{40}$/);
    expect(describeBed(model.bed.polygon)).toMatchObject({ shape: 'rectangle', width: 220 });
    expect(failed).toEqual([]);
    expect(profiles.map((profile) => [profile.variant, profile.bed.maxHeight])).toEqual([
      ['0.4', 250],
      ['0.8', 240],
    ]);
    expect(profiles[1]).toMatchObject({
      key: `${FIXTURE.VENDOR}/${FIXTURE.MITTENS} 0.8 nozzle`,
      name: `${FIXTURE.MITTENS} 0.8 nozzle`,
      nozzleDiameters: [0.8],
      nozzleType: 'hardened_steel',
      gcodeFlavor: 'klipper',
      ref: {
        preset: `${FIXTURE.MITTENS} 0.8 nozzle`,
        inherits: `${FIXTURE.MITTENS} 0.4 nozzle > fdm_whiskers_common > fdm_machine_common`,
      },
    });
    // Bed textures and 3D bed models are never fetched.
    expect(transport.reads.some((path) => /\.(stl|svg)$/.test(path))).toBe(false);
  });

  it('takes the model’s bed from the next nozzle when the 0.4 preset is broken', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    const key = `${FIXTURE.OTHER}/${FIXTURE.BISCUIT}`;
    const { model, profiles, failed } = await source.resolve(key, ['0.2', '0.4', '0.6', '0.3']);
    expect(model.bed.maxHeight).toBe(120);
    expect(profiles.map((profile) => profile.variant)).toEqual(['0.2']);
    expect(failed).toEqual([
      { variant: '0.4', reason: expect.stringMatching(/cycle/) },
      { variant: '0.6', reason: expect.stringMatching(/missing/) },
      { variant: '0.3', reason: expect.stringMatching(/no 0.3 nozzle/) },
    ]);
  });

  it('finds a preset that is not named after its model', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    const { model, profiles } = await source.resolve(`${FIXTURE.OTHER}/${FIXTURE.KITTEN}`, ['0.4']);
    expect(model.bed.maxHeight).toBe(180);
    expect(profiles.map((profile) => profile.name)).toEqual(['MyKitten 0.4 nozzle']);
  });

  it('refuses an unknown model', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    await expect(source.resolve(`${FIXTURE.VENDOR}/Nobody`, ['0.4'])).rejects.toBeInstanceOf(
      CatalogNotFoundError,
    );
    await expect(source.resolve('no-slash', ['0.4'])).rejects.toBeInstanceOf(CatalogNotFoundError);
  });

  it('gives the cover picture, or none', async () => {
    const source = new OrcaCatalogSource(memoryTransport());
    const cover = await source.image(MITTENS_KEY);
    expect(cover?.mediaType).toBe('image/png');
    expect([...(cover?.bytes.slice(0, 4) ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(await source.image(`${FIXTURE.VENDOR}/${FIXTURE.TABBY}`)).toBeNull();
  });

  describe('when the transport stops answering', () => {
    const retryAt = new Date('2026-10-27T12:00:00Z');

    /** A memory transport that refuses with a rate limit from the `limit`-th read on. */
    function limitedAfter(limit: number) {
      const transport = memoryTransport();
      const read = transport.read.bind(transport);
      let reads = 0;
      transport.read = async (snapshot, path) => {
        reads += 1;
        if (reads >= limit) throw new CatalogRateLimitError(retryAt, false);
        return read(snapshot, path);
      };
      return { transport, reads: () => reads };
    }

    it('lets a rate limit while listing models end the list instead of shortening it', async () => {
      // The index is read first; the second read is a model file.
      const { transport } = limitedAfter(2);
      const source = new OrcaCatalogSource(transport);
      await expect(source.models(FIXTURE.VENDOR)).rejects.toBeInstanceOf(CatalogRateLimitError);
    });

    it('stops resolving at a rate limit rather than reading every other preset', async () => {
      // Index, model file, then the 0.4 preset is refused.
      const { transport, reads } = limitedAfter(3);
      const source = new OrcaCatalogSource(transport);
      await expect(source.resolve(MITTENS_KEY, ['0.4', '0.8'])).rejects.toMatchObject({
        name: 'CatalogRateLimitError',
        retryAt,
      });
      expect(reads()).toBe(3);
    });
  });

  describe('printers with copy and mirror modes', () => {
    const towers = () => new OrcaCatalogSource(memoryTransport(idexFixture()));
    const towerKey = `${FIXTURE.TOWERS}/${FIXTURE.TOWER}`;

    it('lists a mode model only when its single-mode model is missing', async () => {
      const names = (await towers().models(FIXTURE.TOWERS)).map((model) => model.name);
      expect(names).toEqual([FIXTURE.TOWER, `${FIXTURE.POST} COPY MODE`]);
    });

    it('resolves a nozzle into its single, copy and mirror profiles', async () => {
      const { profiles, failed } = await towers().resolve(towerKey, ['0.4']);
      expect(failed).toEqual([]);
      expect(
        profiles.map((profile) => [
          profile.name,
          profile.mode,
          describeBed(profile.bed.polygon).width,
          profile.ref.model,
        ]),
      ).toEqual([
        [`${FIXTURE.TOWER} 0.4 nozzle`, 'single', 500, undefined],
        [`${FIXTURE.TOWER} COPY MODE 0.4 nozzle`, 'copy', 250, `${FIXTURE.TOWER} COPY MODE`],
        [`${FIXTURE.TOWER} MIRROR MODE 0.4 nozzle`, 'mirror', 200, `${FIXTURE.TOWER} MIRROR MODE`],
      ]);
    });

    it('gives the profiles of a lone mode model their mode', async () => {
      const { profiles } = await towers().resolve(`${FIXTURE.TOWERS}/${FIXTURE.POST} COPY MODE`, [
        '0.4',
      ]);
      expect(profiles.map((profile) => profile.mode)).toEqual(['copy']);
    });
  });
});
