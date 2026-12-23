import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Principal } from './auth/plugin.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let tiger: { id: string; sim: MoonrakerSim };
let socks: string;

const person = (permissions: string[]): Principal => ({
  userId: socks,
  username: 'socks',
  roles: [],
  permissions: new Set(permissions),
  via: 'session',
  actsVia: 'bot',
  tokenName: null,
  tokenId: null,
  sessionHash: null,
  kiosk: null,
});

beforeAll(async () => {
  farm = await printFarm();
  socks = (await farm.t.createUser('socks', 'meow-meow', ['operator'])).id;
  tiger = await farm.addPrinter('Tiger');
  tiger.sim.files.put('wand.gcode', new Uint8Array(1));
  tiger.sim.startPrint('wand.gcode');
  await until('printing', () => farm.t.farm.view(tiger.id)?.snapshot.job.state === 'printing');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

it('refuses what the person may not do, in the words of the route', async () => {
  const answer = await farm.t.app.actAs(person(['printers.view']), {
    method: 'POST',
    url: `/api/printers/${tiger.id}/pause`,
  });
  expect(answer).toMatchObject({ status: 403, body: { code: 'missing_permission' } });
  expect(farm.t.farm.view(tiger.id)?.snapshot.job.state).toBe('printing');
});

it('does the rest as that person, and the log says it came from the bot', async () => {
  const by = person(['printers.view', 'prints.pause']);
  const url = `/api/printers/${tiger.id}/pause`;
  expect(await farm.t.app.actAs(by, { method: 'POST', url })).toEqual({ status: 204, body: null });
  await until('paused', () => farm.t.farm.view(tiger.id)?.snapshot.job.state === 'paused');
  const log = await farm.t.app.readAs(by, `/api/printers/${tiger.id}/log`);
  expect(log.body).toContainEqual(
    expect.objectContaining({ condition: 'print_paused', subject: 'socks', via: 'bot' }),
  );
});

it('sends a body', async () => {
  const answer = await farm.t.app.actAs(person(['orders.manage']), {
    method: 'POST',
    url: '/api/orders',
    body: { nonsense: true },
  });
  expect(answer).toMatchObject({ status: 400, body: { code: 'invalid_request' } });
});

it('lets nobody in by the header alone', async () => {
  const answer = await farm.t.app.inject({
    method: 'POST',
    url: `/api/printers/${tiger.id}/pause`,
    headers: { 'x-pb-reader': socks },
  });
  expect(answer.statusCode).toBe(401);
});
