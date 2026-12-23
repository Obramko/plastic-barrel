import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ActiveWarnings } from './ActiveWarnings.tsx';
import { HealthPanel, type PrinterLogEntry } from './HealthPanel.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

const hotDriver: PrinterView['warnings'][number] = {
  id: '00000000-0000-4000-8000-0000000000a1',
  condition: 'driver_overheated',
  subject: 'stepper_x',
  severity: 'critical',
  message: null,
  value: null,
  raisedAt: '2026-10-26T23:30:00.000Z',
};

const shutdown: PrinterLogEntry = {
  id: '00000000-0000-4000-8000-0000000000a2',
  condition: 'klipper_shutdown',
  subject: null,
  severity: 'critical',
  message: "MCU 'mcu' shutdown: Timer too close",
  value: null,
  raisedAt: '2026-10-26T20:00:00.000Z',
  clearedAt: '2026-10-26T20:10:00.000Z',
  via: null,
  failed: false,
};

const mittens = printer({ warnings: [hotDriver] });

function serve(log: PrinterLogEntry[]) {
  return fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${mittens.id}/log`) return { status: 200, body: log };
    return { status: 404, body: { error: 'not here' } };
  });
}

/** Shows a printer that starts to overheat at the press of a button. */
function Changing() {
  const [view, setView] = useState(printer());
  return (
    <>
      <button type="button" onClick={() => setView(mittens)}>
        Overheat
      </button>
      <HealthPanel printer={view} />
    </>
  );
}

/** Hides and shows the panel again, as leaving the printer page and coming back does. */
function Toggled() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(!shown)}>
        Toggle
      </button>
      {shown && <HealthPanel printer={mittens} />}
    </>
  );
}

afterEach(() => activateLocale('en'));

describe('printer health', () => {
  it("shows an open bed warning like the others, with the numbers in the reader's language", async () => {
    renderInApp(
      <ActiveWarnings
        printer={printer({
          warnings: [
            {
              ...hotDriver,
              condition: 'bed_out_of_level',
              subject: 'controlled',
              severity: 'warning',
              message: '0.67 mm over 0.5 mm',
              value: 0.67,
            },
          ],
        })}
      />,
      { clock },
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('data-tone', 'warning');
    expect(alert).toHaveTextContent('The bed is out of level');
    expect(alert).toHaveTextContent('0.67 mm over the 0.5 mm limit');
    expect(alert).not.toHaveTextContent('0.67 mm over 0.5 mm');
  });

  it("judges a quick mesh by the printer's quick limit, in Ukrainian", async () => {
    activateLocale('uk');
    renderInApp(
      <ActiveWarnings
        printer={printer({
          bedLevel: { ...printer().bedLevel, limitMm: 0.5, quickLimitMm: 1.25 },
          warnings: [
            {
              ...hotDriver,
              condition: 'bed_out_of_level',
              subject: 'quick',
              severity: 'warning',
              message: '1.40 mm over 1.25 mm',
              value: 1.4,
            },
          ],
        })}
      />,
      { clock },
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('1,40 мм, межа 1,25 мм');
    expect(alert).not.toHaveTextContent('over');
  });

  it("falls back to the server's words when the warning has no numbers to work from", async () => {
    renderInApp(
      <ActiveWarnings
        printer={printer({
          warnings: [
            {
              ...hotDriver,
              condition: 'bed_out_of_level',
              subject: null,
              severity: 'warning',
              message: '0.67 mm over 0.5 mm',
              value: null,
            },
          ],
        })}
      />,
      { clock },
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('0.67 mm over 0.5 mm');
  });

  it('lists what the printer reports right now, louder when it is critical', async () => {
    renderInApp(
      <ActiveWarnings
        printer={printer({
          warnings: [
            hotDriver,
            {
              ...hotDriver,
              id: '00000000-0000-4000-8000-0000000000a3',
              condition: 'host_overheating',
              subject: null,
              severity: 'warning',
              value: 82.4,
            },
          ],
        })}
      />,
      { clock },
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('data-tone', 'error');
    expect(alert).toHaveTextContent('The stepper driver of stepper_x overheated');
    expect(alert).toHaveTextContent('The host board is overheating: 82.4 °C');
  });

  it('names a throttling host plainly, in both languages', async () => {
    const throttled = printer({
      warnings: [{ ...hotDriver, condition: 'host_throttled', subject: null, severity: 'warning' }],
    });
    const { unmount } = renderInApp(<ActiveWarnings printer={throttled} />, { clock });
    expect(await screen.findByRole('alert')).toHaveTextContent('The host board is throttling');
    unmount();
    activateLocale('uk');
    renderInApp(<ActiveWarnings printer={throttled} />, { clock });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Плата хоста знижує частоту (тротлінг)',
    );
  });

  it('shows nothing while all is well', async () => {
    const { container } = renderInApp(<ActiveWarnings printer={printer()} />, { clock });
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the printer log with open and cleared entries', async () => {
    renderInApp(<HealthPanel printer={mittens} />, {
      clock,
      fetch: serve([{ ...hotDriver, clearedAt: null, via: null, failed: false }, shutdown]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const items = await within(region).findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('The stepper driver of stepper_x overheated');
    expect(items[0]).toHaveTextContent('Since Oct 26, 23:30, still there');
    expect(items[1]).toHaveTextContent('Klipper shut down');
    expect(items[1]).toHaveTextContent("MCU 'mcu' shutdown: Timer too close");
    expect(items[1]).toHaveTextContent('From Oct 26, 20:00 to Oct 26, 20:10');
  });

  it('says a printer was left on with no print', async () => {
    renderInApp(<HealthPanel printer={mittens} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a9',
          condition: 'left_on',
          severity: 'warning',
          message: null,
          raisedAt: '2026-10-26T15:00:00.000Z',
          clearedAt: '2026-10-26T15:20:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('No print, but a heater or the motors are on');
    expect(item).toHaveTextContent('From Oct 26, 15:00 to Oct 26, 15:20');
  });

  it('shows a dip since the host started as a moment, not as lasting trouble', async () => {
    renderInApp(<HealthPanel printer={mittens} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a4',
          condition: 'host_under_voltage_since_boot',
          severity: 'warning',
          message: null,
          value: 1_793_070_000,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: null,
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('The host board had low voltage since it started');
    expect(item).toHaveTextContent('Noticed Oct 26, 21:00');
    expect(item).not.toHaveTextContent('still there');
  });

  it('shows a bed out of level with its numbers', async () => {
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a5',
          condition: 'bed_out_of_level',
          subject: 'controlled',
          severity: 'warning',
          message: '0.67 mm over 0.5 mm',
          value: 0.67,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: null,
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('The bed is out of level');
    expect(item).toHaveTextContent('0.67 mm over the 0.5 mm limit');
  });

  it('shows a cleared bed entry with its deviation only, as the limit may have changed since', async () => {
    activateLocale('uk');
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a5',
          condition: 'bed_out_of_level',
          subject: 'controlled',
          severity: 'warning',
          message: '0.67 mm over 0.3 mm',
          value: 0.67,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: '2026-10-26T22:00:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Журнал принтера' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('0,67 мм');
    expect(item).not.toHaveTextContent('over');
    expect(item).not.toHaveTextContent('межа');
  });

  it('shows a change of the configuration files as a moment that is no trouble', async () => {
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a5',
          condition: 'config_changed',
          subject: 'printer.cfg, macros/purr.cfg',
          severity: 'info',
          message: null,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: '2026-10-26T21:00:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('Configuration files changed: printer.cfg, macros/purr.cfg');
    expect(item).toHaveTextContent('Noticed Oct 26, 21:00');
  });

  it('names a file deleted to keep space free, whose it was and the free space before', async () => {
    const deleted = (id: string, path: string, whose: string, value: number) => ({
      ...shutdown,
      id,
      condition: 'file_deleted' as const,
      subject: path,
      severity: 'info' as const,
      message: whose,
      value,
      raisedAt: '2026-10-26T21:00:00.000Z',
      clearedAt: '2026-10-26T21:00:00.000Z',
    });
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        deleted('00000000-0000-4000-8000-0000000000c1', 'Cat Café/Wand v1.gcode', 'own', 120e6),
        deleted('00000000-0000-4000-8000-0000000000c2', 'mouse.gcode', 'others', 80e6),
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [own, others] = await within(region).findAllByRole('listitem');
    expect(own).toHaveTextContent('Deleted Cat Café/Wand v1.gcode to keep space free');
    expect(own).toHaveTextContent('120 MB was free');
    expect(own).not.toHaveTextContent(/\bown\b/);
    expect(others).toHaveTextContent(
      'Deleted mouse.gcode, a file the manager did not put there, to keep space free',
    );
    expect(others).toHaveTextContent('80 MB was free');
  });

  it('says what a spool’s weight in Spoolman was corrected from and to', async () => {
    const corrected = {
      ...shutdown,
      id: '00000000-0000-4000-8000-0000000000c3',
      condition: 'spool_corrected' as const,
      subject: '57',
      severity: 'info' as const,
      message: '1501',
      value: 1496,
      raisedAt: '2026-10-26T21:00:00.000Z',
      clearedAt: '2026-10-26T21:00:00.000Z',
    };
    renderInApp(<HealthPanel printer={printer()} />, { clock, fetch: serve([corrected]) });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('Spool №57 corrected in Spoolman: 1501 g to 1496 g left');
    expect(within(item as HTMLElement).queryByText('1501')).toBeNull();
    expect(item).not.toHaveTextContent('Cleared');
  });

  it("a failed light command shows the device's message under it", async () => {
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000b1',
          condition: 'light_command',
          subject: 'Head on 100 % (lease; held by nobody): failed',
          severity: 'info',
          message: 'whisker_lamp not found on this printer',
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: '2026-10-26T21:00:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('Light: Head on 100 % (lease; held by nobody): failed');
    expect(item).toHaveTextContent('whisker_lamp not found on this printer');
  });

  it('a light command without a message shows only its line', async () => {
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000b2',
          condition: 'light_command',
          subject: 'Head on 100 % (lease; held by nobody): failed',
          severity: 'info',
          message: null,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: '2026-10-26T21:00:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent('Light: Head on 100 % (lease; held by nobody): failed');
    expect(item).not.toHaveTextContent('whisker_lamp');
  });

  it('shows a pause with its cause, from its start to its end', async () => {
    const pause = (id: string, subject: string | null, raisedAt: string, clearedAt: string) => ({
      ...shutdown,
      id: `00000000-0000-4000-8000-0000000000${id}`,
      condition: 'paused' as const,
      subject,
      severity: 'info' as const,
      message: null,
      raisedAt,
      clearedAt,
    });
    renderInApp(<HealthPanel printer={mittens} />, {
      clock,
      fetch: serve([
        pause('b1', 'runout', '2026-10-26T14:20:00.000Z', '2026-10-26T14:35:00.000Z'),
        pause('b2', 'jam', '2026-10-26T13:00:00.000Z', '2026-10-26T13:05:00.000Z'),
        pause('b3', null, '2026-10-26T12:00:00.000Z', '2026-10-26T12:05:00.000Z'),
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [runout, jam, unknown] = await within(region).findAllByRole('listitem');
    expect(runout).toHaveTextContent('Paused: out of filament');
    expect(runout).toHaveTextContent('From Oct 26, 14:20 to Oct 26, 14:35');
    expect(jam).toHaveTextContent('Paused: filament stuck');
    expect(unknown).toHaveTextContent(/^PausedFrom/);
  });

  it('names the configuration files a printer did not send, as a moment', async () => {
    renderInApp(<HealthPanel printer={mittens} />, {
      clock,
      fetch: serve([
        {
          ...shutdown,
          id: '00000000-0000-4000-8000-0000000000a6',
          condition: 'config_unread',
          subject: 'macros/purr.cfg',
          severity: 'info',
          message: null,
          raisedAt: '2026-10-26T21:00:00.000Z',
          clearedAt: '2026-10-26T21:00:00.000Z',
        },
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [item] = await within(region).findAllByRole('listitem');
    expect(item).toHaveTextContent(
      'The printer did not send these configuration files: macros/purr.cfg',
    );
    expect(item).toHaveTextContent('Noticed Oct 26, 21:00');
  });

  it('shows archiving, restoring and an emergency stop as moments with the person who did it', async () => {
    const moment = (
      id: string,
      condition: PrinterLogEntry['condition'],
      subject: string | null,
      at: string,
    ): PrinterLogEntry => ({
      ...shutdown,
      id: `00000000-0000-4000-8000-0000000000${id}`,
      condition,
      subject,
      severity: 'info' as const,
      message: null,
      raisedAt: at,
      clearedAt: at,
    });
    renderInApp(<HealthPanel printer={printer()} />, {
      clock,
      fetch: serve([
        moment('b0', 'emergency_stop', 'mittens', '2026-10-26T23:00:00.000Z'),
        moment('b1', 'restored', 'whiskers', '2026-10-26T22:00:00.000Z'),
        moment('b2', 'archived', 'whiskers', '2026-10-25T21:00:00.000Z'),
        moment('b3', 'archived', null, '2026-10-24T21:00:00.000Z'),
        moment('b4', 'firmware_restart', 'mittens', '2026-10-23T21:00:00.000Z'),
        moment('b5', 'klipper_restart', 'mittens', '2026-10-22T21:00:00.000Z'),
      ]),
    });
    const region = await screen.findByRole('region', { name: 'Printer log' });
    const [stop, restored, archived, anonymous, firmware, klipper] =
      await within(region).findAllByRole('listitem');
    expect(stop).toHaveTextContent('Emergency stop by mittens');
    expect(stop).not.toHaveTextContent('still there');
    expect(restored).toHaveTextContent('Restored by whiskers');
    expect(restored).toHaveTextContent('Noticed Oct 26, 22:00');
    expect(restored).not.toHaveTextContent('still there');
    expect(archived).toHaveTextContent('Archived by whiskers');
    expect(anonymous).toHaveTextContent(/^Archived\s*Noticed/);
    expect(firmware).toHaveTextContent('Firmware restarted by mittens');
    expect(firmware).toHaveTextContent('Noticed Oct 23, 21:00');
    expect(firmware).not.toHaveTextContent('still there');
    expect(klipper).toHaveTextContent('Klipper restarted by mittens');
    expect(klipper).toHaveTextContent('Noticed Oct 22, 21:00');
    expect(klipper).not.toHaveTextContent('still there');
  });

  it('says what kept the printer from printing, and until when', async () => {
    const info = { ...shutdown, severity: 'info', message: null } as const;
    const fetch = serve([
      { ...info, id: 'e1', condition: 'needs_check', subject: 'print_failed', clearedAt: null },
      { ...info, id: 'e2', condition: 'offline' },
      { ...info, id: 'e3', condition: 'klipper_restarted' },
    ]);
    renderInApp(<HealthPanel printer={printer()} />, { clock, fetch });
    const check = (await screen.findByText('Waiting for a check: Print failed')).closest('li');
    expect(check).toHaveTextContent('still there');
    expect(screen.getByText('Offline').closest('li')).toHaveTextContent(/From .* to /);
    expect(screen.getByText('Klipper restarted').closest('li')).toHaveTextContent('Noticed');
  });

  it('says when nothing is logged yet', async () => {
    renderInApp(<HealthPanel printer={printer()} />, { clock, fetch: serve([]) });
    expect(
      await screen.findByText(
        'Nothing logged yet: no problems reported and no configuration changes.',
      ),
    ).toBeInTheDocument();
  });

  it('fetches the log once when it opens again', async () => {
    const fetch = serve([shutdown]);
    renderInApp(<Toggled />, { clock, fetch });
    await screen.findByText('Klipper shut down');
    const asked = () => fetch.calls.filter((call) => call.path.endsWith('/log')).length;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Toggle' }));
    const before = asked();
    await user.click(screen.getByRole('button', { name: 'Toggle' }));
    await screen.findByText('Klipper shut down');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked() - before).toBe(1);
  });

  it('fetches the log again when a warning begins or clears', async () => {
    const fetch = serve([]);
    renderInApp(<Changing />, { clock, fetch });
    await screen.findByText(
      'Nothing logged yet: no problems reported and no configuration changes.',
    );
    const asked = () => fetch.calls.filter((call) => call.path.endsWith('/log')).length;
    const before = asked();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Overheat' }));
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<HealthPanel printer={mittens} />, { clock, fetch: serve([shutdown]) });
    const region = await screen.findByRole('region', { name: 'Журнал принтера' });
    expect(await within(region).findByText('Klipper вимкнувся')).toBeInTheDocument();
  });
});
