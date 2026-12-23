import { describe, expect, it } from 'vitest';
import { type FilamentSuggestionDeps, suggestFilament } from './filament-suggestion.ts';

/**
 * Whiskers paused at a change to a slot of 236 g by a slicer that counts at 1.27, with green PETG
 * (filament 7) and grey PETG (filament 8) on the shelf.
 */
function deps(
  shelf: Array<{ id: string; filamentId: string; remainingG: number }>,
  densities: Record<string, number>,
): FilamentSuggestionDeps {
  const view = {
    id: 'whiskers',
    state: 'paused',
    spool: null,
    tools: [],
    snapshot: { activeTool: null, job: { state: 'paused' } },
  };
  const slot = (number: number, grams: number) => ({
    slot: number,
    filamentProfileId: 'petg',
    grams,
    slicerDensity: 1.27,
    feed: 'pause',
    nozzleC: 240,
  });
  const filament = (id: string) => ({ id, name: `Catnip ${id}`, material: 'PETG', vendor: null });
  const run = {
    state: 'paused',
    printerId: 'whiskers',
    versionId: 'v1',
    atChange: true,
    changesPassed: 0,
    allocation: [],
  };
  return {
    farm: { view: () => view, views: () => [view], heldSpools: () => new Set() },
    control: { changeHeads: async () => ({ tools: [0] }) },
    runs: { open: async () => run, lastNozzleTemps: async () => ({}) },
    plates: {
      version: async () => ({ slots: [slot(0, 10), slot(1, 236)], roles: [], pauseChanges: [] }),
    },
    orders: { shelf: async () => ({ orders: [], world: () => ({}), namedOf: () => null }) },
    colours: {
      getProfile: async () => ({ filamentIds: ['7', '8'], material: 'PETG' }),
      listNamed: async () => [],
      namedFilaments: async () => new Map(),
    },
    effects: { list: async () => [], marks: async () => new Map() },
    spoolman: {
      filaments: async () => [filament('7'), filament('8')],
      spools: async () => shelf.map((spool) => ({ ...spool, usedG: 700, registeredAt: null })),
    },
    densities: { on: async () => (_printer: string, id: string) => densities[id] ?? null },
  } as unknown as FilamentSuggestionDeps;
}

describe('the spool a filament change suggests', () => {
  const shelf = [
    { id: '1', filamentId: '7', remainingG: 230 },
    { id: '2', filamentId: '8', remainingG: 231 },
  ];

  it('is measured against what the printer takes of its own filament', async () => {
    // 233 g of the green one, 227 g of the grey one.
    const suggested = await suggestFilament(deps(shelf, { '7': 1.256, '8': 1.219 }), 'whiskers');
    expect(suggested?.spool?.id).toBe('2');
    expect(suggested?.needsG).toBeCloseTo((236 * 1.219) / 1.27, 6);
  });

  it('is measured against the slicer’s grams where no density is known', async () => {
    const enough = [...shelf, { id: '3', filamentId: '7', remainingG: 236 }];
    const suggested = await suggestFilament(deps(enough, {}), 'whiskers');
    expect(suggested).toMatchObject({ spool: { id: '3' }, needsG: 236 });
    expect(await suggestFilament(deps([], { '7': 1.256 }), 'whiskers')).toMatchObject({
      spool: null,
      needsG: 236,
    });
  });
});
