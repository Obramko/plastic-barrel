import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { type FarmNotification, type RunOutcome, rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';
import { type ConfirmInput, UploadInputError, UploadService } from './uploads.ts';

let t: TestApp;
let uploads: UploadService;
let whiskers: string;
let catTower: string;
let tiger: string;
const notifications: FarmNotification[] = [];
const closed: FarmNotification[] = [];

const WAND = readFileSync(
  new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);

/** Other bytes each time, so no two uploads of a test are the same file. */
let copies = 0;
function another(): Buffer {
  copies += 1;
  return Buffer.concat([WAND, Buffer.from(`; copy ${copies}\n`)]);
}

/** A one-off file, as the farm keeps one after a person chose **Print once**. */
async function oneOff(name: string, by: string | null = null): Promise<string> {
  const stored = await t.files.put(Readable.from([another()]), GCODE_KIND);
  const received = await uploads.receive(stored, { name, source: 'api', by, endpoint: null });
  if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
  await uploads.makeOneOff(received.upload.id, by);
  return received.upload.id;
}

/** A run of the one-off file on Tiger that ended `outcome`, having printed for `printedS`. */
async function endedRun(
  uploadId: string,
  outcome: RunOutcome,
  printedS: number,
  endedAt = t.clock.now(),
): Promise<string> {
  const run = await t.runs.create({
    printerId: tiger,
    printerName: 'Tiger',
    versionId: null,
    uploadId,
    source: 'manager',
    startedBy: whiskers,
    path: 'One-off/Laser wand.gcode',
    state: 'printing',
    yields: {},
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: new Date(endedAt.getTime() - printedS * 1000),
    ended: { outcome, at: endedAt, printedS },
  });
  return run.id;
}

async function filamentProfile(name: string): Promise<string> {
  const found = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
    (profile) => profile.name === name,
  );
  if (found === undefined) throw new Error(`No filament profile ${name}`);
  return found.id;
}

/** What **Link the file** sends for the wand handles as a new plate of new parts. */
async function asNewPlate(plateName: string): Promise<ConfirmInput> {
  return {
    profileId: catTower,
    plate: { name: plateName, requiredTags: [] },
    objects: ['handle_1', 'handle_2', 'handle_3', 'handle_4'].map((object) => ({
      object,
      newPart: { name: `${plateName} handle` },
    })),
    slots: [
      {
        slot: 0,
        filamentProfileId: await filamentProfile('Cat PLA Black'),
        grams: 41.3,
        feed: 'tool',
      },
    ],
    durationS: 8045,
    bedTempC: 60,
  };
}

/** The same, for a service plate: every object is no part. */
async function asServicePlate(plateName: string): Promise<ConfirmInput> {
  return {
    ...(await asNewPlate(plateName)),
    service: true,
    objects: ['handle_1', 'handle_2', 'handle_3', 'handle_4'].map((object) => ({
      object,
      partId: null,
    })),
  };
}

