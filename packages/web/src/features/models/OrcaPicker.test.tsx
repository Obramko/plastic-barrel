import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, rectangle, TEST_NOW, visitResponse } from '../../test/fixtures.ts';
import { firstVariant } from './OrcaPicker.tsx';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const release = {
  name: 'OrcaSlicer',
  label: 'v9.9.9',
  commit: 'c0ffee',
  url: 'https://example.com/orca/tree',
  license: 'AGPL-3.0',
};
const WW = 'Whiskers Works';
const MITTENS = `${WW}/${WW} Mittens 220`;

const catalogModels = [
  {
    key: `${WW}/${WW} Hairball FGF`,
    vendor: WW,
    name: `${WW} Hairball FGF`,
    technology: 'fgf',
    variants: ['1.0'],
    hasImage: true,
    imported: null,
  },
  {
    key: MITTENS,
    vendor: WW,
    name: `${WW} Mittens 220`,
    technology: 'fff',
    variants: ['0.4', '0.6', '0.8'],
    hasImage: true,
    imported: null,
  },
  {
    key: `${WW}/${WW} Tabby Delta`,
    vendor: WW,
    name: `${WW} Tabby Delta`,
    technology: 'fff',
    variants: ['0.4'],
    hasImage: false,
    imported: { modelId: '00000000-0000-4000-8000-0000000000d1', variants: ['0.4'] },
  },
];

