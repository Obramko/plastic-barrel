import { type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/**
 * Main design 4.5.16 on the simulator: a print runs out of filament and pauses, filament comes back
 * and the print resumes on the printer. The farm then records the spool replaced, or asks.
 */

let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let operator: string;

const FILE = 'Laser mouse x6.gcode';

const spool = (id: number, remainingG: number) => ({
  id,
  filamentId: 1,
  remainingG,
  initialG: 1000,
  registered: `2026-10-0${id}T10:00:00Z`,
});

beforeAll(async () => {
  // Spools 1 to 3 and 6 run out on the printers; 4, 5 and 7 are new.
  spoolman = await new SimSpoolmanServer({
    filaments: [
      {
        id: 1,
        name: 'Cat PLA Black',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '1A1A1A',
      },
    ],
    spools: [
      spool(1, 0),
      spool(2, 30),
      spool(3, 400),
      spool(4, 1000),
      spool(5, 1000),
      spool(6, 400),
      spool(7, 1000),
    ],
  }).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  const set = await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  expect(set.statusCode).toBeLessThan(300);
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

/** A printer with spool `activeId` on it, printing. */
async function printing(
  name: string,
  activeId: number,
): Promise<{ id: string; sim: MoonrakerSim }> {
  const printer = await farm.addPrinter(
    name,
    {},
    undefined,
    (sim) => sim.files.put(FILE, new Uint8Array(Buffer.from('G1 X1\nG1 X2\n'))),
    { spoolman: spoolman.asPrinterSpoolman(activeId) },
  );
  const view = () => farm.t.farm.view(printer.id);
  await until('the spool', () => view()?.spool?.id === String(activeId));
  printer.sim.startPrint(FILE);
  await until('the print', () => view()?.snapshot.job.state === 'printing');
  return printer;
}

/** The spool runs out and pauses the print; a person loads filament and resumes on the printer. */
async function runOutAndResume(printer: { id: string; sim: MoonrakerSim }): Promise<void> {
  const view = () => farm.t.farm.view(printer.id);
  farm.t.clock.advance(60_000);
  printer.sim.setFilament(false);
  await until('the runout pause', () => view()?.pauseCause === 'runout');
  farm.t.clock.advance(600_000);
  printer.sim.setFilament(true);
  printer.sim.resumePrint();
  await until('the print to go on', () => view()?.snapshot.job.state === 'printing');
}

/** The spools replaced on a printer, as the farm recorded them. */
async function actions(printerId: string) {
  return (await farm.t.database.db
    .selectFrom('farm_actions')
    .select(['kind', 'user_id', 'via'])
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'spool_replaced')
    .execute()) as Array<{ kind: string; user_id: string | null; via: string }>;
}

/** Why the pause notification of a printer closed; null while it is open. */
async function pauseClosing(printerId: string): Promise<string | null> {
  const row = await farm.t.database.db
    .selectFrom('notifications')
    .select('closed_reason')
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'print_paused')
    .executeTakeFirstOrThrow();
  return row.closed_reason;
}

describe('a spool replaced at a runout', () => {
  it('records the replacement by itself when the spool had 0 g left', async () => {
    const tom = await printing('Tom', 1);
    await runOutAndResume(tom);
    await until('the record', async () => (await actions(tom.id)).length > 0);
    expect(await actions(tom.id)).toEqual([
      { kind: 'spool_replaced', user_id: null, via: 'printer' },
    ]);
    expect(farm.t.farm.view(tom.id)?.spool?.id).toBe('4');
    expect(farm.t.farm.view(tom.id)?.spoolQuestion ?? null).toBeNull();
    await until(
      'the pause to say so',
      async () => (await pauseClosing(tom.id)) === 'spool_replaced_resumed',
    );
  });

  it('records it too when what was left is within the spool’s measurement error', async () => {
    // 30 g on a 1000 g spool, against 5 % of it without runout history.
    const felix = await printing('Felix', 2);
    await runOutAndResume(felix);
    await until('the record', async () => (await actions(felix.id)).length > 0);
    expect(farm.t.farm.view(felix.id)?.spool?.id).toBe('5');
    expect(await actions(felix.id)).toEqual([
      { kind: 'spool_replaced', user_id: null, via: 'printer' },
    ]);
  });

  it('asks when well more was left, and "No" closes the question', async () => {
    const garfield = await printing('Garfield', 3);
    await runOutAndResume(garfield);
    const view = () => farm.t.farm.view(garfield.id);
    await until('the question', () => (view()?.spoolQuestion ?? null) !== null);
    expect(view()?.spoolQuestion?.spoolId).toBe('3');
    expect(view()?.spool?.id).toBe('3');
    expect(await actions(garfield.id)).toEqual([]);
    const answered = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${garfield.id}/spool-kept`,
      cookies: { pb_session: operator },
    });
    expect(answered.statusCode).toBe(200);
    expect(answered.json().spoolQuestion).toBeNull();
    expect(view()?.spool?.id).toBe('3');
  });

  it('asks nothing when the person said "spool replaced" during the pause', async () => {
    const oliver = await printing('Oliver', 6);
    const view = () => farm.t.farm.view(oliver.id);
    farm.t.clock.advance(60_000);
    oliver.sim.setFilament(false);
    await until('the runout pause', () => view()?.pauseCause === 'runout');
    farm.t.clock.advance(300_000);
    const replaced = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${oliver.id}/spool-replaced`,
      cookies: { pb_session: operator },
    });
    expect(replaced.statusCode).toBe(200);
    farm.t.clock.advance(300_000);
    oliver.sim.setFilament(true);
    oliver.sim.resumePrint();
    await until('the print to go on', () => view()?.snapshot.job.state === 'printing');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(view()?.spoolQuestion ?? null).toBeNull();
    expect((await actions(oliver.id)).filter((action) => action.kind === 'spool_replaced')).toEqual(
      [{ kind: 'spool_replaced', user_id: expect.any(String), via: 'web' }],
    );
  });
});
