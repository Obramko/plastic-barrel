import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccountRepository } from './accounts.ts';
import { LocationRepository } from './locations.ts';
import { PlaceRepository } from './places.ts';
import { type NewPrintBlock, PrintBlockRepository } from './print-blocks.ts';
import { PrinterRepository } from './printers.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let blocks: PrintBlockRepository;
let places: PlaceRepository;
let printers: PrinterRepository;
let locations: LocationRepository;
let accounts: AccountRepository;

beforeAll(async () => {
  test = await createTestDatabase();
  blocks = new PrintBlockRepository(test.db);
  places = new PlaceRepository(test.db);
  storage = await createTestFiles(test.db);
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
  locations = new LocationRepository(test.db);
  accounts = new AccountRepository(test.db, () => []);
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

const at = (time: string, day = '26') => new Date(`2026-10-${day}T${time}Z`);

const POLICY = {
  overrunMin: 0,
  preheatBeforeEndMin: 10,
  autoStartAfter: true,
  measurementsAllowed: false,
};

function farmBlock(overrides: Partial<NewPrintBlock> = {}): NewPrintBlock {
  return {
    scope: { kind: 'farm' },
    note: 'neighbours sleep',
    timing: { kind: 'once', from: at('22:00'), until: at('23:00', '27') },
    policy: POLICY,
    announce: { recipients: 'nobody', groupChats: false },
    setById: null,
    setBy: 'whiskers',
    ...overrides,
  };
}

describe('PrintBlockRepository', () => {
  it('round-trips a one-off block, with open ends', async () => {
    const whiskers = await accounts.createUser('whiskers', 'hash', []);
    const home = await locations.create({ name: 'Cat cafe', timeZone: null });
    const created = await blocks.create(
      farmBlock({
        scope: { kind: 'location', id: home.id },
        note: 'moving Tiger',
        timing: { kind: 'once', from: null, until: null },
        policy: {
          overrunMin: 30,
          preheatBeforeEndMin: 0,
          autoStartAfter: false,
          measurementsAllowed: true,
        },
        announce: { recipients: { userIds: [whiskers.id] }, groupChats: true },
        setById: whiskers.id,
      }),
      at('13:00'),
    );
    expect(created).toEqual({
      id: expect.any(String),
      scope: { kind: 'location', id: home.id },
      note: 'moving Tiger',
      timing: { kind: 'once', from: null, until: null },
      policy: {
        overrunMin: 30,
        preheatBeforeEndMin: 0,
        autoStartAfter: false,
        measurementsAllowed: true,
      },
      announce: { recipients: { userIds: [whiskers.id] }, groupChats: true },
      setById: whiskers.id,
      setBy: 'whiskers',
      createdAt: at('13:00'),
      liftedAt: null,
      liftedBy: null,
    });
    expect(await blocks.get(created.id)).toEqual(created);
    const bounded = await blocks.create(farmBlock(), at('13:00'));
    expect(bounded.timing).toEqual({ kind: 'once', from: at('22:00'), until: at('23:00', '27') });
    expect(await blocks.get(bounded.id)).toEqual(bounded);
  });

  it('round-trips a weekly block', async () => {
    const stretches = [
      { day: 1, from: '22:00', to: '07:00' },
      { day: 5, from: '23:30', to: '08:00' },
    ] as const;
    const created = await blocks.create(
      farmBlock({ timing: { kind: 'weekly', stretches: [...stretches] } }),
      at('13:00'),
    );
    expect(created.timing).toEqual({ kind: 'weekly', stretches });
    expect(await blocks.get(created.id)).toEqual(created);
    expect(await blocks.get('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('keeps the block when its author is deleted', async () => {
    const kitten = await accounts.createUser('kitten', 'hash', []);
    const created = await blocks.create(
      farmBlock({ setById: kitten.id, setBy: 'kitten' }),
      at('13:00'),
    );
    await test.db.deleteFrom('users').where('id', '=', kitten.id).execute();
    expect(await blocks.get(created.id)).toMatchObject({ setById: null, setBy: 'kitten' });
  });

  it('changes a block and says who changed it', async () => {
    const created = await blocks.create(farmBlock(), at('13:00'));
    const changed = await blocks.update(
      created.id,
      {
        note: 'planned power cut',
        timing: { kind: 'once', from: at('14:00'), until: at('16:00') },
        policy: { ...POLICY, overrunMin: 30 },
        setBy: 'mittens',
      },
      at('13:30'),
    );
    expect(changed).toMatchObject({
      id: created.id,
      note: 'planned power cut',
      timing: { kind: 'once', from: at('14:00'), until: at('16:00') },
      policy: { ...POLICY, overrunMin: 30 },
      setBy: 'mittens',
      createdAt: at('13:00'),
    });
    expect(await blocks.update(created.id, {}, at('13:40'))).toEqual(changed);
    expect(
      await blocks.update('00000000-0000-4000-8000-000000000000', { note: 'x' }, at('13:30')),
    ).toBeNull();
  });

  it('lift keeps the row', async () => {
    const created = await blocks.create(farmBlock({ note: 'planned power cut' }), at('13:00'));
    const lifted = await blocks.lift(created.id, 'mittens', at('15:00'));
    expect(lifted).toMatchObject({ id: created.id, liftedAt: at('15:00'), liftedBy: 'mittens' });
    expect(await blocks.get(created.id)).toEqual(lifted);
    expect((await blocks.listOpen(at('15:01'))).map((block) => block.id)).not.toContain(created.id);
    expect((await blocks.history(100)).map((block) => block.id)).toContain(created.id);
    // Lifting again changes nothing; a lifted block cannot be changed either.
    expect(await blocks.lift(created.id, 'socks', at('16:00'))).toBeNull();
    expect(await blocks.update(created.id, { note: 'again' }, at('16:00'))).toBeNull();
    expect(await blocks.get(created.id)).toEqual(lifted);
  });

  it('a one-off block past its end is not open', async () => {
    const ended = await blocks.create(
      farmBlock({ timing: { kind: 'once', from: at('10:00', '20'), until: at('12:00', '20') } }),
      at('09:00', '20'),
    );
    const forever = await blocks.create(
      farmBlock({ timing: { kind: 'once', from: at('10:00', '20'), until: null } }),
      at('09:00', '20'),
    );
    const weekly = await blocks.create(
      farmBlock({
        timing: { kind: 'weekly', stretches: [{ day: 2, from: '22:00', to: '07:00' }] },
      }),
      at('09:00', '20'),
    );
    const open = (await blocks.listOpen(at('12:01', '20'))).map((block) => block.id);
    expect(open).not.toContain(ended.id);
    expect(open).toContain(forever.id);
    expect(open).toContain(weekly.id);
    expect((await blocks.listOpen(at('11:59', '20'))).map((block) => block.id)).toContain(ended.id);
    // At its end it is over.
    expect((await blocks.listOpen(at('12:00', '20'))).map((block) => block.id)).not.toContain(
      ended.id,
    );
    expect((await blocks.history(1000)).map((block) => block.id)).toContain(ended.id);
  });

  it('lists the history newest first, lifted blocks included', async () => {
    const first = await blocks.create(farmBlock({ note: 'first' }), at('08:00', '28'));
    const second = await blocks.create(farmBlock({ note: 'second' }), at('09:00', '28'));
    await blocks.lift(first.id, 'whiskers', at('10:00', '28'));
    const history = await blocks.history(1000);
    const ids = history.map((block) => block.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    expect(await blocks.history(1)).toHaveLength(1);
    expect((await blocks.history(1))[0]?.createdAt).toEqual(history[0]?.createdAt);
  });
});

describe('deleting what a block names', () => {
  it('a place with an open block cannot be deleted', async () => {
    const shelf = await places.create({ name: 'Cat tree', kind: 'rack', rows: 1, columns: 1 });
    const block = await blocks.create(
      farmBlock({ scope: { kind: 'place', id: shelf.id } }),
      at('13:00'),
    );
    await expect(places.delete(shelf.id, at('14:00'))).rejects.toMatchObject({
      code: 'has_blocks',
    });
    expect(await places.get(shelf.id)).not.toBeNull();
    await blocks.lift(block.id, 'whiskers', at('14:30'));
    expect(await places.delete(shelf.id, at('15:00'))).toBe(true);
  });

  it('a block that has run out does not stop a place from being deleted', async () => {
    const shelf = await places.create({ name: 'Sofa', kind: 'table', rows: 1, columns: 1 });
    await blocks.create(
      farmBlock({
        scope: { kind: 'place', id: shelf.id },
        timing: { kind: 'once', from: at('10:00'), until: at('12:00') },
      }),
      at('09:00'),
    );
    expect(await places.delete(shelf.id, at('13:00'))).toBe(true);
  });

  it('a printer with an open block cannot be deleted', async () => {
    const tiger = await printers.create({
      name: 'Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
    });
    await printers.archive(tiger.id, { at: at('12:30') });
    await blocks.create(
      farmBlock({
        scope: { kind: 'printer', id: tiger.id },
        note: 'moving Tiger',
        timing: { kind: 'weekly', stretches: [{ day: 3, from: '10:00', to: '12:00' }] },
      }),
      at('13:00'),
    );
    await expect(printers.deleteArchived(tiger.id, at('14:00'))).rejects.toMatchObject({
      code: 'has_blocks',
    });
    expect(await printers.getArchived(tiger.id)).not.toBeNull();
  });

  it('a lifted block no longer stops a deletion', async () => {
    const luna = await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://luna.local',
      apiKey: null,
    });
    await printers.archive(luna.id, { at: at('12:30') });
    const block = await blocks.create(
      farmBlock({ scope: { kind: 'printer', id: luna.id } }),
      at('13:00'),
    );
    await expect(printers.deleteArchived(luna.id, at('14:00'))).rejects.toMatchObject({
      code: 'has_blocks',
    });
    await blocks.lift(block.id, 'whiskers', at('14:30'));
    expect(await printers.deleteArchived(luna.id, at('15:00'))).toBe('deleted');
    // The row stays in the history, pointing at nothing.
    expect(await blocks.get(block.id)).toMatchObject({ liftedBy: 'whiskers' });
  });

  it('a block on other printers does not matter', async () => {
    const nala = await printers.create({
      name: 'Nala',
      adapter: 'moonraker',
      baseUrl: 'http://nala.local',
      apiKey: null,
    });
    const smokey = await printers.create({
      name: 'Smokey',
      adapter: 'moonraker',
      baseUrl: 'http://smokey.local',
      apiKey: null,
    });
    await blocks.create(farmBlock({ scope: { kind: 'printer', id: smokey.id } }), at('13:00'));
    await blocks.create(farmBlock(), at('13:00'));
    await printers.archive(nala.id, { at: at('13:30') });
    expect(await printers.deleteArchived(nala.id, at('14:00'))).toBe('deleted');
  });

  it('deleting a location lifts the blocks on it, and only those', async () => {
    const shed = await locations.create({ name: 'Shed', timeZone: null });
    const attic = await locations.create({ name: 'Attic', timeZone: null });
    const onShed = await blocks.create(
      farmBlock({ scope: { kind: 'location', id: shed.id } }),
      at('13:00'),
    );
    const onAttic = await blocks.create(
      farmBlock({ scope: { kind: 'location', id: attic.id } }),
      at('13:00'),
    );
    await locations.remove(shed.id, at('14:00'));
    expect(await blocks.get(onShed.id)).toMatchObject({
      liftedAt: at('14:00'),
      liftedBy: 'system',
    });
    expect(await blocks.get(onAttic.id)).toMatchObject({ liftedAt: null, liftedBy: null });
  });
});
