import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

describe('Google settings', () => {
  let t: TestApp;
  let admin: string;
  let operator: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    await t.createUser('tiger', 'roar-roar', ['operator']);
    admin = await t.login('whiskers', 'purr-purr');
    operator = await t.login('tiger', 'roar-roar');
  });

  afterAll(async () => {
    await t?.close();
  });

  const read = (cookie = admin) =>
    t.app.inject({ method: 'GET', url: '/api/settings/google', cookies: { pb_session: cookie } });
  const putSecret = (value: unknown, cookie = admin) =>
    t.app.inject({
      method: 'PUT',
      url: '/api/settings/google/client-secret',
      cookies: { pb_session: cookie },
      payload: { value },
    });
  const removeSecret = (cookie = admin) =>
    t.app.inject({
      method: 'DELETE',
      url: '/api/settings/google/client-secret',
      cookies: { pb_session: cookie },
    });

  it('needs settings.manage', async () => {
    expect((await read(operator)).statusCode).toBe(403);
    expect((await putSecret('GOCSPX-catnip', operator)).statusCode).toBe(403);
    expect((await removeSecret(operator)).statusCode).toBe(403);
  });

  it('shows nothing set up and no addresses while the public address is empty', async () => {
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      clientId: '',
      clientSecret: { configured: false, updatedAt: null },
      serviceAccountKey: { configured: false, clientEmail: null, updatedAt: null },
      newUsers: 'off',
      domains: '',
      redirectUrl: null,
      eventUrl: null,
    });
  });

  it('derives the addresses from the public address and shows the farm settings', async () => {
    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: {
        publicUrl: 'https://catfarm.example/farm',
        googleClientId: '1234-whiskers.apps.googleusercontent.com',
        googleNewUsers: 'on',
        googleDomains: 'catfarm.example',
      },
    });
    expect(saved.statusCode).toBe(200);
    const response = await read();
    expect(response.json()).toMatchObject({
      clientId: '1234-whiskers.apps.googleusercontent.com',
      newUsers: 'on',
      domains: 'catfarm.example',
      redirectUrl: 'https://catfarm.example/farm/api/auth/google/callback',
      eventUrl: 'https://catfarm.example/farm/ext/google-chat/events',
    });
  });

  it('stores the client secret encrypted and never sends it back', async () => {
    const set = await putSecret('GOCSPX-catnip-secret');
    expect(set.statusCode).toBe(200);
    expect(set.json()).toEqual({ configured: true, updatedAt: '2026-10-26T03:00:00.000Z' });
    expect(set.body).not.toContain('catnip');
    expect(await t.secrets.get('google_client_secret')).toBe('GOCSPX-catnip-secret');
    const shown = await read();
    expect(shown.json().clientSecret).toEqual({
      configured: true,
      updatedAt: '2026-10-26T03:00:00.000Z',
    });
    expect(shown.body).not.toContain('catnip');
  });

  it('refuses an empty secret or one with spaces', async () => {
    expect((await putSecret('')).statusCode).toBe(400);
    expect((await putSecret('cat nip')).statusCode).toBe(400);
    expect((await putSecret(null)).statusCode).toBe(400);
    expect(await t.secrets.get('google_client_secret')).toBe('GOCSPX-catnip-secret');
  });

  it('removes the client secret', async () => {
    const removed = await removeSecret();
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ configured: false, updatedAt: null });
    expect(await t.secrets.get('google_client_secret')).toBeNull();
    expect((await read()).json().clientSecret).toEqual({ configured: false, updatedAt: null });
  });
});
