import { afterEach, describe, expect, it, vi } from 'vitest';
import { deviceName, madeFor, pushSupport } from './browser.ts';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const EDGE =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';

function browser(
  userAgent: string,
  more: { touch?: number; standalone?: boolean; permission?: string; secure?: boolean } = {},
) {
  vi.stubGlobal('navigator', {
    userAgent,
    maxTouchPoints: more.touch ?? 0,
    standalone: more.standalone,
    serviceWorker: {},
  });
  vi.stubGlobal('isSecureContext', more.secure ?? true);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: more.permission ?? 'default' });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pushSupport', () => {
  it('is ready in a browser with push over HTTPS', () => {
    browser(ANDROID);
    expect(pushSupport()).toBe('ready');
    browser(MAC);
    expect(pushSupport()).toBe('ready');
  });

  it('needs HTTPS, before anything else', () => {
    browser(IPHONE, { secure: false });
    expect(pushSupport()).toBe('insecure');
  });

  it('needs the app on the Home Screen on an iPhone and an iPad', () => {
    browser(IPHONE);
    expect(pushSupport()).toBe('home-screen');
    browser(MAC, { touch: 5 });
    expect(pushSupport()).toBe('home-screen');
    browser(IPHONE, { standalone: true });
    expect(pushSupport()).toBe('ready');
  });

  it('tells a refusal from a browser without push', () => {
    browser(FIREFOX, { permission: 'denied' });
    expect(pushSupport()).toBe('denied');
    vi.stubGlobal('navigator', { userAgent: FIREFOX, maxTouchPoints: 0 });
    expect(pushSupport()).toBe('none');
  });
});

describe('deviceName', () => {
  it.each([
    [ANDROID, 'Chrome on Android'],
    [IPHONE, 'Safari on iPhone'],
    [MAC, 'Safari on macOS'],
    [EDGE, 'Edge on Windows'],
    [FIREFOX, 'Firefox on Linux'],
    ['a scratching post', 'Web'],
  ])('%s', (agent, name) => {
    browser(agent);
    expect(deviceName()).toBe(name);
  });
});

describe('madeFor', () => {
  it('compares the key a subscription was made with', () => {
    const key = new Uint8Array([4, 251, 255, 190]).buffer;
    const held = { options: { applicationServerKey: key } } as PushSubscription;
    expect(madeFor(held, 'BPv_vg')).toBe(true);
    expect(madeFor(held, 'BPv_vg==')).toBe(true);
    expect(madeFor(held, 'BPv_vw')).toBe(false);
  });
});
