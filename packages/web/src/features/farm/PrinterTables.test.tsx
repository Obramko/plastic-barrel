import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterTable } from './PrinterTables.tsx';

const clock = new FakeClock(TEST_NOW);
const since = '2026-12-10T12:20:00.000Z';

it('the filament column names each tool of a printer that keeps a spool per tool', async () => {
  const spool: NonNullable<PrinterView['spool']> = {
    id: '11',
    filamentId: '1',
    material: 'PLA',
    colour: '1A1A1A',
    remainingG: 640,
    initialG: 1000,
    source: 'spoolman',
    filamentName: 'Cat PLA Black',
    vendor: null,
    multiColourHexes: null,
    multiColourKind: null,
    comment: null,
  };
  const none = { spool: null, untracked: null, untrackedLast: null, empty: null };
  const tools = [
    { ...none, tool: 0, untracked: { since, changedAt: since, entries: [] } },
    { ...none, tool: 1, spool },
    { ...none, tool: 2, empty: { since, by: 'by_hand' as const } },
  ];
  renderInApp(
    <PrinterTable
      label="Printers"
      printers={[printer({ tools, spool })]}
      now={TEST_NOW}
      where={() => 'A1'}
      whereColumn="cell"
      tall
    />,
    { clock },
  );
  const cell = (await screen.findByText('T0')).closest('td');
  expect(cell).toHaveTextContent('T0not trackedT1Cat PLA Black640 gT2empty');
});
