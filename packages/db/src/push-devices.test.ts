import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { PushDeviceRepository } from './push-devices.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let accounts: AccountRepository;
let devices: PushDeviceRepository;
let whiskers: string;
let socks: string;

const now = new Date('2026-12-22T09:00:00Z');
const later = new Date('2027-01-05T09:00:00Z');

beforeAll(async () => {
  test = await createTestDatabase();
  accounts = new AccountRepository(test.db, () => []);
  devices = new PushDeviceRepository(test.db);
  whiskers = (await accounts.createUser('whiskers', 'hash', [])).id;
  socks = (await accounts.createUser('socks', 'hash', [])).id;
});

afterAll(async () => {
  await test?.drop();
});

beforeEach(async () => {
  await test.db.deleteFrom('sessions').execute();
  await accounts.createSession(whiskers, 'whiskers-phone', later);
  await accounts.createSession(whiskers, 'whiskers-laptop', later);
  await accounts.createSession(socks, 'socks-phone', later);
});

function phone(userId: string, sessionId: string, endpoint = 'https://push.example/phone') {
  return {
    userId,
    sessionId,
    endpoint,
    p256dh: 'key',
    auth: 'auth',
    name: 'Chrome on Android',
    createdAt: now,
  };
}

describe('PushDeviceRepository', () => {
  it('keeps several devices of a person', async () => {
    const first = await devices.add(phone(whiskers, 'whiskers-phone'));
    await devices.add({
      ...phone(whiskers, 'whiskers-laptop', 'https://push.example/laptop'),
      createdAt: new Date(now.getTime() + 60_000),
    });
    await devices.markSent(first.id, now);
    expect(await devices.ofUser(whiskers)).toMatchObject([
      { endpoint: 'https://push.example/phone', name: 'Chrome on Android', lastSentAt: now },
      { endpoint: 'https://push.example/laptop', lastSentAt: null },
    ]);
    expect(await devices.ofUser(socks)).toEqual([]);
    expect((await devices.ofSession('whiskers-phone'))?.id).toBe(first.id);
  });

  it('goes with its session: signing out ends push on the device alone', async () => {
    await devices.add(phone(whiskers, 'whiskers-phone'));
    await devices.add(phone(whiskers, 'whiskers-laptop', 'https://push.example/laptop'));
    await accounts.deleteSession('whiskers-phone');
    expect((await devices.all()).map((device) => device.sessionId)).toEqual(['whiskers-laptop']);
    await accounts.deleteOtherSessions(whiskers, 'none');
    expect(await devices.all()).toEqual([]);
  });

  it('gives a browser to the person who turned push on there last', async () => {
    await devices.add(phone(whiskers, 'whiskers-phone'));
    await devices.add(phone(socks, 'socks-phone'));
    expect(await devices.all()).toMatchObject([{ userId: socks, sessionId: 'socks-phone' }]);
  });

  it('moves a device to the session and address its browser has now', async () => {
    const device = await devices.add(phone(whiskers, 'whiskers-phone'));
    const fresh = {
      endpoint: 'https://push.example/new',
      p256dh: 'new key',
      auth: 'new auth',
      name: 'Chrome on Android',
      sessionId: 'whiskers-laptop',
    };
    expect(await devices.refresh(socks, device.endpoint, { ...fresh, sessionId: 'x' })).toBeNull();
    expect(await devices.refresh(whiskers, device.endpoint, fresh)).toMatchObject({
      id: device.id,
      ...fresh,
    });
    expect(await devices.all()).toHaveLength(1);
  });

  it('lets a person remove their own device only', async () => {
    const device = await devices.add(phone(whiskers, 'whiskers-phone'));
    expect(await devices.remove(device.id, socks)).toBe(false);
    expect(await devices.remove(device.id, whiskers)).toBe(true);
    expect(await devices.all()).toEqual([]);
  });
});
