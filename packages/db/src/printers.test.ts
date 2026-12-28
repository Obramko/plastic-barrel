import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  FakeClock,
  initialRuntime,
  type LightDescriptor,
  rectangleBed,
} from '@plastic-barrel/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILE_GRACE_MS } from './files/index.ts';
import { IMAGE_KIND } from './images.ts';
import { LightRepository } from './lights.ts';
import { LocationRepository } from './locations.ts';
import { NotificationRepository } from './notifications.ts';
import { PlaceRepository } from './places.ts';
import { PowerSourceRepository } from './power-sources.ts';
import { PrintBlockRepository } from './print-blocks.ts';
import { PrinterFileRepository } from './printer-files.ts';
import { PrinterLogRepository } from './printer-log.ts';
import { PrinterModelRepository } from './printer-models.ts';
import { NameTakenError, PrinterRepository, PrinterRuleError } from './printers.ts';
import { QueueRepository } from './queues.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;

let storage: TestFiles;
let printers: PrinterRepository;
const clock = new FakeClock(new Date('2026-10-27T09:00:00Z'));

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db, { clock });
  printers = new PrinterRepository(test.db, randomBytes(32), storage.files);
});

afterAll(async () => {
  await test?.drop();
  await storage?.remove();
});

const now = new Date('2026-10-26T12:00:00Z');

/** Stores a picture and returns its hash. */
async function picture(...bytes: number[]): Promise<string> {
  const stored = await storage.files.put(Readable.from([Buffer.from(bytes)]), IMAGE_KIND);
  return stored.sha256;
}

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEAD = [0xff, 0xd8, 0xff];

