import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { type HeaterActionInput, HeaterActionRepository } from './heater-actions.ts';
import { PrintRunRepository } from './print-runs.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let actions: HeaterActionRepository;
let printers: PrinterRepository;
let mittens: string;
let ann: string;

const at = (time: string) => new Date(`2026-11-14T${time}:00Z`);

function preheat(change: Partial<HeaterActionInput> = {}): HeaterActionInput {
  return {
    printerId: mittens,
    printerName: 'Mittens',
    runId: null,
    heater: 'heater_bed',
    heaterKind: 'bed',
    purpose: 'preheat',
    userId: null,
    via: null,
    foundC: 0,
    setC: 60,
    actualC: 22,
    setAt: at('08:00'),
    ...change,
  };
}

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  actions = new HeaterActionRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  mittens = (
    await printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://cat.local',
      apiKey: null,
    })
  ).id;
  ann = (await new AccountRepository(test.db, () => []).createUser('ann', 'purr-purr-purr', [])).id;
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

describe('HeaterActionRepository', () => {
  it('records the heat of a controlled bed measurement under its own purpose', async () => {
    const row = await actions.record(preheat({ purpose: 'bed_measurement', setAt: at('03:00') }));
    expect(await actions.get(row.id)).toMatchObject({ purpose: 'bed_measurement', setC: 60 });
    await actions.end(row.id, at('03:05'), 'reached');
  });

  it('records a command with its numbers, and it is open until it ends', async () => {
    const row = await actions.record(preheat());
    expect(row).toMatchObject({
      printerId: mittens,
      heater: 'heater_bed',
      heaterKind: 'bed',
      purpose: 'preheat',
      foundC: 0,
      setC: 60,
      actualC: 22,
      userId: null,
      via: null,
      reachedAt: null,
      endedAt: null,
      endReason: null,
    });
    expect((await actions.open()).map((open) => open.id)).toContain(row.id);
    await actions.reached(row.id, at('08:04'));
    await actions.end(row.id, at('08:04'), 'reached');
    expect((await actions.open()).map((open) => open.id)).not.toContain(row.id);
    expect(await actions.get(row.id)).toMatchObject({
      reachedAt: at('08:04'),
      endedAt: at('08:04'),
      endReason: 'reached',
    });
  });

  it('keeps a person and the channel', async () => {
    const row = await actions.record(
      preheat({ purpose: 'person', userId: ann, via: 'web', foundC: 60, setC: 0, actualC: 58.4 }),
    );
    expect(row).toMatchObject({ userId: ann, via: 'web', actualC: 58.4 });
  });

  it('a command that ends as it is sent is never open', async () => {
    const row = await actions.record(preheat({ setC: 0, foundC: 60, endedAt: at('08:00') }));
    expect(row).toMatchObject({ endedAt: at('08:00'), endReason: null, reachedAt: null });
    expect((await actions.open()).map((open) => open.id)).not.toContain(row.id);
  });

  it('lists the visit heats not taken back yet, whether or not they reached their target', async () => {
    const nozzle = { heater: 'extruder', heaterKind: 'nozzle' as const, foundC: 0, actualC: 30 };
    const reached = await actions.record(
      preheat({ ...nozzle, purpose: 'visit_prep', setC: 220, setAt: at('10:00') }),
    );
    await actions.end(reached.id, at('10:02'), 'reached');
    const second = await actions.record(
      preheat({
        ...nozzle,
        heater: 'extruder1',
        purpose: 'visit_prep',
        setC: 230,
        setAt: at('10:00'),
      }),
    );
    // Taken back: a later take_back row of the same heater.
    await actions.record(
      preheat({
        ...nozzle,
        heater: 'extruder1',
        purpose: 'take_back',
        foundC: 230,
        setC: 0,
        setAt: at('10:20'),
        endedAt: at('10:20'),
      }),
    );
    // Older than asked for.
    await actions.record(
      preheat({ ...nozzle, purpose: 'visit_prep', setC: 215, setAt: at('06:00') }),
    );
    // A person's command is no visit heat.
    await actions.record(preheat({ ...nozzle, purpose: 'person', setC: 240, setAt: at('10:05') }));

    const heats = await actions.prepHeats(at('09:00'));
    expect(heats.map((heat) => heat.id)).toEqual([reached.id]);
    expect(heats.map((heat) => heat.id)).not.toContain(second.id);
  });

  it('finds the beds a wait left on: heated with no run open, and nothing said since', async () => {
    const cat = async (name: string) =>
      (
        await printers.create({
          name,
          adapter: 'moonraker',
          baseUrl: 'http://cat.local',
          apiKey: null,
        })
      ).id;
    const [ginger, luna, socks, tiger] = [
      await cat('Ginger'),
      await cat('Luna'),
      await cat('Socks'),
      await cat('Tiger'),
    ];
    const heated = (printerId: string, change: Partial<HeaterActionInput> = {}) =>
      actions.record(preheat({ printerId, setAt: at('12:00'), ...change }));
    // Ginger waits; its bed has two zones, and its nozzle went off as the wait began.
    await heated(ginger);
    await heated(ginger, { heater: 'heater_generic inner_bed', setC: 55 });
    await heated(ginger, { heater: 'extruder', heaterKind: 'nozzle', foundC: 150, setC: 0 });
    // Luna's wait ended and the farm switched the bed off.
    await heated(luna);
    await heated(luna, { purpose: 'start_cancelled', setC: 0, setAt: at('12:05') });
    // Socks heats for a start of its own, whose run is open.
    await new PrintRunRepository(test.db).create({
      printerId: socks,
      printerName: 'Socks',
      versionId: null,
      source: 'manager',
      startedBy: null,
      path: null,
      state: 'preheating',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: at('11:59'),
    });
    await heated(socks);
    // A person heats Tiger.
    await heated(tiger, { purpose: 'person' });
    expect(await actions.waitHeats(at('11:00'))).toEqual([{ printerId: ginger, bedTempC: 60 }]);
    expect(await actions.waitHeats(at('12:01'))).toEqual([]);
  });
});
