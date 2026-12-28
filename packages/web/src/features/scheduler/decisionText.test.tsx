import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, schedulerDecision, schedulerStart, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useConfirmationShort, useNextLine, useNothingWhy } from './decisionText.tsx';
import type { Decision, StartDecision } from './queries.ts';

/** Whiskers waits for Murka and Barsik to be cleared, for seven minutes at most. */
const together: Decision = schedulerDecision({
  kind: 'nothing',
  start: null,
  nothing: {
    why: 'together',
    together: {
      until: new Date(TEST_NOW.getTime() + 7 * 60_000).toISOString(),
      withPrinters: [
        { id: 'murka', name: 'Murka' },
        { id: 'barsik', name: 'Barsik' },
      ],
      bedTempC: 60,
    },
    spool: null,
  },
});

function Lines({ decision }: { decision: Decision }) {
  const next = useNextLine();
  const why = useNothingWhy();
  return (
    <>
      <p data-testid="tile">{next(decision)}</p>
      <p data-testid="why">{why(decision)}</p>
    </>
  );
}

describe('the words for a printer whose head stops its queues (per head design 10.4)', () => {
  it('names the heads that did not fit and the empty ones', async () => {
    const colour = (spool: string | null, emptyTools?: number[]) =>
      schedulerDecision({
        kind: 'nothing',
        start: null,
        nothing: {
          why: 'colour',
          spool: spool === null ? null : { material: spool, colour: null },
          ...(emptyTools === undefined ? {} : { emptyTools }),
        },
      });
    renderInApp(
      [
        colour('T1 orange PLA'),
        colour(null, [1]),
        colour(null, [0, 1]),
        colour('T0 grey PETG', [1]),
      ].map((decision, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
        <Lines key={at} decision={decision} />
      )),
      {
        clock: new FakeClock(TEST_NOW),
        fetch: fakeFetch(() => ({ status: 200, body: me() })),
      },
    );
    const said = async (id: string) =>
      (await screen.findAllByTestId(id)).map((line) => line.textContent);
    expect(await said('why')).toEqual([
      'Nothing in its queues fits its T1 orange PLA.',
      'T1 is empty: choose a spool or say what is loaded.',
      'T0 and T1 are empty: choose their spools or say what is loaded.',
      'Nothing in its queues fits its T0 grey PETG. T1 is empty: choose a spool or say what is loaded.',
    ]);
    expect(await said('tile')).toEqual([
      'Nothing for its T1 orange PLA',
      'T1 is empty',
      'T0 and T1 are empty',
      'T1 is empty',
    ]);
  });
});

describe('the words for a printer that waits for its visit (rethink spec 7.3a)', () => {
  it('says whom it chooses its plate with, and by when', async () => {
    renderInApp(<Lines decision={together} />, {
      clock: new FakeClock(TEST_NOW),
      fetch: fakeFetch(() => ({ status: 200, body: me() })),
    });
    const line = /^Chooses its plate together with Murka and Barsik, by \d\d:\d\d$/;
    expect(await screen.findByTestId('tile')).toHaveTextContent(line);
    expect(screen.getByTestId('why')).toHaveTextContent(line);
  });
});

describe('the words for a printer whose heaters are on with no print', () => {
  it('says that nothing starts because of them, and what to do', async () => {
    const heat = schedulerDecision({
      kind: 'nothing',
      start: null,
      nothing: { why: 'heat', spool: null },
    });
    renderInApp(<Lines decision={heat} />, {
      clock: new FakeClock(TEST_NOW),
      fetch: fakeFetch(() => ({ status: 200, body: me() })),
    });
    expect(await screen.findByTestId('tile')).toHaveTextContent(
      'Nothing starts until they are off',
    );
    expect(screen.getByTestId('why')).toHaveTextContent(
      'Its heaters are on with no print behind them. Nothing starts here until you turn them off.',
    );
  });
});

function Short({ start }: { start: StartDecision }) {
  return <p data-testid="short">{useConfirmationShort()(start)}</p>;
}

describe('why a start waits for a person, in a row', () => {
  const words = async (start: Partial<StartDecision>) => {
    renderInApp(<Short start={schedulerStart(start)} />, {
      clock: new FakeClock(TEST_NOW),
      fetch: fakeFetch(() => ({ status: 200, body: me() })),
    });
    return (await screen.findByTestId('short')).textContent;
  };
  const slot = (at: number, name: string) => ({
    slot: at,
    filamentProfileId: name,
    filamentProfileName: name,
  });

  it('names each filament profile without links once', async () => {
    expect(
      await words({
        awaitsConfirmation: ['pause_change', 'filament_unmapped'],
        unmappedSlots: [slot(0, 'Tabby PETG'), slot(1, 'Tabby PETG'), slot(2, 'Whiskers PLA')],
      }),
    ).toBe(
      'filament change at a pause, the farm does not know which filaments suit “Tabby PETG” and “Whiskers PLA”',
    );
  });

  it('reads well for an old decision that names no profile', async () => {
    expect(await words({ awaitsConfirmation: ['filament_unmapped'], unmappedSlots: [] })).toBe(
      'the farm does not know which filaments suit the plate’s filament profile',
    );
  });

  it('says which filament is not linked to which profile', async () => {
    expect(
      await words({
        awaitsConfirmation: ['filament_not_linked'],
        notLinkedSlots: [
          { ...slot(0, 'Tabby PETG'), tool: null, filamentId: '4', filamentName: 'Tabby White' },
        ],
      }),
    ).toBe('Tabby White is not linked to “Tabby PETG”');
  });

  it('says which profile is missing on the list of a printer without tracking', async () => {
    expect(
      await words({
        awaitsConfirmation: ['filament_not_linked'],
        notLinkedSlots: [
          { ...slot(0, 'Tabby PETG'), tool: null, filamentId: null, filamentName: null },
        ],
      }),
    ).toBe('“Tabby PETG” is not on the printer’s list of filaments');
  });
});
