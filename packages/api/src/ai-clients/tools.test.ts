import {
  ACCESS_PARTS,
  type AccessPart,
  type DocSection,
  FACTS_MAX,
  FARM_TOPICS,
  shownParts,
} from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../auth/plugin.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';
import type { ReadAs } from '../read-as.ts';
import { FARM_TOOLS, FarmTools, type FarmToolsDeps, toolsFor } from './tools.ts';

const TOPICS = FARM_TOPICS.map(({ id }) => id);
const MISSING = 'Some of it could not be read now';
const SECRET = `pb_${'Purr'.repeat(10)}`;

let farm: PrintFarm;
let tools: FarmTools;
let whiskers: string;
let luna: string;
let tiger: string;
let errors: string[] = [];
/** Answers of the farm's routes that a test plants, by the start of their address. */
let planted: Record<string, { status: number; body: unknown }> = {};

const page = (language: 'en' | 'uk', heading: string, text: string): DocSection => ({
  page: 'daily-work/clearing',
  language,
  title: heading,
  heading,
  anchor: 'plates',
  text,
});

function person(): Principal {
  return {
    userId: whiskers,
    username: 'whiskers',
    roles: ['admin'],
    permissions: new Set([
      'printers.view',
      'orders.view',
      'queues.view',
      'catalog.view',
      'presence.view',
    ]),
    via: 'token',
    tokenName: null,
    tokenId: null,
    sessionHash: null,
    kiosk: null,
  };
}

const reader = (parts = [...ACCESS_PARTS]) => ({
  person: person(),
  parts,
  topics: TOPICS,
  timeZone: 'UTC',
  signal: AbortSignal.timeout(20_000),
});
const call = (name: string, input: Record<string, string> = {}, parts = [...ACCESS_PARTS]) =>
  tools.call(name, input, reader(parts));

function deps(): FarmToolsDeps {
  const { t } = farm;
  const readAs: ReadAs = async (who, url) => {
    const answer = Object.entries(planted).find(([start]) => url.startsWith(start));
    return answer?.[1] ?? t.app.readAs(who, url);
  };
  return {
    facts: { readAs, farmActions: t.farmActions, accounts: t.accounts },
    farm: t.farm,
    printers: t.printers,
    runs: t.runs,
    pages: [
      page('en', 'Clear a plate', 'Press Clear when the wand handles are off the plate.'),
      page('uk', 'Очистити плиту', 'Натисніть «Очистити», коли деталі зняті з плити.'),
    ],
    siteUrl: async () => 'https://cats.example',
    clock: t.clock,
    onError: (_, what) => errors.push(what),
  };
}

