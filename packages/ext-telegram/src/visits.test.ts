import { createTestApp, type TestApp } from '@plastic-barrel/api/testing';
import { VisitAnnouncer, type VisitForecast, type VisitNotice } from '@plastic-barrel/channel-kit';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { Bot } from 'grammy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';
import { LinkCache } from './links.ts';
import { ChannelRecord } from './record.ts';
import { plainOutbox } from './visits.ts';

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
type Need = [name: string, action: 'clear' | 'spool_change' | 'look'];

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

/**
 * What the core says a chat should hear at `computedAt` after the work at `workAt`: the visit, or
 * none with the printers that wait.
 */
function notice(
  chatId: number,
  computedAt: string,
  workAt: string,
  next: ForecastVisit | null,
  waiting: string[] = [],
  location: { id: string; name: string; several: boolean } = {
    id: farmId,
    name: 'Farm',
    several: false,
  },
): VisitNotice {
  return {
    channel: 'telegram',
    address: String(chatId),
    chatKind: chatId < 0 ? 'group' : 'private',
    language: 'en',
    location: { id: location.id, name: location.name },
    severalLocations: location.several,
    workAt: at(workAt),
    computedAt: at(computedAt),
    visit:
      next === null
        ? null
        : {
            at: next.at,
            printers: next.printers.map((printer) => ({
              id: printer.printerId,
              name: CAT_NAMES.find((name) => ids[name] === printer.printerId) ?? '',
              action: printer.action,
            })),
          },
    waiting: waiting.map((name) => ({ id: ids[name] as string, name })),
  };
}

