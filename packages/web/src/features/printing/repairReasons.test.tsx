import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { useRepairLine } from './repairReasons.tsx';

const now = new Date('2026-12-01T15:00:00Z');
const clock = new FakeClock(now);

function Line({ view }: { view: PrinterView }) {
  return <p>{useRepairLine()(view, now) ?? 'none'}</p>;
}

const repair = {
  since: '2026-12-01T14:20:00Z',
  userId: null,
  name: 'Murka',
  via: 'web' as const,
  reasons: ['clogged_nozzle' as const, 'other' as const],
  note: 'cracked fan duct',
};

describe('useRepairLine', () => {
  it('names heating as a reason, not as the printer state, in Ukrainian', async () => {
    activateLocale('uk');
    try {
      const heating = { ...repair, reasons: ['heating' as const], note: null };
      renderInApp(<Line view={printer({ mode: 'out_of_service', repair: heating })} />, { clock });
      expect(await screen.findByText(/^На ремонті: нагрів · Murka/)).toBeInTheDocument();
    } finally {
      activateLocale('en');
    }
  });

  it('says why the printer is in repair, and who sent it when', async () => {
    renderInApp(<Line view={printer({ mode: 'out_of_service', repair })} />, { clock });
    expect(
      await screen.findByText(/^In repair: clogged nozzle, cracked fan duct · Murka, \d\d:20$/),
    ).toBeInTheDocument();
  });

  it('says what the repair was for on the check after it, and nothing once checked', async () => {
    const back = printer({ mode: 'auto', needsCheck: { reason: 'left_out_of_service' }, repair });
    const { unmount } = renderInApp(<Line view={back} />, { clock });
    expect(
      await screen.findByText(/^After repair: clogged nozzle, cracked fan duct/),
    ).toBeInTheDocument();
    unmount();
    renderInApp(<Line view={{ ...back, needsCheck: null }} />, { clock });
    expect(await screen.findByText('none')).toBeInTheDocument();
  });

  it('names no reason when nobody gave one', async () => {
    renderInApp(
      <Line
        view={printer({
          mode: 'out_of_service',
          repair: { ...repair, reasons: [], name: null, note: null },
        })}
      />,
      { clock },
    );
    expect(await screen.findByText(/^In repair · \d\d:20$/)).toBeInTheDocument();
  });
});
