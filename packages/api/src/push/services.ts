/**
 * The push services of the browsers people use (Web Push spec 2). A browser names the address its
 * messages go to, and the server calls it: without this list anyone with an account could make the
 * server call an address inside its own network.
 */
const SERVICES: ReadonlyArray<(host: string) => boolean> = [
  // Chrome, Edge on Android, Opera, Samsung Internet and the other Chromium browsers.
  (host) => host === 'fcm.googleapis.com',
  (host) => host.endsWith('.push.services.mozilla.com'),
  (host) => host.endsWith('.push.apple.com'),
  // Edge on Windows.
  (host) => host.endsWith('.notify.windows.com'),
];

/** Whether `endpoint` is an address at a push service the farm sends to. */
export function isPushService(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port !== '') return false;
  if (url.username !== '' || url.password !== '') return false;
  return SERVICES.some((matches) => matches(url.hostname));
}

/**
 * Whether the device is Apple's. Safari ends the subscription of an app that gets messages without
 * showing them, so such a device gets no closing messages (spec 6).
 */
export function isApple(endpoint: string): boolean {
  return URL.canParse(endpoint) && new URL(endpoint).hostname.endsWith('.push.apple.com');
}