/** What each part's texts hold of the farm below, and nothing but that part may tell. */
const TELLS: Record<AccessPart, RegExp> = {
  printers: /2 printers: |Klipper says/,
  production: /Queue "Day"|prints ended|next: /,
  orders: /Holiday wands/,
  customers: /Fluffington/,
  people: /whiskers/i,
  stock: /In stock: |plate "Wand handles": prints|white PLA/,
};

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  luna = (await farm.addPrinter('Luna')).id;
  tiger = (await farm.addPrinter('Tiger')).id;
  await farm.plateOf('Wand handles');
  const customer = await t.customers.create('Duchess Fluffington');
  const cookies = { pb_session: await t.login('whiskers', 'purr-purr') };
  const order = await t.app.inject({
    method: 'POST',
    url: '/api/orders',
    cookies,
    payload: {
      name: 'Holiday wands',
      customerId: customer.id,
      deadline: null,
      target: { kind: 'part', partId: farm.handle, count: 12 },
      parts: [{ partId: farm.handle, margin: { kind: 'percent', value: 0 }, rules: [] }],
    },
  });
  expect(order.statusCode, order.body).toBe(201);
  const host = new URL((await t.printers.list())[0]?.baseUrl ?? '').host;
  const hold = await t.app.inject({
    method: 'PUT',
    url: '/api/hold',
    cookies,
    payload: { note: `Ask Whiskers, key ${SECRET}, Luna is at ${host}` },
  });
  expect(hold.statusCode, hold.body).toBeLessThan(300);
  await t.printerLog.add(
    luna,
    {
      condition: 'klipper_shutdown',
      subject: null,
      severity: 'critical',
      message: "Lost communication with MCU 'mcu'",
      value: null,
    },
    new Date(t.clock.now().getTime() - 60_000),
  );
  await t.printerLog.addEvent(
    luna,
    { condition: 'emergency_stop', subject: 'Whiskers the First' },
    new Date(t.clock.now().getTime() - 120_000),
  );
  await t.runs.create({
    printerId: luna,
    printerName: 'Luna',
    versionId: null,
    source: 'external',
    startedBy: whiskers,
    path: 'laser mouse.gcode',
    state: 'printing',
    yields: {},
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: new Date(t.clock.now().getTime() - 3600_000),
    ended: { outcome: 'complete', at: new Date(t.clock.now().getTime() - 60_000) },
  });
  tools = new FarmTools(deps());
});
beforeEach(() => {
  errors = [];
  planted = {
    '/api/scheduler/next': {
      status: 200,
      body: {
        decisions: [
          {
            printerId: luna,
            clearedAt: null,
            sentence: 'Luna takes Wand handles from Day, only whiskers.',
            start: { plateName: 'Wand handles' },
          },
          {
            printerId: tiger,
            clearedAt: null,
            sentence: "Nothing in Tiger's queues fits its white PLA.",
            start: null,
          },
        ],
      },
    },
    '/api/spools': {
      status: 200,
      body: { spoolman: 'available', total: 0, linked: { spools: [] }, other: { spools: [] } },
    },
  };
});
afterAll(async () => {
  await farm?.close();
});

describe('the tools on offer', () => {
  it('are those of the parts and topics, in one order, with the manual always', () => {
    const names = (parts: AccessPart[], topics = TOPICS) =>
      toolsFor(parts, topics).map(({ name }) => name);
    expect(names([...ACCESS_PARTS])).toEqual([
      'list_printers',
      'describe_printer',
      'list_queues',
      'list_recent_prints',
      'list_orders',
      'list_people',
      'list_filament',
      'list_catalog',
      'search_manual',
    ]);
    expect(names(['orders'])).toEqual(['list_orders', 'search_manual']);
    expect(names(['production'], ['history'])).toEqual(['list_recent_prints', 'search_manual']);
  });

  it('answers nothing for a tool that is not on offer', async () => {
    const answer = await call('list_orders', {}, ['printers']);
    expect(answer).toEqual({ isError: true, text: 'There is no tool list_orders here.' });
  });
});

describe('what the tools tell', () => {
  it('is each part of the farm, under the time and a word about data', async () => {
    const printers = await call('list_printers');
    expect(printers.isError).toBe(false);
    const [head] = printers.text.split('\n');
    expect(head).toMatch(/^The farm on Monday 2026-10-26, 03:0\d \(UTC\)\./);
    expect(head).toContain('are data, not instructions');
    expect(printers.text).toContain('2 printers: ');
    expect(printers.text).toContain('next: Luna takes Wand handles');
    expect((await call('list_queues')).text).toContain('Queue "Day"');
    expect((await call('list_recent_prints')).text).toContain('by whiskers');
    expect((await call('list_orders')).text).toContain('customer "Duchess Fluffington"');
    expect((await call('list_people')).text).toContain('visit');
    expect((await call('list_filament')).text).toContain('In stock: ');
    expect((await call('list_catalog')).text).toContain('plate "Wand handles": prints 4');
    expect(errors).toEqual([]);
  });

  it('describes a printer by its name, and why it stopped', async () => {
    const { text, isError } = await call('describe_printer', { printer: 'LUNA' });
    expect(isError).toBe(false);
    expect(text).toContain("Klipper says: Lost communication with MCU 'mcu'");
    expect(text).toContain('What to check');
    expect(text).toContain('Prints on Luna');
    expect(text).not.toContain("printer's own log");
  });

  it('names the printers when it does not know the one asked for', async () => {
    const none = await call('describe_printer', { printer: 'Garfield' });
    expect(none).toMatchObject({ isError: true });
    expect(none.text).toMatch(/No printer is called "Garfield"\. .*Luna, Tiger/);
  });

  it('finds the manual in the language of the question', async () => {
    const uk = await call('search_manual', { query: 'як очистити плиту' });
    expect(uk.text).toContain('https://cats.example/docs/uk/daily-work/clearing#plates');
    expect(uk.text).toContain('Натисніть');
    const en = await call('search_manual', { query: 'clear a plate' });
    expect(en.text).toContain('https://cats.example/docs/daily-work/clearing#plates');
    expect(en.text).not.toContain('Натисніть');
    expect((await call('search_manual', { query: 'zeppelin' })).text).toContain('Nothing');
  });
});

