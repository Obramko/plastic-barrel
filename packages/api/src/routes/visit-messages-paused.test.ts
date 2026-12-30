import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from '../print-test-support.ts';

/** A call about a print that ran out of filament, on the simulator: its pause rang by itself. */

const FILE = 'Laser mouse x6.gcode';
let farm: PrintFarm;
let bot: string;

const asBot = () => ({ authorization: `Bearer ${bot}` });

async function link(session: string, address: string): Promise<void> {
  const created = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: session },
    payload: { channel: 'telegram' },
  });
  const redeemed = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: asBot(),
    payload: { channel: 'telegram', address, code: created.json().code, chatKind: 'private' },
  });
  expect(redeemed.statusCode).toBe(200);
}

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  const admin = await t.login('whiskers', 'purr-purr');
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link', 'notifications.view'] },
  });
  bot = token.json().token;
  const location = (await t.locations.list())[0]?.id ?? '';
  for (const [name, address] of [
    ['ann', '4001'],
    ['bob', '4002'],
  ] as const) {
    const user = await t.createUser(name, 'meow-meow-meow', ['operator']);
    await t.schedules.setPersonSchedule(
      user.id,
      location,
      ([1, 2, 3, 4, 5, 6, 7] as const).map((day) => ({ day, from: '00:00', to: '23:59' })),
      t.clock.now(),
    );
    await link(await t.login(name, 'meow-meow-meow'), address);
  }
});

afterAll(async () => {
  await farm?.close();
});

describe('the call to a printer that ran out of filament', () => {
  it('says which chats its pause already rang', async () => {
    const { t } = farm;
    const printer = await farm.addPrinter('Tiger', {}, undefined, (sim) =>
      sim.files.put(FILE, new Uint8Array(Buffer.from('G1 X1\nG1 X2\n'))),
    );
    printer.sim.startPrint(FILE);
    const view = () => t.farm.view(printer.id);
    await until('the print', () => view()?.snapshot.job.state === 'printing');
    t.clock.advance(60_000);
    printer.sim.setFilament(false);
    await until('the runout pause', () => view()?.pauseCause === 'runout');
    const pause = async () => (await t.notifications.open(['print_paused']))[0];
    await until('its notification', async () => (await pause()) !== undefined);

    // The bot tells Ann with a sound; Bob's chat takes pauses without one.
    for (const [address, rang] of [
      ['4001', true],
      ['4002', false],
    ] as const) {
      const recorded = await t.app.inject({
        method: 'POST',
        url: '/api/channel-links/telegram/messages',
        headers: asBot(),
        payload: {
          address,
          ref: `pause-${address}`,
          shelf: 'now',
          printerIds: [printer.id],
          notificationIds: [(await pause())?.id],
          rang,
        },
      });
      expect(recorded.statusCode).toBeLessThan(300);
    }
    t.clock.advance(10 * 60_000);
    const feed = await t.app.inject({
      method: 'GET',
      url: '/api/channel-links/visit-messages?channel=telegram',
      headers: asBot(),
    });
    const calls = (feed.json() as Array<Record<string, unknown>>).map(
      ({ address, state, ring, alreadyRang }) => ({ address, state, ring, alreadyRang }),
    );
    expect(calls).toEqual([
      { address: '4001', state: 'time_to_go', ring: true, alreadyRang: true },
      { address: '4002', state: 'time_to_go', ring: true, alreadyRang: false },
    ]);
  });
});
