import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, schedulerDecision, schedulerStart, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { DecisionLogPage } from './DecisionLogPage.tsx';

const entry = (overrides: Record<string, unknown>) => ({
  id: 'log-1',
  at: '2026-10-26T17:27:00.000Z',
  scheduler: 'player',
  printerId: 'luna',
  printerName: 'Luna',
  kind: 'start',
  queueId: 'queue-day',
  rowId: 'row-mice',
  plateId: 'plate-mice',
  sentence: '',
  outcome: 'started',
  outcomeReason: null,
  decision: schedulerDecision({
    printerId: 'luna',
    passedOver: [{ queue: { id: 'queue-manual', name: null, preset: 'manual' }, why: 'empty' }],
    start: schedulerStart({
      others: [
        {
          rowId: 'row-mice',
          plateId: 'plate-x2',
          plateName: 'Laser mouse x2',
          readyAt: '2026-10-27T01:00:00.000Z',
          why: 'farther_from_visit',
        },
      ],
    }),
  }),
  input: {},
  ...overrides,
});

describe('the decision log (rethink spec 12.2, owner 24 November)', () => {
  it('shows starts, dropped starts and idle printers, each in words, with why on demand', async () => {
    const entries = [
      entry({}),
      entry({
        id: 'log-2',
        printerName: 'Tom',
        kind: 'nothing',
        outcome: 'none',
        decision: schedulerDecision({
          kind: 'nothing',
          outcome: 'none',
          start: null,
          nothing: { why: 'colour', spool: { material: 'PLA', colour: 'white' } },
        }),
      }),
      entry({ id: 'log-3', printerName: 'Mittens', outcome: 'dropped', outcomeReason: 'row_gone' }),
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/printers') return { status: 200, body: [] };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const items = await screen.findAllByRole('listitem');
    await waitFor(() => expect(items[0]).toHaveTextContent('Started'));
    expect(items[0]).toHaveTextContent(
      'Took Laser mouse shells from Day: it ends at 03:25, first in its row.',
    );
    expect(items[1]).toHaveTextContent('Nothing in its queues fits its white PLA.');
    expect(items[1]).toHaveTextContent('Nothing started');
    expect(items[2]).toHaveTextContent('Dropped: the row was removed');

    await userEvent
      .setup()
      .click(within(items[0] as HTMLElement).getByRole('button', { name: 'Why' }));
    expect(items[0]).toHaveTextContent('Manual: nothing to print');
    expect(items[0]).toHaveTextContent('Lost: Laser mouse x2, ends farther from a visit');
  });

  it('a queue passed over for who is on shift names the line and who is there', async () => {
    const barsik = '00000000-0000-4000-8000-0000000000b1';
    const murka = '00000000-0000-4000-8000-0000000000b2';
    const evening = { id: 'queue-evening', name: 'Barsik’s evening', preset: null };
    const miss = (line: 'only' | 'noneOf', listed: string[]) => ({
      queue: evening,
      why: 'conditions' as const,
      shift: {
        line,
        listed,
        readyAt: '2026-11-24T20:30:00.000Z',
        at: '2026-11-24T20:30:00.000Z',
        userIds: [barsik, murka],
        unnamed: false,
      },
    });
    const entries = [
      entry({
        decision: schedulerDecision({
          printerId: 'luna',
          passedOver: [miss('only', [barsik]), miss('noneOf', [murka])],
          start: schedulerStart({}),
        }),
      }),
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/presence/calendar') {
        return {
          status: 200,
          body: {
            from: '2026-11-24',
            to: '2026-11-24',
            operators: [
              { userId: barsik, username: 'Barsik' },
              { userId: murka, username: 'Murka' },
            ],
            locations: [],
          },
        };
      }
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const [item] = await screen.findAllByRole('listitem');
    await userEvent.setup().click(within(item as HTMLElement).getByRole('button', { name: 'Why' }));
    await waitFor(() =>
      expect(item).toHaveTextContent(
        'Barsik’s evening: no plate is ready while only Barsik is here; Murka is here at 20:30',
      ),
    );
    expect(item).toHaveTextContent(
      'Barsik’s evening: Murka is here when a plate is ready at 20:30',
    );
  });

  it('shows an outside scheduler’s own sentence and its name (rethink spec 11.6j)', async () => {
    const sentence = 'Luna takes Laser mouse x4: at 7 h, the longest plate it may start now.';
    const entries = [entry({ scheduler: 'longest-plate-first', sentence })];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me')
        return { status: 200, body: me({ permissions: ['printers.view', 'queues.view'] }) };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/schedulers') {
        return {
          status: 200,
          body: {
            schedulers: [
              {
                id: 'longest-plate-first',
                name: 'Longest plate first',
                builtIn: false,
                imagines: true,
                lastSeenAt: null,
                waitingSince: null,
                waitingPrinterIds: [],
              },
            ],
          },
        };
      }
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const [item] = await screen.findAllByRole('listitem');
    expect(item).toHaveTextContent(sentence);
    await waitFor(() => expect(item).toHaveTextContent('Longest plate first'));
  });
});
