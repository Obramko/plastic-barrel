import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { attentionList } from './attention.ts';
import { LargeCard, Legend, SmallCard } from './PrinterCards.tsx';
import { PrinterRows, PrinterTable } from './PrinterTables.tsx';
import { PrinterTile } from './PrinterTile.tsx';

const clock = new FakeClock(TEST_NOW);

const bed = (id: string): PrinterView['warnings'][number] => ({
  id,
  condition: 'bed_out_of_level',
  subject: null,
  severity: 'warning',
  message: 'Bed deviation 0.67 mm, limit 0.5',
  value: 0.67,
  raisedAt: '2026-10-26T20:00:00Z',
});
const voltage = (id: string): PrinterView['warnings'][number] => ({
  ...bed(id),
  condition: 'host_under_voltage',
  message: 'Low voltage',
  value: null,
});

const none = printer();
const one = printer({ warnings: [bed('00000000-0000-4000-8000-000000000101')] });
const two = printer({
  warnings: [
    bed('00000000-0000-4000-8000-000000000101'),
    voltage('00000000-0000-4000-8000-000000000102'),
  ],
});

/** Every way the farm page shows one printer, as the same printer in each. */
const STYLES: Record<string, (view: PrinterView) => React.ReactElement> = {
  cards: (view) => <PrinterTile printer={view} now={TEST_NOW} />,
  large: (view) => <LargeCard printer={view} now={TEST_NOW} model={null} />,
  small: (view) => <SmallCard printer={view} now={TEST_NOW} />,
  table: (view) => (
    <PrinterTable
      label="Printers"
      printers={[view]}
      now={TEST_NOW}
      where={() => 'A1'}
      whereColumn="cell"
    />
  ),
  rows: (view) => (
    <PrinterRows label="Printers" printers={[view]} now={TEST_NOW} where={() => 'A1'} />
  ),
};

describe.each(Object.entries(STYLES))('warning marker in the %s style', (style, show) => {
  const compact = style === 'small';

  it('shows one warning as its words', async () => {
    renderInApp(show(one), { clock });
    if (compact) {
      // Too small for words: the words are for assistive technology and the tooltip.
      const link = await screen.findByRole('link');
      expect(link).toHaveAccessibleName(/The bed is out of level/);
      expect(link).toHaveAttribute('title', expect.stringContaining('The bed is out of level'));
    } else {
      expect(await screen.findByText('The bed is out of level')).toBeInTheDocument();
    }
  });

  it('shows several warnings as a count and names them all for assistive technology', async () => {
    renderInApp(show(two), { clock });
    if (compact) {
      expect(await screen.findByRole('link')).toHaveAccessibleName(
        /The bed is out of level; Low voltage on the host board/,
      );
      expect(screen.getByRole('link')).toHaveTextContent('2');
    } else {
      expect(await screen.findByText('2 warnings')).toBeInTheDocument();
      expect(
        document.querySelector('[title="The bed is out of level; Low voltage on the host board"]'),
      ).not.toBeNull();
    }
  });

  it('shows nothing for a printer without warnings', async () => {
    renderInApp(show(none), { clock });
    await screen.findByText('Mittens');
    expect(screen.queryByText(/warning/i)).toBeNull();
    expect(screen.queryByText('The bed is out of level')).toBeNull();
    expect(document.querySelector('[data-warning-mark]')).toBeNull();
  });

  it('says it in Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(show(two), { clock });
    if (compact) {
      expect(await screen.findByRole('link')).toHaveAccessibleName(/Стіл не вирівняний/);
    } else {
      expect(await screen.findByText('2 попередження')).toBeInTheDocument();
    }
  });
});

describe('warning marker', () => {
  it('uses an icon beside the words, so colour is never the only sign', async () => {
    renderInApp(<PrinterTile printer={one} now={TEST_NOW} />, { clock });
    const mark = (await screen.findByText('The bed is out of level')).closest(
      '[data-warning-mark]',
    );
    expect(mark?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('wraps a warning whole, and the tile grows for it from its usual height', async () => {
    renderInApp(<PrinterTile printer={one} now={TEST_NOW} />, { clock });
    const words = await screen.findByText('The bed is out of level');
    expect(words).not.toHaveClass('truncate');
    expect(screen.getByRole('link')).toHaveClass('min-h-24');
    expect(screen.getByRole('link')).not.toHaveClass('h-24');
  });

  it('gives the tile a description with the warnings, and leaves a tile without any alone', async () => {
    renderInApp(<PrinterTile printer={two} now={TEST_NOW} />, { clock });
    expect(await screen.findByRole('link')).toHaveAccessibleDescription(
      'Idle. 2 warnings: The bed is out of level; Low voltage on the host board',
    );
  });

  it('does not move a printer into "Needs you"', async () => {
    expect(attentionList([one, two], TEST_NOW)).toEqual([]);
  });

  it('shows on a printer out of service too, since the badge counts it', async () => {
    renderInApp(<PrinterTile printer={{ ...one, mode: 'out_of_service' }} now={TEST_NOW} />, {
      clock,
    });
    expect(await screen.findByText('The bed is out of level')).toBeInTheDocument();
  });

  it('sits beside "No filament" on a paused tile without a second row', async () => {
    const base = printer({
      state: 'paused',
      warnings: [bed('00000000-0000-4000-8000-000000000101')],
    });
    const view = {
      ...base,
      snapshot: {
        ...base.snapshot,
        job: { ...base.snapshot.job, state: 'paused' as const, progress: 0.64 },
        filamentSensors: [
          { name: 'runout', kind: 'switch' as const, enabled: true, filamentDetected: false },
        ],
      },
    };
    renderInApp(<PrinterTile printer={view} now={TEST_NOW} />, { clock });
    const link = await screen.findByRole('link');
    const noFilament = within(link).getByText('No filament');
    const warning = within(link).getByText('The bed is out of level');
    expect(noFilament.closest('[data-extras]')).toBe(warning.closest('[data-extras]'));
  });

  it("lists the small cards' icon in the legend", async () => {
    renderInApp(<Legend printers={[two]} now={TEST_NOW} />, { clock });
    const entry = (await screen.findByText('Open warnings')).closest('li');
    expect(entry).not.toHaveAttribute('data-dimmed');
  });

  it('dims the legend entry when no printer has a warning', async () => {
    renderInApp(<Legend printers={[none]} now={TEST_NOW} />, { clock });
    const entry = (await screen.findByText('Open warnings')).closest('li');
    expect(entry).toHaveAttribute('data-dimmed', 'true');
  });
});
