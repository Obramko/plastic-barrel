import type { SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let plate: SchedulerPlate;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
  plate = await farm.plateOf('Wand handles x4');
});

afterAll(async () => {
  await farm?.close();
});

function send(
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
}

interface Forecast {
  orderId: string;
  at: string | null;
  noEnd: string | null;
  late: boolean;
  dates: Array<{ deadline: string | null; at: string | null; late: boolean }>;
}

describe('the forecast of an order with several dates', () => {
  it('waits for the running plate, then for the planned ones, date by date', async () => {
    const whiskers = await farm.addPrinter('Whiskers');
    const walk = await farm.t.queues.forPrinter(whiskers.id);
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    if (manual === undefined) throw new Error('No Manual queue');
    const now = farm.t.clock.now().getTime();
    const inHours = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
    // Twelve handles, four a plate of an hour: 4 in three minutes, 4 more in a day, the rest open.
    const created = await send('POST', '/api/orders', {
      name: 'Handles by dates',
      deadline: null,
      earlier: [
        { deadline: inHours(0.05), quantity: 4 },
        { deadline: inHours(24), quantity: 4 },
      ],
      target: { kind: 'part', partId: farm.handle, count: 12 },
      parts: [],
    });
    const orderId = created.json().id as string;
    await farm.t.queues.addRow(
      manual.id,
      { orderId, plateIds: [plate.id], targets: { [farm.handle]: null }, rules: {} },
      { newAt: 1 },
    );
    await farm.t.farm.setMode(whiskers.id, 'auto');
    expect((await send('PUT', '/api/scheduler/mode', { mode: 'on' })).statusCode).toBe(200);
    // The plate's filament profile is linked to no filament, so the start waits for a person.
    await until(
      'the start to wait',
      async () =>
        (await send('GET', '/api/scheduler/decisions')).json().decisions[0]?.outcome === 'waiting',
    );
    await send('POST', `/api/printers/${whiskers.id}/start-confirmation`, {});
    await until('the first plate to print', async () => {
      const order = (await send('GET', `/api/orders/${orderId}`)).json();
      return order.needs[0].printing === 4;
    });

    let forecast: Forecast | undefined;
    await until('the forecast of the order', async () => {
      const all = (await send('GET', '/api/orders/forecast')).json() as Forecast[];
      forecast = all.find((one) => one.orderId === orderId);
      return forecast?.dates.length === 3;
    });
    const [first, second, rest] = forecast?.dates ?? [];
    // The first date has its plate on the bed and is missed by the hour it prints.
    expect(first?.late).toBe(true);
    expect(second?.late).toBe(false);
    expect(rest).toMatchObject({ deadline: null, late: false });
    expect(forecast?.late).toBe(true);
    const ends = [first, second, rest].map((date) => Date.parse(date?.at ?? ''));
    expect(ends[0]).toBeGreaterThan(now);
    expect(ends[1]).toBeGreaterThan((ends[0] ?? 0) + 3000_000);
    expect(ends[2]).toBeGreaterThan((ends[1] ?? 0) + 3000_000);
    expect(forecast?.at).toBe(rest?.at);
  });

  it('stays late because of a cap while the last plate up to it prints', async () => {
    const mittens = await farm.addPrinter('Mittens');
    const manual = (await farm.t.queues.forPrinter(mittens.id)).location.find(
      (queue) => queue.preset === 'manual',
    );
    if (manual === undefined) throw new Error('No Manual queue');
    // Eight handles are due in a day, and the queue may make four of them: one plate.
    const created = await send('POST', '/api/orders', {
      name: 'Half of the handles',
      deadline: new Date(farm.t.clock.now().getTime() + 24 * 3_600_000).toISOString(),
      target: { kind: 'part', partId: farm.handle, count: 8 },
      parts: [],
    });
    const orderId = created.json().id as string;
    await farm.t.queues.addRow(
      manual.id,
      { orderId, plateIds: [plate.id], targets: { [farm.handle]: 4 }, rules: {} },
      { newAt: 1 },
    );
    const forecast = async () => {
      const all = (await send('GET', '/api/orders/forecast')).json() as Forecast[];
      return all.find((one) => one.orderId === orderId);
    };
    const late = { at: null, noEnd: 'caps', late: true };
    await farm.t.farm.setMode(mittens.id, 'auto');
    await until('the start on Mittens to wait', async () =>
      (await send('GET', '/api/scheduler/decisions'))
        .json()
        .decisions.some(
          (one: { printerId: string; outcome: string }) =>
            one.printerId === mittens.id && one.outcome === 'waiting',
        ),
    );
    await send('POST', `/api/printers/${mittens.id}/start-confirmation`, {});
    await until('the only plate to print', async () => {
      const order = (await send('GET', `/api/orders/${orderId}`)).json();
      return order.needs[0].printing === 4;
    });
    expect(await forecast()).toMatchObject(late);
  });

  it('follows a pause of the queue and its lifting within the same minute', async () => {
    const orders = (await send('GET', '/api/orders')).json() as { id: string; name: string }[];
    const orderId = orders.find((one) => one.name === 'Handles by dates')?.id;
    const [printer] = (await send('GET', '/api/printers')).json() as { id: string }[];
    const walk = await farm.t.queues.forPrinter(printer?.id ?? '');
    const manual = walk.location.find((queue) => queue.preset === 'manual');
    const end = async () => {
      const all = (await send('GET', '/api/orders/forecast')).json() as Forecast[];
      return all.find((one) => one.orderId === orderId)?.at;
    };
    const before = await end();
    expect(before).toEqual(expect.any(String));
    const url = `/api/pauses/queue/${manual?.id}`;
    expect((await send('PUT', url, { until: null })).statusCode).toBe(200);
    expect(await end()).toBeNull();
    expect((await send('DELETE', url)).statusCode).toBeLessThan(300);
    expect(await end()).toBe(before);
  });
});