function announcer(record?: ChannelRecord): VisitAnnouncer {
  return new VisitAnnouncer({
    client,
    links: new LinkCache(client, 0),
    ...plainOutbox(api),
    ...(record === undefined ? {} : { record }),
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
    payload: {
      channel: 'telegram',
      address: String(chatId),
      code: code.json().code,
      chatKind,
      // The bot records whose a private chat is, as Telegram's user id.
      ...(chatKind === 'private' ? { actor: String(chatId) } : {}),
    },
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
  const people = () => [ids.socks as string];
  const lunaAt = (time: string) => visit(farmId, time, people(), [['Luna', 'clear']]);

  it('sends a chat the next visit once for each work at the printers', async () => {
    const first = lastId();
    const visits = announcer();
    const next = visit(farmId, '13:30', people(), [
      ['Luna', 'clear'],
      ['Mittens', 'clear'],
      ['Tiger', 'spool_change'],
    ]);
    const due = [notice(SOCKS, '12:15', '12:00', next), notice(GROUP, '12:15', '12:00', next)];
    await visits.notify(due);
    await visits.notify(due);
    const text = 'Visit at 14:30: Luna, Mittens (2 printers), change the spool on Tiger';
    expect(shown(SOCKS, first)).toEqual([text]);
    expect(shown(GROUP, first)).toEqual([text]);
    expect(shown(GINGER, first)).toEqual([]);
    // A print started at 12:10 brings a new message.
    await visits.notify([notice(SOCKS, '12:25', '12:10', next)]);
    expect(shown(SOCKS, first)).toEqual([text, text]);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('leaves out the chats the channel announces visits to in its own way', async () => {
    const first = lastId();
    const visits = new VisitAnnouncer({
      client,
      links: new LinkCache(client, 0),
      ...plainOutbox(api),
      skips: (link) => link.chatKind === 'group',
      onError: (error) => errors.push(error),
    });
    const next = visit(farmId, '13:30', people(), [['Luna', 'clear']]);
    await visits.notify([
      notice(SOCKS, '12:15', '12:00', next),
      notice(GROUP, '12:15', '12:00', next),
    ]);
    expect(shown(SOCKS, first)).toHaveLength(1);
    expect(shown(GROUP, first)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a next-visit message is recorded as a planned visit of its location and printers', async () => {
    const record = new ChannelRecord({ client, onError: (error) => errors.push(error) });
    const visits = announcer(record);
    const next = visit(farmId, '15:30', people(), [['Luna', 'clear']]);
    await visits.notify([notice(SOCKS, '14:15', '14:00', next)]);
    await record.whenIdle();
    const sent = telegram.sent.findLast((m) => m.chatId === SOCKS);
    const row = await t.database.db
      .selectFrom('channel_messages')
      .selectAll()
      .where('ref', '=', String(sent?.messageId))
      .executeTakeFirstOrThrow();
    // The message goes out with sound today; the record says so.
    expect(row).toMatchObject({
      address: String(SOCKS),
      shelf: 'visit',
      state: 'planned',
      location_id: farmId,
      printer_ids: [ids.Luna],
      rang: true,
    });
    expect(errors).toEqual([]);
  });

  it('asks for a look at a printer paused for a reason the farm does not know, not a spool change', async () => {
    const first = lastId();
    const next = visit(farmId, '13:30', people(), [
      ['Luna', 'clear'],
      ['Tiger', 'spool_change'],
      ['Nala', 'look'],
      ['Smokey', 'look'],
    ]);
    await announcer().notify([notice(SOCKS, '12:15', '12:00', next)]);
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 14:30: Luna (1 printer), change the spool on Tiger, see why Nala, Smokey are paused',
    ]);
    const one = visit(farmId, '13:30', [ids.ginger as string], [['Nala', 'look']]);
    const ginger = lastId();
    await announcer().notify([notice(GINGER, '12:15', '12:00', one)]);
    expect(shown(GINGER, ginger)).toEqual(['Обхід о 14:30: подивіться, чому на паузі Nala']);
  });

  it('sends a message that failed again at the next poll, and only once', async () => {
    const first = lastId();
    const outbox = plainOutbox(api);
    let failures = 1;
    const visits = new VisitAnnouncer({
      client,
      links: new LinkCache(client, 0),
      ...outbox,
      send: async (address, message) => {
        if (failures-- > 0) throw new Error('Telegram is not answering');
        return outbox.send(address, message);
      },
      onError: () => {},
    });
    const due = [notice(SOCKS, '12:15', '12:00', lunaAt('13:30'))];
    await visits.notify(due);
    expect(shown(SOCKS, first)).toEqual([]);
    await visits.notify(due);
    await visits.notify(due);
    expect(shown(SOCKS, first)).toEqual(['Visit at 14:30: Luna (1 printer)']);
  });

  it('a forecast alone sends nothing new', async () => {
    const first = lastId();
    await announcer().announce(forecast('12:00', lunaAt('13:30')));
    expect(telegram.sent.filter((message) => message.messageId > first)).toEqual([]);
  });

  it('a visit due now says so and is not edited as the minutes pass', async () => {
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '13:30', '13:15', lunaAt('13:30'))]);
    await visits.announce(forecast('13:31', lunaAt('13:31')));
    await visits.announce(forecast('13:45', lunaAt('13:45')));
    expect(shown(SOCKS, first)).toEqual(['Visit now: Luna (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('a visit that comes due edits its message once', async () => {
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '13:00', '12:45', lunaAt('13:30'))]);
    await visits.announce(forecast('13:30', lunaAt('13:30')));
    await visits.announce(forecast('13:31', lunaAt('13:31')));
    expect(shown(SOCKS, first)).toEqual(['Visit now: Luna (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('a drifted visit edits the message', async () => {
    const first = lastId();
    const visits = announcer();
    const next = visit(farmId, '13:30', people(), [
      ['Luna', 'clear'],
      ['Mittens', 'clear'],
    ]);
    await visits.notify([
      notice(SOCKS, '12:00', '11:45', next),
      notice(GROUP, '12:00', '11:45', next),
    ]);
    // The visit moves a quarter of an hour and Nala joins it.
    await visits.announce(
      forecast(
        '12:10',
        visit(farmId, '13:45', people(), [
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

  it('a clearing hold calls the visit off until it ends', async () => {
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '12:00', '11:45', lunaAt('13:30'))]);
    await visits.announce({ ...forecast('12:05', lunaAt('13:30')), onHold: true });
    const off = 'Visit called off: clearing is on hold. Leave finished prints on the beds.';
    expect(shown(SOCKS, first)).toEqual([off]);
    // The hold ends: the message shows the visit again.
    await visits.announce(forecast('12:10', lunaAt('13:30')));
    expect(shown(SOCKS, first)).toEqual(['Visit at 14:30: Luna (1 printer)']);
    expect(errors).toEqual([]);
  });

  it('a visit that has passed is left as it is, and a forecast sends no next one', async () => {
    const first = lastId();
    const visits = announcer();
    const mittens = visit(farmId, '16:00', people(), [['Mittens', 'clear']]);
    await visits.notify([notice(SOCKS, '14:00', '13:45', mittens)]);
    // The visit at 17:00 passes and its printer is cleared.
    await visits.announce(
      forecast('16:30', visit(farmId, '18:00', people(), [['Tiger', 'clear']])),
    );
    expect(shown(SOCKS, first)).toEqual(['Visit at 17:00: Mittens (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
  });

  it('says no visit is planned, and edits in the visit once one is', async () => {
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '22:15', '22:00', null, ['Mittens', 'Socks'])]);
    await visits.notify([notice(GINGER, '22:15', '22:00', null, ['Mittens'])]);
    expect(shown(SOCKS, first)).toEqual([
      'No visit planned yet: nobody is on shift. Mittens, Socks will wait.',
    ]);
    expect(shown(GINGER, first)).toEqual([
      'Наступного обходу поки нема: ніхто не на зміні. Mittens чекатиме.',
    ]);
    await visits.announce(forecast('22:20'));
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toEqual([]);
    await visits.announce(
      forecast(
        '22:30',
        visit(farmId, '23:00', people(), [
          ['Mittens', 'clear'],
          ['Socks', 'clear'],
        ]),
      ),
    );
    expect(shown(SOCKS, first)).toEqual(['Visit at 1 Nov, 00:00: Mittens, Socks (2 printers)']);
    expect(errors).toEqual([]);
  });

  it('lists a few printers and counts the rest', async () => {
    const first = lastId();
    const all = visit(
      farmId,
      '13:30',
      people(),
      CAT_NAMES.map((name): Need => [name, 'clear']),
    );
    await announcer().notify([notice(SOCKS, '12:00', '11:45', all)]);
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 14:30: Luna, Mittens, Socks, Tiger, Ginger, Nala and 2 more (8 printers)',
    ]);
  });

  it('writes Ukrainian in a chat whose user reads it', async () => {
    const first = lastId();
    const next = visit(
      farmId,
      '13:30',
      [ids.ginger as string],
      [
        ['Luna', 'clear'],
        ['Mittens', 'clear'],
        ['Tiger', 'spool_change'],
      ],
    );
    await announcer().notify([notice(GINGER, '12:00', '11:45', next)]);
    expect(shown(GINGER, first)).toEqual([
      'Обхід о 14:30: Luna, Mittens (2 принтери), змініть котушку на Tiger',
    ]);
  });

  it('sends a new message when the old one cannot be edited', async () => {
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '12:00', '11:45', lunaAt('13:30'))]);
    const old = telegram.sent.find((m) => m.messageId > first && m.chatId === SOCKS);
    telegram.uneditable.set(old?.messageId as number, "Bad Request: message can't be edited");
    await visits.announce(
      forecast(
        '12:10',
        visit(farmId, '13:40', people(), [
          ['Luna', 'clear'],
          ['Nala', 'clear'],
        ]),
      ),
    );
    expect(shown(SOCKS, first).at(-1)).toBe('Visit at 14:40: Luna, Nala (2 printers)');
    expect(telegram.sent.filter((m) => m.chatId === SOCKS && m.messageId > first)).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('collects forecasts for the notification window and applies the latest', async () => {
    await setFarm({ notificationGroupS: 0 });
    const first = lastId();
    const visits = announcer();
    await visits.notify([notice(SOCKS, '11:50', '11:35', lunaAt('13:30'))]);
    void visits.push(forecast('12:00', lunaAt('13:30')));
    void visits.push(forecast('12:01', lunaAt('13:35')));
    await waitFor(() => shown(SOCKS, first)[0]?.includes('14:35') === true, 'the edit');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(shown(SOCKS, first)).toEqual(['Visit at 14:35: Luna (1 printer)']);
    expect(telegram.edits.filter((edit) => edit.messageId > first)).toHaveLength(1);
    await visits.stop();
  });

  it('asks the core what is due and sends none of what was due at the first poll', async () => {
    const waiting = async (name: string) => {
      await t.printers.updateRuntime(ids[name] as string, {
        mode: 'auto',
        needsCheck: { reason: 'print_failed' },
        everConnected: true,
        plateCleared: true,
        lastJobState: null,
        lastJobFile: null,
        lastKlippy: null,
        finishedAt: null,
        pause: null,
        manualBy: null,
        lastControlAt: null,
      });
      await t.farm.reload(ids[name] as string);
    };
    await waiting('Luna');
    await waiting('Mittens');
    await waiting('Nala');
    const first = lastId();
    const visits = announcer();
    await t.farm.clearNeedsCheck([ids.Mittens as string], { userId: null, via: 'web' });
    t.clock.advance(15 * 60_000);
    await visits.poll();
    expect(telegram.sent.filter((message) => message.messageId > first)).toEqual([]);
    await t.farm.clearNeedsCheck([ids.Nala as string], { userId: null, via: 'web' });
    t.clock.advance(15 * 60_000);
    await visits.poll();
    await visits.poll();
    // Nobody has a schedule: the group chat alone hears of it.
    expect(shown(GROUP, first)).toEqual([
      'No visit planned yet: nobody is on shift. Luna will wait.',
    ]);
    expect(shown(SOCKS, first)).toEqual([]);
    await t.farm.clearNeedsCheck([ids.Luna as string], { userId: null, via: 'web' });
    expect(errors).toEqual([]);
  });

  it('names the location only when the farm has several', async () => {
    const first = lastId();
    const home = { id: 'home', name: 'Home', several: true };
    await announcer().notify([
      notice(
        SOCKS,
        '12:00',
        '11:45',
        visit(farmId, '14:00', people(), [
          ['Smokey', 'clear'],
          ['Tiger', 'spool_change'],
        ]),
        [],
        home,
      ),
      notice(SOCKS, '12:00', '11:45', null, ['Luna'], { ...home, id: 'annex', name: 'Annex' }),
    ]);
    expect(shown(SOCKS, first)).toEqual([
      'Visit at 15:00 at Home: Smokey (1 printer), change the spool on Tiger',
      'No visit planned at Annex yet: nobody is on shift. Luna will wait.',
    ]);
    expect(errors).toEqual([]);
  });
});

describe('a chat with notifications switched off', () => {
  it('hears of no visit until they are on again', async () => {
    const first = lastId();
    await t.channels.setNotify('telegram', String(GROUP), false);
    try {
      const next = visit(farmId, '15:30', [ids.socks as string], [['Luna', 'clear']]);
      await announcer().notify([
        notice(SOCKS, '14:15', '14:00', next),
        notice(GROUP, '14:15', '14:00', next),
      ]);
      expect(shown(SOCKS, first)).toHaveLength(1);
      expect(shown(GROUP, first)).toEqual([]);
    } finally {
      await t.channels.setNotify('telegram', String(GROUP), true);
    }
  });
});
