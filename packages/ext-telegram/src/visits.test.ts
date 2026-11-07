import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VisitForecast } from './events-client.ts';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { plainOutbox, VisitAnnouncer } from './visits.ts';

let t: TestApp;
let telegram: FakeTelegram;
let client: ReturnType<typeof createPlasticBarrelClient>;
let api: Bot['api'];
let farmId = '';
const ids: Record<string, string> = {};
const errors: unknown[] = [];
const SOCKS = 1101;
const GINGER = 1102;
const GROUP = -1103;
const CAT_NAMES = ['Luna', 'Mittens', 'Socks', 'Tiger', 'Ginger', 'Nala', 'Pumpkin', 'Smokey'];

type ForecastVisit = VisitForecast['locations'][number]['visits'][number];
type Need = [name: string, action: 'clear' | 'spool_change'];

/** UTC times of Saturday 2026-10-31; Paris is UTC+1 then, so 13:30Z is 14:30 on the wall. */
const at = (time: string) => `2026-10-31T${time}:00.000Z`;

function visit(locationId: string, when: string, userIds: string[], needs: Need[]): ForecastVisit {
  return {
    locationId,
    opensAt: at(when),
    at: at(when),
    windowEndsAt: null,
    userIds,
    printers: needs.map(([name, action]) => ({
      printerId: ids[name] as string,
      readyAt: at(when),
      action,
      doneAt: at(when),
      likelyNext: null,
    })),
  };
}

/** What the core would say at `computedAt`: the given visits, grouped by location in order. */
function forecast(computedAt: string, ...visits: ForecastVisit[]): VisitForecast {
  const byLocation = new Map<string, ForecastVisit[]>();
  for (const one of visits) {
    byLocation.set(one.locationId, [...(byLocation.get(one.locationId) ?? []), one]);
  }
  return {
    locations: [...byLocation].map(([locationId, list]) => ({ locationId, visits: list })),
    advice: {},
    onHold: false,
    computedAt: at(computedAt),
  };
}

