import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import {
  fakeFetch,
  me,
  printer,
  schedulerDecision,
  schedulerStart,
  TEST_NOW,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { Decision } from '../scheduler/queries.ts';
import { ModeMark, NextStarterLine, nextStarter } from './ModeMark.tsx';

const clock = new FakeClock(TEST_NOW);

const nothing = (why: NonNullable<Decision['nothing']>['why']): Decision =>
  schedulerDecision({
    kind: 'nothing',
    start: null,
    nothing: { why, spool: why === 'colour' ? { material: 'PLA', colour: 'white' } : null },
  });

/** Whiskers waits for Murka and Barsik to be cleared, until 12:07 local time. */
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

describe('nextStarter', () => {
  const start = schedulerDecision({ outcome: 'suggested' });

  it('says nothing for a printer out of service, or before the switch is known', () => {
    expect(nextStarter('on', 'out_of_service', start, true)).toBeNull();
    expect(nextStarter(undefined, 'auto', start, true)).toBeNull();
  });

  it('leaves a printer in manual to a person, whatever the switch', () => {
    expect(nextStarter('on', 'manual', start, true)).toBe('manual');
    expect(nextStarter('off', 'manual', undefined, false)).toBe('manual');
  });

  it('leaves a printer in auto to a person while auto starts are off', () => {
    expect(nextStarter('off', 'auto', undefined, false)).toBe('off');
  });

  it('waits for the next plates before it says who starts a printer in auto', () => {
    expect(nextStarter('on', 'auto', undefined, false)).toBeNull();
  });

  it('gives the farm a printer whose queues give it a plate', () => {
    expect(nextStarter('on', 'auto', start, true)).toBe('farm');
  });

  it('gives the farm a free printer it has not decided for yet', () => {
    expect(nextStarter('on', 'auto', undefined, true)).toBe('farm');
  });

  it('gives the farm a printer that waits for a queue’s conditions, since time opens them', () => {
    expect(nextStarter('on', 'auto', nothing('conditions'), true)).toBe('farm_later');
  });

  it('gives the farm a printer that waits for the rest of its visit (rethink spec 7.3a)', () => {
    expect(nextStarter('on', 'auto', together, true)).toBe('farm');
  });

  it('an empty printer in auto waits for a person, whatever the queues hold', () => {
    expect(nextStarter('on', 'auto', start, true, true)).toBe('empty');
    expect(nextStarter('on', 'manual', start, true, true)).toBe('manual');
  });

  it('asks a person to confirm a start that waits for one', () => {
    const confirm = schedulerDecision({
      start: schedulerStart({ awaitsConfirmation: ['block'] }),
    });
    expect(nextStarter('on', 'auto', confirm, true)).toBe('confirm');
  });

  it('leaves a printer to a person when nothing in its queues can start', () => {
    for (const why of ['empty', 'no_fit', 'colour', 'taken', 'paused', 'no_queues'] as const) {
      expect(nextStarter('on', 'auto', nothing(why), true)).toBe('nothing');
    }
  });
});

/** The farm with auto starts in the given position and the next plates as given. */
function serve(mode: 'on' | 'off', next: Decision[], user = me()) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/scheduler/mode') {
      return { status: 200, body: { mode, changedAt: null, changedBy: null } };
    }
    if (path === '/api/scheduler/next') return { status: 200, body: { decisions: next } };
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC' };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    return { status: 200, body: [] };
  });
}

function mark(view: PrinterView, mode: 'on' | 'off', next: Decision[]) {
  renderInApp(
    <span data-testid="line">
      {view.name}
      <ModeMark printer={view} />
    </span>,
    { clock, fetch: serve(mode, next) },
  );
}

describe('ModeMark', () => {
  it('marks a printer the farm starts by itself', async () => {
    const view = printer({ mode: 'auto' });
    mark(view, 'on', [schedulerDecision({ printerId: view.id, outcome: 'suggested' })]);
    expect(
      await screen.findByTitle('Auto: the farm starts the next print here by itself'),
    ).toBeInTheDocument();
  });

  it('marks a printer in auto that a person must start, with the player’s reason', async () => {
    const view = printer({ mode: 'auto' });
    mark(view, 'on', [{ ...nothing('colour'), printerId: view.id }]);
    expect(
      await screen.findByTitle(
        'A person starts the next print here. Nothing in its queues fits its white PLA.',
      ),
    ).toBeInTheDocument();
  });

  it('marks a printer in manual', async () => {
    mark(printer({ mode: 'manual' }), 'on', []);
    expect(await screen.findByTitle('Manual: a person starts the prints here')).toBeInTheDocument();
  });

  it('shows no mark while auto starts are off, as the farm page’s switch says it for all', async () => {
    const view = printer({ mode: 'manual' });
    renderInApp(
      <>
        <ModeMark printer={view} />
        <NextStarterLine printer={view} />
      </>,
      { clock, fetch: serve('off', []) },
    );
    // The line shows once the switch's position is known; the mark stays away.
    expect(await screen.findByText('Manual: a person starts the prints here')).toBeVisible();
    expect(screen.queryByTitle(/./)).toBeNull();
  });
});

describe('NextStarterLine', () => {
  it('says in words that auto starts are off, on the printer page', async () => {
    renderInApp(<NextStarterLine printer={printer({ mode: 'auto' })} />, {
      clock,
      fetch: serve('off', []),
    });
    expect(
      await screen.findByText('Auto starts are off: a person starts the prints here'),
    ).toBeVisible();
  });

  it('says why a start waits for a person', async () => {
    const view = printer({ mode: 'auto' });
    const confirm = schedulerDecision({
      printerId: view.id,
      start: schedulerStart({ awaitsConfirmation: ['block'] }),
    });
    renderInApp(<NextStarterLine printer={view} />, { clock, fetch: serve('on', [confirm]) });
    expect(
      await screen.findByText('A person confirms the next start here: after a print block'),
    ).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  describe('for a filament profile without links', () => {
    const view = printer({ mode: 'auto' });
    const confirm = schedulerDecision({
      printerId: view.id,
      outcome: 'suggested',
      start: schedulerStart({
        awaitsConfirmation: ['filament_unmapped'],
        unmappedSlots: [
          { slot: 0, filamentProfileId: 'fp1', filamentProfileName: 'Tabby PETG 20 December' },
        ],
      }),
    });
    const words =
      'A person confirms the next start here: the farm does not know which filaments suit “Tabby PETG 20 December”. Once the filaments are linked, the farm starts such plates by itself.';

    it('names it, says what helps and leads there', async () => {
      const user = me({ permissions: ['printers.view', 'filaments.map'] });
      renderInApp(<NextStarterLine printer={view} />, {
        clock,
        fetch: serve('on', [confirm], user),
      });
      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.getByRole('link', { name: 'Link filaments' })).toHaveAttribute(
        'href',
        '/filaments?section=profiles',
      );
    });

    it('gives a person who may not link filaments the words alone', async () => {
      const user = me({ permissions: ['printers.view'] });
      renderInApp(<NextStarterLine printer={view} />, {
        clock,
        fetch: serve('on', [confirm], user),
      });
      expect(await screen.findByText(words)).toBeVisible();
      expect(screen.queryByRole('link')).toBeNull();
    });
  });
});
