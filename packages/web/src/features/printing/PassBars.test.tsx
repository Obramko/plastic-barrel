import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, printing, printRun, TEST_NOW, thirdPass } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { printProgress } from '../farm/attention.ts';
import { PrinterTile } from '../farm/PrinterTile.tsx';
import { PrintPanel } from '../printer/panels.tsx';

const clock = new FakeClock(TEST_NOW);

/** A print in its third pass; the position in the file is the pass's own. */
function passing(passes: Partial<NonNullable<PrinterView['passes']>> = {}): PrinterView {
  return printing({
    endsAt: '2026-10-27T18:12:00.000Z',
    remainingS: 18_720,
    passes: thirdPass(passes),
  });
}

const OPEN = { planned: null, printProgress: null };

const bars = (within_: HTMLElement) =>
  within(within_)
    .getAllByRole('progressbar')
    .map((bar) => [bar.getAttribute('aria-label'), bar.getAttribute('aria-valuenow')]);

afterEach(() => activateLocale('en'));

describe('the progress of a print that repeats its plate', () => {
  it('has a bar for the pass and one for the whole print on the tile, with both ends', async () => {
    renderInApp(<PrinterTile printer={passing()} now={TEST_NOW} />, { clock });
    const tile = await screen.findByRole('link');
    expect(bars(tile)).toEqual([
      ['Pass 3 of 5', '40'],
      ['Whole print', '48'],
    ]);
    expect(tile).toHaveTextContent(/3\/5\s*(Tue )?14:12/);
    expect(tile).toHaveTextContent(/all\s*(Tue )?18:12/);
    expect(tile).toHaveAccessibleDescription(/Printing, pass 3 of 5/);
  });

  it('has the bar of the pass alone while the number of passes is open', async () => {
    renderInApp(
      <PrinterTile printer={{ ...passing(OPEN), endsAt: null, remainingS: null }} now={TEST_NOW} />,
      { clock },
    );
    const tile = await screen.findByRole('link');
    expect(bars(tile)).toEqual([['Pass 3', '40']]);
    expect(tile).toHaveTextContent(/pass 3\s*(Tue )?14:12/);
    expect(tile).not.toHaveTextContent('all');
  });

  it('says on the printer page when the pass ends and when the print does', async () => {
    renderInApp(<PrintPanel printer={passing()} now={TEST_NOW} />, { clock });
    const panel = (await screen.findByText('Whole print')).closest('section') as HTMLElement;
    expect(bars(panel)).toEqual([
      ['Pass 3 of 5', '40'],
      ['Whole print', '48'],
    ]);
    const order = panel.textContent ?? '';
    expect(order.indexOf('Pass 3 of 5')).toBeLessThan(order.indexOf('14:12'));
    expect(order.indexOf('14:12')).toBeLessThan(order.indexOf('Whole print'));
    expect(order.indexOf('Whole print')).toBeLessThan(order.indexOf('18:12'));
  });

  it('of a paused print keeps both bars on the printer page', async () => {
    const view = passing();
    const paused: PrinterView = {
      ...view,
      state: 'paused',
      endsAt: null,
      snapshot: { ...view.snapshot, job: { ...view.snapshot.job, state: 'paused' } },
    };
    renderInApp(<PrintPanel printer={paused} now={TEST_NOW} />, { clock });
    const panel = (await screen.findByText('Pass 3 of 5')).closest('section') as HTMLElement;
    expect(bars(panel)).toHaveLength(2);
  });

  it('of a print that ended says how long it took, not its place in the file', async () => {
    const run = printRun({
      path: 'laser-mouse_x6.gcode',
      state: 'ended',
      outcome: 'cancelled',
      loop: { id: 'run-1', pass: 3 },
    });
    const view = printing();
    const job = { ...view.snapshot.job, state: 'cancelled' as const, printDurationS: 12_900 };
    const ended: PrinterView = {
      ...view,
      state: 'awaiting_clear',
      endsAt: null,
      snapshot: { ...view.snapshot, job },
    };
    const fetch = fakeFetch((_method, path) =>
      path === '/api/print-runs' ? { status: 200, body: [run] } : { status: 404 },
    );
    renderInApp(<PrintPanel printer={ended} now={TEST_NOW} />, { clock, fetch });
    expect(await screen.findByText('3 h 35 min')).toBeVisible();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('is the whole print’s where there is one number, and the pass’s while that is open', () => {
    expect(printProgress(passing())).toBe(0.48);
    expect(printProgress(passing(OPEN))).toBe(0.4);
  });
});
