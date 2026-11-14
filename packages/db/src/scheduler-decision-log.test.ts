import { randomBytes, randomUUID } from 'node:crypto';
import type { LoggedDecision } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrinterRepository } from './printers.ts';
import { SchedulerDecisionLogRepository } from './scheduler-decision-log.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let log: SchedulerDecisionLogRepository;
let printers: PrinterRepository;

const at = (time: string) => new Date(`2026-11-14T${time}Z`);
const plateId = randomUUID();

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  log = new SchedulerDecisionLogRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function printer(name: string): Promise<string> {
  const created = await printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: `http://${name.toLowerCase()}.local`,
    apiKey: null,
  });
  return created.id;
}

function entry(printerId: string, changes: Partial<LoggedDecision> = {}): LoggedDecision {
  return {
    printerId,
    decidedAt: at('10:00:00'),
    mode: 'shadow',
    kind: 'start',
    reason: 'priority',
    plateId,
    versionId: randomUUID(),
    orderId: randomUUID(),
    heatAt: at('10:00:00'),
    printAt: at('10:10:00'),
    endsAt: at('12:10:00'),
    awaitsConfirmation: false,
    explanation: ['Luna: Wand handles x4 (Cat wands, priority 1.1), pre-heat at 10:00'],
    ...changes,
  };
}

describe('SchedulerDecisionLogRepository', () => {
  it('appends entries and reads them back newest first', async () => {
    const luna = await printer('Luna');
    const first = entry(luna);
    const second = entry(luna, {
      decidedAt: at('10:05:00'),
      kind: 'none',
      reason: 'busy',
      plateId: null,
      versionId: null,
      orderId: null,
      heatAt: null,
      printAt: null,
      endsAt: null,
      explanation: [],
    });
    await log.append([first]);
    await log.append([second]);
    expect(await log.list({ printerId: luna, limit: 10 })).toEqual([second, first]);
  });

  it('latest gives the newest entry of each printer', async () => {
    const mittens = await printer('Mittens');
    const socks = await printer('Socks');
    await log.append([entry(mittens), entry(socks)]);
    const newer = entry(mittens, { decidedAt: at('11:00:00'), reason: 'idle_swap' });
    await log.append([newer]);
    const latest = await log.latest();
    expect(latest.find((e) => e.printerId === mittens)).toEqual(newer);
    expect(latest.find((e) => e.printerId === socks)?.decidedAt).toEqual(at('10:00:00'));
  });

  it('lists by time and limit', async () => {
    const tiger = await printer('Tiger');
    await log.append([
      entry(tiger, { decidedAt: at('09:00:00') }),
      entry(tiger, { decidedAt: at('13:00:00') }),
      entry(tiger, { decidedAt: at('14:00:00') }),
    ]);
    const window = await log.list({
      printerId: tiger,
      from: at('10:00:00'),
      to: at('14:00:00'),
      limit: 10,
    });
    expect(window.map((e) => e.decidedAt)).toEqual([at('13:00:00')]);
    expect(await log.list({ printerId: tiger, limit: 1 })).toHaveLength(1);
  });

  it('skips entries of a printer that is gone', async () => {
    const ginger = await printer('Ginger');
    await log.append([entry(ginger), entry(randomUUID())]);
    expect(await log.list({ printerId: ginger, limit: 10 })).toHaveLength(1);
  });

  it('prunes entries decided before a moment', async () => {
    const nala = await printer('Nala');
    await log.append([
      entry(nala, { decidedAt: at('01:00:00') }),
      entry(nala, { decidedAt: at('20:00:00') }),
    ]);
    expect(await log.prune(at('02:00:00'))).toBeGreaterThanOrEqual(1);
    expect((await log.list({ printerId: nala, limit: 10 })).map((e) => e.decidedAt)).toEqual([
      at('20:00:00'),
    ]);
  });

  it('deleting a printer deletes its entries', async () => {
    const pumpkin = await printer('Pumpkin');
    await log.append([entry(pumpkin)]);
    await test.db.deleteFrom('printers').where('id', '=', pumpkin).execute();
    expect(await log.list({ printerId: pumpkin, limit: 10 })).toEqual([]);
  });
});

describe('person picks', () => {
  it('keeps who picked which plate and whether it was the scheduler’s', async () => {
    const luna = await printer('LunaPicks');
    const other = randomUUID();
    await log.appendPick({
      printerId: luna,
      pickedAt: at('10:05:00'),
      by: { userId: randomUUID(), username: 'whiskers' },
      kind: 'switch',
      plateId: other,
      schedulerPlateId: plateId,
      matched: false,
    });
    expect(await log.picks({ printerId: luna, limit: 10 })).toMatchObject([
      {
        printerId: luna,
        pickedAt: at('10:05:00'),
        by: { username: 'whiskers' },
        kind: 'switch',
        plateId: other,
        schedulerPlateId: plateId,
        matched: false,
      },
    ]);
  });

  it('prunes old picks with the old decisions', async () => {
    const tiger = await printer('TigerPicks');
    await log.appendPick({
      printerId: tiger,
      pickedAt: at('01:00:00'),
      by: { userId: randomUUID(), username: 'whiskers' },
      kind: 'confirm',
      plateId,
      schedulerPlateId: plateId,
      matched: true,
    });
    await log.prune(at('02:00:00'));
    expect(await log.picks({ printerId: tiger, limit: 10 })).toEqual([]);
  });
});
