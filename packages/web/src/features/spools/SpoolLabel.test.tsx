import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SpoolLabel } from './SpoolLabel.tsx';
import type { LabelSpool } from './spoolLabel.ts';

const clock = new FakeClock(TEST_NOW);

const WHISKERS: LabelSpool = {
  source: 'spoolman',
  id: '1378',
  filamentId: '7',
  material: 'PETG',
  colour: 'C8322D',
  filamentName: 'Whiskers Red',
  vendor: 'Meow Filaments',
  multiColourHexes: null,
  multiColourKind: null,
  comment: 'dried 12.12',
};

const RED = { id: '00000000-0000-4000-8000-0000000000c1', name: 'red', hex: '#c8322d' };

const GLOW = {
  id: '00000000-0000-4000-8000-0000000000d1',
  builtin: 'glow',
  name: null,
  otherNames: [],
  filamentIds: ['7'],
};

function serve(settings: Record<string, string> = {}, effects: object[] = []) {
  return fakeFetch((_method, path) => {
    if (path === '/api/settings') {
      const values = { language: 'en', timeZone: 'UTC', ...settings };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === '/api/named-colours') {
      return { status: 200, body: [{ ...RED, filamentIds: ['7'] }] };
    }
    if (path === '/api/filament-effects') return { status: 200, body: effects };
    return { status: 404 };
  });
}

describe('SpoolLabel', () => {
  it('shows the filament name, then the maker, the number and the grams left', async () => {
    renderInApp(<SpoolLabel spool={WHISKERS} left={{ remainingG: 728 }} />, {
      clock,
      fetch: serve(),
    });
    expect(await screen.findByText('Whiskers Red PETG')).toBeInTheDocument();
    const second = screen.getByTestId('spool-label-details');
    expect(second).toHaveTextContent('Meow Filaments · №1378 · ≈ 728 g left');
    expect(second).not.toHaveTextContent('dried');
  });

  it('follows the farm settings: the colour name first, the comment on, the number off', async () => {
    renderInApp(<SpoolLabel spool={WHISKERS} left={null} />, {
      clock,
      fetch: serve({ spoolTitle: 'colourName', spoolShowNumber: 'off', spoolShowComment: 'on' }),
    });
    expect(await screen.findByText('PETG, red')).toBeInTheDocument();
    expect(screen.getByTestId('spool-label-details')).toHaveTextContent(
      'Meow Filaments · dried 12.12',
    );
    expect(screen.getByTestId('spool-label-details')).not.toHaveTextContent('№');
  });

  it('puts the effect after the colour name, and leaves the filament’s own name as it is', async () => {
    const { unmount } = renderInApp(<SpoolLabel spool={WHISKERS} left={null} />, {
      clock,
      fetch: serve({ spoolTitle: 'colourName' }, [GLOW]),
    });
    expect(await screen.findByText('PETG, red · Glow')).toBeInTheDocument();
    unmount();
    renderInApp(<SpoolLabel spool={WHISKERS} left={null} />, { clock, fetch: serve({}, [GLOW]) });
    expect(await screen.findByText('Whiskers Red PETG')).toBeInTheDocument();
    expect(screen.queryByText(/Glow/)).toBeNull();
  });

  it('says a hand-entered filament was entered by hand', async () => {
    const manual: LabelSpool = {
      ...WHISKERS,
      source: 'manual',
      id: null,
      filamentId: null,
      colour: 'red',
      filamentName: null,
      vendor: null,
      comment: null,
    };
    renderInApp(<SpoolLabel spool={manual} left={{ remainingG: 300 }} />, {
      clock,
      fetch: serve(),
    });
    expect(await screen.findByText('PETG, red')).toBeInTheDocument();
    expect(screen.getByTestId('spool-label-details')).toHaveTextContent(
      'Entered by hand · ≈ 300 g left',
    );
  });

  it('shows only the first line on a tile', async () => {
    renderInApp(<SpoolLabel spool={WHISKERS} size="tile" left={{ remainingG: 728 }} />, {
      clock,
      fetch: serve(),
    });
    expect(await screen.findByText('Whiskers Red PETG')).toBeInTheDocument();
    expect(screen.queryByTestId('spool-label-details')).toBeNull();
  });

  it('draws a multi-colour filament with its colours', async () => {
    const twoTone = {
      ...WHISKERS,
      colour: '',
      multiColourHexes: ['#ff0000', '#00ff00'],
      multiColourKind: 'coaxial' as const,
    };
    renderInApp(<SpoolLabel spool={twoTone} left={null} />, { clock, fetch: serve() });
    await screen.findByText('Whiskers Red PETG');
    expect(screen.getByTestId('spool-swatch').style.background).toContain('conic-gradient');
  });
});
