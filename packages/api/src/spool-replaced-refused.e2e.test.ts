import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

const KIND = 'spool_replaced_refused';

let farm: PrintFarm;
let admin: string;

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
  admin = await farm.t.login('tabby', 'purr-purr-purr');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

const notices = (printerId: string) =>
  farm.t.database.db
    .selectFrom('notifications')
    .select(['reason', 'shelf', 'closed_reason'])
    .where('printer_id', '=', printerId)
    .where('kind', '=', KIND)
    .orderBy('created_at')
    .execute();

function putFilament(printerId: string, filament: Record<string, unknown> | null) {
  return farm.t.app.inject({
    method: 'PUT',
    url: `/api/printers/${printerId}/filament`,
    cookies: { pb_session: admin },
    payload: { filament },
  });
}

describe('a spool replaced on the printer that the farm cannot record', { timeout: 20_000 }, () => {
  it('is told to the people at the farm once, and closes when they say what is loaded', async () => {
    const { id, sim } = await farm.addPrinter('Whiskers');
    let heard = 0;
    farm.t.hooks.serviceAction.tapPromise('test', async () => {
      heard += 1;
    });
    // The macro PB_SPOOL_REPLACED, or the file of the same name on the printer's screen.
    sim.emitConsole('// action:plastic_barrel_spool_replaced');
    await until('the notice', async () => (await notices(id)).length === 1);
    expect(await notices(id)).toEqual([
      { reason: 'no_filament_known', shelf: 'now', closed_reason: null },
    ]);

    // Pressed again, it says nothing new.
    sim.emitConsole('// action:plastic_barrel_spool_replaced');
    await until('the second press', () => heard === 2);
    await farm.t.farm.whenIdle();

    const entered = await putFilament(id, {
      material: 'PLA',
      colour: 'black',
      remainingG: 700,
      fullG: 1000,
    });
    expect(entered.statusCode, entered.body).toBe(200);
    await until('the notice closed', async () => (await notices(id))[0]?.closed_reason !== null);
    expect(await notices(id)).toEqual([
      { reason: 'no_filament_known', shelf: 'now', closed_reason: 'spool_replaced' },
    ]);
  });
});