describe('PrinterRepository', () => {
  it('creates a printer with its Manual queue and nothing else', async () => {
    const queues = new QueueRepository(test.db);
    const created = await printers.create({
      adapter: 'moonraker',
      name: 'Queue Mittens',
      baseUrl: 'http://mittens.local',
      apiKey: null,
    });
    const own = await queues.list({ kind: 'printer', id: created.id });
    expect(own.map((queue) => queue.preset)).toEqual(['manual']);
  });

  it('stores a new printer in manual mode without exposing its key', async () => {
    const rack = await new PlaceRepository(test.db).create({
      name: 'Cat tower',
      kind: 'rack',
      rows: 3,
      columns: 3,
    });
    const created = await printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local:7125',
      apiKey: 'mittens-key',
      tags: ['small'],
      placement: { placeId: rack.id, row: 2, column: 1 },
    });
    expect(created).toMatchObject({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local:7125',
      tags: ['small'],
      place: { id: rack.id, name: 'Cat tower', row: 2, column: 1 },
      mode: 'manual',
      needsCheck: null,
      everConnected: false,
      plateCleared: true,
    });
    expect(JSON.stringify(created)).not.toContain('mittens-key');
    expect((await printers.list()).map((p) => p.name)).toContain('Mittens');
    expect(await printers.getSecret(created.id)).toBe('mittens-key');
    expect(await printers.hasSecret(created.id)).toBe(true);
  });

  it('keeps a printer without a key', async () => {
    const created = await printers.create({
      name: 'Socks',
      adapter: 'moonraker',
      baseUrl: 'http://socks.local',
      apiKey: null,
    });
    expect(await printers.getSecret(created.id)).toBeNull();
    expect(await printers.hasSecret(created.id)).toBe(false);
    expect((await printers.get(created.id))?.place).toBeNull();
  });

  it('keeps the current pause across a read', async () => {
    const created = await printers.create({
      name: 'Paused Mittens',
      adapter: 'moonraker',
      baseUrl: 'http://mittens.local',
      apiKey: null,
    });
    const since = new Date('2026-11-03T14:20:00Z');
    const runtime = {
      mode: 'auto',
      needsCheck: null,
      everConnected: true,
      plateCleared: true,
      lastJobState: 'paused',
      lastJobFile: 'cat-wand-handle.gcode',
      lastKlippy: 'ready',
      finishedAt: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    } as const;
    expect((await printers.get(created.id))?.pause).toBeNull();
    const at = { filename: 'cat-wand-handle.gcode', printDurationS: 5400.25 } as const;
    const unknown = { filename: null, printDurationS: null } as const;
    for (const pause of [
      { since, cause: 'runout', ...at },
      { since, cause: 'jam', ...unknown },
      { since, cause: null, ...at },
      null,
    ] as const) {
      await printers.updateRuntime(created.id, { ...runtime, pause });
      expect((await printers.get(created.id))?.pause).toEqual(pause);
    }
  });

  it('keeps who switched a printer to manual by acting on it, and forgets it again', async () => {
    const created = await printers.create({
      name: 'Homed Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
    });
    const since = new Date('2026-11-15T14:10:00Z');
    const manualBy = {
      userId: null,
      name: 'Bob',
      via: 'kiosk',
      action: 'home',
      since,
      reminded: true,
    } as const;
    const runtime = {
      mode: 'manual',
      needsCheck: null,
      everConnected: true,
      plateCleared: true,
      lastJobState: 'standby',
      lastJobFile: null,
      lastKlippy: 'ready',
      finishedAt: null,
      pause: null,
      manualBy,
      lastControlAt: new Date('2026-11-15T14:25:00Z'),
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    } as const;
    await printers.updateRuntime(created.id, runtime);
    expect(await printers.get(created.id)).toMatchObject({
      manualBy,
      lastControlAt: runtime.lastControlAt,
    });
    await printers.updateRuntime(created.id, { ...runtime, manualBy: null, lastControlAt: null });
    expect(await printers.get(created.id)).toMatchObject({ manualBy: null, lastControlAt: null });
  });

  it('keeps the latest repair: who, when, from where and why', async () => {
    const created = await printers.create({
      name: 'Repaired Whiskers',
      adapter: 'moonraker',
      baseUrl: 'http://whiskers.local',
      apiKey: null,
    });
    const repair = {
      since: new Date('2026-12-01T14:20:00Z'),
      userId: null,
      name: 'Murka',
      via: 'kiosk' as const,
      reasons: ['clogged_nozzle' as const, 'other' as const],
      note: 'cracked fan duct',
    };
    const runtime = {
      mode: 'out_of_service',
      needsCheck: null,
      everConnected: true,
      plateCleared: true,
      lastJobState: 'cancelled',
      lastJobFile: null,
      lastKlippy: 'ready',
      finishedAt: null,
      pause: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair,
    } as const;
    await printers.updateRuntime(created.id, runtime);
    expect((await printers.get(created.id))?.repair).toEqual(repair);
    await printers.updateRuntime(created.id, { ...runtime, repair: null });
    expect((await printers.get(created.id))?.repair).toBeNull();
  });

  it('keeps a restart armed after the print, and forgets it again', async () => {
    const created = await printers.create({
      name: 'Restless Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
    });
    const restartAfterPrint = {
      kind: 'firmware',
      userId: null,
      name: 'Bob',
      since: new Date('2026-11-27T22:10:00Z'),
    } as const;
    const runtime = {
      mode: 'auto',
      needsCheck: null,
      everConnected: true,
      plateCleared: true,
      lastJobState: 'printing',
      lastJobFile: 'cat-wand-handle.gcode',
      lastKlippy: 'ready',
      finishedAt: null,
      pause: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    } as const;
    await printers.updateRuntime(created.id, runtime);
    expect((await printers.get(created.id))?.restartAfterPrint).toEqual(restartAfterPrint);
    await printers.updateRuntime(created.id, { ...runtime, restartAfterPrint: null });
    expect((await printers.get(created.id))?.restartAfterPrint).toBeNull();
  });

  it('keeps that the filament ran out while the printer printed on', async () => {
    const created = await printers.create({
      name: 'Whiskers',
      adapter: 'moonraker',
      baseUrl: 'http://whiskers.local',
      apiKey: null,
    });
    const runtime = { ...initialRuntime, filamentOut: true };
    await printers.updateRuntime(created.id, runtime);
    expect((await printers.get(created.id))?.filamentOut).toBe(true);
  });

  it('keeps filament without tracking and its last list', async () => {
    const created = await printers.create({
      name: 'Untracked Whiskers',
      adapter: 'moonraker',
      baseUrl: 'http://untracked-whiskers.local',
      apiKey: null,
    });
    const entries = [{ filamentProfileId: 'pla', namedColourIds: ['white'] }];
    const untracked = {
      since: new Date('2026-12-10T14:20:00Z'),
      changedAt: new Date('2026-12-10T14:25:00Z'),
      entries,
    };
    expect(await printers.setUntracked(created.id, untracked)).toBe(true);
    expect(await printers.get(created.id)).toMatchObject({ untracked, untrackedLast: entries });
    await printers.setUntracked(created.id, null);
    expect(await printers.get(created.id)).toMatchObject({
      untracked: null,
      untrackedLast: entries,
    });
  });

  it('keeps what each tool of a printer holds', async () => {
    const created = await printers.create({
      name: 'Tiger With Two Heads',
      adapter: 'moonraker',
      baseUrl: 'http://tiger-with-two-heads.local',
      apiKey: null,
    });
    expect(created.tools).toEqual([]);
    const entries = [{ filamentProfileId: 'pla', namedColourIds: ['white'] }];
    const since = new Date('2026-12-22T10:20:30.456Z');
    const untracked = { since, changedAt: since, entries };
    const spool = {
      tool: 1,
      spoolId: '57',
      reported: '61',
      untracked: null,
      untrackedLast: null,
      empty: null,
    };
    const tools = [
      { tool: 0, spoolId: null, reported: null, untracked, untrackedLast: entries, empty: null },
      spool,
    ];
    await printers.setTools(created.id, tools);
    expect((await printers.get(created.id))?.tools).toEqual(tools);
    const empty = [{ ...spool, spoolId: null, empty: { since, by: 'taken' as const } }];
    await printers.setTools(created.id, empty);
    expect((await printers.get(created.id))?.tools).toEqual(empty);
    const seen = [
      { ...spool, spoolId: null, empty: { since, by: 'taken' as const, sensorSeenEmpty: true } },
    ];
    await printers.setTools(created.id, seen);
    expect((await printers.get(created.id))?.tools).toEqual(seen);
    await printers.setTools(created.id, []);
    expect((await printers.get(created.id))?.tools).toEqual([]);
  });

  it('keeps which head each filament sensor watches and the head that ran out', async () => {
    const created = await printers.create({
      name: 'Tiger With Two Sensors',
      adapter: 'moonraker',
      baseUrl: 'http://tiger-with-two-sensors.local',
      apiKey: null,
    });
    expect(created).toMatchObject({ sensorTools: {}, filamentOutTool: null });
    await printers.update(created.id, { sensorTools: { left: 0, right: 1 } });
    await printers.updateRuntime(created.id, { ...created, filamentOut: true, filamentOutTool: 1 });
    expect(await printers.get(created.id)).toMatchObject({
      sensorTools: { left: 0, right: 1 },
      filamentOut: true,
      filamentOutTool: 1,
    });
  });

  it('keeps that the printer is empty, and how', async () => {
    const created = await printers.create({
      name: 'Hollow Whiskers',
      adapter: 'moonraker',
      baseUrl: 'http://hollow-whiskers.local',
      apiKey: null,
    });
    const emptied = {
      since: new Date('2026-12-10T14:20:00Z'),
      by: 'taken' as const,
      sensorSeenEmpty: true,
    };
    await printers.updateRuntime(created.id, { ...initialRuntime, emptied });
    expect((await printers.get(created.id))?.emptied).toEqual(emptied);
    await printers.updateRuntime(created.id, initialRuntime);
    expect((await printers.get(created.id))?.emptied).toBeNull();
  });

  it('refuses a pause cause, file or print time without a time', async () => {
    const created = await printers.create({
      name: 'Paused Socks',
      adapter: 'moonraker',
      baseUrl: 'http://socks.local',
      apiKey: null,
    });
    await expect(
      sql`update printers set pause_cause = 'runout' where id = ${created.id}`.execute(test.db),
    ).rejects.toThrow(/printers_pause_cause_needs_time/);
    await expect(
      sql`update printers set pause_filename = 'cat-wand-handle.gcode' where id = ${created.id}`.execute(
        test.db,
      ),
    ).rejects.toThrow(/printers_pause_place_needs_time/);
  });

  it('persists the runtime state', async () => {
    const created = await printers.create({
      name: 'Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
    });
    expect((await printers.get(created.id))?.finishedAt).toBeNull();
    expect((await printers.get(created.id))?.lastJobFile).toBeNull();
    await printers.updateRuntime(created.id, {
      mode: 'manual',
      needsCheck: { reason: 'print_cancelled' },
      everConnected: true,
      plateCleared: false,
      lastJobState: 'cancelled',
      lastJobFile: 'scratching-post-base.gcode',
      lastKlippy: 'ready',
      finishedAt: new Date('2026-10-26T01:10:00Z'),
      pause: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    });
    expect(await printers.get(created.id)).toMatchObject({
      lastJobState: 'cancelled',
      lastJobFile: 'scratching-post-base.gcode',
      lastKlippy: 'ready',
      finishedAt: new Date('2026-10-26T01:10:00Z'),
      mode: 'manual',
      needsCheck: { reason: 'print_cancelled' },
      everConnected: true,
      plateCleared: false,
    });
  });

  it('keeps a check after a pre-heat that timed out', async () => {
    const created = await printers.create({
      name: 'Warm Whiskers',
      adapter: 'moonraker',
      baseUrl: 'http://warm-whiskers.local',
      apiKey: null,
    });
    await printers.updateRuntime(created.id, {
      mode: 'manual',
      needsCheck: { reason: 'preheat_timeout' },
      everConnected: true,
      plateCleared: true,
      lastJobState: 'standby',
      lastJobFile: null,
      lastKlippy: 'ready',
      finishedAt: null,
      pause: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    });
    expect((await printers.get(created.id))?.needsCheck).toEqual({ reason: 'preheat_timeout' });
  });

  it('keeps the Spoolman spool active on a printer', async () => {
    const created = await printers.create({
      name: 'Ginger',
      adapter: 'moonraker',
      baseUrl: 'http://ginger.local',
      apiKey: null,
    });
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBeNull();
    expect(await printers.setSpoolmanSpool(created.id, '10')).toBe(true);
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBe('10');
    await printers.setSpoolmanSpool(created.id, null);
    expect((await printers.get(created.id))?.spoolmanSpoolId).toBeNull();
    expect(await printers.setSpoolmanSpool('00000000-0000-4000-8000-000000000000', '1')).toBe(
      false,
    );
  });

  it('rejects an unknown mode in the database', async () => {
    const created = await printers.create({
      name: 'Luna',
      adapter: 'moonraker',
      baseUrl: 'http://luna.local',
      apiKey: null,
    });
    await expect(
      test.db
        .updateTable('printers')
        .set({ mode: 'sleeping' })
        .where('id', '=', created.id)
        .execute(),
    ).rejects.toThrow();
  });

  it('a printer without a place is in the default location', async () => {
    const farm = await new LocationRepository(test.db).default();
    const created = await printers.create({
      name: 'Nala',
      adapter: 'moonraker',
      baseUrl: 'http://luna.local',
      apiKey: null,
    });
    expect(created.location).toEqual({ id: farm.id, name: farm.name });
  });

  it("a printer in a place is in the place's location", async () => {
    const locations = new LocationRepository(test.db);
    const annex = await locations.create({ name: 'Annex', timeZone: null });
    const places = new PlaceRepository(test.db);
    const post = await places.create({
      name: 'Scratching post',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: annex.id,
    });
    const created = await printers.create({
      name: 'Simba',
      adapter: 'moonraker',
      baseUrl: 'http://tiger.local',
      apiKey: null,
      placement: { placeId: post.id, row: 0, column: 0 },
    });
    expect(created.location).toEqual({ id: annex.id, name: 'Annex' });
    // Renaming the location shows in the printer; taking it out of the place puts it back.
    await locations.update(annex.id, { name: 'Garage' });
    expect((await printers.get(created.id))?.location).toEqual({ id: annex.id, name: 'Garage' });
    await printers.update(created.id, { placement: null });
    const farm = await locations.default();
    expect((await printers.get(created.id))?.location).toEqual({ id: farm.id, name: farm.name });
  });

  it('updates and deletes a printer', async () => {
    const created = await printers.create({
      name: 'Ginger Snap',
      adapter: 'moonraker',
      baseUrl: 'http://ginger.local',
      apiKey: 'old',
    });
    await printers.update(created.id, {
      name: 'Ginger Snap 2',
      apiKey: 'new',
      tags: ['big'],
      placement: null,
    });
    expect(await printers.get(created.id)).toMatchObject({
      name: 'Ginger Snap 2',
      tags: ['big'],
      place: null,
    });
    expect(await printers.getSecret(created.id)).toBe('new');
    await printers.update(created.id, { apiKey: null });
    expect(await printers.getSecret(created.id)).toBeNull();
    await printers.archive(created.id, { at: now });
    expect(await printers.deleteArchived(created.id, now)).toBe('deleted');
    expect(await printers.getArchived(created.id)).toBeNull();
    expect(await printers.deleteArchived(created.id, now)).toBe('not_found');
  });

  async function newPrinter(name: string) {
    return printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: `http://${name.toLowerCase()}.local`,
      apiKey: null,
    });
  }

  it('shows its own photo, else its model’s picture', async () => {
    const models = new PrinterModelRepository(test.db, storage.files);
    const modelPicture = await picture(...PNG_HEAD, 1);
    const photo = await picture(...JPEG_HEAD, 2);
    const model = await models.createModel({
      vendor: 'Whiskers Works',
      name: 'Mittens 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    const profile = await models.createProfile({ modelId: model.id, name: 'Mittens 0.4' });
    const created = await printers.create({
      name: 'Pumpkin',
      adapter: 'moonraker',
      baseUrl: 'http://pumpkin.local',
      apiKey: null,
      profileId: profile.id,
    });
    expect(created).toMatchObject({ profileId: profile.id, photo: null });

    await models.setModelImage(model.id, modelPicture, new Date('2026-10-27T10:00:00Z'));
    expect((await printers.get(created.id))?.photo).toEqual({ id: modelPicture, inherited: true });
    expect(await printers.setPhoto(created.id, photo)).toBe(true);
    expect((await printers.get(created.id))?.photo).toEqual({ id: photo, inherited: false });
    await printers.setPhoto(created.id, null);
    await printers.update(created.id, { profileId: null });
    expect(await printers.get(created.id)).toMatchObject({ profileId: null, photo: null });
  });

  it('holds its photo as a use and releases the old one when it changes', async () => {
    const first = await picture(...PNG_HEAD, 10);
    const second = await picture(...JPEG_HEAD, 11);
    const printer = await newPrinter('Tabby');
    expect(await printers.setPhoto(printer.id, first)).toBe(true);
    expect(await storage.files.isUsed(first, { consumers: ['printer'], role: 'photo' })).toBe(true);

    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.setPhoto(printer.id, second)).toBe(true);
    expect(await storage.files.isUsed(second, { consumers: ['printer'] })).toBe(true);
    expect(await storage.files.stat(first)).toBeNull();
    expect(await storage.files.stat(second)).not.toBeNull();

    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.setPhoto(printer.id, null)).toBe(true);
    expect(await storage.files.stat(second)).toBeNull();
  });

  it('keeps a photo another printer still shows', async () => {
    const shared = await picture(...PNG_HEAD, 20);
    const other = await picture(...JPEG_HEAD, 21);
    const one = await newPrinter('Biscuit');
    const two = await newPrinter('Toffee');
    await printers.setPhoto(one.id, shared);
    await printers.setPhoto(two.id, shared);
    clock.advance(FILE_GRACE_MS + 1000);

    await printers.setPhoto(one.id, other);
    expect(await storage.files.stat(shared)).not.toBeNull();
    expect((await printers.get(two.id))?.photo).toEqual({ id: shared, inherited: false });
    await printers.setPhoto(two.id, null);
    expect(await storage.files.stat(shared)).toBeNull();
  });

  it('releases its photo when it is deleted', async () => {
    const photo = await picture(...PNG_HEAD, 30);
    const printer = await newPrinter('Marmalade');
    await printers.setPhoto(printer.id, photo);
    clock.advance(FILE_GRACE_MS + 1000);
    await printers.archive(printer.id, { at: clock.now() });
    expect(await printers.deleteArchived(printer.id, clock.now())).toBe('deleted');
    expect(await storage.files.stat(photo)).toBeNull();
  });

  it('does not attach a photo for a printer that does not exist', async () => {
    const photo = await picture(...PNG_HEAD, 40);
    expect(await printers.setPhoto('00000000-0000-4000-8000-000000000000', photo)).toBe(false);
    expect(await storage.files.isUsed(photo, { consumers: ['printer'] })).toBe(false);
  });

  it('refuses a profile that does not exist', async () => {
    await expect(
      printers.create({
        name: 'Ghost',
        adapter: 'moonraker',
        baseUrl: 'http://ghost.local',
        apiKey: null,
        profileId: '00000000-0000-4000-8000-000000000000',
      }),
    ).rejects.toMatchObject({ code: 'unknown_profile' });
  });

  it('does not let two active printers share a name, ignoring case and outer spaces', async () => {
    await newPrinter('Pounce');
    await expect(newPrinter(' pounce')).rejects.toBeInstanceOf(NameTakenError);
  });

  it('does not let an archived printer block its name', async () => {
    const old = await newPrinter('Pickle');
    await sql`update printers set archived_at = ${now}, archived_from = ${JSON.stringify({ placeName: 'Cat tower', row: 0, column: 0, locationName: 'Farm' })}::jsonb
      where id = ${old.id}`.execute(test.db);
    const again = await newPrinter('Pickle');
    expect(again.id).not.toBe(old.id);
  });
});

