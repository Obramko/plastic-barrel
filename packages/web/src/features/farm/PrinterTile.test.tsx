import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, printing } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterTile } from './PrinterTile.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

async function tile(view: PrinterView) {
  renderInApp(<PrinterTile printer={view} now={clock.now()} />, { clock });
  return screen.findByRole('article', { name: view.name });
}

describe('PrinterTile', () => {
  it('shows a print with its progress, end time, time left and file', async () => {
    const card = await tile(printing({ grid: { x: 0, y: 1 } }, 72 * 60));
    expect(card).toHaveTextContent('Printing');
    expect(card).toHaveTextContent('62%');
    expect(card).toHaveTextContent('00:55');
    expect(card).toHaveTextContent('1 h 12 min left');
    expect(card).toHaveTextContent('laser-mouse_x6.gcode');
    expect(card).toHaveTextContent('B1');
    expect(screen.getByRole('link', { name: 'Mittens' })).toHaveAttribute(
      'href',
      '/printers/00000000-0000-4000-8000-000000000001',
    );
  });

  it('takes the end time from the server and counts down to it, however old the view is', async () => {
    // The view came at 23:43 with 72 min to go; half an hour later nothing new has arrived.
    const view = printing({}, 72 * 60);
    const later = new Date('2026-10-27T00:13:00Z');
    renderInApp(<PrinterTile printer={view} now={later} />, { clock });
    const card = await screen.findByRole('article', { name: view.name });
    expect(card).toHaveTextContent('00:55');
    expect(card).toHaveTextContent('42 min left');
  });

  it('makes the whole tile one link and keeps its button outside the link, above it', async () => {
    const view = printer({ grid: null });
    renderInApp(<PrinterTile printer={view} now={clock.now()} onSetPosition={() => {}} />, {
      clock,
    });
    const card = await screen.findByRole('article', { name: view.name });
    const links = within(card).getAllByRole('link');
    expect(links).toHaveLength(1);
    const link = links[0] as HTMLElement;
    // A stretched link: its ::after covers the positioned tile, so a tap anywhere on it opens the page.
    expect(card).toHaveClass('relative');
    expect(link).toHaveClass('after:absolute', 'after:inset-0', "after:content-['']");
    const button = within(card).getByRole('button', { name: 'Set position for Mittens' });
    expect(link.contains(button)).toBe(false);
    expect(button).toHaveClass('relative', 'z-[1]');
  });

  it('shows a print without an estimate without making one up', async () => {
    const card = await tile({ ...printing(), remainingS: null, endsAt: null });
    expect(card).toHaveTextContent('Printing');
    expect(card).toHaveTextContent('No end time yet');
  });

  it('shows heating with the heaters that have a target', async () => {
    const base = printer();
    const card = await tile({
      ...base,
      state: 'heating',
      snapshot: {
        ...base.snapshot,
        heaters: [
          { id: 'heater_bed', kind: 'bed', temperature: 41.4, target: 60, power: 1, maxPower: 1 },
          { id: 'extruder', kind: 'extruder', temperature: 24, target: 0, power: 0, maxPower: 1 },
        ],
      },
    });
    expect(card).toHaveTextContent('Heating');
    expect(card).toHaveTextContent('Bed 41 / 60 °C');
    expect(card).not.toHaveTextContent('Nozzle');
  });

  it.each([
    ['paused', 'Paused'],
    ['awaiting_clear', 'Finished, clear the plate'],
    ['idle', 'Idle'],
  ])('names the %s state', async (state, label) => {
    expect(await tile(printer({ state }))).toHaveTextContent(label);
  });

  it('shows a Klipper error with its message and the check it needs', async () => {
    const base = printer();
    const card = await tile({
      ...base,
      state: 'error',
      needsCheck: { reason: 'klipper_error' },
      snapshot: { ...base.snapshot, klippy: 'shutdown', stateMessage: 'Timer too close' },
    });
    expect(card).toHaveTextContent('Klipper error');
    expect(card).toHaveTextContent('Timer too close');
    expect(card).toHaveTextContent('Needs a check');
  });

  it('says why a printer is offline', async () => {
    const base = printer();
    const unreachable = await tile({
      ...base,
      state: 'offline',
      snapshot: { ...base.snapshot, connection: 'unreachable', klippy: null },
    });
    expect(unreachable).toHaveTextContent('Offline');
    expect(unreachable).toHaveTextContent('Moonraker does not answer');
  });

  it('shows the reason for a check, the mode and the tags', async () => {
    const card = await tile(
      printer({
        needsCheck: { reason: 'first_connection' },
        mode: 'out_of_service',
        tags: ['big-bed', '0.6-nozzle'],
      }),
    );
    expect(card).toHaveTextContent('Needs a check');
    expect(card).toHaveTextContent('First connection');
    expect(card).toHaveTextContent('Out of service');
    expect(card).toHaveTextContent('big-bed');
    expect(card).toHaveTextContent('0.6-nozzle');
  });
});
