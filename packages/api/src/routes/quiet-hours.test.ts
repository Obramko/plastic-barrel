import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let ann: string;
let bob: string;
let extensionToken: string;

// The test clock starts on Monday 26 October 2026 at 03:00 UTC; people read time in UTC.
const at = (time: string) => new Date(`2026-10-26T${time}:00Z`).toISOString();

const call = (
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  auth: { session?: string; token?: string },
  body?: object,
) =>
  t.app.inject({
    method,
    url,
    ...(auth.session === undefined ? {} : { cookies: { pb_session: auth.session } }),
    ...(auth.token === undefined ? {} : { headers: { authorization: `Bearer ${auth.token}` } }),
    ...(body === undefined ? {} : { payload: body }),
  });

async function link(session: string, address: string, chatKind: 'private' | 'group') {
  const code = await call('POST', '/api/channel-links/codes', { session }, { channel: 'telegram' });
  const redeemed = await call(
    'POST',
    '/api/channel-links/redeem',
    { token: extensionToken },
    { channel: 'telegram', address, code: code.json().code, chatKind },
  );
  expect(redeemed.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('ann', 'purr-purr', ['operator']);
  await t.createUser('bob', 'purr-purr', ['viewer']);
  const admin = await t.login('whiskers', 'purr-purr');
  ann = await t.login('ann', 'purr-purr');
  bob = await t.login('bob', 'purr-purr');
  extensionToken = (
    await call(
      'POST',
      '/api/tokens',
      { session: admin },
      { name: 'telegram', permissions: ['channels.link'] },
    )
  ).json().token;
  await link(ann, '5001', 'private');
  await link(ann, '-5002', 'group');
});

afterAll(async () => {
  await t?.close();
});

const NIGHT = [{ day: 1, from: '02:00', to: '07:00' }];