describe('archiving printers', () => {
  const archiveAt = new Date('2026-10-28T08:00:00Z');
  const missing = '00000000-0000-4000-8000-000000000000';

  const newPrinter = (name: string, extra: Record<string, unknown> = {}) =>
    printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: `http://${name.toLowerCase()}.local`,
      apiKey: 'cat-key',
      ...extra,
    });

  const warning = {
    condition: 'driver_overheating',
    subject: 'stepper_x',
    severity: 'warning',
    message: null,
    value: null,
  } as const;

  it('list and get hide archived printers', async () => {
    const kept = await newPrinter('Hide Kept');
    const gone = await newPrinter('Hide Gone');
    await printers.archive(gone.id, { at: archiveAt });
    expect((await printers.list()).map((p) => p.id)).toContain(kept.id);
    expect((await printers.list()).map((p) => p.id)).not.toContain(gone.id);
    expect(await printers.get(gone.id)).toBeNull();
    expect(await printers.status(kept.id)).toBe('active');
    expect(await printers.status(gone.id)).toBe('archived');
    expect(await printers.status(missing)).toBeNull();
    // The key stays, so a restore needs no retyping.
    expect(await printers.getSecret(gone.id)).toBe('cat-key');
    expect(await printers.hasSecret(gone.id)).toBe(true);
  });

  it('archive clears the cell and the place and frees the cell for another printer', async () => {
    const barn = await new LocationRepository(test.db).create({
      name: 'Archive barn',
      timeZone: null,
    });
    const tower = await new PlaceRepository(test.db).create({
      name: 'Archive tower',
      kind: 'rack',
      rows: 1,
      columns: 1,
      locationId: barn.id,
    });
    const cell = { placeId: tower.id, row: 0, column: 0 };
    const old = await newPrinter('Cell Old', { placement: cell });
    await printers.archive(old.id, { at: archiveAt });
    const row = await test.db
      .selectFrom('printers')
      .select(['archived_at', 'archived_from', 'place_id', 'place_row', 'place_column'])
      .where('id', '=', old.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      archived_at: archiveAt,
      archived_from: {
        placeName: 'Archive tower',
        row: 0,
        column: 0,
        locationName: 'Archive barn',
      },
      place_id: null,
      place_row: null,
      place_column: null,
    });
    const next = await newPrinter('Cell New', { placement: cell });
    expect(next.place).toMatchObject({ id: tower.id, row: 0, column: 0 });
  });

  it('archive closes open warnings', async () => {
    const log = new PrinterLogRepository(test.db);
    const cat = await newPrinter('Warn Cat');
    const warningId = await log.add(cat.id, warning, new Date('2026-10-28T07:00:00Z'));
    const eventId = await log.addEvent(
      cat.id,
      { condition: 'config_changed', subject: 'printer.cfg' },
      new Date('2026-10-28T07:30:00Z'),
    );
    await printers.archive(cat.id, { at: archiveAt });
    const entries = await log.list(cat.id, { limit: 10 });
    expect(entries.find((e) => e.id === warningId)?.clearedAt).toEqual(archiveAt);
    expect(entries.find((e) => e.id === eventId)?.clearedAt).toEqual(
      new Date('2026-10-28T07:30:00Z'),
    );
  });

  it('archive clears the power source so the source can be deleted', async () => {
    const sources = new PowerSourceRepository(test.db);
    const farm = await new LocationRepository(test.db).default();
    const source = await sources.create({
      locationId: farm.id,
      name: 'Archive outlet',
      capacity: 2,
    });
    const cat = await newPrinter('Power Cat', { powerSourceId: source.id });
    expect(cat.power).not.toBeNull();
    await printers.archive(cat.id, { at: archiveAt });
    await sources.remove(source.id);
    expect(await sources.get(source.id)).toBeNull();
  });

  it('archive lifts open blocks on the printer and returns their ids', async () => {
    const blocks = new PrintBlockRepository(test.db);
    const tower = await new PlaceRepository(test.db).create({
      name: 'Block tower',
      kind: 'rack',
      rows: 1,
      columns: 1,
    });
    const cat = await newPrinter('Block Cat');
    const other = await newPrinter('Block Other');
    const base = {
      note: 'paws off',
      timing: { kind: 'once', from: null, until: null },
      policy: {
        overrunMin: 0,
        preheatBeforeEndMin: 0,
        autoStartAfter: false,
        measurementsAllowed: false,
      },
      announce: { recipients: 'nobody', groupChats: false },
      setById: null,
      setBy: 'whiskers',
    } as const;
    const open = await blocks.create({ ...base, scope: { kind: 'printer', id: cat.id } }, now);
    const lifted = await blocks.create({ ...base, scope: { kind: 'printer', id: cat.id } }, now);
    await blocks.lift(lifted.id, 'whiskers', new Date('2026-10-26T13:00:00Z'));
    const onPlace = await blocks.create({ ...base, scope: { kind: 'place', id: tower.id } }, now);
    const onOther = await blocks.create({ ...base, scope: { kind: 'printer', id: other.id } }, now);

    const result = await printers.archive(cat.id, { at: archiveAt });
    expect(result?.liftedBlocks).toEqual([open.id]);
    expect(await blocks.get(open.id)).toMatchObject({ liftedAt: archiveAt, liftedBy: 'system' });
    expect((await blocks.get(lifted.id))?.liftedAt).toEqual(new Date('2026-10-26T13:00:00Z'));
    expect((await blocks.get(lifted.id))?.liftedBy).toBe('whiskers');
    expect((await blocks.get(onPlace.id))?.liftedAt).toBeNull();
    expect((await blocks.get(onOther.id))?.liftedAt).toBeNull();
  });

  it('archive removes the printer from shared lights and clears the driver it was', async () => {
    const lights = new LightRepository(test.db);
    const cat = await newPrinter('Light Cat');
    const friend = await newPrinter('Light Friend');
    const shared = (name: string, printerIds: string[], drivingPrinterId: string | null) =>
      lights.createShared({
        name,
        kind: 'moonraker_power',
        params: { device: name },
        cameras: [],
        tuning: {},
        printerIds,
        drivingPrinterId,
      });
    const lamp = await shared('Lamp', [cat.id, friend.id], cat.id);
    const strip = await shared('Strip', [cat.id], cat.id);
    const glow = await shared('Glow', [cat.id, friend.id], friend.id);

    expect(await printers.sharedLightsDrivenBy(cat.id)).toEqual(['Lamp', 'Strip']);
    expect(await printers.sharedLightsDrivenBy(friend.id)).toEqual(['Glow']);
    const result = await printers.archive(cat.id, { at: archiveAt });
    expect(result?.sharedLightsStopped).toEqual(['Lamp', 'Strip']);
    expect(await lights.sharedLight(lamp.id)).toMatchObject({
      printerIds: [friend.id],
      drivingPrinterId: null,
    });
    expect(await lights.sharedLight(strip.id)).toMatchObject({
      printerIds: [],
      drivingPrinterId: null,
    });
    expect(await lights.sharedLight(glow.id)).toMatchObject({
      printerIds: [friend.id],
      drivingPrinterId: friend.id,
    });
    expect(await printers.sharedLightsDrivenBy(cat.id)).toEqual([]);
  });

  it("archive keeps the printer's own light descriptors", async () => {
    const lights = new LightRepository(test.db);
    const cat = await newPrinter('Descriptor Cat');
    const descriptor: LightDescriptor = {
      name: 'Head',
      kind: 'moonraker_power',
      params: { device: 'head' },
      cameras: [],
      disabled: false,
      tuning: {},
    };
    await lights.setDescriptors('printer', cat.id, [descriptor]);
    await printers.archive(cat.id, { at: archiveAt });
    expect(await lights.descriptorsOf('printer', cat.id)).toEqual([descriptor]);
  });

  it('archive returns null for an archived or unknown printer', async () => {
    const cat = await newPrinter('Twice Cat');
    expect(await printers.archive(cat.id, { at: archiveAt })).toEqual({
      folderChanged: [],
      liftedBlocks: [],
      sharedLightsStopped: [],
    });
    expect(await printers.archive(cat.id, { at: new Date('2026-10-29T08:00:00Z') })).toBeNull();
    expect(await printers.archive(missing, { at: archiveAt })).toBeNull();
    const row = await test.db
      .selectFrom('printers')
      .select('archived_at')
      .where('id', '=', cat.id)
      .executeTakeFirstOrThrow();
    expect(row.archived_at).toEqual(archiveAt);
  });

  it('update leaves an archived printer alone', async () => {
    const cat = await newPrinter('Frozen Cat');
    await printers.archive(cat.id, { at: archiveAt });
    await printers.update(cat.id, { baseUrl: 'http://elsewhere.local', tags: ['x'] });
    const row = await test.db
      .selectFrom('printers')
      .select(['base_url', 'tags'])
      .where('id', '=', cat.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ base_url: 'http://frozen cat.local', tags: [] });
  });

  it('restore resets ever_connected and returns the printer without a place', async () => {
    const tower = await new PlaceRepository(test.db).create({
      name: 'Restore tower',
      kind: 'rack',
      rows: 1,
      columns: 1,
    });
    const cat = await newPrinter('Back Cat', {
      placement: { placeId: tower.id, row: 0, column: 0 },
    });
    await printers.updateRuntime(cat.id, {
      mode: 'manual',
      needsCheck: { reason: 'print_cancelled' },
      everConnected: true,
      plateCleared: true,
      lastJobState: null,
      lastJobFile: null,
      lastKlippy: 'ready',
      finishedAt: null,
      pause: null,
      manualBy: null,
      lastControlAt: null,
      restartAfterPrint: null,
      filamentOut: false,
      filamentOutTool: null,
      emptied: null,
      repair: null,
    });
    await printers.archive(cat.id, { at: archiveAt });
    const restored = await printers.restore(cat.id, {});
    expect(restored).toMatchObject({
      id: cat.id,
      name: 'Back Cat',
      place: null,
      power: null,
      everConnected: false,
      needsCheck: null,
    });
    expect(await printers.status(cat.id)).toBe('active');
    const row = await test.db
      .selectFrom('printers')
      .select(['archived_at', 'archived_from'])
      .where('id', '=', cat.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ archived_at: null, archived_from: null });
    expect(await printers.restore(cat.id, {})).toBeNull();
    expect(await printers.restore(missing, {})).toBeNull();
  });

  it('the photo setters leave an archived printer and its photo alone', async () => {
    const cat = await newPrinter('Photo Stay');
    const kept = await picture(...PNG_HEAD, 41);
    const other = await picture(...JPEG_HEAD, 42);
    await printers.setPhoto(cat.id, kept);
    await printers.archive(cat.id, { at: archiveAt });
    clock.advance(FILE_GRACE_MS + 1000);
    expect(await printers.setPhoto(cat.id, null)).toBe(false);
    expect(await printers.setPhoto(cat.id, other)).toBe(false);
    expect((await printers.getArchived(cat.id))?.imageId).toBe(kept);
    // The file is still held by the printer.
    expect(await storage.files.stat(kept)).not.toBeNull();
  });

  it('the camera, series, filament and spool setters leave an archived printer alone', async () => {
    const cat = await newPrinter('Setters Stay');
    await printers.setHiddenCameras(cat.id, ['top']);
    await printers.setHiddenTemperatureSeries(cat.id, ['chamber']);
    await printers.setManualFilament(cat.id, {
      material: 'PLA',
      colour: '#ff8800',
      remainingG: 500,
      initialG: 1000,
    });
    await printers.setSpoolmanSpool(cat.id, '7');
    await printers.archive(cat.id, { at: archiveAt });
    expect(await printers.setHiddenCameras(cat.id, ['side'])).toBe(false);
    expect(await printers.setHiddenTemperatureSeries(cat.id, [])).toBe(false);
    expect(await printers.setManualFilament(cat.id, null)).toBe(false);
    expect(await printers.setSpoolmanSpool(cat.id, null)).toBe(false);
    const row = await test.db
      .selectFrom('printers')
      .select([
        'hidden_cameras',
        'hidden_temperature_series',
        'manual_filament',
        'spoolman_spool_id',
      ])
      .where('id', '=', cat.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      hidden_cameras: ['top'],
      hidden_temperature_series: ['chamber'],
      manual_filament: { material: 'PLA', colour: '#ff8800', remainingG: 500, initialG: 1000 },
      spoolman_spool_id: '7',
    });
  });

  it('restore without a name keeps the old one, and a given name renames', async () => {
    const cat = await newPrinter('Old Name');
    await printers.archive(cat.id, { at: archiveAt });
    expect((await printers.restore(cat.id, {}))?.name).toBe('Old Name');
    await printers.archive(cat.id, { at: archiveAt });
    expect((await printers.restore(cat.id, { name: 'New Name' }))?.name).toBe('New Name');
  });

  it('restore with a taken name throws NameTakenError and changes nothing', async () => {
    const old = await newPrinter('Taken Name');
    await printers.archive(old.id, { at: archiveAt });
    await newPrinter('taken name');
    await expect(printers.restore(old.id, {})).rejects.toBeInstanceOf(NameTakenError);
    await expect(printers.restore(old.id, { name: ' TAKEN NAME ' })).rejects.toBeInstanceOf(
      NameTakenError,
    );
    expect(await printers.status(old.id)).toBe('archived');
    const row = await test.db
      .selectFrom('printers')
      .select(['archived_at', 'archived_from', 'name'])
      .where('id', '=', old.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ archived_at: archiveAt, archived_from: null, name: 'Taken Name' });
  });

  it('create and update throw NameTakenError ignoring case and outer spaces', async () => {
    await newPrinter('Unique Cat');
    const other = await newPrinter('Other Cat');
    await expect(newPrinter(' unique cat ')).rejects.toBeInstanceOf(NameTakenError);
    await expect(printers.update(other.id, { name: 'UNIQUE CAT' })).rejects.toBeInstanceOf(
      NameTakenError,
    );
    await expect(printers.update(other.id, { name: 'UNIQUE CAT' })).rejects.toThrow(
      'A printer named UNIQUE CAT exists already',
    );
    expect((await printers.get(other.id))?.name).toBe('Other Cat');
  });

  it('lists archived printers, newest first, with the model name and picture', async () => {
    const models = new PrinterModelRepository(test.db, storage.files);
    const model = await models.createModel({
      vendor: 'Whiskers Works',
      name: 'Archive 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    const profile = await models.createProfile({ modelId: model.id, name: 'Archive 0.4' });
    const picture = await storage.files.put(
      Readable.from([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 77])]),
      IMAGE_KIND,
    );
    await models.setModelImage(model.id, picture.sha256, new Date('2026-10-27T10:00:00Z'));
    const first = await newPrinter('List First', { profileId: profile.id });
    const second = await newPrinter('List Second');
    await printers.archive(first.id, { at: new Date('2026-10-28T08:00:00Z') });
    await printers.archive(second.id, { at: new Date('2026-10-28T09:00:00Z') });
    const listed = (await printers.listArchived()).filter((p) =>
      [first.id, second.id].includes(p.id),
    );
    expect(listed).toEqual([
      {
        id: second.id,
        name: 'List Second',
        modelName: null,
        imageId: null,
        archivedAt: new Date('2026-10-28T09:00:00Z'),
        archivedFrom: null,
      },
      {
        id: first.id,
        name: 'List First',
        modelName: 'Archive 220',
        imageId: picture.sha256,
        archivedAt: new Date('2026-10-28T08:00:00Z'),
        archivedFrom: null,
      },
    ]);
    expect(await printers.getArchived(first.id)).toMatchObject({
      id: first.id,
      modelName: 'Archive 220',
    });
    const active = await newPrinter('List Active');
    expect(await printers.getArchived(active.id)).toBeNull();
    expect(await printers.getArchived(missing)).toBeNull();
  });

  it('getArchived counts log entries, bed measurements and configuration versions', async () => {
    const log = new PrinterLogRepository(test.db);
    const cat = await newPrinter('Count Cat');
    await log.add(cat.id, warning, new Date('2026-10-28T07:00:00Z'));
    await log.addEvent(cat.id, { condition: 'config_changed', subject: null }, archiveAt);
    await test.db
      .insertInto('bed_measurements')
      .values({ printer_id: cat.id, kind: 'quick', outcome: 'done', started_at: archiveAt })
      .execute();
    await test.db
      .insertInto('config_versions')
      .values([
        { printer_id: cat.id, path: 'printer.cfg', taken_at: archiveAt },
        { printer_id: cat.id, path: 'macros.cfg', taken_at: archiveAt },
        { printer_id: cat.id, path: 'moonraker.conf', taken_at: archiveAt },
      ])
      .execute();
    await printers.archive(cat.id, { at: archiveAt });
    expect((await printers.getArchived(cat.id))?.counts).toEqual({
      log: 2,
      bedMeasurements: 1,
      configVersions: 3,
    });
  });

  it('deleteArchived answers not_found and not_archived and removes nothing for those', async () => {
    const cat = await newPrinter('Active Cat');
    expect(await printers.deleteArchived(missing, archiveAt)).toBe('not_found');
    expect(await printers.deleteArchived(cat.id, archiveAt)).toBe('not_archived');
    expect(await printers.get(cat.id)).not.toBeNull();
  });

  it('delete removes log, measurements, versions and setting values', async () => {
    const log = new PrinterLogRepository(test.db);
    const cat = await newPrinter('Gone Cat');
    await log.add(cat.id, warning, new Date('2026-10-28T07:00:00Z'));
    await test.db
      .insertInto('bed_measurements')
      .values({ printer_id: cat.id, kind: 'quick', outcome: 'done', started_at: archiveAt })
      .execute();
    await test.db
      .insertInto('config_versions')
      .values({ printer_id: cat.id, path: 'printer.cfg', taken_at: archiveAt })
      .execute();
    await test.db
      .insertInto('setting_values')
      .values({
        level: 'printer',
        target_id: cat.id,
        key: 'camera_light',
        value: 'true',
        updated_at: archiveAt,
      })
      .execute();
    await printers.archive(cat.id, { at: archiveAt });
    expect(await printers.deleteArchived(cat.id, archiveAt)).toBe('deleted');
    expect(await log.list(cat.id, { limit: 10 })).toEqual([]);
    for (const table of ['bed_measurements', 'config_versions'] as const) {
      const rows = await test.db
        .selectFrom(table)
        .select('printer_id')
        .where('printer_id', '=', cat.id)
        .execute();
      expect(rows).toEqual([]);
    }
    const values = await test.db
      .selectFrom('setting_values')
      .select('key')
      .where('target_id', '=', cat.id)
      .execute();
    expect(values).toEqual([]);
  });

  it('delete keeps its notifications with printer_id null and the printer name', async () => {
    const notifications = new NotificationRepository(test.db);
    const cat = await newPrinter('Remembered Cat');
    const note = await notifications.add({
      kind: 'print_finished',
      printerId: cat.id,
      printerName: 'Remembered Cat',
      reason: null,
      createdAt: archiveAt,
    });
    await printers.archive(cat.id, { at: archiveAt });
    expect(await printers.deleteArchived(cat.id, archiveAt)).toBe('deleted');
    const row = await test.db
      .selectFrom('notifications')
      .select(['printer_id', 'printer_name'])
      .where('id', '=', note.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ printer_id: null, printer_name: 'Remembered Cat' });
  });

  it('no file_usage row of the printer or its configuration versions remains after delete', async () => {
    const shared = await picture(...PNG_HEAD, 51);
    const cat = await newPrinter('Filed Cat');
    const friend = await newPrinter('Filed Friend');
    await printers.setPhoto(cat.id, shared);
    await printers.setPhoto(friend.id, shared);
    const content = await picture(...JPEG_HEAD, 52);
    const versions = await test.db
      .insertInto('config_versions')
      .values({ printer_id: cat.id, path: 'printer.cfg', taken_at: archiveAt })
      .returning('id')
      .execute();
    const versionIds = versions.map((version) => String(version.id));
    await test.db.transaction().execute((trx) =>
      storage.files.attach(trx, {
        sha256: content,
        consumer: 'config_version',
        refId: versionIds[0] as string,
        role: 'content',
      }),
    );
    clock.advance(FILE_GRACE_MS + 1000);
    const usage = () =>
      test.db
        .selectFrom('file_usage')
        .select('sha256')
        .where((eb) =>
          eb.or([
            eb.and([eb('consumer', '=', 'printer'), eb('ref_id', '=', cat.id)]),
            eb.and([eb('consumer', '=', 'config_version'), eb('ref_id', 'in', versionIds)]),
          ]),
        )
        .execute();
    expect(await usage()).toHaveLength(2);

    await printers.archive(cat.id, { at: archiveAt });
    expect(await printers.deleteArchived(cat.id, archiveAt)).toBe('deleted');
    expect(await usage()).toEqual([]);
    expect(await storage.files.stat(content)).toBeNull();
    // Another printer still shows the shared picture.
    expect(await storage.files.stat(shared)).not.toBeNull();
    expect(await storage.files.isUsed(shared, { consumers: ['printer'] })).toBe(true);
  });
});

