import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, schedulerStart, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { StartConfirmation } from './StartConfirmation.tsx';

const clock = new FakeClock(TEST_NOW);

type Spool = NonNullable<PrinterView['spool']>;

const byHand: Spool = {
  id: null,
  filamentId: null,
  material: 'PETG',
  colour: 'orange',
  remainingG: 300,
  initialG: 1000,
  source: 'manual',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};

function open(spool: Spool, printers: PrinterView[]) {
  const whiskers = printers[0] ?? printer();
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/named-colours') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
  const start = schedulerStart({
    loadedSpool: {
      spoolId: spool.id,
      filamentId: spool.filamentId,
      material: spool.material,
      colour: spool.colour,
      colourName: null,
      label: 'PETG, orange · Entered by hand',
    },
  });
  renderInApp(
    <StartConfirmation
      printerId={whiskers.id}
      printerName={whiskers.name}
      start={start}
      onClose={() => {}}
    />,
    { clock, fetch },
  );
}

describe('the scheduler start confirmation', () => {
  it('draws the loaded spool by its label, a hand-entered colour as words, never as a code', async () => {
    const whiskers = printer({ spool: byHand });
    open(byHand, [whiskers]);
    const dialog = await screen.findByRole('dialog');
    expect(await screen.findByText('PETG, orange')).toBeInTheDocument();
    expect(screen.getByTestId('spool-label-details')).toHaveTextContent(
      'Entered by hand · ≈ 300 g left',
    );
    expect(dialog).not.toHaveTextContent('#orange');
  });

  it('says the decision’s words while the printer list has not come', async () => {
    open(byHand, []);
    expect(await screen.findByText('PETG, orange · Entered by hand')).toBeInTheDocument();
  });
});
