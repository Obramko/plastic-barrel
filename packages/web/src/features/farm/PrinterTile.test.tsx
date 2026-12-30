import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  fakeFetch,
  filamentChange,
  me,
  printer,
  printing,
  printRun,
  schedulerDecision,
  TEST_NOW,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { PrintRun } from '../printing/queries.ts';
import { PrinterTile } from './PrinterTile.tsx';

const clock = new FakeClock(TEST_NOW);

/** Paused at 64 % with one filament sensor that reads as given. */
function paused(
  sensor: { kind: 'switch' | 'motion'; enabled: boolean; filamentDetected: boolean },
  overrides: Partial<PrinterView> = {},
): PrinterView {
  const base = printer({ state: 'paused', ...overrides });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      job: { ...base.snapshot.job, state: 'paused', progress: 0.64 },
      filamentSensors: [{ name: 'runout', ...sensor }],
    },
  };
}

const EMPTY = { kind: 'switch' as const, enabled: true, filamentDetected: false };

async function tile(view: PrinterView, now = TEST_NOW) {
  renderInApp(<PrinterTile printer={view} now={now} />, { clock });
  return screen.findByRole('link', { name: view.name });
}

const WHISKERS: NonNullable<PrinterView['spool']> = {
  id: '1378',
  filamentId: '7',
  material: 'PETG',
  colour: 'C8322D',
  remainingG: 728,
  spoolmanG: 728,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: 'Whiskers Red',
  vendor: 'Meow Filaments',
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};

