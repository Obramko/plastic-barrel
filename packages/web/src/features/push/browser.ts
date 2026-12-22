/** What push needs of the browser (Web Push spec 8); no texts and no React, so the shell may load it. */

/**
 * Whether push can be turned on here, and what stands in the way:
 * `insecure`: a page without HTTPS; `home-screen`: iPhones and iPads allow push only to an app added
 * to the Home Screen; `denied`: the person refused notifications; `none`: a browser without push.
 */
export type PushSupport = 'ready' | 'insecure' | 'home-screen' | 'denied' | 'none';

export interface Subscribed {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The service worker did not start, such as in a development build, which has none. */
export class NoWorkerError extends Error {}

/** How long the service worker may take to start. */
const WORKER_MS = 10_000;

/** An iPhone or an iPad; an iPad calls itself a Mac, and only it has a touch screen. */
function isAppleMobile(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

function isInstalled(): boolean {
  return (
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

export function pushSupport(): PushSupport {
  if (window.isSecureContext === false) return 'insecure';
  if (isAppleMobile() && !isInstalled()) return 'home-screen';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return 'none';
  return Notification.permission === 'denied' ? 'denied' : 'ready';
}

/** What the list of devices calls this browser: "Chrome on Android". */
export function deviceName(): string {
  const agent = navigator.userAgent;
  const browsers: [RegExp, string][] = [
    [/Edg/, 'Edge'],
    [/OPR|Opera/, 'Opera'],
    [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox|FxiOS/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari'],
  ];
  const systems: [RegExp, string][] = [
    [/iPhone|iPod/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/CrOS/, 'ChromeOS'],
    [/Macintosh/, isAppleMobile() ? 'iPad' : 'macOS'],
    [/Linux/, 'Linux'],
  ];
  const first = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const parts = [first(browsers), first(systems)].filter((part) => part !== undefined);
  return parts.length === 0 ? 'Web' : parts.join(' on ');
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

/** The browser's subscription; null while push is off here. */
export async function subscription(): Promise<PushSubscription | null> {
  return (await (await registration())?.pushManager?.getSubscription()) ?? null;
}

export function subscribed(given: PushSubscription): Subscribed {
  const { endpoint, keys } = given.toJSON();
  return {
    endpoint: endpoint ?? given.endpoint,
    p256dh: keys?.p256dh ?? '',
    auth: keys?.auth ?? '',
  };
}

/** Whether a subscription was made with this public key, so the farm can send to it. */
export function madeFor(given: PushSubscription, publicKey: string): boolean {
  const key = given.options.applicationServerKey;
  return key === null || base64Url(key) === publicKey.replace(/=+$/, '');
}

function base64Url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

/** Subscribes this browser at its push service with the farm's public key. */
export async function subscribe(publicKey: string): Promise<PushSubscription> {
  const worker = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), WORKER_MS)),
  ]);
  if (worker === null) throw new NoWorkerError();
  const old = await worker.pushManager.getSubscription();
  // A browser keeps one subscription, and refuses another key while it holds one for the old key.
  if (old !== null && !madeFor(old, publicKey)) await old.unsubscribe();
  return worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
}

export async function unsubscribe(): Promise<void> {
  await (await subscription())?.unsubscribe();
}

/** The app's notifications on this device's screen. */
export async function shownNotifications(): Promise<Notification[]> {
  return (await (await registration())?.getNotifications?.()) ?? [];
}

/** The person signs out here: nothing of the farm stays on the screen, and no push comes. */
export async function leave(): Promise<void> {
  for (const shown of await shownNotifications()) shown.close();
  await unsubscribe();
}
