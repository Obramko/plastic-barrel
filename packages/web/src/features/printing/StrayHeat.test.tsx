import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { StrayHeatPanel } from './StrayHeat.tsx';

function hot(preparedUntil: string | null): PrinterView {
  const view = printer({ name: 'Mittens', state: 'heating', preparedUntil });
  const bed = {
    id: 'heater_bed',
    kind: 'bed',
    temperature: 50,
    target: 50,
    power: 0.3,
    maxPower: 1,
  } as const;
  return {
    ...view,
    snapshot: {
      ...view.snapshot,
      heaters: [bed],
      job: { ...view.snapshot.job, state: 'standby' },
    },
  };
}

function show(view: PrinterView) {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404 };
  });
  renderInApp(<StrayHeatPanel printer={view} />, { clock: new FakeClock(TEST_NOW), fetch });
}

describe('the panel of heat with nothing behind it', () => {
  it('says the heaters are on with no print', async () => {
    show(hot(null));
    expect(await screen.findByRole('region', { name: 'Heaters on, no print' })).toBeInTheDocument();
  });

  it('names the printer’s own preparation, and can still switch it off', async () => {
    show(hot(new Date(TEST_NOW.getTime() + 60_000).toISOString()));
    const panel = await screen.findByRole('region', { name: 'Prepared for a print' });
    expect(panel).toHaveTextContent(
      'The printer heated up by itself for a file started on its screen',
    );
    expect(panel).toHaveTextContent('50 °C');
    expect(screen.getByRole('button', { name: 'Turn the heaters off' })).toBeInTheDocument();
  });
});
