import { describe, expect, it } from 'vitest';
import type { Part } from './model.ts';
import type { OrderBook } from './order-book.ts';
import type { Plate, PlateVersion } from './plates.ts';
import { buildCatalogInput, type CatalogSnapshot, runVersionsOf } from './scheduler-input.ts';

const handle: Part = {
  id: 'handle',
  name: 'Handle',
  archived: false,
  imageId: null,
  roles: [{ id: 'handle-colour', name: '', position: 0 }],
};

const plate = (overrides: Partial<Plate>): Plate => ({
  id: 'wand',
  name: 'Cat wand handles',
  printerProfileId: 'cat-tower',
  requiredTags: [],
  hassle: 'normal',
  archived: false,
  service: false,
  ...overrides,
});

const version = (overrides: Partial<PlateVersion>): PlateVersion => ({
  id: 'wand-1',
  number: 1,
  createdAt: new Date('2026-11-01T10:00:00Z'),
  durationS: 3600,
  bedTempC: 60,
  yields: { handle: 4 },
  slots: [
    { slot: 0, filamentProfileId: 'cat-pla', grams: 40, feed: 'tool' as const, nozzleC: null },
  ],
  roles: [{ partId: 'handle', roleId: 'handle-colour', slot: 0 }],
  hasFile: true,
  ...overrides,
});

const book = {
  orders: [],
  batches: [],
  lots: [],
  queuePriority: {},
  bom: {},
  world: () => ({}),
  namedOf: () => null,
  stock: 'off',
} as unknown as OrderBook;

function snapshot(plates: CatalogSnapshot['plates']): CatalogSnapshot {
  return {
    plates,
    parts: [handle],
    profiles: new Map([['cat-pla', { material: 'PLA', filamentIds: [] }]]),
    book,
  };
}

describe('the scheduler input', () => {
  const wand = { plate: plate({}), versions: [version({})] };
  const cleaning = {
    plate: plate({ id: 'bed-cleaning', name: 'Bed cleaning', service: true }),
    versions: [version({ id: 'cleaning-1', yields: {}, roles: [] })],
  };

  it('never offers a service plate as a candidate, though it can print', () => {
    const { plates } = buildCatalogInput(snapshot([wand, cleaning]), null, new Map());
    expect(plates.map((entry) => entry.id)).toEqual(['wand']);
  });

  it('still knows the versions of a service plate for its runs', () => {
    const versions = runVersionsOf(snapshot([wand, cleaning]));
    expect(versions.get('cleaning-1')?.plateId).toBe('bed-cleaning');
  });
});
