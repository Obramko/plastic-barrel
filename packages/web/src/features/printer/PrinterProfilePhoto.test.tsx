import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { PrinterView } from '../../app/api.ts';
import {
  cell,
  fakeFetch,
  me,
  printer,
  printerModel,
  printerProfile,
  TEST_NOW,
  visitResponse,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterTile } from '../farm/PrinterTile.tsx';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const MODEL_PICTURE = 'a'.repeat(64);
const OWN_PHOTO = 'b'.repeat(64);
const manager = me({
  roles: ['admin'],
  permissions: ['printers.manage', 'printers.operate', 'printers.view'],
});
const mittens = printerModel({ imageId: MODEL_PICTURE });
const nozzle04 = printerProfile();
const nozzle06 = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Whiskers Works Mittens 220 0.6 nozzle',
  variant: '0.6',
  nozzleDiameters: [0.6],
});
const luna = printer({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Luna',
  place: cell(1, 1),
  profileId: nozzle04.id,
  photo: { id: MODEL_PICTURE, inherited: true },
});

function serve() {
  let current: PrinterView = luna;
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: manager };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: [current] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/printer-models') return { status: 200, body: [mittens] };
    if (path === '/api/printer-profiles') return { status: 200, body: [nozzle06, nozzle04] };
    if (path === `/api/printers/${luna.id}/connection`) {
      return {
        status: 200,
        body: { adapter: 'moonraker', baseUrl: 'http://luna.local:7125', hasApiKey: false },
      };
    }
    if (method === 'PATCH' && path === `/api/printers/${luna.id}`) {
      const { profileId } = body as { profileId?: string | null };
      current = { ...current, ...(profileId === undefined ? {} : { profileId }) };
      return { status: 200, body: current };
    }
    if (method === 'PUT' && path === `/api/printers/${luna.id}/photo`) {
      current = { ...current, photo: { id: OWN_PHOTO, inherited: false } };
      return { status: 200, body: current };
    }
    if (method === 'DELETE' && path === `/api/printers/${luna.id}/photo`) {
      current = { ...current, photo: { id: MODEL_PICTURE, inherited: true } };
      return { status: 200, body: current };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderSettings(fetch: typeof globalThis.fetch) {
  const history = createMemoryHistory({ initialEntries: [`/printers/${luna.id}/settings`] });
  render(<App fetch={fetch} clock={clock} history={history} />);
}

describe('a printer’s profile and photo', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('changes the profile, sending only that', async () => {
    const fetch = serve();
    renderSettings(fetch);
    const user = userEvent.setup();
    const select = await screen.findByRole('button', { name: /Profile/ });
    expect(select).toHaveTextContent('Whiskers Works Mittens 220 0.4 nozzle');
    await user.click(select);
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual([
      'No profile',
      'Whiskers Works Mittens 220 0.4 nozzle',
      'Whiskers Works Mittens 220 0.6 nozzle',
    ]);
    await user.click(screen.getByRole('option', { name: 'Whiskers Works Mittens 220 0.6 nozzle' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PATCH')?.body).toEqual({
        name: 'Luna',
        tags: ['small-bed'],
        profileId: nozzle06.id,
      }),
    );
  });

  it('shows the model’s picture until a photo of the printer replaces it', async () => {
    const fetch = serve();
    renderSettings(fetch);
    const user = userEvent.setup();
    expect(await screen.findByAltText('Photo of Luna')).toHaveAttribute(
      'src',
      `/api/images/${MODEL_PICTURE}`,
    );
    expect(screen.getByText(/The picture of the printer’s model/)).toBeInTheDocument();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['png'], 'luna.png', { type: 'image/png' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PUT')).toEqual({
        method: 'PUT',
        path: `/api/printers/${luna.id}/photo`,
        body: { contentType: 'image/png', size: 3 },
      }),
    );
    expect(await screen.findByText('A photo of this printer.')).toBeInTheDocument();
    expect(screen.getByAltText('Photo of Luna')).toHaveAttribute('src', `/api/images/${OWN_PHOTO}`);

    await user.click(screen.getByRole('button', { name: 'Remove the photo' }));
    expect(await screen.findByText(/The picture of the printer’s model/)).toBeInTheDocument();
  });

  it('refuses a file that is not a picture before sending it', async () => {
    const fetch = serve();
    renderSettings(fetch);
    const user = userEvent.setup({ applyAccept: false });
    await screen.findByAltText('Photo of Luna');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['<svg/>'], 'cat.svg', { type: 'image/svg+xml' }));
    expect(await screen.findByText(/Pick a PNG, JPEG or WebP picture/)).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('puts the photo on the printer’s tile', async () => {
    renderInApp(<PrinterTile printer={luna} now={TEST_NOW} />, { clock });
    const tile = await screen.findByRole('link', { name: 'Luna' });
    expect(tile.querySelector('img')).toHaveAttribute('src', `/api/images/${MODEL_PICTURE}`);
  });
});
