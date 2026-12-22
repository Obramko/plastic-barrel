import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PushResult } from '../push/send.ts';
import type { ShowMessage } from '../push/text.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskers: string;
let socks: string;
let answer: PushResult = 'sent';
const sent: Array<{ endpoint: string; message: ShowMessage }> = [];

const PHONE = 'https://fcm.googleapis.com/fcm/send/phone';

beforeAll(async () => {
  t = await createTestApp({
    pushSend: async (_keys, device, payload) => {
      sent.push({ endpoint: device.endpoint, message: JSON.parse(payload) });
      return answer;
    },
  });
  await t.createUser('whiskers', 'feather wand', ['operator']);
  await t.createUser('socks', 'feather wand', ['operator']);
});

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.database.db.deleteFrom('push_devices').execute();
  await t.database.db.deleteFrom('channel_messages').execute();
  whiskers = await t.login('whiskers', 'feather wand');
  socks = await t.login('socks', 'feather wand');
  answer = 'sent';
  sent.length = 0;
});

function call(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  cookie: string,
  body?: object,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: cookie },
    ...(body === undefined ? {} : { payload: body }),
  });
}

const subscription = (endpoint = PHONE) => ({
  endpoint,
  p256dh: 'BKey_-',
  auth: 'secret_-',
  name: 'Chrome on Android',
});

async function adminCookie(): Promise<string> {
  await t.createUser('boots', 'feather wand', ['admin']);
  return t.login('boots', 'feather wand');
}

async function devices(cookie: string) {
  return (await call('GET', '/api/push', cookie)).json().devices;
}

