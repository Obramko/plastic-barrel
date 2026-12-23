import type { FactContext } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../auth/plugin.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';
import { type ReadAs, Readers } from '../read-as.ts';
import {
  collectFacts,
  type FactsFor,
  offeredTopics,
  subjectFacts,
  topicFacts,
  within,
} from './facts.ts';

let farm: PrintFarm;
let readAs: ReadAs;
let attic: string;
const cats: Record<string, string> = {};
const errors: string[] = [];

function person(...permissions: string[]): Principal {
  return {
    userId: cats.whiskers as string,
    username: 'whiskers',
    roles: [],
    permissions: new Set(permissions),
    via: 'session',
    tokenName: null,
    tokenId: null,
    sessionHash: null,
    kiosk: null,
  };
}
const ALL = ['printers.view', 'orders.view', 'queues.view', 'catalog.view', 'presence.view'];

const to = (over: Partial<FactsFor> = {}): FactsFor => {
  const ctx: FactContext = { now: farm.t.clock.now(), timeZone: 'UTC', search: '' };
  return {
    person: person(...ALL),
    ctx,
    locationId: null,
    signal: AbortSignal.timeout(20_000),
    ...over,
  };
};
const deps = () => ({ readAs, farmActions: farm.t.farmActions, accounts: farm.t.accounts });
const collect = (topics: Parameters<typeof collectFacts>[2], over: Partial<FactsFor> = {}) =>
  collectFacts(deps(), to(over), topics, (_, topic) => errors.push(topic));

beforeAll(async () => {
  farm = await printFarm();
  readAs = farm.t.app.readAs;
  attic = (await farm.t.locations.create({ name: 'Attic', timeZone: null })).id;
  const { id: shelf } = await farm.t.places.create({
    name: 'Attic table',
    kind: 'table',
    rows: 1,
    columns: 1,
    locationId: attic,
  });
  cats.whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  cats.luna = (await farm.addPrinter('Luna')).id;
  cats.tiger = (
    await farm.addPrinter('Tiger', { placement: { placeId: shelf, row: 0, column: 0 } })
  ).id;
  await farm.plateOf('Wand handles');
  const { id: customerId } = await farm.t.customers.create('Duchess Fluffington');
  const admin = await farm.t.login('whiskers', 'purr-purr');
  const order = await farm.t.app.inject({
    method: 'POST',
    url: '/api/orders',
    cookies: { pb_session: admin },
    payload: {
      name: 'Holiday wands',
      customerId,
      deadline: null,
      target: { kind: 'part', partId: farm.handle, count: 12 },
      parts: [{ partId: farm.handle, margin: { kind: 'percent', value: 0 }, rules: [] }],
    },
  });
  expect(order.statusCode, order.body).toBe(201);
});

afterAll(async () => {
  await farm?.close();
});

describe('reading as a person', () => {
  it('answers what the person may read, and refuses the rest', async () => {
    expect((await readAs(person('printers.view'), '/api/printers')).status).toBe(200);
    const refused = await readAs(person('printers.view'), '/api/orders');
    expect(refused).toMatchObject({ status: 403, body: { code: 'missing_permission' } });
  });

  it('reads no route that answers a file', async () => {
    const answer = await readAs(person(...ALL), `/api/printers/${cats.luna}/camera/stream`);
    expect([400, 404]).toContain(answer.status);
  });

  it('gives nothing to a request from outside that names a reader', async () => {
    const outside = await farm.t.app.inject({
      method: 'GET',
      url: '/api/printers',
      headers: { 'x-pb-reader': '00000000-0000-4000-8000-000000000000' },
    });
    expect(outside.statusCode).toBe(401);
  });

  it('forgets the reader after the read', async () => {
    const readers = new Readers();
    let during = 0;
    const app = {
      inject: async () => {
        during = readers.size;
        throw new Error('hairball');
      },
    } as unknown as Parameters<Readers['through']>[0];
    await expect(readers.through(app)(person(), '/api/printers')).rejects.toThrow('hairball');
    expect([during, readers.size]).toEqual([1, 0]);
  });
});

describe('offeredTopics', () => {
  it('follows the permissions of the routes behind each topic', () => {
    const { routeTable } = farm.t.app;
    expect(offeredTopics(routeTable, new Set(ALL))).toEqual([
      'printers',
      'people',
      'orders',
      'queues',
      'spools',
      'catalog',
      'history',
    ]);
    const few = offeredTopics(routeTable, new Set(['printers.view']));
    expect(few).toContain('printers');
    for (const hidden of ['orders', 'queues']) expect(few).not.toContain(hidden);
  });
});

