import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { FarmCounts } from './KioskOverview.tsx';

function hot(name: string, job: string): PrinterView {
  const view = printer({ name, state: 'heating' });
  const heater = {
    id: 'heater_bed',
    kind: 'bed',
    temperature: 60,
    target: 60,
    power: 0.3,
    maxPower: 1,
  };
  return {
    ...view,
    snapshot: { ...view.snapshot, heaters: [heater], job: { ...view.snapshot.job, state: job } },
  };
}

describe('the kiosk’s counts', () => {
  it('counts heat with no print behind it apart from heating for a print', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === '/api/print-runs') return { status: 200, body: [] };
      return { status: 404 };
    });
    renderInApp(
      <FarmCounts
        printers={[hot('Mittens', 'printing'), hot('Tigger', 'error')]}
        needYou={0}
        now={TEST_NOW}
      />,
      { fetch, clock: new FakeClock(TEST_NOW) },
    );
    const row = (name: string) =>
      screen.getAllByRole('listitem').find((item) => item.textContent?.startsWith(name));
    await waitFor(() => expect(row('Heaters on, no print')).toHaveTextContent('1'));
    expect(within(row('Heating') as HTMLElement).getByText('1')).toBeInTheDocument();
  });
});