describe('push on a person’s devices', () => {
  it('turns on with a first message and lists the device', async () => {
    const before = (await call('GET', '/api/push', whiskers)).json();
    expect(before).toMatchObject({ httpsUrl: null, devices: [] });
    expect(Buffer.from(before.publicKey, 'base64url')).toHaveLength(65);

    const added = await call('POST', '/api/push/devices', whiskers, subscription());
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ name: 'Chrome on Android', current: true });
    expect(sent).toMatchObject([{ endpoint: PHONE, message: { type: 'show', tag: 'turned-on' } }]);

    expect(await devices(whiskers)).toMatchObject([{ current: true }]);
    expect(await devices(await t.login('whiskers', 'feather wand'))).toMatchObject([
      { current: false },
    ]);
    expect(await devices(socks)).toEqual([]);
    // What the browser handed over stays on the server.
    expect((await call('GET', '/api/push', whiskers)).body).not.toContain('fcm.googleapis.com');
  });

  it('is not kept when the push service does not take the first message', async () => {
    answer = 'refused';
    const added = await call('POST', '/api/push/devices', whiskers, subscription());
    expect(added.statusCode).toBe(502);
    expect(added.json().code).toBe('push_not_delivered');
    expect(await devices(whiskers)).toEqual([]);
  });

  it('refuses an address that is no push service, without calling it', async () => {
    for (const method of ['POST', 'PUT'] as const) {
      const url = method === 'POST' ? '/api/push/devices' : '/api/push/devices/current';
      const refused = await call(method, url, whiskers, subscription('https://192.0.2.7/admin'));
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('unknown_push_service');
    }
    expect(sent).toEqual([]);
  });

  it('is off once the person signs out on the device', async () => {
    await call('POST', '/api/push/devices', whiskers, subscription());
    await call('POST', '/api/auth/logout', whiskers);
    expect(await devices(await t.login('whiskers', 'feather wand'))).toEqual([]);
  });

  it('ends at once for a person who is blocked, and for nobody else', async () => {
    const cookie = await adminCookie();
    const [mina, tom] = await Promise.all(
      ['mina', 'tom'].map((name) => t.createUser(name, 'feather wand', ['operator'])),
    );
    const minas = await t.login('mina', 'feather wand');
    await call('POST', '/api/push/devices', minas, subscription(`${PHONE}-mina`));
    const minasLaptop = await t.login('mina', 'feather wand');
    await call('POST', '/api/push/devices', minasLaptop, subscription(`${PHONE}-laptop`));
    const toms = await t.login('tom', 'feather wand');
    await call('POST', '/api/push/devices', toms, subscription(`${PHONE}-tom`));
    const tell = async (devices: number) => {
      // The newest mode notification is the one that stays, so no two have the same time.
      t.clock.advance(1_000);
      await t.farm.announce('scheduler_mode_changed', 'on', {
        recipientIds: [mina?.id ?? '', tom?.id ?? ''],
        toGroupChats: false,
      });
      // A new mode also closes the notification of the one before.
      const shown = () => sent.filter((each) => each.message.type === 'show');
      await expect.poll(() => shown().length).toBe(devices);
      return shown()
        .map((each) => each.endpoint)
        .sort();
    };
    sent.length = 0;
    expect(await tell(3)).toEqual([`${PHONE}-laptop`, `${PHONE}-mina`, `${PHONE}-tom`]);
    sent.length = 0;

    expect((await call('POST', `/api/users/${mina?.id}/block`, cookie)).statusCode).toBe(200);
    const kept = await t.database.db.selectFrom('push_devices').select('user_id').execute();
    expect(kept).toEqual([{ user_id: tom?.id }]);
    expect(await tell(1)).toEqual([`${PHONE}-tom`]);
    const again = await call('POST', '/api/push/devices', minas, subscription(`${PHONE}-mina`));
    expect(again.statusCode).toBe(401);

    // Their sessions do not come back with the unblock, so neither do the devices.
    await call('POST', `/api/users/${mina?.id}/unblock`, cookie);
    expect(await tell(2)).toEqual([`${PHONE}-tom`, `${PHONE}-tom`]);
  });

  it('follows the browser to a new session and a new address, for its own person only', async () => {
    await call('POST', '/api/push/devices', whiskers, subscription());
    const later = await t.login('whiskers', 'feather wand');
    const moved = await call('PUT', '/api/push/devices/current', later, {
      ...subscription(`${PHONE}-new`),
      knownAs: PHONE,
    });
    expect(moved.json()).toMatchObject({ current: true });
    expect(await devices(later)).toHaveLength(1);

    const other = await call(
      'PUT',
      '/api/push/devices/current',
      socks,
      subscription(`${PHONE}-new`),
    );
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('push_device_not_found');
  });

  it('is removed by its own person', async () => {
    const device = (await call('POST', '/api/push/devices', whiskers, subscription())).json();
    expect((await call('DELETE', `/api/push/devices/${device.id}`, socks)).statusCode).toBe(404);
    expect((await call('DELETE', `/api/push/devices/${device.id}`, whiskers)).statusCode).toBe(204);
    expect(await devices(whiskers)).toEqual([]);
  });

  it('is closed to API tokens', async () => {
    const user = await t.accounts.findUserByUsername('whiskers');
    const made = await call('POST', '/api/tokens', whiskers, {
      name: 'cat door',
      permissions: ['notifications.view'],
    });
    expect(user).not.toBeNull();
    const headers = { authorization: `Bearer ${made.json().token}` };
    const refused = await t.app.inject({ method: 'GET', url: '/api/push', headers });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('session_required');
  });

  it('tells of the farm’s notifications and hears what left the screen', async () => {
    await call('POST', '/api/push/devices', whiskers, subscription());
    sent.length = 0;
    const user = await t.accounts.findUserByUsername('whiskers');
    t.clock.advance(1_000);
    await t.farm.announce('scheduler_mode_changed', 'on', {
      recipientIds: [user?.id ?? ''],
      toGroupChats: false,
    });
    await expect.poll(() => sent.length).toBe(1);
    const tag = sent[0]?.message.tag ?? '';
    const shown = () =>
      t.database.db
        .selectFrom('channel_messages')
        .select(['ref', 'removed_at'])
        .where('channel', '=', 'push')
        .execute();
    await expect.poll(shown).toEqual([{ ref: tag, removed_at: null }]);
    await call('POST', '/api/push/dismissed', whiskers, { tags: [tag] });
    expect((await shown())[0]?.removed_at).not.toBeNull();
  });
});