beforeAll(async () => {
  t = await createTestApp();
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  catTower = (
    await t.models.createProfile({
      modelId: tower.id,
      name: 'Cat Tower 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    })
  ).id;
  tiger = (
    await t.printers.create({
      name: 'Tiger',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:9',
      apiKey: 'cat-key',
    })
  ).id;
  t.hooks.notification.tap('test', (notification) => {
    notifications.push(notification);
  });
  t.hooks.notificationClosed.tap('test', (notification) => {
    closed.push(notification);
  });
  uploads = new UploadService(t);
});

afterAll(async () => {
  await t?.close();
});

describe('the same file printed once again from the browser', () => {
  it('stays the one one-off file the farm keeps, and the new upload goes', async () => {
    const bytes = another();
    const receive = async () => {
      const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
      const received = await uploads.receive(stored, {
        name: 'Laser wand.gcode',
        source: 'api',
        by: whiskers,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      return received.upload;
    };
    const first = await uploads.makeOneOff((await receive()).id, whiskers);
    const again = await receive();
    expect(again.id).not.toBe(first.id);

    const kept = await uploads.makeOneOff(again.id, whiskers);

    expect(kept.id).toBe(first.id);
    expect((await t.uploads.get(again.id))?.state).toBe('discarded');
    const sameBytes = (await t.uploads.listOneOff()).filter(
      (file) => file.upload.sha256 === first.sha256,
    );
    expect(sameBytes.map((file) => file.upload.id)).toEqual([first.id]);
  });
});

describe('linking a one-off file to a plate', () => {
  it('gives its runs and its files on printers the version, and lands no parts', async () => {
    const uploadId = await oneOff('Laser wand.gcode', whiskers);
    await endedRun(uploadId, 'complete', 7000);
    await endedRun(uploadId, 'complete', 7400);
    const cancelled = await endedRun(uploadId, 'cancelled', 600);
    await t.database.db
      .insertInto('printer_files')
      .values({
        printer_id: tiger,
        path: 'One-off/Laser wand.gcode',
        version_id: null,
        upload_id: uploadId,
        sha256: (await t.uploads.get(uploadId))?.sha256 ?? '',
        size_bytes: WAND.length,
        modified_at: t.clock.now(),
        uploaded_at: t.clock.now(),
      })
      .execute();

    const version = await uploads.confirm(uploadId, await asNewPlate('Laser wand'), whiskers);

    expect(await t.uploads.get(uploadId)).toMatchObject({
      state: 'confirmed',
      versionId: version.id,
    });
    const runs = await t.runs.list({ versionId: version.id, limit: 10 });
    expect(runs.map((run) => run.uploadId)).toEqual([uploadId, uploadId, uploadId]);
    const [labelled] = await t.runs.labelled(runs.filter((run) => run.id === cancelled));
    expect(labelled?.plate).toMatchObject({ name: 'Laser wand', versionNumber: 1 });
    // The middle of the two complete prints; the cancelled one did not print the plate.
    const plate = (await t.plates.list()).find((p) => p.name === 'Laser wand');
    expect(plate?.versions[0]?.historyS).toBe(7200);
    const files = await t.database.db
      .selectFrom('printer_files')
      .select(['version_id', 'origin'])
      .where('upload_id', '=', uploadId)
      .execute();
    // The copy holds the original without the version's marker: an imported file, not an upload.
    expect(files).toEqual([{ version_id: version.id, origin: 'adopted' }]);
  });

  it('turns the slicer plate remembered as a one-off choice into a link to the plate', async () => {
    const stored = await t.files.put(Readable.from([another()]), GCODE_KIND);
    const received = await uploads.receive(stored, {
      name: 'Feather clip.gcode',
      source: 'slicer',
      by: whiskers,
      endpoint: { id: null, profileId: catTower },
      slicerPlate: {
        projectName: 'Cat toys',
        plateKey: '#2',
        target: null,
        autoVersion: false,
        remember: false,
      },
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    await uploads.makeOneOff(received.upload.id, whiskers);
    await t.database.db
      .insertInto('slicer_plate_links')
      .values({
        printer_profile_id: catTower,
        project_name: 'Cat toys',
        plate_key: '#2',
        kind: 'one_off',
        plate_id: null,
        one_off_printer_id: tiger,
        made_by: whiskers,
        made_at: t.clock.now(),
        updated_at: t.clock.now(),
      })
      .execute();

    const version = await uploads.confirm(
      received.upload.id,
      { ...(await asNewPlate('Feather clip')), rememberSlicerPlate: true },
      whiskers,
    );

    const plateId = (await t.plates.version(version.id))?.plateId;
    const link = await t.database.db
      .selectFrom('slicer_plate_links')
      .select(['kind', 'plate_id', 'one_off_printer_id'])
      .where('project_name', '=', 'Cat toys')
      .where('plate_key', '=', '#2')
      .executeTakeFirstOrThrow();
    expect(link).toEqual({ kind: 'plate', plate_id: plateId, one_off_printer_id: null });
  });
});

describe('a one-off file left to the farm', () => {
  let ginger: string;
  let socks: string;

  beforeAll(async () => {
    ginger = (await t.createUser('ginger', 'purr-purr', ['operator'])).id;
    socks = (await t.createUser('socks', 'socks-socks', ['viewer'])).id;
    // Starts prints, but sees no notifications.
    await t.accounts.createRole('starter', {
      labels: { en: 'Starter', uk: 'Запускач' },
      permissions: ['prints.start'],
    });
    await t.createUser('tabby', 'tabby-tabby', ['starter']);
  });

  const waitingAbout = (uploadId: string) =>
    notifications.filter((n) => n.kind === 'one_off_waiting' && n.upload?.uploadId === uploadId);
  const closedAbout = (uploadId: string) =>
    closed.filter((n) => n.kind === 'one_off_waiting' && n.upload?.uploadId === uploadId);

  it('tells the people who start prints and see notifications, and the sender', async () => {
    const uploadId = await oneOff('Keychain cat.gcode', socks);
    await uploads.oneOffWaiting(uploadId);
    const [told] = waitingAbout(uploadId);
    expect(told).toMatchObject({
      printerId: null,
      toGroupChats: false,
      upload: { uploadId, fileName: 'Keychain cat.gcode', plateId: null, versionNumber: null },
    });
    expect([...(told?.recipientIds ?? [])].sort()).toEqual([whiskers, ginger, socks].sort());
  });

  it('closes once the file is linked to a plate, or discarded', async () => {
    const linked = await oneOff('Mouse tail.gcode', ginger);
    await uploads.oneOffWaiting(linked);
    await uploads.confirm(linked, await asNewPlate('Mouse tail'), ginger);
    expect(closedAbout(linked).map((n) => n.closedReason)).toEqual(['upload_decided']);
    const discarded = await oneOff('Mouse ear.gcode', ginger);
    await uploads.oneOffWaiting(discarded);
    await uploads.discard(discarded, ginger);
    expect(closedAbout(discarded).map((n) => n.closedReason)).toEqual(['upload_decided']);
  });

  it('refuses an upload that is not one-off, and tells nobody', async () => {
    const stored = await t.files.put(Readable.from([another()]), GCODE_KIND);
    const received = await uploads.receive(stored, {
      name: 'Waiting cat.gcode',
      source: 'browser',
      by: ginger,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    await expect(uploads.oneOffWaiting(received.upload.id)).rejects.toMatchObject({
      state: 'waiting',
    });
    expect(waitingAbout(received.upload.id)).toEqual([]);
  });
});

describe('removing one-off files after oneOffKeepDays', () => {
  const DAY = 86_400_000;
  const daysAgo = (days: number) => new Date(t.clock.now().getTime() - days * DAY);

  /** A one-off file that arrived `days` ago by the farm's clock. */
  async function arrived(name: string, days: number): Promise<string> {
    const uploadId = await oneOff(name, whiskers);
    await t.database.db
      .updateTable('plate_uploads')
      .set({ created_at: daysAgo(days) })
      .where('id', '=', uploadId)
      .execute();
    return uploadId;
  }

  const stateOf = async (uploadId: string) => (await t.uploads.get(uploadId))?.state;

  it('keeps every one-off file while the setting is 0', async () => {
    await t.settings.setFarm({ oneOffKeepDays: 0 }, t.clock.now());
    const old = await arrived('Ancient cat.gcode', 400);
    expect(await uploads.removeExpiredOneOffs()).toBe(0);
    expect(await stateOf(old)).toBe('one_off');
    await uploads.discard(old, whiskers);
  });

  it('removes a file N days after its last print, or after it arrived when it never printed', async () => {
    await t.settings.setFarm({ oneOffKeepDays: 30 }, t.clock.now());
    const neverPrinted = await arrived('Never printed cat.gcode', 31);
    const fresh = await arrived('Fresh cat.gcode', 29);
    const printedLately = await arrived('Lately printed cat.gcode', 60);
    await endedRun(printedLately, 'complete', 600, daysAgo(10));
    const printedLongAgo = await arrived('Long ago cat.gcode', 60);
    await endedRun(printedLongAgo, 'cancelled', 600, daysAgo(31));
    const printing = await arrived('Printing cat.gcode', 60);
    await t.runs.create({
      printerId: tiger,
      printerName: 'Tiger',
      versionId: null,
      uploadId: printing,
      source: 'manager',
      startedBy: whiskers,
      path: 'One-off/Printing cat.gcode',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: daysAgo(1),
    });
    await uploads.oneOffWaiting(neverPrinted);

    expect(await uploads.removeExpiredOneOffs()).toBe(2);

    expect(await stateOf(neverPrinted)).toBe('discarded');
    expect(await stateOf(printedLongAgo)).toBe('discarded');
    expect(await stateOf(fresh)).toBe('one_off');
    expect(await stateOf(printedLately)).toBe('one_off');
    expect(await stateOf(printing)).toBe('one_off');
    // Discarded as a person discards one: the file is let go and its notice closes.
    const uses = await t.database.db
      .selectFrom('file_usage')
      .select('consumer')
      .where('ref_id', '=', neverPrinted)
      .execute();
    expect(uses).toEqual([]);
    expect(
      closed.some((n) => n.kind === 'one_off_waiting' && n.upload?.uploadId === neverPrinted),
    ).toBe(true);
    expect((await t.uploads.get(neverPrinted))?.decidedBy).toBeNull();
    // The runs keep their history and their file.
    const runs = await t.runs.list({ printerId: tiger, limit: 200 });
    expect(runs.filter((run) => run.uploadId === printedLongAgo)).toHaveLength(1);
    const open = await t.runs.open(tiger);
    if (open !== null) await t.runs.setState(open.id, 'ended', t.clock.now(), { outcome: 'error' });
  });
});

describe('the print runs of a one-off file', () => {
  it('name the file and say whether the farm still keeps it', async () => {
    const session = await t.login('whiskers', 'purr-purr');
    const uploadId = await oneOff('Mouse ears.gcode', whiskers);
    const runId = await endedRun(uploadId, 'complete', 1800);
    const read = async () => {
      const response = await t.app.inject({
        method: 'GET',
        url: `/api/print-runs/${runId}`,
        cookies: { pb_session: session },
      });
      expect(response.statusCode).toBe(200);
      return response.json() as { uploadId: string | null; uploadKept: boolean };
    };
    expect(await read()).toMatchObject({ uploadId, uploadKept: true });
    await uploads.discard(uploadId, whiskers);
    expect(await read()).toMatchObject({ uploadId, uploadKept: false });
  });
});

describe('service plates', () => {
  it('confirming with service makes a service plate whose version yields nothing', async () => {
    const uploadId = await oneOff('Bed wipe.gcode', whiskers);
    const partsBefore = (await t.parts.list()).length;

    const version = await uploads.confirm(uploadId, await asServicePlate('Bed wipe'), whiskers);

    expect(version).toMatchObject({ yields: {}, roles: [] });
    const plate = (await t.plates.list()).find((p) => p.name === 'Bed wipe');
    expect(plate?.service).toBe(true);
    expect((await t.parts.list()).length).toBe(partsBefore);
    expect((await t.plateFiles.objects(version.id)).every((o) => o.partId === null)).toBe(true);
  });

  it('refuses a service plate with parts, or as the next version of a plate', async () => {
    const uploadId = await oneOff('Bed wipe again.gcode', whiskers);
    const withParts = { ...(await asNewPlate('Bed wipe parts')), service: true };
    await expect(uploads.confirm(uploadId, withParts, whiskers)).rejects.toMatchObject({
      code: 'service_yields',
    });
    const existing = (await t.plates.list()).find((p) => p.name === 'Bed wipe');
    const next = {
      ...(await asServicePlate('Bed wipe')),
      plate: { id: existing?.id ?? '' },
    };
    const refused = uploads.confirm(uploadId, next, whiskers);
    await expect(refused).rejects.toBeInstanceOf(UploadInputError);
    await expect(refused).rejects.toMatchObject({ code: 'service_needs_new_plate' });
    expect((await t.uploads.get(uploadId))?.state).toBe('one_off');
  });

  it('a next version of a service plate needs no service flag and yields nothing', async () => {
    const uploadId = await oneOff('Bed wipe v2.gcode', whiskers);
    const existing = (await t.plates.list()).find((p) => p.name === 'Bed wipe');
    const { service: _service, ...next } = await asServicePlate('Bed wipe');
    const version = await uploads.confirm(
      uploadId,
      { ...next, plate: { id: existing?.id ?? '' } },
      whiskers,
    );
    expect(version).toMatchObject({ number: 2, yields: {} });
  });

  it('the API makes a service plate, says so, and refuses one of an existing plate', async () => {
    const session = await t.login('whiskers', 'purr-purr');
    const uploadId = await oneOff('Nozzle wipe.gcode', whiskers);
    const existing = (await t.plates.list()).find((p) => p.name === 'Bed wipe');
    const refused = await t.app.inject({
      method: 'POST',
      url: `/api/uploads/${uploadId}/confirm`,
      cookies: { pb_session: session },
      payload: { ...(await asServicePlate('Bed wipe')), plate: { id: existing?.id } },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: 'service_needs_new_plate' });
    const made = await t.app.inject({
      method: 'POST',
      url: `/api/uploads/${uploadId}/confirm`,
      cookies: { pb_session: session },
      payload: await asServicePlate('Nozzle wipe'),
    });
    expect(made.statusCode).toBe(201);
    const plates = await t.app.inject({
      method: 'GET',
      url: '/api/plates',
      cookies: { pb_session: session },
    });
    const byName = new Map(
      (plates.json() as Array<{ name: string; service: boolean }>).map((p) => [p.name, p.service]),
    );
    expect(byName.get('Nozzle wipe')).toBe(true);
    expect(byName.get('Laser wand')).toBe(false);
  });
});
