import { I18nProvider } from '@lingui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode, RefObject } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext, createApi, type LightView } from '../../app/api.ts';
import { SETTINGS_KEY } from '../../app/settings.ts';
import { i18n } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { FakeObserver } from '../../test/intersection.ts';
import {
  CamerasCoveredContext,
  type PersonWatch,
  PersonWatchContext,
  useCameraLight,
} from './useCameraLight.ts';

const PRINTER = '00000000-0000-4000-8000-000000000001';
const CAMERA = 'Frame camera';

function light(overrides: Partial<LightView> = {}): LightView {
  return {
    id: `${PRINTER}:Frame`,
    name: 'Frame',
    kind: 'klipper_led',
    shared: false,
    printerIds: [PRINTER],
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
    ...overrides,
  };
}

interface Setup {
  permissions?: string[];
  lights?: LightView[];
  idleLimitS?: number | null;
  /** What a renewal answers; defaults to a lease that lives. */
  renew?: (count: number) => { status: number; body?: unknown };
  /** A camera without a box on screen, as a neighbour on the walk-through. */
  noBox?: boolean;
  /** What the cameras of one screen know together of the person; each camera on its own without it. */
  watch?: RefObject<PersonWatch>;
  /** Load the printer's lights only once the camera is in view, as a tile among many does. */
  lazy?: boolean;
  /** The screen is a kiosk of this kind. */
  kiosk?: 'touch' | 'board';
  /** The kiosk's setting "Light the camera while it is on the screen", read at every answer. */
  kioskLight?: { current: 'on' | 'off' };
  /** Whether something covers the cameras, read at every render, as a screen saver does. */
  covered?: { current: boolean };
}

function setup(options: Setup = {}) {
  let opened = 0;
  let renewals = 0;
  const keepalive: boolean[] = [];
  const answer = fakeFetch((method, path) => {
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({
          permissions: options.permissions ?? ['lights.use', 'printers.view'],
          ...(options.kiosk === undefined
            ? {}
            : {
                kiosk: {
                  id: 'kiosk-1',
                  name: 'Farm screen',
                  kind: options.kiosk,
                  screenName: 'By the rack',
                },
              }),
        }),
      };
    }
    if (path === '/api/settings') {
      const kioskCameraLight = options.kioskLight?.current ?? 'on';
      const values = { language: 'en', timeZone: 'UTC', kioskCameraLight };
      return { status: 200, body: { farm: values, mine: {}, effective: values } };
    }
    if (path === `/api/printers/${PRINTER}/lights`) {
      return { status: 200, body: options.lights ?? [light()] };
    }
    if (method === 'POST' && path === '/api/camera-leases') {
      opened += 1;
      return {
        status: 201,
        body: {
          id: `lease-${opened}`,
          ttlS: 45,
          idleLimitS: options.idleLimitS === undefined ? 300 : options.idleLimitS,
          active: true,
        },
      };
    }
    if (method === 'PUT' && path.startsWith('/api/camera-leases/')) {
      renewals += 1;
      return options.renew?.(renewals) ?? { status: 200, body: { alive: true, active: true } };
    }
    if (method === 'DELETE' && path.startsWith('/api/camera-leases/')) return { status: 204 };
    return { status: 404 };
  });
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (input instanceof Request && input.method === 'DELETE') keepalive.push(input.keepalive);
    return answer(input, init);
  }) as typeof answer;
  fetch.calls = answer.calls;
  const api = createApi({ baseUrl: 'http://localhost', fetch, onUnauthorized: () => {} });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <ApiContext value={api}>
          <PersonWatchContext value={options.watch ?? null}>
            <CamerasCoveredContext value={options.covered?.current ?? false}>
              {children}
            </CamerasCoveredContext>
          </PersonWatchContext>
        </ApiContext>
      </QueryClientProvider>
    </I18nProvider>
  );
  const ref: RefObject<Element | null> | null =
    options.noBox === true ? null : { current: document.createElement('div') };
  const view = renderHook(
    () => useCameraLight(PRINTER, CAMERA, ref, { lazy: options.lazy === true }),
    { wrapper },
  );
  /** The requests about leases, as `METHOD path` with the body. */
  const leaseCalls = () =>
    answer.calls
      .filter((call) => call.path.startsWith('/api/camera-leases'))
      .map((call) => ({ method: call.method, path: call.path, body: call.body }));
  const lightLoads = () =>
    answer.calls.filter((call) => call.path === `/api/printers/${PRINTER}/lights`).length;
  return { ...view, leaseCalls, keepalive, lightLoads, queryClient };
}

