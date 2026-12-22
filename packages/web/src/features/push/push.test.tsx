import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import { fakeFetch, me } from '../../test/fixtures.ts';

const clock = new FakeClock(new Date('2026-12-22T09:00:00Z'));

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const KEY = 'BPv_vg';
const PHONE = 'https://fcm.googleapis.com/fcm/send/phone';
const whiskers = me({ permissions: ['notifications.view', 'printers.view'] });

/** A browser with push: its subscription, its permission and what its screen shows. */
class Browser {
  permission: NotificationPermission = 'default';
  answer: NotificationPermission = 'granted';
  held: PushSubscription | null = null;
  screen: Array<{ tag: string; close: () => void }> = [];
  readonly worker = new EventTarget();

  subscription(endpoint: string, key = KEY): PushSubscription {
    const bytes = Uint8Array.from(atob(key.replaceAll('_', '/').replaceAll('-', '+')), (c) =>
      c.charCodeAt(0),
    );
    return {
      endpoint,
      options: { applicationServerKey: bytes.buffer, userVisibleOnly: true },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: async () => {
        this.held = null;
        return true;
      },
    } as unknown as PushSubscription;
  }

  show(tag: string) {
    const shown = {
      tag,
      close: () => {
        this.screen = this.screen.filter((each) => each !== shown);
      },
    };
    this.screen.push(shown);
  }

  install() {
    const registration = {
      pushManager: {
        getSubscription: async () => this.held,
        subscribe: async () => {
          this.held = this.subscription(PHONE);
          return this.held;
        },
      },
      getNotifications: async () => [...this.screen],
    };
    Object.assign(this.worker, {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 10; K) Chrome/143.0.0.0 Mobile Safari/537.36',
    );
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: this.worker });
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('PushManager', class {});
    const browser = this;
    vi.stubGlobal('Notification', {
      get permission() {
        return browser.permission;
      },
      requestPermission: async () => {
        browser.permission = browser.answer;
        return browser.permission;
      },
    });
  }
}

const device = (id: string, name: string, current: boolean) => ({
  id,
  name,
  createdAt: '2026-12-20T09:00:00Z',
  lastSentAt: null,
  current,
});

