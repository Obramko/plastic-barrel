import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);
const KIOSK = '00000000-0000-4000-8000-0000000000b1';

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
  localStorage.clear();
  document.documentElement.style.fontSize = '';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const OREO = printer({
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Oreo',
  state: 'awaiting_clear',
  waitingSince: new Date(TEST_NOW.getTime() - 25 * 60_000).toISOString(),
});

function kioskMe(kind: 'touch' | 'board') {
  return me({
    id: KIOSK,
    username: 'kiosk-0a1b2c3d',
    roles: ['kiosk'],
    permissions:
      kind === 'board'
        ? ['printers.view']
        : ['notifications.view', 'printers.operate', 'printers.view'],
    kiosk: { id: KIOSK, name: 'Farm screen', kind, screenName: 'By the rack' },
  });
}

const AUTO_ON = { mode: 'on', changedAt: TEST_NOW.toISOString(), changedBy: 'whiskers' };
const AUTO_OFF = { mode: 'off', changedAt: null, changedBy: null };

type Answer = { status: number; body?: unknown };

function serve(
  kind: 'touch' | 'board',
  own: object = {},
  scheduler: object = AUTO_OFF,
  route: (method: string, path: string) => Answer | null = () => null,
) {
  const settings = { ...DEFAULT_SETTINGS, ...own };
  return fakeFetch((method, path) => {
    const answer = route(method, path);
    if (answer !== null) return answer;
    if (path === '/api/auth/me') return { status: 200, body: kioskMe(kind) };
    if (path === '/api/settings')
      return { status: 200, body: { farm: DEFAULT_SETTINGS, mine: own, effective: settings } };
    if (path === '/api/printers') return { status: 200, body: [OREO] };
    if (path === '/api/places' || path === '/api/locations' || path === '/api/print-runs') {
      return { status: 200, body: [] };
    }
    if (path === '/api/notifications/unread-count') return { status: 200, body: { count: 2 } };
    if (path === '/api/visit') return { status: 200, body: { locations: [] } };
    if (path === '/api/scheduler/mode') return { status: 200, body: scheduler };
    if (method === 'POST' && path === '/api/printers/plate-cleared')
      return { status: 200, body: { printers: [] } };
    return { status: 404 };
  });
}

const open = (fetch: typeof globalThis.fetch, at = '/') =>
  render(
    <App fetch={fetch} clock={clock} history={createMemoryHistory({ initialEntries: [at] })} />,
  );

