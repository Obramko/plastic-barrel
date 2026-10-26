import { type CatalogSource, CatalogUnavailableError, FakeClock } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { CatalogService, CatalogStopError } from './catalog.ts';

describe('CatalogService', () => {
  it('logs the details of a source that did not answer and answers without them', async () => {
    const detail = new Error("ENOENT: no such file or directory, scandir '/srv/cat-toys/profiles'");
    const error = new CatalogUnavailableError('Cannot read the Orca profiles folder', {
      cause: detail,
    });
    const refuse = async (): Promise<never> => {
      throw error;
    };
    const source: CatalogSource = {
      id: 'orca',
      release: refuse,
      vendors: refuse,
      models: refuse,
      resolve: refuse,
      image: refuse,
    };
    const logged: Array<{ details: object; message: string }> = [];
    const catalog = new CatalogService({
      sources: [source],
      // Not reached when the source does not answer.
      models: {} as never,
      images: {} as never,
      farm: {} as never,
      clock: new FakeClock(new Date('2026-10-27T10:00:00Z')),
      log: { warn: (details, message) => logged.push({ details, message }) },
    });

    const stop = await catalog.vendors('orca').catch((failure: unknown) => failure);
    expect(stop).toBeInstanceOf(CatalogStopError);
    expect((stop as CatalogStopError).stop).toMatchObject({
      code: 'catalog_unavailable',
      message: 'Cannot read the Orca profiles folder',
    });
    expect(logged).toEqual([
      { details: { err: error, source: 'orca' }, message: expect.any(String) },
    ]);
  });
});