describe('a files folder shared between printers', () => {
  const at = new Date('2026-11-06T08:00:00Z');
  const add = (name: string) =>
    printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:7125',
      apiKey: null,
    });
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => (error instanceof PrinterRuleError ? error.code : error),
    );

  it('a printer takes its files from another, and the owner comes first in the folder', async () => {
    const owner = await add('Folder Zara');
    const sharer = await add('Folder Abby');
    await printers.update(sharer.id, { filesFromPrinterId: owner.id });
    expect((await printers.get(sharer.id))?.filesFromPrinterId).toBe(owner.id);
    const folder = [
      { id: owner.id, name: 'Folder Zara' },
      { id: sharer.id, name: 'Folder Abby' },
    ];
    expect(await printers.folderPrinters(sharer.id)).toEqual(folder);
    expect(await printers.folderPrinters(owner.id)).toEqual(folder);
    await printers.update(sharer.id, { filesFromPrinterId: null });
    expect(await printers.folderPrinters(sharer.id)).toEqual([
      { id: sharer.id, name: 'Folder Abby' },
    ]);
  });

  it('refuses the printer itself, a chain, an owner pointing away and an archived printer', async () => {
    const owner = await add('Folder Owner');
    const sharer = await add('Folder Sharer');
    const third = await add('Folder Third');
    const gone = await add('Folder Gone');
    await printers.archive(gone.id, { at });
    await printers.update(sharer.id, { filesFromPrinterId: owner.id });
    expect(await refusal(printers.update(third.id, { filesFromPrinterId: third.id }))).toBe(
      'folder_self',
    );
    expect(await refusal(printers.update(third.id, { filesFromPrinterId: sharer.id }))).toBe(
      'folder_not_own',
    );
    expect(await refusal(printers.update(owner.id, { filesFromPrinterId: third.id }))).toBe(
      'folder_in_use',
    );
    expect(await refusal(printers.update(third.id, { filesFromPrinterId: gone.id }))).toBe(
      'folder_gone',
    );
    expect((await printers.get(third.id))?.filesFromPrinterId).toBeNull();
  });

  it('the oldest sharer takes over the folder and its records when the owner is archived', async () => {
    const records = new PrinterFileRepository(test.db);
    const owner = await add('Heir Owner');
    const first = await add('Heir First');
    const second = await add('Heir Second');
    await printers.update(first.id, { filesFromPrinterId: owner.id });
    await printers.update(second.id, { filesFromPrinterId: owner.id });
    await records.record(
      owner.id,
      {
        path: 'wand.gcode',
        versionId: null,
        plateId: null,
        sha256: 'a'.repeat(64),
        sizeBytes: 1,
        modifiedAt: at,
        origin: 'uploaded',
      },
      at,
    );
    expect(await printers.folderHeir(owner.id)).toBe('Heir First');
    const result = await printers.archive(owner.id, { at });
    expect(result?.folderChanged.toSorted()).toEqual([first.id, second.id].toSorted());
    expect((await printers.get(first.id))?.filesFromPrinterId).toBeNull();
    expect((await printers.get(second.id))?.filesFromPrinterId).toBe(first.id);
    expect(await records.paths(second.id)).toEqual(new Set(['wand.gcode']));
    await printers.deleteArchived(owner.id, at, { liftBlocks: true });
    expect(await records.paths(first.id)).toEqual(new Set(['wand.gcode']));
  });

  it('an archived sharer leaves the folder and comes back with its own', async () => {
    const owner = await add('Back Owner');
    const sharer = await add('Back Sharer');
    await printers.update(sharer.id, { filesFromPrinterId: owner.id });
    expect((await printers.archive(sharer.id, { at }))?.folderChanged).toEqual([]);
    expect(await printers.folderPrinters(owner.id)).toEqual([{ id: owner.id, name: 'Back Owner' }]);
    expect((await printers.restore(sharer.id, {}))?.filesFromPrinterId).toBeNull();
  });
});
