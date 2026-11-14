import { randomBytes } from 'node:crypto';
import { FakeClock, type Reservation } from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { migrateTo, migrateToLatest } from './migrations.ts';
import { OrderBookStore } from './order-book-store.ts';
import { OrderRepository } from './orders.ts';
import { PlateRepository } from './plates.ts';
import { PrinterRepository } from './printers.ts';
import { ReservationRepository } from './reservations.ts';
import {
  createTestDatabase,
  createTestFiles,
  type SeededCatalog,
  seedCatalog,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let seeded: SeededCatalog;
let reservations: ReservationRepository;
let printers: PrinterRepository;
let accounts: AccountRepository;
let versionId: string;
let orderId: string;

const at = (time: string) => new Date(`2026-11-14T${time}Z`);

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  seeded = await seedCatalog(test.db, storage.files);
  reservations = new ReservationRepository(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  accounts = new AccountRepository(test.db, () => []);
  const plate = await new PlateRepository(test.db).get(seeded.plates.handles);
  versionId = plate?.versions[0]?.id ?? '';
  const orders = new OrderRepository(
    test.db,
    new OrderBookStore(test.db, { clock: new FakeClock(at('08:00:00')) }),
  );
  orderId = (
    await orders.create(
      {
        name: 'Cat wands',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 8 },
        batchSize: 8,
        parts: [],
      },
      { userId: null },
    )
  ).order.id;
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

/** Four wand handles for the cat wands, heating at ten and printing at a quarter past. */
function handles(printerId: string, changes: Partial<Reservation> = {}): Reservation {
  return {
    printerId,
    plateId: seeded.plates.handles,
    versionId,
    orderId,
    allocation: [{ orderId, parts: { [seeded.parts.handle]: 4 } }],
    heatAt: at('10:00:00'),
    printAt: at('10:15:00'),
    endsAt: at('13:30:00'),
    awaitsConfirmation: false,
    confirmedAt: null,
    confirmedById: null,
    confirmedBy: null,
    frozen: false,
    preheatSentAt: null,
    decision: { rule: 'priority', heatAt: at('10:00:00').toISOString() },
    createdAt: at('09:00:00'),
    ...changes,
  };
}

describe('ReservationRepository', () => {
  it('keeps a reservation as it was saved', async () => {
    const mittens = await printer('Mittens');
    const reservation = handles(mittens);
    await reservations.save(reservation);
    expect(await reservations.list()).toEqual([reservation]);
    await reservations.remove(mittens);
    expect(await reservations.list()).toEqual([]);
  });

  it('keeps one reservation per printer: a new one replaces the old', async () => {
    const whiskers = await printer('Whiskers');
    const tiger = await printer('Tiger');
    await reservations.save(handles(whiskers));
    await reservations.save(handles(tiger));
    const later = handles(whiskers, {
      heatAt: at('11:00:00'),
      printAt: at('11:15:00'),
      endsAt: at('14:30:00'),
      awaitsConfirmation: true,
      createdAt: at('10:30:00'),
    });
    await reservations.save(later);
    const listed = await reservations.list();
    expect(listed.filter((r) => r.printerId === whiskers)).toEqual([later]);
    expect(listed.filter((r) => r.printerId === tiger)).toHaveLength(1);
    await reservations.remove(whiskers);
    await reservations.remove(tiger);
  });

  it('deleting the printer deletes its reservation', async () => {
    const socks = await printer('Socks');
    await reservations.save(handles(socks));
    await test.db.deleteFrom('printers').where('id', '=', socks).execute();
    expect(await reservations.list()).toEqual([]);
  });

  it('records when pre-heat was sent', async () => {
    const luna = await printer('Luna');
    await reservations.save(handles(luna));
    const sent = await reservations.markPreheatSent(luna, at('10:00:05'));
    expect(sent).toEqual(handles(luna, { preheatSentAt: at('10:00:05') }));
    expect(await reservations.list()).toEqual([sent]);
    expect(
      await reservations.markPreheatSent('00000000-0000-4000-8000-000000000000', at('10:01:00')),
    ).toBeNull();
    await reservations.remove(luna);
  });

  it('confirming freezes the plate and names who confirmed', async () => {
    const pounce = await printer('Pounce');
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    await reservations.save(handles(pounce, { awaitsConfirmation: true }));
    const confirmed = await reservations.markConfirmed(pounce, at('09:30:00'), {
      userId: whiskers.id,
      username: 'whiskers',
    });
    const done = {
      awaitsConfirmation: true,
      confirmedAt: at('09:30:00'),
      confirmedById: whiskers.id,
      confirmedBy: 'whiskers',
      frozen: true,
    };
    expect(confirmed).toEqual(handles(pounce, done));
    // The name stays when the account goes.
    await test.db.deleteFrom('users').where('id', '=', whiskers.id).execute();
    expect(await reservations.list()).toEqual([handles(pounce, { ...done, confirmedById: null })]);
    await reservations.remove(pounce);
  });
});

describe('migration 0090', () => {
  it('migrates down, dropping the reservations, and up again', async () => {
    const own = await createTestDatabase();
    try {
      const tables = async () =>
        (
          await sql<{ name: string }>`
            select table_name as name from information_schema.tables
            where table_name = 'scheduler_reservations'`.execute(own.db)
        ).rows;
      expect(await tables()).toHaveLength(1);
      await migrateTo(own.db, '0089-print-run-filament-curve');
      expect(await tables()).toEqual([]);
      await migrateToLatest(own.db);
      expect(await tables()).toHaveLength(1);
    } finally {
      await own.drop();
    }
  });
});
