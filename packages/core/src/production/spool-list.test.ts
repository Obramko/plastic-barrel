import { describe, expect, it } from 'vitest';
import { listSpools, type SpoolQuery, type SpoolRow } from './spool-list.ts';

const COLOURS = [
  { name: 'black', hex: '#000000' },
  { name: 'pink', hex: '#ff88aa' },
  { name: 'grey', hex: '#888888' },
] as const;

/** Spool `n`: filaments cycle through PLA black, PLA pink, PETG grey and an unnamed PLA. */
function row(n: number, overrides: Partial<SpoolRow> = {}): SpoolRow {
  const kind = n % 4;
  const colour = COLOURS[kind] ?? null;
  return {
    id: String(n),
    filament: {
      id: String(kind + 1),
      name: ['Cat PLA Black', 'Cat PLA Pink', 'Tabby PETG Grey', 'Plain PLA'][kind] ?? '',
      vendor: kind === 2 ? 'Purr Plastics' : 'Whisker Works',
      material: kind === 2 ? 'PETG' : 'PLA',
      colourHex: colour?.hex ?? null,
      multiColourHexes: null,
      multiColourKind: null,
      namedColour: colour?.name ?? null,
      effect: null,
      ordinary: false,
    },
    remainingG: 1000 - (n % 10) * 50,
    spoolmanG: 1000 - (n % 10) * 50,
    correction: null,
    comment: null,
    state: n % 3 === 0 ? 'new' : 'started',
    link: kind === 0 ? 'linked' : kind === 2 ? 'other_material' : 'not_linked',
    printer: null,
    ...overrides,
  };
}

const ALL: SpoolQuery = {
  profileId: 'cat-pla-basic',
  search: '',
  material: null,
  maker: null,
  colour: null,
  state: 'all',
  firstOf: null,
  limit: 20,
};

describe('listSpools', () => {
  const rows = Array.from({ length: 187 }, (_, i) => row(i + 1));

  it('187 spools come back as found N of M with bounded groups', () => {
    const list = listSpools(rows, { ...ALL, material: 'PLA' });
    expect(list.total).toBe(187);
    expect(list.found).toBe(140);
    expect(list.linked.count).toBe(46);
    expect(list.linked.spools).toHaveLength(20);
    expect(list.other.count).toBe(94);
    expect(list.other.spools).toHaveLength(20);
  });

  it('finds a spool by its filament’s effect in either language', () => {
    const glowing = row(1);
    glowing.filament.effect = { id: 'glow-id', builtin: 'glow', name: null };
    const found = (search: string) => {
      const list = listSpools([glowing, row(2)], { ...ALL, search });
      return [...list.linked.spools, ...list.other.spools].map((spool) => spool.id);
    };
    expect(found('світн')).toEqual(['1']);
    expect(found('glow')).toEqual(['1']);
  });

  it('linked spools come first, others say not linked or other material', () => {
    const list = listSpools(rows, ALL);
    expect(list.linked.spools.every((spool) => spool.link === 'linked')).toBe(true);
    expect(new Set(list.other.spools.map((spool) => spool.link))).toEqual(
      new Set(['not_linked', 'other_material']),
    );
  });

  it('a spool with nothing used is new', () => {
    const list = listSpools(rows, { ...ALL, state: 'new' });
    expect(list.found).toBe(62);
    expect([...list.linked.spools, ...list.other.spools].every((s) => s.state === 'new')).toBe(
      true,
    );
    expect(listSpools(rows, { ...ALL, state: 'started' }).found).toBe(125);
  });

  it('started spools come first, then by remaining weight', () => {
    const list = listSpools(rows, { ...ALL, limit: 100 });
    const states = list.linked.spools.map((spool) => spool.state);
    expect(states.indexOf('new')).toBeGreaterThan(states.lastIndexOf('started'));
    const started = list.linked.spools.filter((spool) => spool.state === 'started');
    const weights = started.map((spool) => spool.remainingG ?? 0);
    expect(weights).toEqual([...weights].sort((a, b) => a - b));
  });

  it('the colour chips count spools per named colour', () => {
    const list = listSpools(rows, { ...ALL, material: 'PLA' });
    // Most spools first, then by name.
    expect(list.colours).toEqual([
      { name: 'pink', hex: '#ff88aa', count: 47 },
      { name: 'black', hex: '#000000', count: 46 },
    ]);
    const pink = listSpools(rows, { ...ALL, colour: 'Pink' });
    expect(pink.found).toBe(47);
    // The chips still count every colour, so another can be picked.
    expect(pink.colours.map((chip) => chip.name)).toEqual(['grey', 'pink', 'black']);
  });

  it('searches the spool number, the filament name and the named colour', () => {
    expect(listSpools(rows, { ...ALL, search: '187' }).found).toBe(1);
    expect(listSpools(rows, { ...ALL, search: 'tabby' }).found).toBe(47);
    expect(listSpools(rows, { ...ALL, search: 'GREY' }).found).toBe(47);
    expect(listSpools(rows, { ...ALL, maker: 'purr plastics' }).found).toBe(47);
  });

  it('spool replaced puts unused spools of the loaded filament first', () => {
    const list = listSpools(rows, { ...ALL, firstOf: '2', limit: 100 });
    const first = list.other.spools[0];
    expect(first).toMatchObject({ filament: { id: '2' }, state: 'new' });
    const leading = list.other.spools.findIndex(
      (spool) => !(spool.filament.id === '2' && spool.state === 'new'),
    );
    expect(
      list.other.spools.slice(leading).some((s) => s.filament.id === '2' && s.state === 'new'),
    ).toBe(false);
  });

  it('every spool is unknown for a profile without links and comes in the first group', () => {
    const unlinked = rows.map((spool) => ({ ...spool, link: 'unknown' as const }));
    const list = listSpools(unlinked, ALL);
    expect(list.linked.count).toBe(187);
    expect(list.other.count).toBe(0);
  });
});

describe('listSpools for a paused print', () => {
  const rows = Array.from({ length: 187 }, (_, i) => row(i + 1));

  it('compatible only drops the spools of filaments the profile does not link', () => {
    const list = listSpools(rows, { ...ALL, compatibleOnly: true });
    expect(list).toMatchObject({ total: 187, found: 46, other: { count: 0 } });
    // A profile without links says nothing, so its spools stay.
    const unknown = rows.map((one) => ({ ...one, link: 'unknown' as const }));
    expect(listSpools(unknown, { ...ALL, compatibleOnly: true }).found).toBe(187);
  });

  it('keeps only the filaments the order colours take, chips included', () => {
    const list = listSpools(rows, { ...ALL, filamentFits: (id) => id === '2' });
    expect(list).toMatchObject({ total: 187, found: 47, linked: { count: 0 } });
    expect(list.colours).toEqual([{ name: 'pink', hex: '#ff88aa', count: 47 }]);
  });
});
