import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SpoolHistory } from './SpoolHistory.tsx';

const LUNA = '00000000-0000-4000-8000-00000000aaaa';

type Stretch = {
  printerId: string;
  tool: number | null;
  spoolId: string | null;
  filamentId: string | null;
  manual: { material: string; colour: string } | null;
  loadedAt: string;
  loadedBy: string;
  unloadedAt: string | null;
  unloadedBy: string | null;
};

function stretch(change: Partial<Stretch> = {}): Stretch {
  return {
    printerId: LUNA,
    tool: null,
    spoolId: '52',
    filamentId: '3',
    manual: null,
    loadedAt: '2026-11-14T09:10:00.000Z',
    loadedBy: 'printer',
    unloadedAt: null,
    unloadedBy: null,
    ...change,
  };
}

const filament = {
  id: '3',
  name: 'Ginger tabby',
  vendor: 'Furball',
  material: 'PLA',
  colourHex: '#E07020',
  multiColourHexes: null,
  multiColourKind: null,
  density: 1.24,
  diameter: 1.75,
  weight: 1000,
  namedColour: { id: 'c1', name: 'Ginger' },
};

function serve(stretches: Stretch[]) {
  return fakeFetch((_method, path, _body, query) => {
    if (path === '/api/spool-history') {
      expect(query.get('printerId')).toBe(LUNA);
      return { status: 200, body: stretches };
    }
    if (path === '/api/spoolman/filaments') {
      return {
        status: 200,
        body: { spoolman: { status: 'available' }, total: 1, filaments: [filament] },
      };
    }
    return { status: 404 };
  });
}

describe('SpoolHistory', () => {
  it('lists the newest stretch first, with the filament and how it came and went', async () => {
    renderInApp(<SpoolHistory printerId={LUNA} />, {
      fetch: serve([
        stretch({
          spoolId: '41',
          loadedAt: '2026-11-02T08:00:00.000Z',
          loadedBy: 'history',
          unloadedAt: '2026-11-05T12:00:00.000Z',
          unloadedBy: 'history',
        }),
        stretch({
          spoolId: null,
          filamentId: null,
          manual: { material: 'PETG', colour: 'black' },
          loadedAt: '2026-11-12T10:00:00.000Z',
          loadedBy: 'picked',
          unloadedAt: '2026-11-14T09:10:00.000Z',
          unloadedBy: 'printer',
        }),
        stretch(),
      ]),
      clock: new FakeClock(TEST_NOW),
    });
    await screen.findAllByText('Ginger tabby PLA');
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByText('Ginger tabby PLA')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/№52/)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/now/)).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText(/Set on the printer/)).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('PETG, black')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText(/Entered by hand/)).toBeInTheDocument();
    expect(
      within(rows[1] as HTMLElement).getByText('Entered in the manager · changed on the printer'),
    ).toBeInTheDocument();
    expect(
      within(rows[2] as HTMLElement).getByText(/From the printer’s job history/),
    ).toBeInTheDocument();
    // No tool column for a printer without tool macros.
    expect(screen.queryByText(/Tool T/)).not.toBeInTheDocument();
  });

  it('names the tool on a printer with tool macros', async () => {
    renderInApp(<SpoolHistory printerId={LUNA} />, {
      fetch: serve([stretch({ tool: 1 })]),
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findByText(/Tool T1/)).toBeInTheDocument();
  });

  it('shows 20 at a time', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      stretch({
        spoolId: String(100 + i),
        loadedAt: new Date(Date.UTC(2026, 10, 1, i)).toISOString(),
        unloadedAt: new Date(Date.UTC(2026, 10, 1, i + 1)).toISOString(),
        unloadedBy: 'printer',
      }),
    );
    renderInApp(<SpoolHistory printerId={LUNA} />, {
      fetch: serve(many),
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findAllByRole('listitem')).toHaveLength(20);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(25);
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('says so when nothing is known yet', async () => {
    renderInApp(<SpoolHistory printerId={LUNA} />, {
      fetch: serve([]),
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findByText('No spools recorded on this printer yet.')).toBeInTheDocument();
  });
});
