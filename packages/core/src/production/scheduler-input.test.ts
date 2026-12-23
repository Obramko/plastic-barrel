import { describe, expect, it } from 'vitest';
import type { Order, Part } from './model.ts';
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
  archived: false,
  chosenVersionId: null,
  service: false,
  clearsItself: false,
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

const handles: Order = {
  id: 'handles',
  name: 'Wand handles',
  deadline: null,
  customerId: null,
  target: { kind: 'part', partId: 'handle', count: 10 },
  state: 'active',
  parts: [],
  made: { handle: 4 },
  createdAt: new Date('2026-11-01T10:00:00Z'),
};

function snapshot(plates: CatalogSnapshot['plates'], orders: Order[] = []): CatalogSnapshot {
  return {
    plates,
    parts: [handle],
    profiles: new Map([['cat-pla', { material: 'PLA', filamentIds: [] }]]),
    orders,
    bom: {},
    world: () => ({ namedFilaments: new Map(), deltaE: 5, effects: new Map() }),
  };
}

describe('the scheduler input', () => {
  const wand = { plate: plate({}), versions: [version({})] };
  const cleaning = {
    plate: plate({ id: 'bed-cleaning', name: 'Bed cleaning', service: true }),
    versions: [version({ id: 'cleaning-1', yields: {}, roles: [] })],
  };

  it('offers the version a person chose, not the newest', () => {
    const chosen = {
      plate: plate({ chosenVersionId: 'wand-1' }),
      versions: [version({}), version({ id: 'wand-2', number: 2, durationS: 4800 })],
    };
    const [offered] = buildCatalogInput(snapshot([chosen]), null).plates;
    expect([offered?.versionId, offered?.durationS]).toEqual(['wand-1', 3600]);
  });

  it('never offers a service plate as a candidate, though it can print', () => {
    const { plates } = buildCatalogInput(snapshot([wand, cleaning]), null);
    expect(plates.map((entry) => entry.id)).toEqual(['wand']);
  });

  it('gives an active order the parts it needs less those it made', () => {
    const paused = { ...handles, id: 'paused', state: 'paused' as const };
    const { orders } = buildCatalogInput(snapshot([wand], [handles, paused]), null);
    expect(orders.map((order) => [order.id, order.demand.map((part) => part.count)])).toEqual([
      ['handles', [6]],
    ]);
  });

  it('still knows the versions of a service plate for its runs', () => {
    const versions = runVersionsOf(snapshot([wand, cleaning]));
    expect(versions.get('cleaning-1')?.plateId).toBe('bed-cleaning');
  });
});