describe('collectFacts', () => {
  it('writes each topic of the farm, without customers', async () => {
    const topics = offeredTopics(farm.t.app.routeTable, new Set(ALL));
    const blocks = await collect(topics);
    const text = Object.fromEntries(topics.map((topic, i) => [topic, blocks[i]?.text ?? '']));
    expect(errors).toEqual([]);
    expect(text.printers).toMatch(/2 printers: 0 printing/);
    expect(text.printers).toContain('- Tiger (Attic, Attic table)');
    expect(text.people).toContain('Attic');
    expect(text.orders).toContain('order "Holiday wands"');
    expect(text.orders).toContain('Wand handle');
    expect(text.queues).toContain('of location Attic');
    expect(text.spools).toContain('no Spoolman connected');
    expect(text.catalog).toContain('plate "Wand handles": prints 4 × Wand handle');
    expect(text.history).toContain('0 prints ended');
    expect(JSON.stringify(blocks)).not.toContain('Fluffington');
  });

  it('names the customer to a reader who may be told', async () => {
    const [orders] = await collect(['orders'], { customers: true });
    expect(orders?.text).toContain('order "Holiday wands" for customer "Duchess Fluffington"');
  });

  it('reads nobody when people are left out, and names the plate of a next start', async () => {
    const asked: string[] = [];
    const watched: ReadAs = async (who, url) => {
      asked.push(url);
      if (url !== '/api/scheduler/next') return readAs(who, url);
      const start = { plateName: 'Wand handles' };
      const sentence = 'Luna takes Wand handles from Day, only whiskers.';
      const decision = { printerId: cats.luna, clearedAt: null, sentence, start };
      return { status: 200, body: { decisions: [decision] } };
    };
    const ctx = { ...to().ctx, hides: new Set(['people'] as const) };
    const [printers] = await collectFacts(
      { ...deps(), readAs: watched },
      to({ ctx }),
      ['printers', 'queues'],
      (_, topic) => errors.push(topic),
    );
    expect(printers?.text).toContain('next: "Wand handles"');
    expect(printers?.text).not.toContain('whiskers');
    expect(asked.filter((url) => url.startsWith('/api/presence'))).toEqual([]);
  });

  it('gives one topic, or fails when it cannot be read', async () => {
    expect(await topicFacts(deps(), to(), 'orders')).toContain('Holiday wands');
    await expect(topicFacts(deps(), to({ person: person() }), 'orders')).rejects.toThrow('403');
  });

  it('keeps to one location when the chat follows one', async () => {
    const blocks = await collect(['printers', 'people', 'queues'], { locationId: attic });
    const text = JSON.stringify(blocks);
    expect(text).toContain('Tiger');
    expect(text).not.toContain('Luna');
    expect(blocks[1]?.text).toContain('Attic');
    expect(blocks[2]?.text.match(/of location (?!Attic)/)).toBeNull();
  });

  it('names no printer of another location in the stock', async () => {
    const filament = { id: 'f1', name: 'Cat PLA', vendor: null, material: 'PLA' };
    const spool = (name: string, id: string | undefined) => ({
      filament: { ...filament, colourHex: null, namedColour: 'black', effect: null },
      remainingG: 500,
      state: 'started',
      printer: { id, name },
    });
    const stocked: ReadAs = async (who, url) =>
      url.startsWith('/api/spools')
        ? {
            status: 200,
            body: {
              spoolman: 'available',
              total: 2,
              linked: { spools: [spool('Luna', cats.luna), spool('Tiger', cats.tiger)] },
              other: { spools: [] },
            },
          }
        : readAs(who, url);
    const [stock] = await collectFacts(
      { ...deps(), readAs: stocked },
      to({ locationId: attic }),
      ['spools'],
      () => {},
    );
    expect(stock?.text).toContain('2 spools');
    expect(stock?.text).toContain('in Tiger');
    expect(stock?.text).not.toContain('Luna');
  });

  it('says a topic could not be read and keeps the others', async () => {
    errors.length = 0;
    const failing: ReadAs = async (who, url) =>
      url.startsWith('/api/spools') ? { status: 500, body: {} } : readAs(who, url);
    const blocks = await collectFacts(
      { ...deps(), readAs: failing },
      to(),
      ['spools', 'printers'],
      (_, topic) => errors.push(topic),
    );
    expect(blocks[0]?.text).toBe('This could not be read now.');
    expect(blocks[1]?.text).toContain('Luna');
    expect(errors).toEqual(['spools']);
  });

  it('stops waiting for a read when its time is up', async () => {
    const hanging: ReadAs = (who, url) =>
      url.startsWith('/api/spools') ? new Promise(() => {}) : readAs(who, url);
    const blocks = await collectFacts(
      { ...deps(), readAs: hanging },
      to({ signal: AbortSignal.timeout(300) }),
      ['spools', 'printers'],
      () => {},
    );
    expect(blocks[0]?.text).toBe('This could not be read now.');
    expect(blocks[1]?.text).toContain('Luna');
  });
});

describe('within', () => {
  it('leaves no rejection behind when its time was up before the work began', async () => {
    const unhandled: unknown[] = [];
    const listen = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listen);
    const work = Promise.reject(new Error('hairball'));
    await expect(within(AbortSignal.abort(), work)).rejects.toThrow('aborted');
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off('unhandledRejection', listen);
    expect(unhandled).toEqual([]);
  });
});

describe('subjectFacts', () => {
  it('tells the printer now and its prints', async () => {
    const facts = await subjectFacts(deps())({
      ...to(),
      subject: { type: 'printer', id: cats.luna as string },
    });
    expect(facts?.summary).toBe('printer Luna');
    expect(facts?.blocks.map(({ title }) => title)).toEqual(['Printer Luna now', 'Prints on Luna']);
    expect(facts?.blocks[0]?.text).toContain('- Luna');
  });

  it('finds nothing for a printer outside the location or without the permission', async () => {
    const subject = { type: 'printer' as const, id: cats.luna as string };
    expect(await subjectFacts(deps())({ ...to({ locationId: attic }), subject })).toBeNull();
    expect(
      await subjectFacts(deps())({ ...to({ person: person('orders.view') }), subject }),
    ).toBeNull();
    const print = { type: 'print_run' as const, id: '00000000-0000-4000-8000-000000000000' };
    expect(await subjectFacts(deps())({ ...to(), subject: print })).toBeNull();
  });
});