function serve(options: { limited?: { tokenUsed: boolean } } = {}) {
  const limited = (status = 429) => ({
    status,
    body: {
      code: 'catalog_rate_limited',
      error: 'limited',
      retryAt: '2026-10-27T00:30:00.000Z',
      tokenUsed: options.limited?.tokenUsed ?? false,
    },
  });
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({ permissions: ['printers.manage', 'printers.view', 'settings.manage'] }),
      };
    }
    if (path === '/api/printers') return { status: 200, body: [] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/catalog/orca/vendors') {
      if (options.limited !== undefined) return limited();
      return {
        status: 200,
        body: {
          release,
          vendors: [
            { id: 'Purrfect Prints', name: 'Purrfect Prints', models: ['Purrfect Prints Biscuit'] },
            { id: WW, name: WW, models: [`${WW} Hairball FGF`, `${WW} Mittens 220`] },
          ],
        },
      };
    }
    if (path === `/api/catalog/orca/vendors/${encodeURIComponent(WW)}/models`) {
      return { status: 200, body: { release, models: catalogModels } };
    }
    if (path === '/api/catalog/orca/vendors/Purrfect%20Prints/models') {
      return { status: 200, body: { release, models: [] } };
    }
    if (path === '/api/catalog/orca/import/preview' && method === 'POST') {
      return {
        status: 200,
        body: {
          release,
          failed: [],
          models: [
            {
              key: MITTENS,
              vendor: WW,
              name: `${WW} Mittens 220`,
              technology: 'fff',
              variants: ['0.4', '0.6', '0.8'],
              bed: rectangle(220, 220, 250),
              action: 'create',
              changes: [],
              profiles: [
                {
                  key: `${WW}/${WW} Mittens 220 0.4 nozzle`,
                  name: `${WW} Mittens 220 0.4 nozzle`,
                  variant: '0.4',
                  action: 'create',
                  changes: [],
                  bed: rectangle(220, 220, 250),
                  ownBed: false,
                },
                {
                  key: `${WW}/${WW} Mittens 220 0.8 nozzle`,
                  name: `${WW} Mittens 220 0.8 nozzle`,
                  variant: '0.8',
                  action: 'create',
                  changes: [],
                  bed: rectangle(220, 220, 240),
                  ownBed: true,
                },
              ],
            },
          ],
        },
      };
    }
    if (path === '/api/catalog/orca/import' && method === 'POST') {
      return {
        status: 200,
        body: {
          release,
          failed: [],
          stopped: null,
          imported: [
            {
              key: MITTENS,
              modelId: '00000000-0000-4000-8000-0000000000d9',
              created: true,
              profiles: [
                { key: 'a', id: '00000000-0000-4000-8000-0000000000f1', created: true },
                { key: 'b', id: '00000000-0000-4000-8000-0000000000f2', created: true },
              ],
            },
          ],
        },
      };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderPicker(fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({ initialEntries: ['/printer-models/import'] });
  render(<App fetch={fetch} clock={clock} history={history} />);
}

describe('the Orca Slicer picker', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('picks only the 0.4 nozzle at first, else the first variant', () => {
    expect(firstVariant(['0.2', '0.4', '0.6'])).toEqual(['0.4']);
    expect(firstVariant(['0.6', '0.8HF'])).toEqual(['0.6']);
    expect(firstVariant([])).toEqual([]);
  });

  it('shows the release with attribution, the vendors and the models, pellet printers hidden', async () => {
    renderPicker(serve());
    expect(
      await screen.findByRole('link', { name: 'From OrcaSlicer v9.9.9 (AGPL-3.0)' }),
    ).toHaveAttribute('href', 'https://example.com/orca/tree');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Whiskers Works/ }));
    expect(await screen.findByRole('checkbox', { name: 'Mittens 220' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Hairball FGF' })).not.toBeInTheDocument();
    expect(screen.getByText('1 pellet printer is hidden.')).toBeInTheDocument();
    expect(screen.getByText('Imported: 0.4')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Show pellet printers' }));
    expect(screen.getByRole('checkbox', { name: 'Hairball FGF' })).toBeInTheDocument();
  });

  it('searches vendors by their model names', async () => {
    renderPicker(serve());
    const user = userEvent.setup();
    const vendors = await screen.findByRole('navigation', { name: 'Vendors' });
    expect(within(vendors).getAllByRole('button')).toHaveLength(2);
    await user.type(screen.getByRole('searchbox', { name: 'Search vendors and models' }), 'mitt');
    expect(
      within(vendors)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Whiskers Works2']);
    expect(await screen.findByRole('checkbox', { name: 'Mittens 220' })).toBeInTheDocument();
  });

  it('picks a model with its nozzles, previews the import and applies it', async () => {
    const fetch = serve();
    renderPicker(fetch);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Whiskers Works/ }));
    await user.click(await screen.findByRole('checkbox', { name: 'Mittens 220' }));
    expect(screen.getByRole('button', { name: '0.4 mm nozzle' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '0.6 mm nozzle' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await user.click(screen.getByRole('button', { name: '0.8 mm nozzle' }));
    expect(screen.getByText(/1 model picked/)).toHaveTextContent('1 model picked · 2 profiles');

    await user.click(screen.getByRole('button', { name: 'Review the import' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review the import' });
    expect(await within(dialog).findByText(`${WW} Mittens 220`)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('220 × 220 mm, up to 240 mm high');
    expect(fetch.calls.find((call) => call.path.endsWith('/preview'))?.body).toEqual({
      models: [{ key: MITTENS, variants: ['0.4', '0.8'] }],
    });
    await user.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText(/Imported 1 model with 2 profiles/)).toBeInTheDocument();
    expect(screen.queryByText(/model picked/)).not.toBeInTheDocument();
  });

  it('explains a rate limit and how a token helps', async () => {
    renderPicker(serve({ limited: { tokenUsed: false } }));
    expect(
      await screen.findByText('GitHub has stopped answering this server for now.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/You can try again after 00:30/)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('link', { name: 'Farm settings' })).toHaveAttribute(
      'href',
      '/settings?tab=external-services&section=github',
    );
    expect(screen.getByRole('link', { name: 'How to create a GitHub token' })).toHaveAttribute(
      'href',
      expect.stringContaining('docs.github.com'),
    );
  });

  it('does not offer a token when the farm already uses one', async () => {
    renderPicker(serve({ limited: { tokenUsed: true } }));
    expect(await screen.findByText(/even with the farm’s GitHub token/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'How to create a GitHub token' })).toBeNull(),
    );
  });
});
