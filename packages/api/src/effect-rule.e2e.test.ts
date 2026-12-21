import { SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * Filament effects on the simulator: Mittens has a matte black spool, and a row's colour rule says
 * which effects it takes.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let admin: string;
let mittens: string;

async function send(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) {
  const answer = await farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });
  expect(answer.statusCode, answer.body).toBeLessThan(300);
  return answer.body === '' ? null : answer.json();
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Matte Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '1A1A1A',
      },
    ],
    spools: [
      { id: 1, filamentId: 1, remainingG: 900, initialG: 1000, registered: '2026-10-01T10:00:00Z' },
    ],
  }).start();
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  await send('POST', '/api/external-services', {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  await farm.t.colours.linkProfile(farm.pla, ['1']);
  mittens = (
    await farm.addPrinter('Mittens', {}, undefined, undefined, {
      spoolman: spoolman.asPrinterSpoolman(1),
    })
  ).id;
  await until('the spool', () => farm.t.farm.view(mittens)?.spool?.id === '1');
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('a colour rule with effects in the scheduler', () => {
  it('passes a row for glow over on a matte spool, and starts it once any effect will do', async () => {
    const effects = await farm.t.effects.list();
    const effect = (builtin: string) => effects.find((one) => one.builtin === builtin)?.id ?? '';
    await send('PUT', '/api/filaments/1/effect', { effectId: effect('matte') });
    const plate = await farm.plateOf('Wand handles x4');
    const queue = (await farm.t.queues.forPrinter(mittens)).location.find(
      (one) => one.preset === 'manual',
    );
    const roleId = (await farm.t.parts.list()).find((part) => part.id === farm.handle)?.roles[0]
      ?.id;
    const rules = (accepted: string[] | null) => ({
      [farm.handle]: [{ roleId, materials: null, mode: 'any', values: [], effects: accepted }],
    });
    const next = async () =>
      (await send('GET', `/api/printers/${mittens}/next-row?asIfOn=true`)).decision;
    const row = await farm.t.queues.addRow(
      queue?.id ?? '',
      {
        plateIds: [plate.id],
        targets: { [farm.handle]: 4 },
        rules: rules([effect('glow')]) as never,
      },
      { newAt: 1 },
    );
    await farm.t.farm.setMode(mittens, 'auto');
    expect((await next())?.start ?? null).toBeNull();

    // An ordinary filament is a different thing from a matte one.
    await send('PATCH', `/api/queue-rows/${row.id}`, { rules: rules(['ordinary']) });
    expect((await next())?.start ?? null).toBeNull();

    await send('PATCH', `/api/queue-rows/${row.id}`, { rules: rules([effect('matte')]) });
    expect((await next()).start).toMatchObject({ rowId: row.id });

    await send('PATCH', `/api/queue-rows/${row.id}`, { rules: rules([effect('glow')]) });
    await send('PUT', '/api/scheduler/mode', { mode: 'on' });
    await until(
      'a decision run',
      async () => (await send('GET', '/api/scheduler/decisions')).at !== null,
    );
    expect(await farm.t.runs.open(mittens)).toBeNull();

    await send('PATCH', `/api/queue-rows/${row.id}`, { rules: rules(null) });
    await until('the print', async () => (await farm.t.runs.open(mittens)) !== null);
    expect((await farm.t.runs.open(mittens))?.rowId).toBe(row.id);
  });
});
