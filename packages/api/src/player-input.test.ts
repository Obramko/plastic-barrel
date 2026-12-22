import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import {
  decideSpool,
  filamentFor,
  type PlayerSnapshot,
  rowsRefusingSpool,
  spoolsOnTools,
  takesRules,
  untrackedLots,
  untrackedSpool,
} from './player-input.ts';

describe('the spool a decision names (rethink spec 7.5)', () => {
  const names = new Map([['filament-7', 'white']]);

  it('a Spoolman spool takes the farm’s name for its filament’s colour', () => {
    expect(
      decideSpool(
        { source: 'spoolman', filamentId: 'filament-7', colour: 'ffffff', material: 'PLA' },
        names,
      ),
    ).toEqual({ material: 'PLA', colour: 'white' });
  });

  it('a hand-entered filament keeps the words a person typed; a colour without a name stays out', () => {
    expect(
      decideSpool(
        { source: 'manual', filamentId: null, colour: 'ginger', material: 'PETG' },
        names,
      ),
    ).toEqual({ material: 'PETG', colour: 'ginger' });
    expect(
      decideSpool(
        { source: 'spoolman', filamentId: 'filament-9', colour: '1a1a1a', material: 'PLA' },
        names,
      ),
    ).toEqual({ material: 'PLA', colour: null });
    expect(decideSpool(null, names)).toBeNull();
  });
});

describe('the rows whose colour rules a printer’s loaded spool does not meet (spec 6.5)', () => {
  // A rule on a row stands for "pink only"; Tom's spool is black, so it fails every rule here.
  const pinkOnly = { handle: [{ roleId: 'body', colour: { kind: 'named', namedId: 'pink' } }] };
  const pink = cats.row('Day', ['Wand handles x4'], 8, { rules: pinkOnly as never });
  const any = cats.row('Day', ['Wand handles x4'], 8);
  const night = cats.row('Night', ['Feather clips'], 24, { rules: pinkOnly as never });
  const day = cats.queue('Day', [pink, any]);
  const nightQueue = cats.queue('Night', [night]);

  function inputs(takes: (row: { rules: object }) => boolean, asked: string[] = []) {
    const tom = cats.printer('Tom', { queueIds: ['Day', 'Night'], takes });
    return {
      snapshot: async (options: { asIfReady?: readonly string[] } = {}) => {
        asked.push(...(options.asIfReady ?? []));
        return {
          input: cats.input(cats.at('10:00'), [tom], [day, nightQueue]),
        } as unknown as PlayerSnapshot;
      },
    };
  }

  it('reads the player’s own test, with the printer as if ready, over every queue it walks', async () => {
    const asked: string[] = [];
    const refused = await rowsRefusingSpool(
      inputs((row) => Object.keys(row.rules).length === 0, asked),
      'tom',
    );
    expect(refused).toEqual([pink.id, night.id]);
    expect(asked).toEqual(['tom']);
  });

  it('is null for a printer the player does not know', async () => {
    expect(
      await rowsRefusingSpool(
        inputs(() => true),
        'felix',
      ),
    ).toBeNull();
  });
});

