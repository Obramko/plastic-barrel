import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, schedulerDecision, schedulerStart, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { DecisionLogPage } from './DecisionLogPage.tsx';
import type { Tried } from './decisionText.tsx';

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

  it.each([
    ['bed_measurement_first', 'Bed measurement first'],
    ['repeats_end_first', 'Repeated print ends first'],
  ])('a start that waits for something names it (%s)', async (outcomeReason, label) => {
    const entries = [entry({ outcome: 'started', outcomeReason })];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    expect(await screen.findByText(label)).toBeVisible();
  });

  it('says under the sentence what a waiting start waits for', async () => {
    const entries = [
      entry({
        outcome: 'waiting',
        decision: schedulerDecision({
          start: schedulerStart({
            awaitsConfirmation: ['filament_unmapped'],
            unmappedSlots: [
              { slot: 0, filamentProfileId: 'fp1', filamentProfileName: 'Tabby PETG 20 December' },
            ],
          }),
        }),
      }),
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    expect(await screen.findByText('Waits for a person')).toBeVisible();
    expect(
      screen.getByText(
        'A person confirms the start: the farm does not know which filaments suit “Tabby PETG 20 December”',
      ),
    ).toBeVisible();
  });

  it('a start whose row dropped shorter variants says it took the longest (rethink spec 7.3d)', async () => {
    const other = (plateName: string, why: 'shorter' | 'ends_without_people') => ({
      rowId: 'row-mice',
      plateId: `plate-${plateName}`,
      plateName,
      readyAt: '2026-10-27T01:00:00.000Z',
      why,
    });
    const entries = [
      entry({
        decision: schedulerDecision({
          printerId: 'luna',
          passedOver: [],
          start: schedulerStart({
            others: [
              other('Laser mouse x2', 'shorter'),
              other('Laser mouse x8', 'ends_without_people'),
            ],
          }),
        }),
      }),
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const [item] = await screen.findAllByRole('listitem');
    await waitFor(() =>
      expect(item).toHaveTextContent(
        'Took Laser mouse shells from Day: it ends at 03:25, the longest while people are here.',
      ),
    );
    await userEvent.setup().click(within(item as HTMLElement).getByRole('button', { name: 'Why' }));
    expect(item).toHaveTextContent('Lost: Laser mouse x2, shorter');
    expect(item).toHaveTextContent('Lost: Laser mouse x8, ends without people');
  });

  it('a start for the nearest date of its order names the date and what it dropped (order dates spec)', async () => {
    const other = (plateName: string, why: 'not_for_date' | 'more_kits_made') => ({
      rowId: 'row-handles',
      plateId: `plate-${plateName}`,
      plateName,
      readyAt: '2026-10-27T01:00:00.000Z',
      why,
    });
    const start = (others: ReturnType<typeof other>[], lackingBy: string | null) =>
      entry({
        id: others[0]?.why ?? '',
        decision: schedulerDecision({
          passedOver: [],
          start: schedulerStart({ others, lackingBy }),
        }),
      });
    const entries = [
      start([other('Wand handles x10', 'not_for_date')], '2026-12-28T21:59:00.000Z'),
      start([other('Wand handles x6', 'more_kits_made')], null),
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/scheduler/decision-log') return { status: 200, body: { entries } };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<DecisionLogPage search={{}} />, { fetch, clock: new FakeClock(TEST_NOW) });
    const items = await screen.findAllByRole('listitem');
    await waitFor(() =>
      expect(items[0]).toHaveTextContent(
        'Took Laser mouse shells from Day: it makes what the order lacks for December 28 and ends at 03:25.',
      ),
    );
    expect(items[1]).toHaveTextContent(
      'it ends at 03:25, the part its order has the fewest kits of.',
    );
    const user = userEvent.setup();
    for (const item of items) {
      await user.click(within(item as HTMLElement).getByRole('button', { name: 'Why' }));
    }
    expect(items[0]).toHaveTextContent('Lost: Wand handles x10, not needed for the nearest date');
    expect(items[1]).toHaveTextContent('Lost: Wand handles x6, its part has more kits made');
  });

  it('a queue its conditions held back says why and opens to ticks and crosses', async () => {
    const barsik = '00000000-0000-4000-8000-0000000000b1';
    const murka = '00000000-0000-4000-8000-0000000000b2';
    const here = { at: '2026-11-24T20:30:00.000Z', userIds: [barsik, murka], unnamed: false };
    const times = {
      printAt: '2026-11-24T16:30:00.000Z',
      endsAt: '2026-11-24T20:30:00.000Z',
      readyAt: '2026-11-24T20:30:00.000Z',
    };
    const group = (
      op: 'and' | 'or',
      children: Tried['conditions']['children'],
    ): Tried['conditions'] => ({ type: 'group', op, not: false, children });
    const evening = {
      queue: { id: 'queue-evening', name: 'Barsik’s evening', preset: null },
      why: 'conditions' as const,
      tried: {
        ...times,
        conditions: group('and', [{ type: 'only', not: false, userIds: [barsik] }]),
        result: { pass: false, children: [{ pass: false, here }] },
      },
    };
    // (Sat, Sun and while someone is here) or none of Murka, on a Tuesday with Murka there.
    const weekend = {
      queue: { id: 'queue-weekend', name: 'Weekend', preset: null },
      why: 'conditions' as const,
      tried: {
        ...times,
        conditions: group('or', [
          group('and', [
            { type: 'days', not: false, days: [6, 7] },
            { type: 'here', not: false },
          ]),
          { type: 'noneOf', not: false, userIds: [murka] },
        ]),
        result: {
          pass: false,
          children: [
            { pass: false, children: [{ pass: false }, { pass: true, here }] },
            { pass: false, here },
          ],
        },
      },
    };
    const team = { id: '00000000-0000-4000-8000-0000000000f1', name: 'Evening', userIds: [barsik] };
    const byTeam = (type: 'only' | 'someOf', userIds: string[]) => ({
      queue: { id: `queue-${type}`, name: `Team ${type}`, preset: null },
      why: 'conditions' as const,
      tried: {
        ...times,
        conditions: group('and', [{ type, not: false, userIds: [], teamIds: [team.id] }]),
        teams: [team],
        result: { pass: false, children: [{ pass: false, here: { ...here, userIds } }] },
      },
    });
    // A decision stored before the tree has no `tried`: it says so in general words.
    const older = {
      queue: { id: 'queue-older', name: 'Older', preset: null },
      why: 'conditions' as const,
      shift: { line: 'only', listed: [barsik], readyAt: times.readyAt, at: null, userIds: [] },
    } as unknown as typeof evening;
    const entries = [
      entry({
        decision: schedulerDecision({
          printerId: 'luna',
          passedOver: [
            evening,
            weekend,
            byTeam('only', [barsik, murka]),
            byTeam('someOf', [murka]),
            older,
          ],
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
    const user = userEvent.setup();
    await user.click(within(item as HTMLElement).getByRole('button', { name: 'Why' }));
    await waitFor(() =>
      expect(item).toHaveTextContent(
        'Barsik’s evening: no plate is ready while only Barsik is here; Murka is here at 20:30',
      ),
    );
    expect(item).toHaveTextContent(
      'Weekend: Sat, Sun and while someone is here — it is Tuesday; ' +
        'none of Murka — Murka is here when a plate is ready at 20:30',
    );
    expect(item).toHaveTextContent(
      'Team only: no plate is ready while only team Evening is here; Murka is here at 20:30',
    );
    expect(item).toHaveTextContent(
      'Team someOf: none of team Evening is here when a plate is ready at 20:30',
    );
    expect(item).toHaveTextContent('Older: no plate passes its conditions now');
    const line = within(item as HTMLElement)
      .getByText(/^Weekend:/)
      .closest('li') as HTMLElement;
    const open = within(line).getByRole('button', { name: 'Conditions' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await user.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    expect(within(line).getAllByLabelText('fails')).toHaveLength(4);
    expect(within(line).getAllByLabelText('passes')).toHaveLength(1);
    expect(within(line).getByText('Any (OR)')).toBeInTheDocument();
    expect(within(line).getByText('none of Murka')).toBeInTheDocument();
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