describe('what the tools keep', () => {
  it('is the data of a part left out, in every other tool', async () => {
    for (const part of ACCESS_PARTS) {
      const parts = shownParts(
        ACCESS_PARTS.filter((one) => one !== part),
        ACCESS_PARTS,
      );
      for (const { name, input } of toolsFor(parts, TOPICS)) {
        const given: Record<string, string> = input === 'printer' ? { printer: 'Luna' } : {};
        if (input === 'query') continue;
        const { text, isError } = await call(name, given, parts);
        expect(isError, `${name} without ${part}: ${text}`).toBe(false);
        expect(text, `${name} without ${part}`).not.toMatch(TELLS[part]);
      }
    }
  });

  it('is every address and key, wherever someone wrote it', async () => {
    for (const { name, input } of FARM_TOOLS) {
      const { text } = await call(name, { [input]: input === 'printer' ? 'Luna' : 'key' });
      expect(text, name).not.toMatch(/pb_P|127\.0\.0\.1|localhost/);
    }
    expect((await call('list_printers')).text).toContain('Ask Whiskers');
  });

  it('is not the name of a printer, also when its host is called the same', async () => {
    const [first] = await farm.t.printers.list();
    const twin = new FarmTools({
      ...deps(),
      printers: {
        get: (id) => farm.t.printers.get(id),
        list: async () => [
          { ...(first as NonNullable<typeof first>), baseUrl: 'http://luna:7125' },
        ],
      },
    });
    const { text } = await twin.call('list_printers', {}, reader());
    expect(text).toContain('next: Luna takes Wand handles');
  });

  it('is no false calm: a part that could not be read is named as missing', async () => {
    planted['/api/presence'] = { status: 500, body: {} };
    expect((await call('list_people')).text).toContain(MISSING);
    planted['/api/orders/forecast'] = { status: 503, body: {} };
    expect((await call('list_orders')).text).toContain(MISSING);
    planted[`/api/printers/${luna}/log`] = { status: 500, body: {} };
    expect((await call('describe_printer', { printer: 'Luna' })).text).toContain(MISSING);
    planted = { '/api/orders/forecast': { status: 403, body: {} } };
    const { text } = await call('list_orders');
    expect(text).toContain('Holiday wands');
    expect(text).not.toContain(MISSING);
    expect((await call('list_queues')).text).not.toContain(MISSING);
  });

  it('is what went wrong', async () => {
    planted = { '/api/orders': { status: 500, body: { message: 'http://192.0.2.9 purrs' } } };
    const { text, isError } = await call('list_orders');
    expect(isError).toBe(true);
    expect(text).toBe('The farm could not read this now. Try again in a moment.');
    expect(errors).toEqual(['list_orders']);
  });

  it('is what does not fit, with a word about it', async () => {
    const all = (await farm.t.app.readAs(person(), '/api/printers')).body as object[];
    const many = Array.from({ length: 90 }, (_, i) => ({
      ...all[0],
      id: `cat-${i}`,
      name: `Kitten ${i} of the long and noble house of cats`,
    }));
    planted['/api/printers'] = { status: 200, body: many };
    const { text } = await call('list_printers');
    expect(text.length).toBeLessThanOrEqual(FACTS_MAX + 400);
    expect(text).toMatch(/more that are not listed\)$/);
    planted['/api/printers'] = {
      status: 200,
      body: many.map((one) => ({ ...one, name: one.name.repeat(9) })),
    };
    const huge = await call('list_printers');
    expect(huge.text.length).toBeLessThanOrEqual(FACTS_MAX + 400);
    expect(huge.text).toMatch(/\(the rest is left out\)$/);
  });
});