describe('PrinterTile', () => {
  it('marks what the filament sensor sees and says it in the link’s description', async () => {
    const base = printer({ mode: 'manual' });
    const link = await tile({
      ...base,
      snapshot: { ...base.snapshot, filamentSensors: [{ name: 'runout', ...EMPTY }] },
    });
    expect(within(link).getByTitle('No filament')).toBeInTheDocument();
    expect(link).toHaveAccessibleDescription('Idle. No filament');
  });

  it('names the loaded spool under the state, by the first line of its label alone', async () => {
    const link = await tile(printer({ spool: WHISKERS }));
    expect(within(link).getByText('Whiskers Red PETG')).toBeInTheDocument();
    expect(within(link).queryByText(/Meow Filaments/)).toBeNull();
  });

  it('names no spool on a printer out of service', async () => {
    const link = await tile(printer({ spool: WHISKERS, mode: 'out_of_service' }));
    expect(within(link).queryByText('Whiskers Red PETG')).toBeNull();
  });

  it('shows the tap on the tile first and opens the printer page on the next frame', async () => {
    const view = printer();
    const { router } = renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock });
    const link = await screen.findByRole('link', { name: view.name });
    fireEvent.click(link);
    // The click itself only marks the tile, so the phone paints the tap before the page renders.
    expect(router.state.location.pathname).toBe('/');
    expect(link).toHaveAttribute('data-opening', 'true');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/printers/${view.id}`));
  });

  it('leaves a click with a modifier key to the browser', async () => {
    const view = printer();
    const { router } = renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock });
    const link = await screen.findByRole('link', { name: view.name });
    fireEvent.click(link, { ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(router.state.location.pathname).toBe('/');
    expect(link).not.toHaveAttribute('data-opening', 'true');
  });

  it('stays idle while a file comes from a distribution, and shows the percent', async () => {
    const view = printer();
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      if (path === '/api/printers/receiving') {
        const body = [{ printerId: view.id, sentBytes: 7_688_000, totalBytes: 12_400_000 }];
        return { status: 200, body };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock, fetch });
    const link = await screen.findByRole('link', { name: view.name });
    expect(await within(link).findByText('Getting a file')).toBeVisible();
    expect(within(link).getByText('62%')).toBeVisible();
    expect(within(link).getAllByText('Idle')[0]).toBeVisible();
  });

  it('names the plate of a start or a print on a third line', async () => {
    const view = printer();
    const fetch = fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs' && query.get('open') === 'true') {
        return { status: 200, body: [printRun({ printerId: view.id, state: 'preheating' })] };
      }
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock, fetch });
    const link = await screen.findByRole('link', { name: view.name });
    expect(await within(link).findByText('Laser mice')).toBeVisible();
    expect(within(link).getAllByText(/Heating the bed/)[0]).toBeVisible();
    expect(link).toHaveClass('h-24');
  });

  describe('a printer in auto while the simple player runs (owner, 24 November)', () => {
    const serve = (view: PrinterView, mode: 'off' | 'on') =>
      fakeFetch((_method, path, _body, query) => {
        if (path === '/api/auth/me') return { status: 200, body: me() };
        if (path === '/api/print-runs' && query.get('open') === 'true') {
          return { status: 200, body: [printRun({ printerId: view.id, state: 'printing' })] };
        }
        if (path === '/api/scheduler/mode') {
          return { status: 200, body: { mode, changedAt: null, changedBy: null } };
        }
        if (path === '/api/settings') {
          const values = { language: 'en', timeZone: 'UTC' };
          return { status: 200, body: { farm: values, mine: {}, effective: values } };
        }
        if (path === '/api/scheduler/next') {
          return {
            status: 200,
            body: {
              decisions: [
                schedulerDecision({ printerId: view.id, outcome: 'suggested' }),
                schedulerDecision({
                  printerId: 'tom',
                  kind: 'nothing',
                  start: null,
                  nothing: { why: 'colour', spool: { material: 'PLA', colour: 'white' } },
                }),
              ],
            },
          };
        }
        return { status: 200, body: [] };
      });

    it('says what it takes next and from which queue in place of the plate on its bed', async () => {
      const view = printing({ mode: 'auto' });
      renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, {
        clock,
        fetch: serve(view, 'on'),
      });
      const link = await screen.findByRole('link', { name: view.name });
      expect(await within(link).findByText('Next: Laser mouse shells · Day')).toBeVisible();
      expect(within(link).queryByText('Laser mice')).toBeNull();
    });

    it('keeps the plate on its bed while the scheduler is off, and on a printer in manual', async () => {
      const view = printing({ mode: 'auto' });
      renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, {
        clock,
        fetch: serve(view, 'off'),
      });
      const link = await screen.findByRole('link', { name: view.name });
      expect(await within(link).findByText('Laser mice')).toBeVisible();
      expect(within(link).queryByText(/^Next:/)).toBeNull();
    });
  });

  it('leaves the file of a print without a plate off the tile', async () => {
    const view = printing();
    const fetch = fakeFetch((_method, path, _body, query) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs' && query.get('open') === 'true') {
        const external = printRun({
          printerId: view.id,
          source: 'printer',
          plate: null,
          versionId: null,
        });
        return { status: 200, body: [external] };
      }
      if (path === '/api/settings') {
        const values = { language: 'en', timeZone: 'UTC' };
        return { status: 200, body: { farm: values, mine: {}, effective: values } };
      }
      return { status: 200, body: [] };
    });
    renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock, fetch });
    const link = await screen.findByRole('link', { name: view.name });
    await within(link).findByText('62%');
    expect(link).not.toHaveTextContent('laser-mouse_x6.gcode');
  });

  it('shows a printer out of service as broken and nothing else, even mid-print', async () => {
    const link = await tile(printing({ mode: 'out_of_service' }, 72 * 60));
    expect(link).toHaveAttribute('href', '/printers/00000000-0000-4000-8000-000000000001');
    expect(link).toHaveAccessibleDescription('Out of service');
    expect(link.querySelector('.text-err')).toHaveTextContent(/^Out of service$/);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(link).not.toHaveTextContent('62%');
    expect(link).not.toHaveTextContent('00:55');
    expect(link).not.toHaveTextContent('Printing');
    expect(link).toHaveAttribute('data-out-of-service', 'true');
    expect(link).toHaveClass('bg-chrome');
  });

  it('shows no overrun, wait or check for a printer out of service', async () => {
    const base = printing({ mode: 'out_of_service' }, 0);
    const over = await tile({
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, progress: 1, printDurationS: 4800, estimatedTotalS: 3600 },
      },
    });
    expect(over).not.toHaveTextContent('+20 min');
    expect(over).toHaveTextContent(/^MittensOut of service/);
  });

  it('says a waiting printer is out of service, not that it waits', async () => {
    const link = await tile(
      printer({
        mode: 'out_of_service',
        state: 'awaiting_clear',
        needsCheck: { reason: 'klipper_error' },
      }),
    );
    expect(link).toHaveAccessibleDescription('Out of service');
    expect(link).not.toHaveTextContent('Needs a check');
    expect(link).not.toHaveTextContent('clear the plate');
  });

  it('names out of service in Ukrainian', async () => {
    activateLocale('uk');
    const link = await tile(printer({ mode: 'out_of_service' }));
    expect(link).toHaveAccessibleDescription('Не працює');
  });

  it('marks an ordinary tile neither out of service nor shaded', async () => {
    const link = await tile(printer());
    expect(link).toHaveAttribute('data-out-of-service', 'false');
    expect(link).not.toHaveClass('bg-chrome');
  });

  it('is one link to the printer, of a fixed height', async () => {
    const link = await tile(printer());
    expect(link).toHaveAttribute('href', '/printers/00000000-0000-4000-8000-000000000001');
    expect(link).toHaveClass('h-24');
    expect(link.querySelectorAll('a, button')).toHaveLength(0);
  });

  it('is big enough to read across the room: 96 px tall, a 56 px photo, label-size words', async () => {
    const link = await tile(
      printing({ photo: { id: 'whisker-photo', inherited: false } }, 72 * 60),
    );
    expect(link).toHaveClass('h-24', 'p-4');
    expect(link.querySelector('img')).toHaveClass('size-14');
    expect(screen.getByText('Mittens')).toHaveClass('text-label', 'font-semibold');
    expect(screen.getByText('62%').parentElement).toHaveClass('text-body');
    expect(screen.getByRole('progressbar').closest('.text-label')).not.toBeNull();
  });

  it('shows what is on the bed in place of the photo while a plate is on it', async () => {
    const view = printing({ photo: { id: 'whisker-photo', inherited: false } }, 72 * 60);
    view.snapshot.job.thumbnail = { modifiedS: 1794700000 };
    const link = await tile(view);
    const picture = link.querySelector('img');
    expect(picture?.getAttribute('src')).toBe(
      `/api/printers/${view.id}/gcode-files/thumbnail?path=${encodeURIComponent(view.snapshot.job.filename ?? '')}&v=1794700000`,
    );
    expect(picture).toHaveClass('size-14');
  });

  describe('a start under way, while Klipper still reports the file before it', () => {
    /** Heating the bed by command after a print of cat wand caps, whose file Klipper still holds. */
    function heatingAfterCaps(): PrinterView {
      const view = printer({ state: 'heating', photo: { id: 'whisker-photo', inherited: false } });
      view.snapshot.job = {
        ...view.snapshot.job,
        state: 'complete',
        filename: 'cat-wand-caps.gcode',
        thumbnail: { modifiedS: 1 },
      };
      return view;
    }

    async function tileWithRun(view: PrinterView, run: PrintRun) {
      const fetch = fakeFetch((_method, path, _body, query) => {
        if (path === '/api/auth/me') return { status: 200, body: me() };
        if (path === '/api/print-runs' && query.get('open') === 'true') {
          return { status: 200, body: [run] };
        }
        if (path === '/api/settings') {
          const values = { language: 'en', timeZone: 'UTC' };
          return { status: 200, body: { farm: values, mine: {}, effective: values } };
        }
        return { status: 200, body: [] };
      });
      renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock, fetch });
      return screen.findByRole('link', { name: view.name });
    }

    it('shows the new plate, picture and name, from the pre-heat on', async () => {
      const view = heatingAfterCaps();
      const run = printRun({
        printerId: view.id,
        state: 'preheating',
        versionId: 'version-body',
        plate: { id: 'plate-body', name: 'Cat wand body', versionNumber: 3 },
        path: 'cat-wand-body.gcode',
      });
      const link = await tileWithRun(view, run);
      expect(await within(link).findByText('Cat wand body')).toBeVisible();
      await waitFor(() =>
        expect(link.querySelector('img')?.getAttribute('src')).toBe(
          '/api/plate-versions/version-body/files/thumbnail',
        ),
      );
      expect(link).not.toHaveTextContent(/caps/);
    });

    it('shows a one-off file by its own picture', async () => {
      const view = heatingAfterCaps();
      const run = printRun({
        printerId: view.id,
        state: 'uploading',
        versionId: null,
        uploadId: 'upload-bell',
        plate: null,
        path: null,
      });
      const link = await tileWithRun(view, run);
      await waitFor(() =>
        expect(link.querySelector('img')?.getAttribute('src')).toBe(
          '/api/uploads/upload-bell/thumbnail',
        ),
      );
    });

    it('shows the photo when the plate has no picture', async () => {
      const view = heatingAfterCaps();
      const run = printRun({ printerId: view.id, state: 'preheating', versionId: 'version-bare' });
      const link = await tileWithRun(view, run);
      const picture = await waitFor(() => {
        const img = link.querySelector('img');
        expect(img?.getAttribute('src')).toContain('version-bare');
        return img as HTMLImageElement;
      });
      fireEvent.error(picture);
      await waitFor(() =>
        expect(link.querySelector('img')?.getAttribute('src')).toContain('whisker-photo'),
      );
    });

    it('hands over to the picture Klipper reports once the print runs', async () => {
      const view = printing({ photo: { id: 'whisker-photo', inherited: false } });
      view.snapshot.job.thumbnail = { modifiedS: 1794700000 };
      const run = printRun({ printerId: view.id, state: 'printing' });
      const link = await tileWithRun(view, run);
      await within(link).findByText('Laser mice');
      expect(link.querySelector('img')?.getAttribute('src')).toContain('/gcode-files/thumbnail');
    });
  });

  it('shows the photo again once the printer stands idle', async () => {
    const view = printer({ state: 'idle', photo: { id: 'whisker-photo', inherited: false } });
    view.snapshot.job = {
      ...view.snapshot.job,
      filename: 'mouse.gcode',
      thumbnail: { modifiedS: 1 },
    };
    const link = await tile(view);
    expect(link.querySelector('img')?.getAttribute('src')).toContain('whisker-photo');
  });

  it('writes the state in label size', async () => {
    const link = await tile(printer({ state: 'idle' }));
    expect(
      within(link).getByText('Idle', { selector: '.truncate' }).closest('.text-label'),
    ).not.toBeNull();
  });

  it('shows a print as progress and its end time', async () => {
    const link = await tile(printing({}, 72 * 60));
    expect(link).toHaveAccessibleDescription('Printing');
    expect(screen.getByRole('progressbar', { name: 'Progress' })).toHaveAttribute(
      'aria-valuenow',
      '62',
    );
    expect(link).toHaveTextContent('62%');
    expect(link).toHaveTextContent('00:55');
    expect(within(link).getByText('Time from the slicer')).toHaveClass('sr-only');
  });

  it('marks an end time that comes from finished prints rather than the slicer', async () => {
    const link = await tile(printing({ historyTotalS: 7900 }, 72 * 60));
    expect(link).toHaveTextContent('00:55');
    expect(within(link).getByText('Time from finished prints')).toHaveClass('sr-only');
  });

  it('shows when the spool may run out beside the print, and nothing when it lasts', async () => {
    const runout = {
      from: '2026-10-27T00:20:00.000Z',
      to: '2026-10-27T00:35:00.000Z',
      untilEnd: false,
      tool: null,
      likely: null,
    };
    const link = await tile(printing({ spoolRunout: runout }, 72 * 60));
    expect(link).toHaveTextContent('spool 00:20–00:35');
    expect(within(link).getByText('The spool may run out between 00:20 and 00:35.')).toHaveClass(
      'sr-only',
    );
  });

  it('counts down the length the printer prints on after the spool ran out', async () => {
    const base = printing({}, 72 * 60);
    const counting = {
      ...base,
      snapshot: { ...base.snapshot, job: { ...base.snapshot.job, runoutLeftMm: 312.4 } },
    };
    const link = await tile(counting);
    expect(link).toHaveTextContent('spool out pause in 312 mm');
    expect(
      within(link).getByText('The spool ran out. The printer pauses in about 312 mm.'),
    ).toHaveClass('sr-only');
  });

  describe('a spool runout and a warning on the same print', () => {
    const runout = {
      from: '2026-10-27T00:20:00.000Z',
      to: '2026-10-27T00:35:00.000Z',
      untilEnd: false,
      tool: null,
      likely: null,
    };
    const warning: PrinterView['warnings'][number] = {
      id: '00000000-0000-4000-8000-000000000101',
      condition: 'bed_out_of_level',
      subject: null,
      severity: 'warning',
      message: 'Bed deviation 0.67 mm, limit 0.5',
      value: 0.67,
      raisedAt: '2026-10-26T20:00:00Z',
    };

    it('lets the warning wrap to a line of its own instead of squeezing it to nothing', async () => {
      const link = await tile(printing({ spoolRunout: runout, warnings: [warning] }, 72 * 60));
      const extras = link.querySelector('[data-extras]');
      const mark = within(link).getByText('The bed is out of level').closest('[data-warning-mark]');
      const spool = within(link).getByText('00:20–00:35').closest('[data-extras] > *');
      // In a wrapping line the warning is an item of its own: when it does not fit beside the
      // runout it goes below, and the runout never takes its room.
      expect(extras).toHaveClass('flex-wrap');
      expect(mark?.parentElement).toBe(extras);
      expect(spool).not.toBeNull();
      expect(spool).not.toBe(mark);
      expect(spool).not.toContainElement(mark as HTMLElement);
    });

    it('keeps the times of a runout whole in a narrow tile and cuts the word before them', async () => {
      const link = await tile(printing({ spoolRunout: runout }, 72 * 60));
      expect(link).toHaveTextContent('spool 00:20–00:35');
      const word = within(link).getByText('spool');
      expect(word).toHaveClass('truncate');
      expect(within(link).getByText('00:20–00:35')).toHaveClass('shrink-0');
      // The mark itself gives way to the tile's edge rather than run over it.
      expect(word.closest('.inline-flex')).toHaveClass('min-w-0');
      expect(word.closest('.inline-flex')).not.toHaveClass('shrink-0');
    });

    it('keeps the fixed height without a warning', async () => {
      const link = await tile(printing({ spoolRunout: runout }, 72 * 60));
      expect(link).toHaveClass('h-24');
      expect(link.querySelector('[data-extras]')).not.toHaveClass('flex-wrap');
    });
  });

  it('takes the end time from the server, however old the view is', async () => {
    const link = await tile(printing({}, 72 * 60), new Date('2026-10-27T00:13:00Z'));
    expect(link).toHaveTextContent('00:55');
  });

  it('says how far a print is past its estimate instead of an end time', async () => {
    const base = printing({}, 0);
    const link = await tile({
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, progress: 1, printDurationS: 4800, estimatedTotalS: 3600 },
      },
    });
    expect(link).toHaveAccessibleDescription('Past estimate by 20 min');
    expect(link).toHaveTextContent('+20 min');
    expect(screen.getByRole('progressbar')).toHaveAttribute('data-overrun', 'true');
  });

  it('shows a print without an estimate without making one up', async () => {
    const link = await tile({ ...printing(), remainingS: null, endsAt: null });
    expect(link).toHaveAccessibleDescription('Printing');
    expect(link).toHaveTextContent('62%');
    expect(link).not.toHaveTextContent(':');
  });

  it.each([
    ['heating', 'Heating'],
    ['paused', 'Paused'],
    ['awaiting_clear', 'Finished, clear the plate'],
    ['idle', 'Idle'],
    ['offline', 'Offline'],
  ])('names the %s state', async (state, label) => {
    expect(await tile(printer({ state }))).toHaveAccessibleDescription(label);
  });

  describe('heat', () => {
    const hot = (job: string) => {
      const view = printer({ state: 'heating' });
      const heater = {
        id: 'heater_generic heater_bed_outer',
        kind: 'bed',
        temperature: 70,
        target: 70,
        power: 0.3,
        maxPower: 1,
      };
      const { snapshot } = view;
      return {
        ...view,
        snapshot: { ...snapshot, heaters: [heater], job: { ...snapshot.job, state: job } },
      };
    };
    const withRuns = (view: PrinterView, runs: unknown[]) => {
      const fetch = fakeFetch((_method, path) => {
        if (path === '/api/auth/me') return { status: 200, body: me() };
        if (path === '/api/print-runs') return { status: 200, body: runs };
        return { status: 404 };
      });
      renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock, fetch });
      return screen.findByRole('link', { name: view.name });
    };

    it('heat a failed job left is no start under way', async () => {
      const link = await withRuns(hot('error'), []);
      await waitFor(() => expect(link).toHaveAccessibleDescription('Heaters on, no print'));
    });

    it('heat the printer prepared a print with by itself is named so, until it runs out', async () => {
      const preparedUntil = new Date(TEST_NOW.getTime() + 60_000).toISOString();
      const link = await withRuns({ ...hot('standby'), preparedUntil }, []);
      await waitFor(() => expect(link).toHaveAccessibleDescription('Prepared for a print'));
    });

    it('the heat of a filament change is named so', async () => {
      const change = filamentChange({ step: 'insert' });
      const link = await withRuns({ ...hot('standby'), filamentChange: change }, []);
      await waitFor(() => expect(link).toHaveAccessibleDescription('Filament change'));
    });

    it('a print warming up stays Heating', async () => {
      const link = await withRuns(hot('printing'), []);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(link).toHaveAccessibleDescription('Heating');
    });

    it('stays Heating until the runs are known', async () => {
      expect(await tile(hot('error'))).toHaveAccessibleDescription('Heating');
    });
  });

  it('says when a cooling plate is ready to clear, and only until then', async () => {
    const cooling = printer({
      state: 'awaiting_clear',
      waitingSince: '2026-10-26T23:40:00.000Z',
      coolingUntil: '2026-10-26T23:55:00.000Z',
    });
    expect(await tile(cooling)).toHaveAccessibleDescription('Cooling, ready to clear at 23:55');
  });

  it('says a cooled plate is ready to clear', async () => {
    const cooled = printer({
      state: 'awaiting_clear',
      waitingSince: '2026-10-26T23:20:00.000Z',
      coolingUntil: '2026-10-26T23:35:00.000Z',
    });
    expect(await tile(cooled)).toHaveAccessibleDescription('Finished, clear the plate');
  });

  it('says a plate cools in Ukrainian', async () => {
    activateLocale('uk');
    const cooling = printer({
      state: 'awaiting_clear',
      waitingSince: '2026-10-26T23:40:00.000Z',
      coolingUntil: '2026-10-26T23:55:00.000Z',
    });
    expect(await tile(cooling)).toHaveAccessibleDescription('Остигає, можна зняти о 23:55');
  });

  it('says a printer needs a check before anything else', async () => {
    const link = await tile(printer({ state: 'error', needsCheck: { reason: 'klipper_error' } }));
    expect(link).toHaveAccessibleDescription('Needs a check');
  });

  it('marks a printer out of auto mode', async () => {
    const link = await tile(printer({ mode: 'out_of_service' }));
    expect(link).toHaveTextContent('Out of service');
  });

  it('adds a third line for a pause without filament, with the progress beside the state', async () => {
    const link = await tile(paused(EMPTY));
    expect(link).toHaveAccessibleDescription('Paused, no filament');
    expect(within(link).getByTitle('No filament, load some to print')).toBeInTheDocument();
    expect(link).toHaveTextContent(/Paused64%No filament/);
    // Three lines fit the same 96 px with less padding above and below.
    expect(link).toHaveClass('h-24', 'py-3');
    expect(link).not.toHaveClass('p-4');
    expect(screen.getByText('No filament').parentElement).toHaveClass('text-body');
  });

  it('shows a runout pause as no filament when the sensor is off', async () => {
    const view = paused({ kind: 'switch' as const, enabled: false, filamentDetected: false });
    const link = await tile({
      ...view,
      snapshot: { ...view.snapshot, job: { ...view.snapshot.job, pauseCause: 'runout' } },
    });
    expect(link).toHaveAccessibleDescription('Paused, no filament');
    expect(link).toHaveTextContent(/Paused64%No filament/);
  });

  it('keeps any other pause on two lines, as before', async () => {
    for (const [view, words] of [
      [
        paused({ kind: 'switch' as const, enabled: true, filamentDetected: true }),
        'Filament present',
      ],
      // An off sensor's reading says nothing (spec 4.10.7).
      [
        paused({ kind: 'switch' as const, enabled: false, filamentDetected: false }),
        'Filament sensor off in Klipper',
      ],
    ] as const) {
      const { unmount } = renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock });
      const link = await screen.findByRole('link', { name: view.name });
      expect(link).toHaveAccessibleDescription(`Paused. ${words}`);
      expect(link).not.toHaveTextContent('No filament');
      expect(link).not.toHaveTextContent('64%');
      expect(link).toHaveClass('p-4');
      unmount();
    }
  });

  it('keeps its two lines while a print runs on past the sensor, whose mark alone asks for filament', async () => {
    const base = printing();
    const link = await tile({
      ...base,
      snapshot: { ...base.snapshot, filamentSensors: [{ name: 'runout', ...EMPTY }] },
    });
    expect(link).toHaveAccessibleDescription('Printing. No filament, load some to print');
    expect(within(link).getByTitle('No filament, load some to print')).toBeInTheDocument();
    expect(screen.queryByText('No filament')).toBeNull();
  });

  it('puts a check or out of service before the missing filament', async () => {
    expect(
      await tile(paused(EMPTY, { needsCheck: { reason: 'print_failed' } })),
    ).toHaveAccessibleDescription('Needs a check. No filament, load some to print');
    expect(screen.queryByText('No filament')).toBeNull();
  });

  it('shows a printer out of service as only that, filament or not', async () => {
    const link = await tile(paused(EMPTY, { mode: 'out_of_service' }));
    expect(link).toHaveAccessibleDescription('Out of service');
    expect(link).not.toHaveTextContent('No filament');
  });

  it('says no filament in Ukrainian', async () => {
    activateLocale('uk');
    const link = await tile(paused(EMPTY));
    expect(link).toHaveAccessibleDescription('На паузі, немає філаменту');
    expect(link).toHaveTextContent('Без філаменту');
  });
});