function announcer(): VisitAnnouncer {
  return new VisitAnnouncer({
    client,
    links: new LinkCache(client, 0),
    ...plainOutbox(api),
    onError: (error) => errors.push(error),
  });
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What a chat reads now: its messages after id `first`, each with its latest edit applied. */
function shown(chatId: number, first = 0): string[] {
  return telegram.sent
    .filter((message) => message.chatId === chatId && message.messageId > first)
    .map(
      (message) =>
        telegram.edits
          .filter((edit) => edit.chatId === chatId && edit.messageId === message.messageId)
          .at(-1)?.text ?? message.text,
    );
}

const lastId = () => telegram.sent.at(-1)?.messageId ?? 0;

async function link(
  cookie: string,
  chatId: number,
  chatKind: 'private' | 'group',
  token: string,
): Promise<void> {
  const code = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: cookie },
    payload: { channel: 'telegram' },
  });
  await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${token}` },
    payload: { channel: 'telegram', address: String(chatId), code: code.json().code, chatKind },
  });
}

async function setFarm(settings: Record<string, unknown>): Promise<void> {
  const response = await t.app.inject({
    method: 'PUT',
    url: '/api/settings/farm',
    cookies: { pb_session: await t.login('whiskers', 'purr-purr') },
    payload: settings,
  });
  expect(response.statusCode).toBe(200);
}

beforeAll(async () => {
  t = await createTestApp();
  farmId = (await t.locations.default()).id;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['operator']);
  await t.createUser('ginger', 'prrr-prrr', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  await setFarm({ timeZone: 'Europe/Paris' });
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: {
      name: 'telegram',
      permissions: ['channels.link', 'notifications.view', 'printers.view'],
    },
  });
  const token = created.json().token as string;
  const socks = await t.login('socks', 'meow-meow');
  const ginger = await t.login('ginger', 'prrr-prrr');
  await t.app.inject({
    method: 'PUT',
    url: '/api/settings/mine',
    cookies: { pb_session: ginger },
    payload: { language: 'uk' },
  });
  await link(socks, SOCKS, 'private', token);
  await link(ginger, GINGER, 'private', token);
  await link(socks, GROUP, 'group', token);
  for (const name of CAT_NAMES) {
    const printer = await t.printers.create({
      adapter: 'moonraker',
      name,
      baseUrl: 'http://127.0.0.1:9',
      apiKey: 'cat-key',
    });
    ids[name] = printer.id;
    await t.farm.reload(printer.id);
  }
  ids.socks = (await t.accounts.findUserByUsername('socks'))?.id as string;
  ids.ginger = (await t.accounts.findUserByUsername('ginger'))?.id as string;
  const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
  client = createPlasticBarrelClient(baseUrl, { token });
  telegram = await FakeTelegram.start();
  api = new Bot('123:test', { client: { apiRoot: telegram.apiRoot } }).api;
});

afterAll(async () => {
  await telegram?.stop();
  await t?.close();
});

describe('VisitAnnouncer', () => {
  it('a visit is announced once', async () => {
    const first = lastId();
    const visits = announcer();
    const next = forecast(
      '12:00',
      visit(
        farmId,
        '13:30',
        [ids.socks as string],
        [
          ['Luna', 'clear'],
          ['Mittens', 'clear'],
          ['Tiger', 'spool_change'],
        ],
      ),
    );
    await visits.announce(next);
    await visits.announce(next);
    await visits.announce({ ...next, computedAt: at('12:05') });
    const text = 'Visit at 14:30: Luna, Mittens (2 printers), change the spool on Tiger';
    expect(shown(SOCKS, first)).toEqual([text]);
    expect(shown(GROUP, first)).toEqual([text]);
    // Ginger is not on shift.
    expect(shown(GINGER, first)).toEqual([]);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a visit due now says so and is not edited as the minutes pass', async () => {
    const first = lastId();
    const visits = announcer();
    const dueAt = (time: string) =>
      forecast(time, visit(farmId, time, [ids.socks as string], [['Luna', 'clear']]));
    await visits.announce(dueAt('13:30'));
    await visits.announce(dueAt('13:31'));
    await visits.announce(dueAt('13:45'));
    expect(shown(SOCKS, first)).toEqual(['Visit now: Luna (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a visit that comes due edits its message once', async () => {
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    await visits.announce(forecast('13:00', visit(farmId, '13:30', people, [['Luna', 'clear']])));
    await visits.announce(forecast('13:30', visit(farmId, '13:30', people, [['Luna', 'clear']])));
    await visits.announce(forecast('13:31', visit(farmId, '13:31', people, [['Luna', 'clear']])));
    expect(shown(SOCKS, first)).toEqual(['Visit now: Luna (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('a drifted visit edits the message', async () => {
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    await visits.announce(
      forecast(
        '12:00',
        visit(farmId, '13:30', people, [
          ['Luna', 'clear'],
          ['Mittens', 'clear'],
        ]),
      ),
    );
    expect(telegram.sent.filter((message) => message.messageId > first)).toHaveLength(2);

    // The visit moves a quarter of an hour and Nala joins it.
    await visits.announce(
      forecast(
        '12:10',
        visit(farmId, '13:45', people, [
          ['Luna', 'clear'],
          ['Mittens', 'clear'],
          ['Nala', 'clear'],
        ]),
      ),
    );
    const text = 'Visit at 14:45: Luna, Mittens, Nala (3 printers)';
    expect(shown(SOCKS, first)).toEqual([text]);
    expect(shown(GROUP, first)).toEqual([text]);
    expect(telegram.sent.filter((message) => message.messageId > first)).toHaveLength(2);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('a clearing hold calls the visit off and announces none, until it ends', async () => {
    const first = lastId();
    const visits = announcer();
    const next = forecast(
      '12:00',
      visit(farmId, '13:30', [ids.socks as string], [['Luna', 'clear']]),
    );
    await visits.announce(next);
    await visits.announce({ ...next, onHold: true });
    const off = 'Visit called off: clearing is on hold. Leave finished prints on the beds.';
    expect(shown(SOCKS, first)).toEqual([off]);
    expect(shown(GROUP, first)).toEqual([off]);

    // A hold already in force: a new visit sends nothing.
    const quiet = announcer();
    const before = lastId();
    await quiet.announce({ ...next, onHold: true });
    expect(telegram.sent.filter((message) => message.messageId > before)).toEqual([]);

    // The hold ends: the message shows the visit again.
    await visits.announce({ ...next, computedAt: at('12:10') });
    expect(shown(SOCKS, first)).toEqual(['Visit at 14:30: Luna (1 printer)']);
    expect(errors).toEqual([]);
  });

  it('a visit of nobody goes to the group chats only', async () => {
    const first = lastId();
    await announcer().announce(
      forecast('12:00', visit(farmId, '14:00', [], [['Smokey', 'clear']])),
    );
    expect(shown(GROUP, first)).toEqual(['Visit at 15:00: Smokey (1 printer)']);
    expect(shown(SOCKS, first)).toEqual([]);
    expect(shown(GINGER, first)).toEqual([]);
  });

  it('a visit that has passed is forgotten and the next one is announced', async () => {
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    await visits.announce(
      forecast(
        '14:00',
        visit(farmId, '13:30', people, [['Luna', 'clear']]),
        visit(farmId, '16:00', people, [['Mittens', 'clear']]),
      ),
    );
    expect(shown(SOCKS, first)).toEqual(['Visit at 17:00: Mittens (1 printer)']);

    // The visit at 17:00 passes and its printer is cleared: the next visit is a new message.
    await visits.announce(forecast('16:30', visit(farmId, '18:00', people, [['Tiger', 'clear']])));
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 17:00: Mittens (1 printer)',
      'Visit at 19:00: Tiger (1 printer)',
    ]);
    await visits.announce(forecast('19:30'));
    expect(shown(SOCKS, first)).toHaveLength(2);
  });

  it('lists a few printers and counts the rest', async () => {
    const first = lastId();
    await announcer().announce(
      forecast(
        '12:00',
        visit(
          farmId,
          '13:30',
          [ids.socks as string],
          CAT_NAMES.map((name): Need => [name, 'clear']),
        ),
      ),
    );
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 14:30: Luna, Mittens, Socks, Tiger, Ginger, Nala and 2 more (8 printers)',
    ]);
  });

  it('writes Ukrainian in a chat whose user reads it', async () => {
    const first = lastId();
    await announcer().announce(
      forecast(
        '12:00',
        visit(
          farmId,
          '13:30',
          [ids.ginger as string],
          [
            ['Luna', 'clear'],
            ['Mittens', 'clear'],
            ['Tiger', 'spool_change'],
          ],
        ),
      ),
    );
    expect(shown(GINGER, first)).toEqual([
      'Обхід о 14:30: Luna, Mittens (2 принтери), змініть котушку на Tiger',
    ]);
    expect(shown(GROUP, first)).toEqual([
      'Visit at 14:30: Luna, Mittens (2 printers), change the spool on Tiger',
    ]);
  });

  it('sends a new message when the old one cannot be edited', async () => {
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    await visits.announce(forecast('12:00', visit(farmId, '13:30', people, [['Luna', 'clear']])));
    const old = telegram.sent.find((m) => m.messageId > first && m.chatId === SOCKS);
    telegram.uneditable.set(old?.messageId as number, "Bad Request: message can't be edited");
    await visits.announce(
      forecast(
        '12:10',
        visit(farmId, '13:40', people, [
          ['Luna', 'clear'],
          ['Nala', 'clear'],
        ]),
      ),
    );
    expect(shown(SOCKS, first).at(-1)).toBe('Visit at 14:40: Luna, Nala (2 printers)');
    expect(telegram.sent.filter((m) => m.chatId === SOCKS && m.messageId > first)).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('collects forecasts for the notification window and announces the latest', async () => {
    await setFarm({ notificationGroupS: 0 });
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    void visits.push(forecast('12:00', visit(farmId, '13:30', people, [['Luna', 'clear']])));
    void visits.push(forecast('12:01', visit(farmId, '13:35', people, [['Luna', 'clear']])));
    await waitFor(() => shown(SOCKS, first).length > 0, 'the announcement');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(shown(SOCKS, first)).toEqual(['Visit at 14:35: Luna (1 printer)']);
    await visits.stop();
  });

  it('names the location only when the farm has several', async () => {
    const homeId = (await t.locations.create({ name: 'Home', timeZone: null })).id;
    const first = lastId();
    const visits = announcer();
    const people = [ids.socks as string];
    await visits.announce(
      forecast(
        '12:00',
        visit(farmId, '13:30', people, [['Luna', 'clear']]),
        visit(homeId, '14:00', people, [
          ['Smokey', 'clear'],
          ['Tiger', 'spool_change'],
        ]),
      ),
    );
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 14:30 at Farm: Luna (1 printer)',
      'Visit at 15:00 at Home: Smokey (1 printer), change the spool on Tiger',
    ]);
    expect(errors).toEqual([]);
  });
});