function serve(
  farm: {
    devices?: object[];
    httpsUrl?: string | null;
    add?: number;
    known?: boolean;
    unread?: object[];
  } = {},
) {
  let devices = farm.devices ?? [];
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: whiskers };
    if (path === '/api/push') {
      return { status: 200, body: { publicKey: KEY, httpsUrl: farm.httpsUrl ?? null, devices } };
    }
    if (path === '/api/push/devices' && method === 'POST') {
      if (farm.add === 502) {
        return { status: 502, body: { error: 'Not taken', code: 'push_not_delivered' } };
      }
      devices = [...devices, device('d-phone', 'Chrome on Android', true)];
      return { status: 201, body: devices.at(-1) };
    }
    if (path === '/api/push/devices/current') {
      return farm.known === false
        ? { status: 404, body: { error: 'Unknown', code: 'push_device_not_found' } }
        : { status: 200, body: device('d-phone', 'Chrome on Android', true) };
    }
    if (path.startsWith('/api/push/devices/') && method === 'DELETE') {
      devices = devices.filter((each) => !path.endsWith((each as { id: string }).id));
      return { status: 204, body: null };
    }
    if (path === '/api/channel-links/mine') return { status: 200, body: [] };
    if (path.endsWith('/bot')) return { status: 200, body: { username: null, reportedAt: null } };
    if (path === '/api/notifications/unread-count') return { status: 200, body: { count: 1 } };
    if (path.startsWith('/api/notifications')) return { status: 200, body: farm.unread ?? [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function open(fetch: typeof globalThis.fetch, at = '/notification-settings?section=channels') {
  const history = createMemoryHistory({ initialEntries: [at] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

let browser: Browser;

beforeEach(() => {
  vi.stubGlobal('WebSocket', SilentSocket);
  browser = new Browser();
  browser.install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('push in My channels (Web Push spec 8)', () => {
  it('turns on with one press and lists the device', async () => {
    const fetch = serve();
    open(fetch);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Turn on push on this device' }),
    );
    expect(await screen.findByText(/This device, on since/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Turn on push on this device' })).toBeNull();
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/push/devices',
      body: { endpoint: PHONE, p256dh: 'p', auth: 'a', name: 'Chrome on Android' },
    });
  });

  it('says where to allow notifications the person refused', async () => {
    browser.answer = 'denied';
    const fetch = serve();
    open(fetch);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Turn on push on this device' }),
    );
    expect(await screen.findByText(/blocked in the browser/)).toBeVisible();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('stays off when the push service did not take the first message', async () => {
    open(serve({ add: 502 }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Turn on push on this device' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/did not take the first message/);
    expect(browser.held).toBeNull();
  });

  it('points at the farm’s HTTPS address from a page without it', async () => {
    vi.stubGlobal('isSecureContext', false);
    open(serve({ httpsUrl: 'https://farm.cats.example' }));
    const link = await screen.findByRole('link', { name: 'https://farm.cats.example' });
    expect(link).toHaveAttribute(
      'href',
      'https://farm.cats.example/notification-settings?section=channels',
    );
    expect(screen.queryByRole('button', { name: 'Turn on push on this device' })).toBeNull();
  });

  it('removes a device, and drops the subscription when it is this one', async () => {
    browser.held = browser.subscription(PHONE);
    const devices = [
      device('d-phone', 'Chrome on Android', true),
      device('d-laptop', 'Firefox on Linux', false),
    ];
    open(serve({ devices }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Firefox on Linux from your devices' }),
    );
    await waitFor(() => expect(screen.queryByText('Firefox on Linux')).toBeNull());
    expect(browser.held).not.toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Chrome on Android from your devices' }),
    );
    expect(
      await screen.findByRole('button', { name: 'Turn on push on this device' }),
    ).toBeVisible();
    expect(browser.held).toBeNull();
  });
});

describe('push while the app is open (Web Push spec 2, 6, 7)', () => {
  it('drops a subscription the farm does not know', async () => {
    browser.held = browser.subscription(PHONE);
    open(serve({ known: false }));
    await waitFor(() => expect(browser.held).toBeNull());
  });

  it('subscribes again when the farm has another key', async () => {
    browser.held = browser.subscription(`${PHONE}-old`, 'BPv_vw');
    const fetch = serve();
    open(fetch);
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/push/devices/current',
        body: {
          endpoint: PHONE,
          p256dh: 'p',
          auth: 'a',
          name: 'Chrome on Android',
          knownAs: `${PHONE}-old`,
        },
      }),
    );
  });

  it('takes what closed or was read off the screen', async () => {
    for (const tag of ['n-open', 'n-closed', 'n-read', 'visit-home', 'done']) browser.show(tag);
    const unread = [
      { id: 'n-open', closedAt: null },
      { id: 'n-closed', closedAt: '2026-12-22T08:00:00Z' },
    ];
    open(serve({ unread }), '/account');
    await waitFor(() => expect(browser.screen.map((shown) => shown.tag)).toEqual(['n-open']));
  });

  it('goes to the page of a tapped notification without loading the app again', async () => {
    const history = open(serve(), '/account');
    await screen.findByRole('heading', { level: 1 });
    const { port1, port2 } = new MessageChannel();
    const answered = new Promise((resolve) => {
      port1.onmessage = resolve;
    });
    await waitFor(async () => {
      act(() => {
        const message = new MessageEvent('message', {
          data: { type: 'open', path: '/notifications' },
          ports: [port2],
        });
        browser.worker.dispatchEvent(message);
      });
      expect(history.location.pathname).toBe('/notifications');
    });
    await answered;
    port1.close();
  });

  it('leaves nothing on the device when the person signs out', async () => {
    browser.held = browser.subscription(PHONE);
    browser.show('n-open');
    open(serve({ unread: [{ id: 'n-open', closedAt: null }] }), '/account');
    const [button] = await screen.findAllByRole('button', { name: 'Sign out' });
    if (button === undefined) throw new Error('no button');
    await userEvent.click(button);
    await waitFor(() => expect(browser.held).toBeNull());
    expect(browser.screen).toEqual([]);
  });
});