describe('quiet hours (spec 4.8.3a)', () => {
  it('reads no quiet hours before a person sets any', async () => {
    const mine = await call('GET', '/api/me/quiet-hours', { session: bob });
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toEqual({
      weekly: [],
      until: null,
      dangerRings: true,
      modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
      reports: { evening: [], morning: [] },
      timeZone: 'UTC',
      quietUntil: null,
      next: null,
    });
  });

  it('sets the week and the switch and says the person is quiet now', async () => {
    const set = await call(
      'PUT',
      '/api/me/quiet-hours',
      { session: ann },
      { weekly: NIGHT, dangerRings: false },
    );
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({
      weekly: NIGHT,
      dangerRings: false,
      quietUntil: at('07:00'),
      next: { from: '2026-11-02T02:00:00.000Z', to: '2026-11-02T07:00:00.000Z' },
    });
    expect((await call('GET', '/api/me/quiet-hours', { session: bob })).json().weekly).toEqual([]);
  });

  it('refuses two windows on one weekday and a time that is no time', async () => {
    const twice = await call(
      'PUT',
      '/api/me/quiet-hours',
      { session: bob },
      { weekly: [...NIGHT, { day: 1, from: '13:00', to: '14:00' }], dangerRings: true },
    );
    expect(twice.statusCode).toBe(400);
    const late = await call(
      'PUT',
      '/api/me/quiet-hours',
      { session: bob },
      { weekly: [{ day: 2, from: '25:00', to: '07:00' }], dangerRings: true },
    );
    expect(late.statusCode).toBe(400);
  });

  it('sets "do not disturb" for a time, until morning, and ends it', async () => {
    const hour = await call(
      'PUT',
      '/api/me/quiet-hours/until',
      { session: bob },
      { until: at('04:00') },
    );
    expect(hour.statusCode).toBe(200);
    expect(hour.json()).toMatchObject({ until: at('04:00'), quietUntil: at('04:00') });

    const morning = await call(
      'PUT',
      '/api/me/quiet-hours/until',
      { session: bob },
      { morning: true },
    );
    // Bob has no window, so morning is 08:00 in his time zone.
    expect(morning.json()).toMatchObject({ until: at('08:00'), quietUntil: at('08:00') });

    const off = await call('PUT', '/api/me/quiet-hours/until', { session: bob }, { until: null });
    expect(off.json()).toMatchObject({ until: null, quietUntil: null });
  });

  it('refuses a "do not disturb" in the past or more than a week ahead', async () => {
    const past = await call(
      'PUT',
      '/api/me/quiet-hours/until',
      { session: bob },
      { until: at('02:00') },
    );
    expect(past.statusCode).toBe(400);
    const far = await call(
      'PUT',
      '/api/me/quiet-hours/until',
      { session: bob },
      { until: '2026-11-03T04:00:00.000Z' },
    );
    expect(far.statusCode).toBe(400);
  });

  it('gives each linked chat its quiet stretches, none for a group', async () => {
    const links = await call('GET', '/api/channel-links?channel=telegram', {
      token: extensionToken,
    });
    const own = links.json().find((link: { address: string }) => link.address === '5001');
    const group = links.json().find((link: { address: string }) => link.address === '-5002');
    expect(own.quiet).toEqual({
      // The next 48 hours hold one window: Monday's, which is in force.
      stretches: [{ from: at('02:00'), to: at('07:00') }],
      dangerRings: false,
      // Review focus 1: quiet hours set before modes stay silent on every shelf.
      modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
      reports: [],
    });
    expect(group.quiet).toEqual({
      stretches: [],
      dangerRings: true,
      modes: { now: 'silent', visit: 'silent', dispatcher: 'silent' },
      reports: [],
    });
  });

  it('lets a channel read and set "do not disturb" for a linked private chat', async () => {
    const url = '/api/channel-links/telegram/5001/quiet-until';
    const read = await call('GET', url, { token: extensionToken });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ until: null, quietUntil: at('07:00') });

    const set = await call('PUT', url, { token: extensionToken }, { until: at('09:00') });
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ until: at('09:00'), quietUntil: at('09:00') });
    expect((await call('GET', '/api/me/quiet-hours', { session: ann })).json().until).toBe(
      at('09:00'),
    );

    const group = await call(
      'PUT',
      '/api/channel-links/telegram/-5002/quiet-until',
      { token: extensionToken },
      { morning: true },
    );
    expect(group.statusCode).toBe(404);
    const signedIn = await call('GET', url, { session: ann });
    expect(signedIn.statusCode).toBe(403);
  });

  it('keeps a person’s modes and reports and lists the reports due to their chats', async () => {
    const modes = { now: 'as_day', visit: 'report', dispatcher: 'silent' };
    const set = await call(
      'PUT',
      '/api/me/quiet-hours',
      { session: ann },
      { weekly: NIGHT, dangerRings: false, modes, reports: { evening: [], morning: ['telegram'] } },
    );
    expect(set.json()).toMatchObject({ modes, reports: { evening: [], morning: ['telegram'] } });
    const links = await call('GET', '/api/channel-links?channel=telegram', {
      token: extensionToken,
    });
    const own = links.json().find((link: { address: string }) => link.address === '5001');
    expect(own.quiet).toMatchObject({
      modes,
      reports: [{ kind: 'morning', at: at('07:00'), from: at('02:00'), to: at('07:00') }],
    });
  });

  it('gives a group its own quiet hours and reports', async () => {
    const quiet = {
      weekly: [{ day: 1, from: '01:00', to: '08:00' }],
      dangerRings: true,
      modes: { now: 'silent', visit: 'report', dispatcher: 'report' },
      evening: true,
      morning: false,
    };
    const put = await call(
      'PUT',
      '/api/channel-links/telegram/-5002/settings',
      { session: ann },
      { quiet },
    );
    expect(put.statusCode).toBe(200);
    expect(put.json().quiet).toEqual(quiet);
    const twice = await call(
      'PUT',
      '/api/channel-links/telegram/-5002/settings',
      { session: ann },
      { quiet: { ...quiet, weekly: [...quiet.weekly, { day: 1, from: '22:00', to: '23:00' }] } },
    );
    expect(twice.statusCode).toBe(400);
    const links = await call('GET', '/api/channel-links?channel=telegram', {
      token: extensionToken,
    });
    const group = links.json().find((link: { address: string }) => link.address === '-5002');
    expect(group.quiet).toEqual({
      stretches: [{ from: at('01:00'), to: at('08:00') }],
      dangerRings: true,
      modes: quiet.modes,
      reports: [{ kind: 'evening', at: at('01:00'), from: at('01:00'), to: at('08:00') }],
    });
  });

  it('hands a report to the channel once, when it is due', async () => {
    const url = '/api/channel-links/telegram/5001/reports';
    const body = { kind: 'morning', at: at('07:00') };
    const early = await call('POST', url, { token: extensionToken }, body);
    expect(early.statusCode).toBe(404);
    t.clock.set(new Date(at('07:01')));
    const first = await call('POST', url, { token: extensionToken }, body);
    expect(first.statusCode).toBe(200);
    // Review focus 3: a night where nothing happened is still a report, with nothing in it.
    expect(first.json()).toEqual({
      kind: 'morning',
      finished: 0,
      failed: [],
      waitingToClear: 0,
      firstVisitAt: null,
      held: [],
    });
    const again = await call('POST', url, { token: extensionToken }, body);
    expect(again.statusCode).toBe(409);
    const evening = await call(
      'POST',
      url,
      { token: extensionToken },
      { kind: 'evening', at: at('02:00') },
    );
    expect(evening.statusCode).toBe(404);
    const signedIn = await call('POST', url, { session: ann }, body);
    expect(signedIn.statusCode).toBe(403);
  });

  it('a group’s morning report holds its own location and the whole farm, not another location', async () => {
    const farm = (await t.locations.default()).id;
    const elsewhere = (await t.locations.create({ name: 'Workshop', timeZone: null })).id;
    for (const [printerName, locationIds] of [
      ['Farm', [farm]],
      ['Workshop', [elsewhere]],
      ['', null],
    ] as const) {
      await t.notifications.add({
        kind: 'printers_unreachable',
        printerId: null,
        printerName,
        reason: null,
        locationIds: locationIds === null ? null : [...locationIds],
        createdAt: new Date(at('04:00')),
      });
    }
    await t.channels.setSettings('telegram', '-5002', {
      locationId: farm,
      quiet: {
        weekly: NIGHT,
        dangerRings: true,
        modes: { now: 'report', visit: 'report', dispatcher: 'report' },
        evening: false,
        morning: true,
      },
    });
    const report = await call(
      'POST',
      '/api/channel-links/telegram/-5002/reports',
      { token: extensionToken },
      { kind: 'morning', at: at('07:00') },
    );
    expect(
      report
        .json()
        .held.map((held: { printerName: string }) => held.printerName)
        .sort(),
    ).toEqual(['', 'Farm']);
  });
});
