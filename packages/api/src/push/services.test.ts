import { describe, expect, it } from 'vitest';
import { isApple, isPushService } from './services.ts';

describe('isPushService', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/whiskers',
    'https://updates.push.services.mozilla.com/wpush/v2/socks',
    'https://web.push.apple.com/mittens',
    'https://wns2-par02p.notify.windows.com/w/?token=luna',
  ])('takes %s', (endpoint) => {
    expect(isPushService(endpoint)).toBe(true);
  });

  it.each([
    'http://fcm.googleapis.com/fcm/send/whiskers',
    'https://fcm.googleapis.com:8443/fcm/send/whiskers',
    'https://whiskers@fcm.googleapis.com/fcm/send',
    'https://fcm.googleapis.com.cats.example/send',
    'https://catsnotify.windows.com.example/',
    'https://evilpush.apple.com.example/',
    'https://192.0.2.7/',
    'https://localhost/',
    'file:///etc/passwd',
    'whiskers',
  ])('refuses %s', (endpoint) => {
    expect(isPushService(endpoint)).toBe(false);
  });

  it('knows a device of Apple', () => {
    expect(isApple('https://web.push.apple.com/mittens')).toBe(true);
    expect(isApple('https://fcm.googleapis.com/fcm/send/whiskers')).toBe(false);
  });
});
