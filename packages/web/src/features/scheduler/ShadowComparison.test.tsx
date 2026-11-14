import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { ShadowRow } from './queries.ts';
import { ShadowComparison } from './ShadowComparison.tsx';

const clock = new FakeClock(new Date('2026-11-14T09:00:00Z'));

const LUNA = '00000000-0000-4000-8000-000000000021';
const SHELLS = '00000000-0000-4000-8000-0000000000f1';
const HANDLES = '00000000-0000-4000-8000-0000000000f2';
const TABBY = '00000000-0000-4000-8000-0000000000a2';

function row(overrides: Partial<ShadowRow> = {}): ShadowRow {
  return {
    decidedAt: '2026-11-13T19:58:00.000Z',
    scheduler: {
      kind: 'start',
      reason: 'priority',
      plateId: SHELLS,
      plateName: 'Laser mouse shells ×8',
      heatAt: '2026-11-13T20:10:00.000Z',
    },
    started: {
      runId: '00000000-0000-4000-8000-0000000000c1',
      at: '2026-11-13T20:04:00.000Z',
      plateId: SHELLS,
      plateName: 'Laser mouse shells ×8',
      source: 'manager',
      startedBy: { userId: TABBY, username: 'Tabby' },
    },
    match: 'same',
    picks: [],
    ...overrides,
  } as ShadowRow;
}

const ROWS: ShadowRow[] = [
  row(),
  row({
    decidedAt: '2026-11-13T14:02:00.000Z',
    scheduler: {
      kind: 'start',
      reason: 'priority',
      plateId: HANDLES,
      plateName: 'Wand handles ×4',
      heatAt: '2026-11-13T14:02:00.000Z',
    },
    started: {
      runId: '00000000-0000-4000-8000-0000000000c2',
      at: '2026-11-13T14:20:00.000Z',
      plateId: null,
      plateName: null,
      source: 'printer',
      startedBy: null,
    },
    match: 'other',
  }),
  row({
    decidedAt: '2026-11-12T22:31:00.000Z',
    scheduler: {
      kind: 'start',
      reason: 'priority',
      plateId: HANDLES,
      plateName: 'Wand handles ×4',
      heatAt: '2026-11-12T22:40:00.000Z',
    },
    started: null,
    match: 'nothing_started',
  }),
  row({
    decidedAt: '2026-11-12T19:15:00.000Z',
    scheduler: { kind: 'wait', reason: 'no_demand', plateId: null, plateName: null, heatAt: null },
    match: 'would_wait',
  }),
];

function open(mode: 'off' | 'shadow' | 'on', rows = ROWS) {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/scheduler/decisions') return { status: 200, body: { mode, decisions: [] } };
    if (path === `/api/printers/${LUNA}/shadow-comparison`) return { status: 200, body: { rows } };
    return { status: 404, body: { error: 'not here' } };
  });
  renderInApp(<ShadowComparison printerId={LUNA} />, { clock, fetch });
  return fetch;
}

describe('the shadow comparison on the History tab', () => {
  afterEach(() => activateLocale('en'));

  it('shows nothing outside shadow mode', async () => {
    const fetch = open('on');
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/scheduler/decisions')).toBe(true),
    );
    expect(screen.queryByRole('button', { name: /Scheduler in shadow mode/ })).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/shadow-comparison'))).toBe(false);
  });

  it('is closed by default and says how often the plate was the same', async () => {
    open('shadow');
    const trigger = await screen.findByRole('button', { name: 'Scheduler in shadow mode' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(await screen.findByText('Same plate in 1 of 4')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('opens to a row per decision with the four kinds of match', async () => {
    const user = userEvent.setup();
    open('shadow');
    await user.click(await screen.findByRole('button', { name: 'Scheduler in shadow mode' }));
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Laser mouse shells ×8, pre-heat 20:10');
    expect(rows[0]).toHaveTextContent('Laser mouse shells ×8, 20:04, Tabby');
    expect(rows[0]).toHaveTextContent('Same plate');
    expect(rows[1]).toHaveTextContent('from the printer');
    expect(rows[1]).toHaveTextContent('Another plate');
    expect(rows[2]).toHaveTextContent('nothing started before the next clear');
    expect(rows[2]).toHaveTextContent('Nothing started');
    expect(rows[3]).toHaveTextContent('waits:');
    expect(rows[3]).toHaveTextContent('no orders');
    expect(rows[3]).toHaveTextContent('Would have waited');
  });

  it('reads in Ukrainian', async () => {
    activateLocale('uk');
    const user = userEvent.setup();
    open('shadow');
    const trigger = await screen.findByRole('button', { name: 'Планувальник у тіньовому режимі' });
    expect(await screen.findByText('Та сама плита в 1 з 4')).toBeInTheDocument();
    await user.click(trigger);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Порівняння' })).toBeInTheDocument();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Та сама плита');
    expect(rows[2]).toHaveTextContent('нічого до наступного зняття');
    expect(rows[3]).toHaveTextContent('Чекав би');
  });

  it('says so when there is nothing to compare yet', async () => {
    const user = userEvent.setup();
    open('shadow', []);
    await user.click(await screen.findByRole('button', { name: 'Scheduler in shadow mode' }));
    expect(await screen.findByText(/No decisions to compare yet/)).toBeInTheDocument();
  });
});
