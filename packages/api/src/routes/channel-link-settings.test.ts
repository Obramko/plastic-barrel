import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let whiskers: string;
let socks: string;
let admin: string;
let extension: Record<string, string>;
let locationId: string;

const DEFAULTS = {
  dayThread: 'on',
  openAt: '07:00',
  replies: ['time_to_go', 'danger', 'presence_trace'],
  mentionOnDanger: 'on_shift',
  headParts: ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'],
  locationId: null,
  shelves: { now: 'ring', visit: 'off', dispatcher: 'off' },
  kinds: {},
  quiet: {
    weekly: [],
    dangerRings: true,
    modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
    evening: false,
    morning: false,
  },
};

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'purr-purr', ['admin']);
  const cat = await t.createUser('whiskers', 'meow-meow', ['operator']);
  await t.createUser('socks', 'mew-mew', ['operator']);
  admin = await t.login('mittens', 'purr-purr');
  whiskers = await t.login('whiskers', 'meow-meow');
  socks = await t.login('socks', 'mew-mew');
  locationId = (await t.locations.default()).id;
  extension = {
    authorization: `Bearer ${
      (
        await t.app.inject({
          method: 'POST',
          url: '/api/tokens',
          cookies: { pb_session: admin },
          payload: { name: 'google-chat', permissions: ['channels.link'] },
        })
      ).json().token
    }`,
  };
  const link = async (code: string, address: string, chatKind: 'private' | 'group') => {
    await t.channels.createCode(cat.id, 'google-chat', code, new Date('2099-01-01'));
    await t.channels.redeemCode(code, 'google-chat', address, t.clock.now(), { chatKind });
  };
  await link('space', 'spaces/cat-farm', 'group');
  await link('dm', 'spaces/dm-whiskers', 'private');
});

afterAll(async () => {
  await t?.close();
});

const url = (address: string) =>
  `/api/channel-links/google-chat/${encodeURIComponent(address)}/settings`;
const read = (cookie: string, address = 'spaces/cat-farm') =>
  t.app.inject({ method: 'GET', url: url(address), cookies: { pb_session: cookie } });
const write = (cookie: string, payload: unknown, address = 'spaces/cat-farm') =>
  t.app.inject({
    method: 'PUT',
    url: url(address),
    cookies: { pb_session: cookie },
    payload: payload as Record<string, unknown>,
  });

describe('settings of a group chat', () => {
  it('reads every default before anything is set', async () => {
    const response = await read(whiskers);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(DEFAULTS);
  });

  it('lets the person who linked the space change them and fills the rest with defaults', async () => {
    const saved = await write(whiskers, {
      dayThread: 'on',
      openAt: 'first_on_shift',
      replies: ['danger'],
      mentionOnDanger: 'nobody',
      locationId,
    });
    expect(saved.statusCode).toBe(200);
    const expected = {
      ...DEFAULTS,
      openAt: 'first_on_shift',
      replies: ['danger'],
      mentionOnDanger: 'nobody',
      locationId,
    };
    expect(saved.json()).toEqual(expected);
    expect((await read(whiskers)).json()).toEqual(expected);
  });

  it('carries them in the extension’s link list, with defaults filled', async () => {
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=google-chat',
      headers: extension,
    });
    const settings = Object.fromEntries(
      list
        .json()
        .map((link: { address: string; settings: unknown }) => [link.address, link.settings]),
    );
    expect(settings['spaces/cat-farm']).toMatchObject({ openAt: 'first_on_shift' });
    expect(settings['spaces/dm-whiskers']).toBeNull();
  });

  it('gives each chat its routing: a group its own, a person theirs over the farm’s', async () => {
    await write(whiskers, {
      shelves: { dispatcher: 'silent' },
      kinds: { printer_offline: 'off' },
    });
    const farm = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { notifyDispatcherGoogleChat: 'silent', notifyKinds: 'needs_check:google-chat=off' },
    });
    expect(farm.statusCode).toBe(200);
    const mine = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: whiskers },
      payload: { notifyVisitGoogleChat: 'ring', notifyKinds: 'needs_check:google-chat=ring' },
    });
    expect(mine.statusCode).toBe(200);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links?channel=google-chat',
      headers: extension,
    });
    const routing = Object.fromEntries(
      list
        .json()
        .map((link: { address: string; routing: unknown }) => [link.address, link.routing]),
    );
    expect(routing['spaces/cat-farm']).toEqual({
      shelves: { now: 'ring', visit: 'off', dispatcher: 'silent' },
      kinds: { printer_offline: 'off' },
    });
    expect(routing['spaces/dm-whiskers']).toEqual({
      shelves: { now: 'ring', visit: 'ring', dispatcher: 'silent' },
      kinds: { needs_check: 'ring' },
    });
    await write(whiskers, {});
  });

  it('refuses kind overrides that are not kind:channel=delivery', async () => {
    const bad = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: whiskers },
      payload: { notifyKinds: 'needs_check:carrier-pigeon=loud' },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('lets an admin change them, and nobody else', async () => {
    expect((await write(admin, { dayThread: 'off' })).json()).toEqual({
      ...DEFAULTS,
      dayThread: 'off',
    });
    expect((await read(socks)).statusCode).toBe(403);
    expect((await write(socks, { dayThread: 'on' })).statusCode).toBe(403);
    expect((await read(admin)).json().dayThread).toBe('off');
  });

  it('refuses what the schema does not allow', async () => {
    for (const body of [
      { dayThread: 'maybe' },
      { openAt: '25:00' },
      { replies: ['purring'] },
      { replies: ['danger', 'danger'] },
      { mentionOnDanger: 'everyone' },
      { headParts: ['cat_naps'] },
      { locationId: 'not-a-uuid' },
    ]) {
      expect((await write(admin, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    // A field the schema does not know is dropped, never stored.
    await write(admin, { catnip: true });
    expect(await t.channels.getLink('google-chat', 'spaces/cat-farm')).toMatchObject({
      settings: {},
    });
    const unknown = await write(admin, { locationId: '00000000-0000-4000-8000-00000000cafe' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('location_not_found');
  });

  it('belongs to a linked group only', async () => {
    const own = await read(whiskers, 'spaces/dm-whiskers');
    expect(own.statusCode).toBe(404);
    expect(own.json().code).toBe('link_not_found');
    expect((await read(admin, 'spaces/nowhere')).statusCode).toBe(404);
  });
});