/** Lets timers run for `ms`, with the promises they start. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeObserver.all = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useCameraLight', () => {
  it('opens a lease when the camera enters the viewport', async () => {
    const { leaseCalls } = setup();
    await pass(0);
    expect(leaseCalls()).toEqual([]);

    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls()).toEqual([
      {
        method: 'POST',
        path: '/api/camera-leases',
        body: { printerId: PRINTER, camera: CAMERA },
      },
    ]);
  });

  it('loads the lights of a lazy camera only once it enters the viewport', async () => {
    const { leaseCalls, lightLoads } = setup({ lazy: true });
    await pass(0);
    expect(lightLoads()).toBe(0);

    FakeObserver.show(true);
    await pass(0);
    expect(lightLoads()).toBe(1);
    expect(leaseCalls()).toHaveLength(1);
  });

  it('opens no lease for a light that shines for other cameras only', async () => {
    const { leaseCalls, result } = setup({ lights: [light({ cameras: ['Toolhead camera'] })] });
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls()).toEqual([]);
    expect(result.current.state).toBe('unavailable');
  });

  it('holds no lease while the tab is hidden, and opens one when it shows', async () => {
    setVisibility('hidden');
    const { leaseCalls } = setup();
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls()).toEqual([]);

    setVisibility('visible');
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);

    setVisibility('hidden');
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE']);
  });

  it('lets go when the camera leaves the viewport', async () => {
    const { leaseCalls } = setup();
    FakeObserver.show(true);
    await pass(0);
    FakeObserver.show(false);
    await pass(0);
    expect(leaseCalls().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/camera-leases',
      'DELETE /api/camera-leases/lease-1',
    ]);
  });

  it('renews every 15 s with the seconds since the last activity', async () => {
    const { leaseCalls } = setup();
    FakeObserver.show(true);
    await pass(0);

    await pass(15_000);
    await pass(5000);
    act(() => void window.dispatchEvent(new Event('pointermove')));
    await pass(10_000);

    const renewals = leaseCalls().filter((call) => call.method === 'PUT');
    expect(renewals).toEqual([
      { method: 'PUT', path: '/api/camera-leases/lease-1', body: { idleS: 15 } },
      { method: 'PUT', path: '/api/camera-leases/lease-1', body: { idleS: 10 } },
    ]);
  });

  it.each(['pointerdown', 'touchstart', 'keydown', 'scroll'])(
    'counts %s as activity',
    async (type) => {
      const { leaseCalls } = setup();
      FakeObserver.show(true);
      await pass(10_000);
      act(() => void window.dispatchEvent(new Event(type)));
      await pass(5000);
      expect(leaseCalls().find((call) => call.method === 'PUT')?.body).toEqual({ idleS: 5 });
    },
  );

  it('drops the lease after 5 minutes without activity and says so', async () => {
    const { leaseCalls, result } = setup({ lights: [light({ on: true })] });
    FakeObserver.show(true);
    await pass(0);
    expect(result.current.state).toBe('on');

    await pass(300_000);
    expect(leaseCalls().at(-1)).toEqual({
      method: 'DELETE',
      path: '/api/camera-leases/lease-1',
      body: undefined,
    });
    expect(result.current.state).toBe('idle');
    expect(result.current.note).toBe('The light turned off because of inactivity');

    // Nothing renews it afterwards.
    const count = leaseCalls().length;
    await pass(120_000);
    expect(leaseCalls()).toHaveLength(count);
  });

  it('opens a new lease on the first movement after idle', async () => {
    const { leaseCalls, result } = setup();
    FakeObserver.show(true);
    await pass(300_000);
    expect(result.current.state).toBe('idle');

    act(() => void window.dispatchEvent(new Event('pointermove')));
    await pass(0);
    expect(leaseCalls().filter((call) => call.method === 'POST')).toHaveLength(2);
    expect(result.current.state).not.toBe('idle');
  });

  it('is idle too when the server says the lease is no longer alive', async () => {
    const { result } = setup({
      renew: () => ({ status: 200, body: { alive: false, active: false } }),
    });
    FakeObserver.show(true);
    await pass(15_000);
    expect(result.current.state).toBe('idle');
  });

  it('opens a new lease when a renewal finds the old one gone', async () => {
    const { leaseCalls } = setup({
      renew: (count) =>
        count === 1
          ? { status: 404, body: { error: 'No such lease', code: 'lease_not_found' } }
          : { status: 200, body: { alive: true, active: true } },
    });
    FakeObserver.show(true);
    await pass(15_000);
    expect(leaseCalls().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/camera-leases',
      'PUT /api/camera-leases/lease-1',
      'POST /api/camera-leases',
    ]);
    await pass(15_000);
    expect(leaseCalls().at(-1)?.path).toBe('/api/camera-leases/lease-2');
  });

  it('gives the lease back on unmount, even with the page going away', async () => {
    const { leaseCalls, unmount, keepalive } = setup();
    FakeObserver.show(true);
    await pass(0);
    unmount();
    await pass(0);
    expect(leaseCalls().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/camera-leases',
      'DELETE /api/camera-leases/lease-1',
    ]);
    expect(keepalive).toEqual([true]);
  });

  it('gives the lease back on pagehide', async () => {
    const { leaseCalls, keepalive } = setup();
    FakeObserver.show(true);
    await pass(0);
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE']);
    expect(keepalive).toEqual([true]);
  });

  it('never has two leases at once when the camera comes and goes quickly', async () => {
    const { leaseCalls } = setup();
    FakeObserver.show(true);
    FakeObserver.show(false);
    FakeObserver.show(true);
    await pass(0);
    // Every lease opened is closed before the next one opens; the last one is still held.
    const sequence = leaseCalls().map((call) => call.method);
    let held = 0;
    for (const method of sequence) {
      held += method === 'POST' ? 1 : method === 'DELETE' ? -1 : 0;
      expect(held).toBeLessThanOrEqual(1);
    }
    expect(held).toBe(1);
  });

  it('sends no request about leases without lights.use', async () => {
    const { leaseCalls, result } = setup({ permissions: ['printers.view'] });
    FakeObserver.show(true);
    await pass(60_000);
    expect(leaseCalls()).toEqual([]);
    expect(result.current.state).toBe('off');
    expect(result.current.note).toBeNull();
  });

  it('a kiosk screen takes a lease with printers.view alone', async () => {
    const { leaseCalls } = setup({
      permissions: ['notifications.view', 'printers.operate', 'printers.view'],
      kiosk: 'touch',
      idleLimitS: null,
    });
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
    // Hours without a touch: the lease is renewed and kept.
    await pass(3 * 3600_000);
    const methods = leaseCalls().map((call) => call.method);
    expect(methods.filter((method) => method === 'POST')).toHaveLength(1);
    expect(methods).not.toContain('DELETE');
  });

  it('a display board takes a lease too', async () => {
    const { leaseCalls } = setup({ permissions: ['printers.view'], kiosk: 'board' });
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
  });

  it('a kiosk told not to light its cameras takes no lease, and takes one once told to', async () => {
    const kioskLight: { current: 'on' | 'off' } = { current: 'off' };
    const { leaseCalls, queryClient } = setup({
      permissions: ['printers.view'],
      kiosk: 'touch',
      kioskLight,
    });
    FakeObserver.show(true);
    await pass(60_000);
    expect(leaseCalls()).toEqual([]);

    kioskLight.current = 'on';
    await act(() => queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }));
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
  });

  it('the kiosk setting does not stop a person', async () => {
    const { leaseCalls } = setup({ kioskLight: { current: 'off' } });
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
  });

  it('holds no lease while something covers the cameras, and opens one when it goes', async () => {
    const covered = { current: true };
    const { leaseCalls, rerender } = setup({ covered });
    FakeObserver.show(true);
    await pass(0);
    expect(leaseCalls()).toEqual([]);

    covered.current = false;
    rerender();
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);

    covered.current = true;
    rerender();
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE']);
  });

  it('without lights.use, a manual light still shows its note and no request is made', async () => {
    const { leaseCalls, result } = setup({
      permissions: ['printers.view'],
      lights: [light({ mode: 'on', on: true })],
    });
    FakeObserver.show(true);
    await pass(60_000);
    expect(leaseCalls()).toEqual([]);
    expect(result.current.state).toBe('manual');
    expect(result.current.note).toBe('Light switched on by hand');
  });

  it('without lights.use, a light that does not respond still shows its mark', async () => {
    const { result } = setup({
      permissions: ['printers.view'],
      lights: [light({ health: 'not_responding' })],
    });
    await pass(0);
    expect(result.current.state).toBe('not_responding');
    expect(result.current.note).toBe('Light not responding');
  });

  it('is manual when a light of the camera is set by hand', async () => {
    const { result } = setup({ lights: [light({ mode: 'on', on: true })] });
    FakeObserver.show(true);
    await pass(0);
    expect(result.current.state).toBe('manual');
    expect(result.current.note).toBe('Light switched on by hand');
  });

  it('says a light was switched off by hand', async () => {
    const { result } = setup({ lights: [light({ mode: 'off' })] });
    FakeObserver.show(true);
    await pass(0);
    expect(result.current.note).toBe('Light switched off by hand');
  });

  it.each(['not_responding', 'stuck_on'] as const)(
    'is not responding when a light is %s',
    async (health) => {
      const { result } = setup({ lights: [light({ health })] });
      FakeObserver.show(true);
      await pass(0);
      expect(result.current.state).toBe('not_responding');
      expect(result.current.note).toBe('Light not responding');
    },
  );

  describe('why a light does not respond', () => {
    it('a light that does not respond says why', async () => {
      const { result } = setup({
        lights: [
          light({ health: 'not_responding', reason: { code: 'not_found', detail: 'case_light' } }),
        ],
      });
      await pass(0);
      expect(result.current.state).toBe('not_responding');
      expect(result.current.reason).toBe('case_light not found on this printer');
    });

    it('without the detail the reason is a general sentence', async () => {
      const { result, unmount } = setup({
        lights: [light({ health: 'not_responding', reason: { code: 'not_found', detail: null } })],
      });
      await pass(0);
      expect(result.current.reason).toBe('Not found on this printer');
      unmount();
      const failed = setup({
        lights: [light({ health: 'stuck_on', reason: { code: 'failed', detail: null } })],
      });
      await pass(0);
      expect(failed.result.current.reason).toBe('The last attempt failed');
    });

    it("a failed light gives the device's message", async () => {
      const { result } = setup({
        lights: [
          light({ health: 'not_responding', reason: { code: 'failed', detail: 'Not connected' } }),
        ],
      });
      await pass(0);
      expect(result.current.reason).toBe('The last attempt failed: Not connected');
    });

    it('a code the web does not know reads as a failed attempt', async () => {
      const reason = { code: 'printer_offline', detail: 'Not connected' } as unknown;
      const { result } = setup({
        lights: [light({ health: 'not_responding', reason: reason as LightView['reason'] })],
      });
      await pass(0);
      expect(result.current.reason).toBe('The last attempt failed: Not connected');
    });

    it('a camera with two failing lights gives the reason of the first', async () => {
      const { result } = setup({
        lights: [
          light(),
          light({
            id: `${PRINTER}:Head`,
            name: 'Head',
            health: 'not_responding',
            reason: { code: 'not_found', detail: 'whisker_lamp' },
          }),
          light({
            id: `${PRINTER}:Strip`,
            name: 'Frame strip',
            health: 'not_responding',
            reason: { code: 'failed', detail: 'Not connected' },
          }),
        ],
      });
      await pass(0);
      expect(result.current.reason).toBe('whisker_lamp not found on this printer');
    });

    it('no reason while every light responds, and none for a light set by hand', async () => {
      const { result, unmount } = setup();
      await pass(0);
      expect(result.current.reason).toBeNull();
      unmount();
      const manual = setup({
        lights: [
          light({
            mode: 'on',
            on: null,
            health: 'not_responding',
            reason: { code: 'not_found', detail: 'case_light' },
          }),
        ],
      });
      await pass(0);
      expect(manual.result.current.state).toBe('manual');
      expect(manual.result.current.reason).toBeNull();
    });
  });

  it('follows whether the light is on', async () => {
    const { result } = setup({ lights: [light({ on: true }), light({ id: 'x', name: 'Head' })] });
    await pass(0);
    expect(result.current.state).toBe('on');
  });

  it('is off when no light is on', async () => {
    const { result } = setup();
    await pass(0);
    expect(result.current.state).toBe('off');
  });

  it('never stops renewing for a user whose idle limit is never', async () => {
    const { leaseCalls, result } = setup({ idleLimitS: null });
    FakeObserver.show(true);
    await pass(2 * 60 * 60 * 1000);
    const calls = leaseCalls();
    expect(calls.filter((call) => call.method === 'DELETE')).toEqual([]);
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(480);
    expect(result.current.state).not.toBe('idle');
  });
});

describe('a camera without a box', () => {
  it('holds a lease for a camera without a box while the tab is shown', async () => {
    const { leaseCalls } = setup({ noBox: true });
    await pass(0);
    expect(leaseCalls()).toEqual([
      {
        method: 'POST',
        path: '/api/camera-leases',
        body: { printerId: PRINTER, camera: CAMERA },
      },
    ]);
    expect(FakeObserver.all).toEqual([]);
  });

  it('a camera without a box lets go when the tab is hidden and on pagehide', async () => {
    const { leaseCalls } = setup({ noBox: true });
    await pass(0);
    setVisibility('hidden');
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE']);
    setVisibility('visible');
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE', 'POST']);
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST', 'DELETE', 'POST', 'DELETE']);
  });

  it('a camera without a box goes idle after the idle limit like any other', async () => {
    const { leaseCalls, result } = setup({ noBox: true, idleLimitS: 60 });
    await pass(0);
    await pass(75_000);
    expect(result.current.state).toBe('idle');
    expect(leaseCalls().at(-1)?.method).toBe('DELETE');
  });
});

describe('cameras that share what they know of the person', () => {
  const watch = (lastActivity: number, idleLimitS: number | null) => ({
    current: { lastActivity, idleLimitS },
  });

  it('a camera that opens after the idle limit holds no lease', async () => {
    const now = Date.now();
    const { leaseCalls, result } = setup({ noBox: true, watch: watch(now - 61_000, 60) });
    await pass(0);
    expect(leaseCalls()).toEqual([]);
    expect(result.current.state).toBe('idle');
  });

  it('a camera that opens within the idle limit holds its lease until that limit', async () => {
    const shared = watch(Date.now() - 50_000, null);
    const { leaseCalls, result } = setup({ noBox: true, idleLimitS: 60, watch: shared });
    await pass(0);
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
    expect(shared.current.idleLimitS).toBe(60);
    await pass(15_000);
    expect(result.current.state).toBe('idle');
  });

  it('the person’s return reaches a camera that went idle', async () => {
    const shared = watch(Date.now() - 61_000, 60);
    const { leaseCalls, result } = setup({ noBox: true, idleLimitS: 60, watch: shared });
    await pass(0);
    act(() => void window.dispatchEvent(new Event('pointerdown')));
    await pass(0);
    expect(result.current.state).not.toBe('idle');
    expect(shared.current.lastActivity).toBe(Date.now());
    expect(leaseCalls().map((call) => call.method)).toEqual(['POST']);
  });
});
