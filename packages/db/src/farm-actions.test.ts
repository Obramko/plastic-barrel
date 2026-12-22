import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { FarmActionRepository } from './farm-actions.ts';
import { LocationRepository } from './locations.ts';
import { type NewRun, PrintRunRepository } from './print-runs.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let actions: FarmActionRepository;
let runs: PrintRunRepository;
let printers: PrinterRepository;
let farm: string;
let annex: string;
let ann: string;
let bob: string;

const at = (time: string) => new Date(`2026-11-14T${time}Z`);

beforeAll(async () => {
  test = await createTestDatabase();
  actions = new FarmActionRepository(test.db);
  runs = new PrintRunRepository(test.db);
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  const accounts = new AccountRepository(test.db, () => []);
  ann = (await accounts.createUser('ann', 'hash', [])).id;
  bob = (await accounts.createUser('bob', 'hash', [])).id;
  const locations = new LocationRepository(test.db);
  farm = (await locations.default()).id;
  annex = (await locations.create({ name: 'Annex', timeZone: null })).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function printer(name: string): Promise<string> {
  const created = await printers.create({
    name,
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: null,
  });
  return created.id;
}

function run(printerId: string, time: string): NewRun {
  return {
    printerId,
    printerName: 'Mittens',
    versionId: null,
    source: 'external',
    startedBy: null,
    path: 'laser-mouse.gcode',
    state: 'printing',
    yields: {},
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: at(time),
  };
}

describe('FarmActionRepository', () => {
  it('records an action with the person, the channel and the printer as it was', async () => {
    const mittens = await printer('Mittens');
    const recorded = await actions.record({
      kind: 'plate_cleared',
      printerId: mittens,
      printerName: 'Mittens',
      locationId: farm,
      userId: ann,
      via: 'web',
      at: at('10:00:00'),
    });
    expect(recorded).toEqual({
      id: expect.any(String),
      kind: 'plate_cleared',
      printerId: mittens,
      printerName: 'Mittens',
      locationId: farm,
      runId: null,
      userId: ann,
      via: 'web',
      at: at('10:00:00'),
    });
  });

  it('takes the run waiting on the plate for a clear, and the open run for anything else', async () => {
    const socks = await printer('Socks');
    const done = await runs.create(run(socks, '08:00:00'));
    await runs.setState(done.id, 'ended', at('09:00:00'), { outcome: 'complete' });
    const cleared = await actions.record({
      kind: 'plate_cleared',
      printerId: socks,
      printerName: 'Socks',
      locationId: farm,
      userId: bob,
      via: 'bot',
      at: at('09:30:00'),
    });
    expect(cleared.runId).toBe(done.id);

    await test.db
      .updateTable('print_runs')
      .set({ settled_at: at('09:30:00') })
      .where('id', '=', done.id)
      .execute();
    const printing = await runs.create({ ...run(socks, '10:00:00'), startedVia: 'bot' });
    const stored = await test.db
      .selectFrom('print_runs')
      .select('started_via')
      .where('id', '=', printing.id)
      .executeTakeFirstOrThrow();
    expect(stored.started_via).toBe('bot');
    const replaced = await actions.record({
      kind: 'spool_replaced',
      printerId: socks,
      printerName: 'Socks',
      locationId: farm,
      userId: bob,
      via: 'printer',
      at: at('10:30:00'),
    });
    expect(replaced.runId).toBe(printing.id);
  });

  it('keeps the run the person named, and none for a printer without one', async () => {
    const tiger = await printer('Tiger');
    const named = await runs.create(run(tiger, '07:00:00'));
    const checked = await actions.record({
      kind: 'check_confirmed',
      printerId: tiger,
      printerName: 'Tiger',
      locationId: farm,
      runId: named.id,
      userId: ann,
      via: 'web',
      at: at('07:30:00'),
    });
    expect(checked.runId).toBe(named.id);

    const luna = await printer('Luna 2');
    const none = await actions.record({
      kind: 'check_confirmed',
      printerId: luna,
      printerName: 'Luna',
      locationId: farm,
      userId: ann,
      via: 'web',
      at: at('07:40:00'),
    });
    expect(none.runId).toBeNull();
  });

  it('since lists the location’s actions oldest first', async () => {
    const ginger = await printer('Ginger');
    const base = {
      printerId: ginger,
      printerName: 'Ginger',
      userId: ann,
      via: 'web' as const,
    };
    const late = await actions.record({
      ...base,
      kind: 'plate_cleared',
      locationId: annex,
      at: at('12:00:00'),
    });
    const early = await actions.record({
      ...base,
      kind: 'check_confirmed',
      locationId: annex,
      at: at('11:00:00'),
    });
    await actions.record({ ...base, kind: 'plate_cleared', locationId: annex, at: at('09:00:00') });

    expect(await actions.since(annex, at('10:00:00'))).toEqual([early, late]);
  });

  it('lastBy answers the person’s latest action at the location', async () => {
    const whiskers = await printer('Whiskers');
    const base = { printerId: whiskers, printerName: 'Whiskers', via: 'bot' as const };
    await actions.record({
      ...base,
      kind: 'plate_cleared',
      locationId: annex,
      userId: bob,
      at: at('13:00:00'),
    });
    const latest = await actions.record({
      ...base,
      kind: 'check_confirmed',
      locationId: annex,
      userId: bob,
      at: at('14:00:00'),
    });
    await actions.record({
      ...base,
      kind: 'plate_cleared',
      locationId: farm,
      userId: bob,
      at: at('15:00:00'),
    });

    expect(await actions.lastBy(bob, annex)).toEqual(latest);
    const nobody = await new AccountRepository(test.db, () => []).createUser('smokey', 'h', []);
    expect(await actions.lastBy(nobody.id, annex)).toBeNull();
  });

  it('keeps the action when its printer is deleted', async () => {
    const smokey = await printer('Smokey');
    const kept = await actions.record({
      kind: 'spool_replaced',
      printerId: smokey,
      printerName: 'Smokey',
      locationId: farm,
      userId: null,
      via: 'printer',
      at: at('16:00:00'),
    });
    await test.db.deleteFrom('printers').where('id', '=', smokey).execute();
    const row = await test.db
      .selectFrom('farm_actions')
      .selectAll()
      .where('id', '=', kept.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ printer_id: null, printer_name: 'Smokey' });
  });

  it('says who cleared a run’s plate and who confirmed a check, by printer', async () => {
    const luna = await printer('Luna');
    const act = (kind: 'plate_cleared' | 'check_confirmed', time: string, userId: string | null) =>
      actions.record({
        kind,
        printerId: luna,
        printerName: 'Luna',
        // The printer stood elsewhere then.
        locationId: annex,
        userId,
        via: 'web',
        at: at(time),
      });
    const first = await runs.create(run(luna, '05:00:00'));
    await runs.setState(first.id, 'ended', at('06:00:00'), { outcome: 'complete' });
    await act('plate_cleared', '06:30:00', bob);
    await act('check_confirmed', '06:31:00', ann);
    await act('check_confirmed', '12:00:00', null);
    expect(await actions.clearsOf([first.id])).toEqual(
      new Map([[first.id, { at: at('06:30:00'), by: 'bob' }]]),
    );
    expect(await actions.clearsOf([])).toEqual(new Map());
    expect(await actions.checksConfirmed([luna], at('06:00:00'), at('07:00:00'))).toEqual([
      { printerId: luna, at: at('06:31:00'), by: 'ann' },
    ]);
  });
});
