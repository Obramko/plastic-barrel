import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { decideSpool, type PlayerSnapshot, rowsRefusingSpool } from './player-input.ts';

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
