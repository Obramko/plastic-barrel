import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DeviceOptions, FakeDevice } from '../auth/passkey-device-support.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

const FARM = 'https://farm.catfarm.example';

let t: TestApp;
let admin: string;
let mina: string;
let minaId: string;
/** Each test calls from its own address, so failures of one lock nothing in another. */
let client = 0;

beforeAll(async () => {
  t = await createTestApp({ publicUrl: FARM });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  minaId = (await t.createUser('mina', 'meow-meow', ['operator'])).id;
  admin = await t.login('whiskers', 'purr-purr');
  mina = await t.login('mina', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

type Cookies = Record<string, string>;

function call(method: 'GET' | 'POST' | 'DELETE', url: string, cookies: Cookies, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies,
    remoteAddress: `192.0.2.${client}`,
    ...(payload === undefined ? {} : { payload }),
  });
}

const challengeIn = (response: { cookies: { name: string; value: string }[] }): Cookies => ({
  pb_passkey: response.cookies.find((cookie) => cookie.name === 'pb_passkey')?.value ?? '',
});

/** Adds a passkey of mina's from a new device. */
async function add(options: Partial<DeviceOptions> = {}) {
  const device = new FakeDevice({ origin: FARM, ...options });
  const session = { pb_session: mina };
  const started = await call('POST', '/api/me/passkeys/options', session, {
    currentPassword: 'meow-meow',
  });
  expect(started.statusCode).toBe(200);
  const added = await call(
    'POST',
    '/api/me/passkeys',
    { ...session, ...challengeIn(started) },
    { name: ' Phone ', credential: device.create(started.json()) },
  );
  return { device, added };
}

/** Signs in with the device's passkey, as a browser nobody is signed in at. */
async function signIn(device: FakeDevice, change: (answer: Answer) => Answer = (same) => same) {
  const started = await call('POST', '/api/auth/passkey/options', {});
  expect(started.statusCode).toBe(200);
  const answer = change(device.get(started.json()));
  return {
    response: await call('POST', '/api/auth/passkey', challengeIn(started), answer),
    cookies: challengeIn(started),
    answer,
  };
}
type Answer = ReturnType<FakeDevice['get']>;

describe('adding a passkey', () => {
  it('adds one that signs the person in', async () => {
    client += 1;
    const { device, added } = await add();
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ name: 'Phone', works: true, lastUsedAt: null });

    const { response } = await signIn(device);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ username: 'mina', roles: ['operator'] });
    const session = response.cookies.find((cookie) => cookie.name === 'pb_session');
    const me = await call('GET', '/api/auth/me', { pb_session: session?.value ?? '' });
    expect(me.json().username).toBe('mina');
    const list = (await call('GET', '/api/me/passkeys', { pb_session: mina })).json();
    expect(list).toMatchObject({ unavailable: null, origin: FARM });
    expect(list.passkeys.at(-1).lastUsedAt).not.toBeNull();
  });

  it('needs the current password', async () => {
    client += 1;
    const session = { pb_session: mina };
    for (const body of [{}, { currentPassword: 'no-idea-1' }]) {
      const refused = await call('POST', '/api/me/passkeys/options', session, body);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('wrong_current_password');
    }
  });

  it('is for a person’s own session: no token and no other person’s challenge', async () => {
    client += 1;
    const token = await call(
      'POST',
      '/api/tokens',
      { pb_session: mina },
      {
        name: 'lights',
        permissions: ['printers.view'],
      },
    );
    const byToken = await t.app.inject({
      url: '/api/me/passkeys',
      headers: { authorization: `Bearer ${token.json().token}` },
    });
    expect(byToken.statusCode).toBe(403);

    const started = await call(
      'POST',
      '/api/me/passkeys/options',
      { pb_session: mina },
      {
        currentPassword: 'meow-meow',
      },
    );
    const device = new FakeDevice({ origin: FARM });
    const crossed = await call(
      'POST',
      '/api/me/passkeys',
      { pb_session: admin, ...challengeIn(started) },
      { name: 'Phone', credential: device.create(started.json()) },
    );
    expect(crossed.json().code).toBe('passkey_refused');
  });

  it('refuses another address, a device that did not check the person, and a late answer', async () => {
    client += 1;
    expect((await add({ origin: 'https://dogs.example' })).added.statusCode).toBe(400);
    expect((await add({ verifiesPerson: false })).added.statusCode).toBe(400);
    const session = { pb_session: mina };
    const started = await call('POST', '/api/me/passkeys/options', session, {
      currentPassword: 'meow-meow',
    });
    t.clock.advance(6 * 60_000);
    const late = await call(
      'POST',
      '/api/me/passkeys',
      { ...session, ...challengeIn(started) },
      { name: 'Phone', credential: new FakeDevice({ origin: FARM }).create(started.json()) },
    );
    expect(late.statusCode).toBe(400);
  });

  it('removes only one’s own', async () => {
    client += 1;
    const { device, added } = await add();
    const url = `/api/me/passkeys/${added.json().id}`;
    expect((await call('DELETE', url, { pb_session: admin })).statusCode).toBe(404);
    expect((await call('DELETE', url, { pb_session: mina })).statusCode).toBe(204);
    const { response } = await signIn(device);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('passkey_refused');
  });
});