describe('the kiosk frame', () => {
  it('has no sidebar, a bottom bar of three and the kiosk size', async () => {
    open(serve('touch', { kioskSize: '150' }));
    const bar = await screen.findByRole('navigation', { name: 'Kiosk' });
    expect(bar).toHaveTextContent('Overview');
    expect(bar).toHaveTextContent('Printers');
    expect(bar).toHaveTextContent('Notifications');
    expect(screen.queryByRole('navigation', { name: 'Main menu' })).toBeNull();
    await waitFor(() => expect(document.documentElement.style.fontSize).toBe('150%'));
    // The mark the `kiosk:` styles look for, on the root so lists and dialogs outside the frame get it.
    expect(document.documentElement).toHaveAttribute('data-kiosk');
    expect((await screen.findAllByText('Oreo')).length).toBeGreaterThan(0);
  });

  it('the overview shows no scheduler line or switch while the scheduler is off (spec 5.4, 5.5)', async () => {
    open(serve('touch'));
    expect((await screen.findAllByText('Oreo')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Scheduler/)).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Scheduler' })).toBeNull();
  });

  it('says in the top strip that auto starts are on, and not in the overview', async () => {
    open(serve('touch', {}, AUTO_ON));
    const strip = await screen.findByRole('banner');
    await waitFor(() => expect(strip).toHaveTextContent('Auto starts: on'));
    expect(strip).toHaveTextContent('whiskers');
    expect(screen.getByRole('main')).not.toHaveTextContent('Auto starts');
  });

  it('a display board says it in its top strip too', async () => {
    open(serve('board', {}, AUTO_ON));
    const strip = await screen.findByRole('banner');
    await waitFor(() => expect(strip).toHaveTextContent('Auto starts: on'));
  });

  it('the printers page shows its places without a heading on screen', async () => {
    open(serve('touch', { kioskDisplayStyle: 'tallTable' }), '/printers');
    expect(await screen.findByRole('region', { name: 'Places' })).toBeInTheDocument();
    // The heading still names the region for a screen reader.
    expect(screen.getByRole('heading', { name: 'Places' })).toHaveClass('sr-only');
  });

  it('a table drops the place and the spool, and nothing else, where the screen is too narrow', async () => {
    open(serve('touch', { kioskDisplayStyle: 'tallTable' }), '/printers');
    const table = await screen.findByRole('table', { name: 'Printers' });
    const dropped = [...table.querySelectorAll('th')]
      .filter((cell) => cell.hasAttribute('data-narrow-drop'))
      .map((cell) => cell.textContent);
    expect(dropped).toEqual(['Place', 'Spool']);
    const row = table.querySelectorAll('tbody tr')[0] as HTMLElement;
    expect(row.querySelectorAll('td[data-narrow-drop]')).toHaveLength(2);
  });

  it('a printer has Back, the mode and the plate to clear, and no System tab', async () => {
    open(serve('touch'), `/printers/${OREO.id}`);
    expect(await screen.findByRole('heading', { name: 'Oreo' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Back' })).toBeVisible();
    expect(screen.getByRole('radiogroup', { name: /Mode/ })).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'System' })).toBeNull();
    expect(screen.getByRole('link', { name: /Printers/, current: 'page' })).toBeVisible();
  });

  it('shows what the filament sensor sees beside the printer’s name, on its page and in the list', async () => {
    const snapshot = {
      ...OREO.snapshot,
      filamentSensors: [{ name: 'runout', kind: 'switch', enabled: true, filamentDetected: true }],
    };
    const fetch = () =>
      serve('touch', {}, AUTO_OFF, (_method, path) =>
        path === '/api/printers' ? { status: 200, body: [{ ...OREO, snapshot }] } : null,
      );
    const page = open(fetch(), `/printers/${OREO.id}`);
    expect(await screen.findByRole('button', { name: 'Filament present' })).toBeInTheDocument();
    page.unmount();
    open(fetch(), '/printers');
    expect(await screen.findByTitle('Filament present')).toBeInTheDocument();
  });

  it('an administrator page shows Not on this screen with a way back', async () => {
    open(serve('touch'), '/settings');
    expect(await screen.findByRole('heading', { name: 'Not on this screen' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to the overview' })).toHaveAttribute('href', '/');
  });

  it('goes back to the overview after the idle minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(serve('touch', { kioskBackToOverviewMin: 1, kioskScreenSaverMin: 0 }), '/notifications');
    expect(
      await screen.findByRole('link', { name: /Notifications/, current: 'page' }),
    ).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    expect(await screen.findByRole('link', { name: /Overview/, current: 'page' })).toBeVisible();
  });

  it('the screen saver comes after the idle minutes, and the first touch only wakes the screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetch = serve('touch', { kioskBackToOverviewMin: 0, kioskScreenSaverMin: 1 });
    open(fetch);
    await screen.findAllByText('Oreo');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    const saver = await screen.findByTestId('screen-saver');
    expect(saver).toHaveTextContent('1 printer needs you');
    fireEvent.pointerDown(saver);
    fireEvent.click(saver);
    await waitFor(() => expect(screen.queryByTestId('screen-saver')).toBeNull());
    expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);
  });

  it('a printer page lights its camera, and the screen saver lets the light go', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal('IntersectionObserver', undefined);
    const lit = {
      ...OREO,
      cameras: [
        {
          name: 'Frame',
          enabled: true,
          service: 'mjpegstreamer',
          streamFormat: 'mjpeg',
          streamUrl: 'http://cat.local/frame/stream',
          snapshotUrl: 'http://cat.local/frame/snapshot',
          rotation: 0,
          flipHorizontal: false,
          flipVertical: false,
          aspectRatio: null,
        },
      ],
    };
    const settings = { kioskBackToOverviewMin: 0, kioskScreenSaverMin: 1 };
    const fetch = serve('touch', settings, AUTO_OFF, (method, path) => {
      if (path === '/api/printers') return { status: 200, body: [lit] };
      if (path === `/api/printers/${OREO.id}`) return { status: 200, body: lit };
      if (path === `/api/printers/${OREO.id}/lights`) {
        return {
          status: 200,
          body: [
            {
              id: `${OREO.id}:Frame`,
              name: 'Frame',
              kind: 'klipper_led',
              shared: false,
              printerIds: [OREO.id],
              cameras: [],
              mode: 'auto',
              level: null,
              actualLevel: null,
              on: false,
              health: 'ok',
              reason: null,
              note: null,
              supportsBrightness: true,
              supportsColour: true,
            },
          ],
        };
      }
      if (method === 'POST' && path === '/api/camera-leases') {
        return { status: 201, body: { id: 'lease-1', ttlS: 45, idleLimitS: null, active: true } };
      }
      if (method === 'PUT' && path === '/api/camera-leases/lease-1') {
        return { status: 200, body: { alive: true, active: true } };
      }
      if (method === 'DELETE' && path === '/api/camera-leases/lease-1') return { status: 204 };
      return null;
    });
    const leases = () =>
      fetch.calls
        .filter((call) => call.path.startsWith('/api/camera-leases'))
        .map((call) => call.method);
    open(fetch, `/printers/${OREO.id}`);
    await screen.findByRole('heading', { name: 'Oreo' });
    await waitFor(() => expect(leases()).toContain('POST'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    await screen.findByTestId('screen-saver');
    await waitFor(() => expect(leases()).toContain('DELETE'));
    expect(leases().filter((method) => method === 'POST')).toHaveLength(1);
  });

  it('a display board shows no bar and no buttons to press', async () => {
    open(serve('board'));
    expect((await screen.findAllByText('Oreo')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('navigation', { name: 'Kiosk' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cleared|Mark as cleared/ })).toBeNull();
  });

  it('keeps the screen on and asks again when the page is visible again', async () => {
    const request = vi.fn(async () => ({ release: async () => {} }));
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    open(serve('touch'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  it('/printers sends a person to the farm page', async () => {
    const fetch = fakeFetch((_, path) =>
      path === '/api/auth/me' ? { status: 200, body: me() } : { status: 404 },
    );
    const history = createMemoryHistory({ initialEntries: ['/printers'] });
    render(<App fetch={fetch} clock={clock} history={history} />);
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });
});