describe('a printer without tracking and the rows it takes (untracked filament design 8)', () => {
  const profiles = [
    { id: 'pla', name: 'Cat PLA Basic', filamentIds: ['f-white', 'f-red'] },
    { id: 'petg', name: 'Tabby PETG', filamentIds: [] },
  ];
  const named = new Map([
    ['f-white', 'white'],
    ['f-red', 'red'],
  ]);
  const namedOf = (id: string) => named.get(id) ?? null;
  const world = { namedFilaments: new Map(), filaments: null, deltaE: 5, effects: new Map() };
  const only = (colour: string) => ({
    handle: [
      { roleId: 'body', materials: null, mode: 'named' as const, values: [colour], effects: null },
    ],
  });
  const takes = (entries: Array<{ filamentProfileId: string; namedColourIds: string[] }>) => {
    const lots = untrackedLots(entries, profiles, namedOf);
    return (rules: object) => takesRules(lots, rules as never, world, namedOf);
  };

  it('PLA in white takes a row that asks for white and refuses one that asks for red', () => {
    const white = takes([{ filamentProfileId: 'pla', namedColourIds: ['white'] }]);
    expect(white(only('white'))).toBe(true);
    expect(white(only('red'))).toBe(false);
    expect(white({})).toBe(true);
  });

  it('PLA in any colour takes both', () => {
    const any = takes([{ filamentProfileId: 'pla', namedColourIds: [] }]);
    expect(any(only('white'))).toBe(true);
    expect(any(only('red'))).toBe(true);
  });

  it('an entry with no filament known passes only rows that take any colour', () => {
    const unknown = takes([{ filamentProfileId: 'petg', namedColourIds: [] }]);
    expect(unknown(only('white'))).toBe(false);
    expect(unknown({})).toBe(true);
    const noMatch = takes([{ filamentProfileId: 'pla', namedColourIds: ['black'] }]);
    expect(noMatch(only('white'))).toBe(false);
  });

  it('any entry of the list is enough', () => {
    const either = takes([
      { filamentProfileId: 'petg', namedColourIds: [] },
      { filamentProfileId: 'pla', namedColourIds: ['red'] },
    ]);
    expect(either(only('red'))).toBe(true);
    expect(either(only('white'))).toBe(false);
  });

  it('a decision names the list’s profiles and the colours ticked', () => {
    const names = new Map([['white', 'white']]);
    expect(
      untrackedSpool(
        [
          { filamentProfileId: 'pla', namedColourIds: ['white'] },
          { filamentProfileId: 'petg', namedColourIds: [] },
        ],
        profiles,
        names,
      ),
    ).toEqual({ material: 'Cat PLA Basic (white), Tabby PETG', colour: null });
  });
});

describe('a printer that keeps a spool per tool (untracked filament per head design 6)', () => {
  const orange = { id: '57', filamentId: 'f-orange', material: 'PLA', colour: 'orange' } as never;
  const list = [{ filamentProfileId: 'pla', namedColourIds: ['white'] }];
  const head = (tool: number, change: object = {}) => ({
    tool,
    spool: null,
    untracked: null,
    empty: false,
    ...change,
  });
  const slot = (number: number, grams: number) => ({
    slot: number,
    grams,
    feed: 'tool' as const,
  });
  const printer = {
    spool: orange,
    tools: [head(0, { untracked: list }), head(1, { spool: orange })],
  };

  it('a plate goes by the tool that prints it, whichever is active', () => {
    expect(filamentFor(printer, [slot(0, 12)])).toMatchObject({ spool: null, untracked: list });
    expect(filamentFor(printer, [slot(0, 0), slot(1, 12)])).toMatchObject({ spool: orange });
  });

  it('an empty tool prints nothing and leaves the other alone', () => {
    const half = { spool: orange, tools: [head(0, { empty: true }), head(1, { spool: orange })] };
    expect(filamentFor(half, [slot(0, 12)])).toBeNull();
    expect(filamentFor(half, [slot(0, 0), slot(1, 12)])).toMatchObject({ spool: orange });
  });

  it('a plate for both tools waits until both are tracked', () => {
    const both = [slot(0, 5), slot(1, 12)];
    expect(filamentFor(printer, both)).toBeNull();
    const tracked = { spool: orange, tools: [head(0), head(1, { spool: orange })] };
    expect(filamentFor(tracked, both)).toBe(tracked);
  });

  it('a printer without tools goes by its own filament', () => {
    const plain = { spool: orange, untracked: null };
    expect(filamentFor(plain, [slot(0, 12)])).toBe(plain);
  });

  it('a decision names each tool with known filament', () => {
    const known = ({ spool, untracked }: { spool: unknown; untracked?: unknown }) =>
      untracked != null
        ? { material: 'Tabby PLA (white)', colour: null }
        : spool === null
          ? null
          : { material: 'PLA', colour: 'orange' };
    expect(spoolsOnTools(printer.tools, known)).toEqual({
      material: 'T0 Tabby PLA (white); T1 orange PLA',
      colour: null,
    });
    expect(spoolsOnTools([head(0), head(1)], known)).toBeNull();
  });
});