describe('signing in with a passkey', () => {
  it('takes an answer once and in the browser that asked', async () => {
    client += 1;
    const { device } = await add();
    const first = await signIn(device);
    expect(first.response.statusCode).toBe(200);
    const again = await call('POST', '/api/auth/passkey', first.cookies, first.answer);
    expect(again.statusCode).toBe(400);

    const started = await call('POST', '/api/auth/passkey/options', {});
    const elsewhere = await call('POST', '/api/auth/passkey', {}, device.get(started.json()));
    expect(elsewhere.statusCode).toBe(400);
  });

  it('refuses another address, no check of the person, another account and a changed signature', async () => {
    client += 1;
    const { device } = await add();
    const with_ = (options: Partial<DeviceOptions>) => {
      const copy = new FakeDevice({ origin: FARM, ...options });
      copy.made = device.made;
      return copy;
    };
    expect((await signIn(with_({ origin: 'https://dogs.example' }))).response.statusCode).toBe(400);
    expect((await signIn(with_({ verifiesPerson: false }))).response.statusCode).toBe(400);
    const other = await signIn(device, (answer) => ({
      ...answer,
      response: { ...answer.response, userHandle: Buffer.from('tom').toString('base64url') },
    }));
    expect(other.response.statusCode).toBe(400);
    const forged = new FakeDevice({ origin: FARM });
    forged.create({ rp: { id: 'farm.catfarm.example' }, user: { id: '' }, challenge: 'x' });
    const real = device.made as NonNullable<FakeDevice['made']>;
    forged.made = { ...real, key: (forged.made as typeof real).key };
    expect((await signIn(forged)).response.statusCode).toBe(400);
  });

  it('refuses a copy, whose count goes back', async () => {
    client += 1;
    const { device } = await add({ counts: true });
    expect((await signIn(device)).response.statusCode).toBe(200);
    expect((await signIn(device)).response.statusCode).toBe(200);
    device.uses = 1;
    expect((await signIn(device)).response.statusCode).toBe(400);
  });

  it('locks an address after five failures', async () => {
    client += 1;
    const { device } = await add({ origin: FARM });
    device.options.origin = 'https://dogs.example';
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await signIn(device)).response.statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 429]);
    expect((await call('POST', '/api/auth/passkey/options', {})).statusCode).toBe(429);
  });

  it('tells a blocked person that they are blocked', async () => {
    client += 1;
    const { device } = await add();
    await call('POST', `/api/users/${minaId}/block`, { pb_session: admin });
    const { response } = await signIn(device);
    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('user_blocked');
    expect(response.cookies.some((cookie) => cookie.name === 'pb_session')).toBe(false);
    await call('POST', `/api/users/${minaId}/unblock`, { pb_session: admin });
    mina = await t.login('mina', 'meow-meow');
    expect((await signIn(device)).response.statusCode).toBe(200);
  });
});

describe('a farm where passkeys cannot work', () => {
  it('says why, offers none and marks those of another host name', async () => {
    const bare = await createTestApp();
    try {
      const user = await bare.createUser('whiskers', 'purr-purr', ['admin']);
      const cookies = { pb_session: await bare.login('whiskers', 'purr-purr') };
      await bare.passkeys.add(
        {
          userId: user.id,
          credentialId: 'old',
          publicKey: new Uint8Array([1]),
          counter: 0,
          transports: [],
          host: 'old.catfarm.example',
          name: 'Old phone',
        },
        bare.clock.now(),
      );
      const list = async () => (await bare.app.inject({ url: '/api/me/passkeys', cookies })).json();
      const providers = async () =>
        (await bare.app.inject({ url: '/api/auth/providers' })).json().passkeys;
      const publicUrl = (value: string) =>
        bare.app.inject({
          method: 'PUT',
          url: '/api/settings/farm',
          cookies,
          payload: { publicUrl: value },
        });
      expect(await list()).toMatchObject({ unavailable: 'no_address', origin: null });
      expect(await providers()).toBeNull();
      expect((await publicUrl('http://farm.catfarm.example')).statusCode).toBe(200);
      expect(await list()).toMatchObject({ unavailable: 'not_https' });
      await publicUrl('https://192.0.2.10');
      expect(await list()).toMatchObject({ unavailable: 'ip_address' });
      for (const url of ['/api/auth/passkey/options', '/api/me/passkeys/options']) {
        const refused = await bare.app.inject({ method: 'POST', url, cookies, payload: {} });
        expect(refused.statusCode).toBe(409);
        expect(refused.json().code).toBe('passkeys_unavailable');
      }
      await publicUrl(FARM);
      expect(await providers()).toBe(FARM);
      expect(await list()).toMatchObject({
        unavailable: null,
        origin: FARM,
        passkeys: [{ name: 'Old phone', works: false, host: 'old.catfarm.example' }],
      });
    } finally {
      await bare.close();
    }
  });
});
