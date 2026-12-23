import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { type FarmNotification, markerLine, rectangleBed } from '@plastic-barrel/core';
import { CatalogRuleError, GCODE_KIND, UploadStateError } from '@plastic-barrel/db';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFarmStore } from './store.ts';
import { createTestApp, type TestApp } from './test-app.ts';
import { type ConfirmInput, readStoredGcode, UploadService } from './uploads.ts';

let t: TestApp;
let uploads: UploadService;
let whiskers: string;
let mittens: string;
let catTower: string;
let kittenMini: string;
const notifications: FarmNotification[] = [];
const closed: FarmNotification[] = [];
const waitingCounts: number[] = [];

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../core/src/printing/fixtures/${name}`, import.meta.url));
}

const WAND = fixture('orca-wand-handles-one-slot.gcode');

async function store(bytes: Buffer) {
  return t.files.put(Readable.from([bytes]), GCODE_KIND);
}

/** The same file sliced again: other bytes, the same objects and slots. */
const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function resliced(bytes: Buffer, note: string): Buffer {
  return Buffer.concat([bytes, Buffer.from(`; re-sliced: ${note}\n`)]);
}

async function profileId(name: string): Promise<string> {
  const found = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
    (profile) => profile.name === name,
  );
  if (found === undefined) throw new Error(`No filament profile ${name}`);
  return found.id;
}

/** What the dialog sends for the wand handles when every guess was right. */
async function confirmWand(plateName: string): Promise<ConfirmInput> {
  return {
    profileId: catTower,
    plate: { name: plateName, requiredTags: ['small bed'] },
    objects: ['handle_1', 'handle_2', 'handle_3', 'handle_4'].map((object) => ({
      object,
      newPart: { name: `${plateName} handle` },
    })),
    slots: [
      { slot: 0, filamentProfileId: await profileId('Cat PLA Black'), grams: 41.3, feed: 'tool' },
    ],
    durationS: 8045,
    bedTempC: 60,
  };
}

beforeAll(async () => {
  t = await createTestApp();
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  mittens = (await t.createUser('mittens', 'mew-mew-mew', ['operator'])).id;
  await t.createUser('socks', 'socks-socks', ['viewer']);
  // Most tests here are about automatic versions, which a farm turns on.
  await t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now());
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
  const mini = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten Mini', bed });
  kittenMini = (
    await t.models.createProfile({
      modelId: mini.id,
      name: 'Kitten Mini 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    })
  ).id;
  t.hooks.notification.tap('test', (notification) => {
    notifications.push(notification);
  });
  t.hooks.notificationClosed.tap('test', (notification) => {
    closed.push(notification);
  });
  t.hooks.uploadChanged.tap('test', ({ waiting }) => {
    waitingCounts.push(waiting);
  });
  uploads = new UploadService(t);
});

afterAll(async () => {
  await t?.close();
});

describe('UploadService', () => {
  it('a browser upload waits with its proposal', async () => {
    const result = await uploads.receive(await store(WAND), {
      name: 'Wand handles x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
    expect(result.upload).toMatchObject({
      source: 'browser',
      sentBy: mittens,
      state: 'waiting',
      reasons: ['new_plate'],
      proposal: {
        profileId: catTower,
        plateId: null,
        newPlateName: 'Wand handles x4',
        mismatch: null,
        objectMap: [1, 2, 3, 4].map((n) => ({
          object: `handle_${n}`,
          partId: null,
          newPartName: 'Handle',
        })),
      },
    });
    expect(result.upload.analysis.slicer.name).toBe('OrcaSlicer');
    expect(result.upload.thumbnailSha256).not.toBeNull();
    expect(waitingCounts.at(-1)).toBe(
      await t.database.db
        .selectFrom('plate_uploads')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('state', '=', 'waiting')
        .executeTakeFirstOrThrow()
        .then((row) => Number(row.n)),
    );
  });

  it('a filament profile the farm has not seen is created for the profile', async () => {
    const created = (await t.colours.listProfiles({ printerProfileId: catTower })).map((p) => [
      p.name,
      p.material,
    ]);
    expect(created).toContainEqual(['Cat PLA Black', 'PLA']);
    expect(await t.colours.listProfiles({ printerProfileId: kittenMini })).toEqual([]);
  });

  it('confirming creates the plate, the parts, the version, its original, marked and thumbnail files and its objects', async () => {
    const received = await uploads.receive(await store(resliced(WAND, 'confirm')), {
      name: 'Laser wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const version = await uploads.confirm(
      received.upload.id,
      await confirmWand('Laser wand x4'),
      mittens,
    );
    expect(version).toMatchObject({ number: 1, hasFile: true, durationS: 8045, bedTempC: 60 });
    const plate = (await t.plates.list()).find((p) => p.name === 'Laser wand x4');
    expect(plate).toMatchObject({ printerProfileId: catTower, requiredTags: ['small bed'] });
    const part = (await t.parts.list()).find((p) => p.name === 'Laser wand x4 handle');
    expect(version.yields).toEqual({ [part?.id ?? '']: 4 });
    expect(version.slots).toEqual([
      {
        slot: 0,
        filamentProfileId: await profileId('Cat PLA Black'),
        grams: 41.3,
        feed: 'tool',
        nozzleC: null,
      },
    ]);
    const files = await t.plateFiles.files(version.id);
    expect(files.original).toBe(received.upload.sha256);
    expect(files.marked).not.toBeNull();
    expect(files.thumbnail).toBe(received.upload.thumbnailSha256);
    // A part without a picture takes the thumbnail.
    expect(part?.imageId).toBe(received.upload.thumbnailSha256);
    expect((await t.plateFiles.objects(version.id)).map((o) => [o.name, o.partId])).toEqual(
      [1, 2, 3, 4].map((n) => [`handle_${n}`, part?.id]),
    );
    expect(await t.uploads.get(received.upload.id)).toMatchObject({
      state: 'confirmed',
      versionId: version.id,
      decidedBy: mittens,
    });
    const uses = await t.database.db
      .selectFrom('file_usage')
      .select('consumer')
      .where('ref_id', '=', received.upload.id)
      .execute();
    expect(uses).toEqual([]);
  });

  it('reads a loop only when its last line ends, as Klipper does', async () => {
    const looped = ['M808 L5', ';LAYER_CHANGE', 'G1 X1 E1', 'M808'].join('\n');
    const read = async (text: string) =>
      (await readStoredGcode(t.files, await store(Buffer.from(text)))).repeat?.passes;
    expect(await read(`${looped}\n`)).toBe(5);
    expect(await read(looped)).toBeUndefined();
  });

  describe('the slicer settings of the file', () => {
    async function waiting(bytes: Buffer, name: string) {
      const received = await uploads.receive(await store(bytes), {
        name: `${name}.gcode`,
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      return received.upload;
    }

    it('ride on the waiting upload and stay out of the uploads API', async () => {
      const upload = await waiting(resliced(WAND, 'settings api'), 'Settings wand x4');
      expect(upload.analysis.settings?.values.printer_settings_id).toBe('Cat Tower 0.4');
      const session = await t.login('whiskers', 'purr-purr');
      const response = await t.app.inject({
        method: 'GET',
        url: `/api/uploads/${upload.id}`,
        cookies: { pb_session: session },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().analysis).not.toHaveProperty('settings');
    });

    it('go to the version a person confirms, and leave the upload', async () => {
      const upload = await waiting(resliced(WAND, 'settings by hand'), 'Kept wand x4');
      const version = await uploads.confirm(upload.id, await confirmWand('Kept wand x4'), mittens);
      const kept = await t.versionSettings.get(version.id);
      expect(kept?.settings?.slicer).toEqual({ name: 'OrcaSlicer', version: '2.2.0' });
      expect(kept?.settings?.values).toMatchObject({
        printer_settings_id: 'Cat Tower 0.4',
        filament_settings_id: '"Cat PLA Black"',
      });
      expect(kept?.settings?.values).not.toHaveProperty('filament used [g]');
      expect((await t.uploads.get(upload.id))?.analysis).not.toHaveProperty('settings');
    });

    it('go to a version made by itself', async () => {
      const first = await waiting(resliced(WAND, 'settings auto 1'), 'Self wand x4');
      await uploads.confirm(first.id, await confirmWand('Self wand x4'), mittens);
      const second = await uploads.receive(await store(resliced(WAND, 'settings auto 2')), {
        name: 'Self wand x4.gcode',
        source: 'slicer',
        by: null,
        endpoint: { id: null, profileId: catTower },
      });
      if (second.kind !== 'version_added') throw new Error(`answered ${second.kind}`);
      const kept = await t.versionSettings.get(second.version.id);
      expect(kept?.settings?.values.printer_settings_id).toBe('Cat Tower 0.4');
    });

    it('are known to be missing when the file has no settings block', async () => {
      const bare = Buffer.from(
        WAND.toString('utf8')
          .replace('; CONFIG_BLOCK_START\n', '')
          .replace('; CONFIG_BLOCK_END', ''),
      );
      const upload = await waiting(bare, 'Bare wand x4');
      expect(upload.analysis.settings).toBeNull();
      const version = await uploads.confirm(upload.id, await confirmWand('Bare wand x4'), mittens);
      expect(await t.versionSettings.get(version.id)).toMatchObject({ settings: null });
    });

    it('are left to the background pass for an upload stored before they were read', async () => {
      const upload = await waiting(resliced(WAND, 'settings before'), 'Old wand x4');
      await t.database.db
        .updateTable('plate_uploads')
        .set({ analysis: sql<string>`analysis - 'settings'` })
        .where('id', '=', upload.id)
        .execute();
      const version = await uploads.confirm(upload.id, await confirmWand('Old wand x4'), mittens);
      expect(await t.versionSettings.get(version.id)).toBeNull();
    });
  });

  it('the version keeps the nozzle temperature the file gives each filament, by hand and by itself', async () => {
    const hot = (note: string) =>
      Buffer.concat([
        resliced(WAND, note),
        Buffer.from('; nozzle_temperature = 215\n; filament_density = 1.27\n'),
      ]);
    const first = await uploads.receive(await store(hot('nozzle 1')), {
      name: 'Hot wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    const v1 = await uploads.confirm(first.upload.id, await confirmWand('Hot wand x4'), mittens);
    expect(v1.slots.map((slot) => slot.nozzleC)).toEqual([215]);
    expect(v1.slots.map((slot) => slot.slicerDensity)).toEqual([1.27]);
    const second = await uploads.receive(await store(hot('nozzle 2')), {
      name: 'Hot wand x4 v1.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    if (second.kind !== 'version_added') throw new Error(`answered ${second.kind}`);
    expect(second.version.slots.map((slot) => slot.nozzleC)).toEqual([215]);
    expect(second.version.slots.map((slot) => slot.slicerDensity)).toEqual([1.27]);
  });

  it('the marked file differs from the original by one line', async () => {
    const received = await uploads.receive(await store(resliced(WAND, 'marked')), {
      name: 'Marked wand x4.gcode',
      source: 'api',
      by: mittens,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const version = await uploads.confirm(
      received.upload.id,
      await confirmWand('Marked wand x4'),
      whiskers,
    );
    const files = await t.plateFiles.files(version.id);
    const read = async (sha: string | null) => {
      const stat = await t.files.stat(sha ?? '');
      if (stat === null) throw new Error('missing');
      const chunks: Buffer[] = [];
      for await (const chunk of await t.files.open(stat)) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString('utf8');
    };
    const original = await read(files.original);
    const marked = await read(files.marked);
    expect(marked.replace(`${markerLine(version.id)}\n`, '')).toBe(original);
    expect(marked.split('\n').length).toBe(original.split('\n').length + 1);
    // One copy of the gcode (12.4bm): the marked file is made from the original when it is read.
    expect(await t.files.stat(files.marked ?? '')).toMatchObject({
      backend: 'built',
      storedBytes: 0,
    });
  });

  it('confirming twice is refused', async () => {
    const received = await uploads.receive(await store(resliced(WAND, 'twice')), {
      name: 'Twice wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const input = await confirmWand('Twice wand x4');
    await uploads.confirm(received.upload.id, input, mittens);
    await expect(uploads.confirm(received.upload.id, input, mittens)).rejects.toBeInstanceOf(
      UploadStateError,
    );
    expect((await t.plates.list()).filter((p) => p.name === 'Twice wand x4')).toHaveLength(1);
  });

  describe('the thumbnail sizes of a profile', () => {
    /** A profile of its own with the filament profile the wand file names. */
    async function freshProfile(name: string): Promise<string> {
      const model = await t.models.getProfile(catTower);
      const created = await t.models.createProfile({ modelId: model?.modelId ?? '', name });
      await t.colours.createProfile({
        name: 'Cat PLA Black',
        printerProfileId: created.id,
        material: 'PLA',
      });
      return created.id;
    }

    async function confirmOn(profile: string, bytes: Buffer, plateName: string): Promise<void> {
      const received = await uploads.receive(await store(bytes), {
        name: `${plateName}.gcode`,
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      const input = await confirmWand(plateName);
      const black = (await t.colours.listProfiles({ printerProfileId: profile })).find(
        (found) => found.name === 'Cat PLA Black',
      );
      await uploads.confirm(
        received.upload.id,
        {
          ...input,
          profileId: profile,
          slots: input.slots.map((slot) => ({ ...slot, filamentProfileId: black?.id ?? '' })),
        },
        mittens,
      );
    }

    const sizesOf = async (profile: string) =>
      (await t.settings.overrides('profile', profile)).serviceThumbnails;

    it('the first confirmed file of a profile fills its sizes', async () => {
      const profile = await freshProfile('Cat Tower 0.5');
      expect(await sizesOf(profile)).toBeUndefined();
      await confirmOn(profile, resliced(WAND, 'sizes one'), 'Sizes wand x4');
      // The wand file carries a 48 pixel and a 300 pixel PNG thumbnail.
      expect(await sizesOf(profile)).toBe('48x48/PNG,300x300/PNG');
    });

    it('a second file does not change them', async () => {
      const profile = await freshProfile('Cat Tower 0.55');
      await confirmOn(profile, resliced(WAND, 'sizes two'), 'Sizes wand two x4');
      const other = Buffer.from(
        resliced(WAND, 'sizes three')
          .toString('utf8')
          .replace('thumbnail begin 48x48', 'thumbnail_QOI begin 16x16'),
      );
      await confirmOn(profile, other, 'Sizes wand three x4');
      expect(await sizesOf(profile)).toBe('48x48/PNG,300x300/PNG');
    });

    it('tells the settings listeners that a profile was filled in', async () => {
      const profile = await freshProfile('Cat Tower 0.7');
      let told = 0;
      const listening = new UploadService({
        ...t,
        profileValuesFilled: () => {
          told += 1;
        },
      });
      const received = await listening.receive(await store(resliced(WAND, 'sizes five')), {
        name: 'Sizes wand five x4.gcode',
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      const input = await confirmWand('Sizes wand five x4');
      const black = (await t.colours.listProfiles({ printerProfileId: profile })).find(
        (found) => found.name === 'Cat PLA Black',
      );
      await listening.confirm(
        received.upload.id,
        {
          ...input,
          profileId: profile,
          slots: input.slots.map((slot) => ({ ...slot, filamentProfileId: black?.id ?? '' })),
        },
        mittens,
      );
      expect(told).toBe(1);
    });

    it('does not tell the listeners when the profile already had its sizes', async () => {
      const profile = await freshProfile('Cat Tower 0.75');
      await t.settings.setOverrides(
        'profile',
        profile,
        { serviceThumbnails: '32x32/PNG' },
        t.clock.now(),
      );
      let told = 0;
      const listening = new UploadService({
        ...t,
        profileValuesFilled: () => {
          told += 1;
        },
      });
      const received = await listening.receive(await store(resliced(WAND, 'sizes six')), {
        name: 'Sizes wand six x4.gcode',
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      const input = await confirmWand('Sizes wand six x4');
      const black = (await t.colours.listProfiles({ printerProfileId: profile })).find(
        (found) => found.name === 'Cat PLA Black',
      );
      await listening.confirm(
        received.upload.id,
        {
          ...input,
          profileId: profile,
          slots: input.slots.map((slot) => ({ ...slot, filamentProfileId: black?.id ?? '' })),
        },
        mittens,
      );
      expect(told).toBe(0);
    });

    it('a value a person set stays', async () => {
      const profile = await freshProfile('Cat Tower 0.65');
      await t.settings.setOverrides(
        'profile',
        profile,
        { serviceThumbnails: '32x32/PNG' },
        t.clock.now(),
      );
      await confirmOn(profile, resliced(WAND, 'sizes four'), 'Sizes wand four x4');
      expect(await sizesOf(profile)).toBe('32x32/PNG');
    });
  });

  it('a slicer upload that matches the newest version becomes the next version with copied maps and a notification', async () => {
    const first = await uploads.receive(await store(resliced(WAND, 'auto 1')), {
      name: 'Auto wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    const v1 = await uploads.confirm(first.upload.id, await confirmWand('Auto wand x4'), mittens);
    notifications.length = 0;
    const second = await uploads.receive(await store(resliced(WAND, 'auto 2')), {
      name: 'Auto wand x4 v1.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    if (second.kind !== 'version_added') throw new Error(`answered ${second.kind}`);
    expect(second.plateName).toBe('Auto wand x4');
    expect(second.version).toMatchObject({
      number: 2,
      hasFile: true,
      yields: v1.yields,
      roles: v1.roles,
    });
    expect((await t.plateFiles.objects(second.version.id)).map((o) => o.partId)).toEqual(
      (await t.plateFiles.objects(v1.id)).map((o) => o.partId),
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      kind: 'plate_version_added',
      upload: { plateName: 'Auto wand x4', versionNumber: 2, slicer: 'OrcaSlicer', uploadId: null },
    });
    expect(notifications[0]?.recipientIds?.sort()).toEqual([whiskers, mittens].sort());

    // The same bytes again answer that this is the version already, and make nothing.
    const again = await uploads.receive(await store(resliced(WAND, 'auto 2')), {
      name: 'Auto wand x4.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    expect(again).toEqual({
      kind: 'already',
      plateName: 'Auto wand x4',
      versionNumber: 2,
      versionId: expect.any(String),
    });
    expect((await t.plates.list()).find((p) => p.name === 'Auto wand x4')?.versions).toHaveLength(
      2,
    );
  });

  it('a re-slice is compared with the version a person marked as current and copies its maps', async () => {
    const first = await uploads.receive(await store(resliced(WAND, 'chosen 1')), {
      name: 'Chosen wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    const v1 = await uploads.confirm(first.upload.id, await confirmWand('Chosen wand x4'), mittens);
    const plateId = (await t.plates.version(v1.id))?.plateId ?? '';
    // A newer version laid out otherwise, as when a re-slice moved the handles into one object.
    const v2 = await t.plates.addVersion(plateId, {
      yields: v1.yields,
      slots: v1.slots,
      durationS: 8000,
      bedTempC: 60,
    });
    await t.database.db.transaction().execute(async (trx) => {
      await t.plateFiles.setObjects(trx, v2.id, [
        { name: 'handles_all', outline: null, partId: null },
      ]);
    });
    await t.plates.choose(plateId, v1.id);

    const resent = await uploads.receive(await store(resliced(WAND, 'chosen 3')), {
      name: 'Chosen wand x4.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    if (resent.kind !== 'version_added') throw new Error(`answered ${resent.kind}`);
    expect(resent.version).toMatchObject({ number: 3, yields: v1.yields, roles: v1.roles });
    expect((await t.plateFiles.objects(resent.version.id)).map((o) => o.partId)).toEqual(
      (await t.plateFiles.objects(v1.id)).map((o) => o.partId),
    );
    expect((await t.plates.get(plateId))?.chosenVersionId).toBeNull();
  });

  it('a plate version a person looked at closes its notification, and only its plate’s', async () => {
    async function versionNotice(plateName: string) {
      const first = await uploads.receive(await store(resliced(WAND, `${plateName} 1`)), {
        name: `${plateName}.gcode`,
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
      await uploads.confirm(first.upload.id, await confirmWand(plateName), mittens);
      notifications.length = 0;
      const second = await uploads.receive(await store(resliced(WAND, `${plateName} 2`)), {
        name: `${plateName} v1.gcode`,
        source: 'slicer',
        by: null,
        endpoint: { id: null, profileId: catTower },
      });
      if (second.kind !== 'version_added') throw new Error(`answered ${second.kind}`);
      const notice = notifications.find((n) => n.kind === 'plate_version_added');
      if (notice?.upload?.plateId == null) throw new Error('No notice');
      return { notice, plateId: notice.upload.plateId };
    }
    const seen = await versionNotice('Seen wand');
    const unseen = await versionNotice('Unseen wand');

    await uploads.versionsSeen(seen.plateId);

    const open = (await t.notifications.open(['plate_version_added'])).map((n) => n.id);
    expect(open).not.toContain(seen.notice.id);
    expect(open).toContain(unseen.notice.id);
    expect(closed.find((n) => n.id === seen.notice.id)?.closedReason).toBe('version_seen');
  });

  it('a re-slice of a plate whose files have no objects becomes its next version with the same yields', async () => {
    const plain = (note: string) =>
      Buffer.from(
        `; generated by OrcaSlicer 2.2.0\nG28\nG1 X10 E1\n; ${note}\n; filament_settings_id = "Cat PLA Black"\n; filament_type = PLA\n; printer_settings_id = Cat Tower 0.4\n`,
      );
    const first = await uploads.receive(await store(plain('one')), {
      name: 'Post bases x2.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    const v1 = await uploads.confirm(
      first.upload.id,
      {
        profileId: catTower,
        plate: { name: 'Post bases x2', requiredTags: [] },
        objects: [{ object: '', newPart: { name: 'Post base' }, count: 2 }],
        slots: [
          { slot: 0, filamentProfileId: await profileId('Cat PLA Black'), grams: 80, feed: 'tool' },
        ],
        durationS: 3600,
        bedTempC: 60,
      },
      mittens,
    );
    const second = await uploads.receive(await store(plain('two')), {
      name: 'Post bases x2.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    expect(second.kind).toBe('version_added');
    if (second.kind === 'version_added') expect(second.version.yields).toEqual(v1.yields);
  });

  it('a re-slice that cannot become a version by itself waits and says so', async () => {
    const first = await uploads.receive(await store(resliced(WAND, 'colour 1')), {
      name: 'Colour wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    const v1 = await uploads.confirm(first.upload.id, await confirmWand('Colour wand x4'), mittens);
    // The handle gains a second colour, which version 1 does not map.
    const handle = Object.keys(v1.yields)[0] ?? '';
    await t.parts.renameRole(handle, (await t.parts.get(handle))?.roles[0]?.id ?? '', 'shaft');
    await t.parts.addRole(handle, 'grip');
    notifications.length = 0;
    const second = await uploads.receive(await store(resliced(WAND, 'colour 2')), {
      name: 'Colour wand x4.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    expect(second.kind).toBe('waiting');
    expect(notifications.map((n) => n.kind)).toEqual(['upload_waiting']);
  });

  it('a version’s file sent again under another name is that version already', async () => {
    const bytes = resliced(WAND, 'renamed');
    const first = await uploads.receive(await store(bytes), {
      name: 'Named wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    await uploads.confirm(first.upload.id, await confirmWand('Named wand x4'), mittens);
    const again = await uploads.receive(await store(bytes), {
      name: 'Named wand x4_PLA_2h14m.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    expect(again).toEqual({
      kind: 'already',
      plateName: 'Named wand x4',
      versionNumber: 1,
      versionId: expect.any(String),
    });
  });

  describe('a version’s file sent again repairs it and its marked copy', () => {
    async function marked(plateName: string, bytes: Buffer) {
      const first = await uploads.receive(await store(bytes), {
        name: `${plateName}.gcode`,
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
      if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
      const version = await uploads.confirm(first.upload.id, await confirmWand(plateName), mittens);
      const { marked: sha256 } = await t.plateFiles.files(version.id);
      if (sha256 === null) throw new Error('The version has no marked file');
      return { sha256, plain: await plainOf(sha256) };
    }

    async function plainOf(sha256: string): Promise<Buffer> {
      const file = await t.files.stat(sha256);
      if (file === null) throw new Error(`No stored file ${sha256}`);
      return Buffer.concat(await (await t.files.open(file)).toArray());
    }

    async function sendAgain(plateName: string, bytes: Buffer) {
      return uploads.receive(await store(bytes), {
        name: `${plateName}.gcode`,
        source: 'browser',
        by: mittens,
        endpoint: null,
      });
    }

    it('when its bytes went bad', async () => {
      const bytes = resliced(WAND, 'chewed copy');
      const { sha256, plain } = await marked('Chewed copy', bytes);
      // The marked copy keeps no bytes of its own: it is made from the original.
      const path = t.disk.blobPath(sha256Of(bytes));
      const onDisk = readFileSync(path);
      onDisk[onDisk.length >> 1] = (onDisk[onDisk.length >> 1] ?? 0) ^ 0xff;
      writeFileSync(path, onDisk);
      await expect(plainOf(sha256)).rejects.toMatchObject({ code: 'file_damaged' });

      const again = await sendAgain('Chewed copy', bytes);

      expect(again.kind).toBe('already');
      expect((await plainOf(sha256)).equals(plain)).toBe(true);
    });

    it('when its bytes went missing', async () => {
      const bytes = resliced(WAND, 'lost copy');
      const { sha256, plain } = await marked('Lost copy', bytes);
      rmSync(t.disk.blobPath(sha256Of(bytes)));
      await expect(plainOf(sha256)).rejects.toMatchObject({ code: 'file_missing' });

      const again = await sendAgain('Lost copy', bytes);

      expect(again.kind).toBe('already');
      expect((await plainOf(sha256)).equals(plain)).toBe(true);
    });
  });

  it('plateAutoVersion off makes it wait', async () => {
    const first = await uploads.receive(await store(resliced(WAND, 'off 1')), {
      name: 'Manual wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
    await uploads.confirm(first.upload.id, await confirmWand('Manual wand x4'), mittens);
    await t.settings.setFarm({ plateAutoVersion: 'off' }, t.clock.now());
    try {
      notifications.length = 0;
      const second = await uploads.receive(await store(resliced(WAND, 'off 2')), {
        name: 'Manual wand x4.gcode',
        source: 'slicer',
        by: null,
        endpoint: { id: null, profileId: catTower },
        printRequested: true,
      });
      if (second.kind !== 'waiting') throw new Error(`answered ${second.kind}`);
      expect(second.upload).toMatchObject({ reasons: [], printRequested: true, source: 'slicer' });
      expect(notifications.map((n) => n.kind)).toEqual(['upload_waiting']);
      expect(notifications[0]?.upload).toMatchObject({
        fileName: 'Manual wand x4.gcode',
        printRequested: true,
      });
    } finally {
      await t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now());
    }
  });

  it('a file from the endpoint sliced for another profile waits with the mismatch', async () => {
    notifications.length = 0;
    const result = await uploads.receive(await store(fixture('bambu-mouse-unit.gcode')), {
      name: 'Laser mouse shells x8.gcode',
      source: 'slicer',
      by: null,
      endpoint: { id: null, profileId: catTower },
    });
    if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
    expect(result.upload.reasons).toEqual(['new_plate', 'profile_mismatch']);
    expect(result.upload.proposal.mismatch).toEqual({
      slicedFor: 'Kitten Mini 0.6 mm',
      sentThrough: 'Cat Tower 0.4',
    });
    // The file's own profile gets its filament profiles too, so the dialog can switch to it.
    expect(
      (await t.colours.listProfiles({ printerProfileId: kittenMini })).map((p) => p.name),
    ).toEqual(['Cat PLA Matte Grey', 'Cat PLA Matte Pink']);
    expect(notifications[0]).toMatchObject({
      kind: 'upload_waiting',
      upload: { uploadId: result.upload.id, reasons: ['new_plate', 'profile_mismatch'] },
    });
  });

  it('the same file sent twice while it waits waits once', async () => {
    const bytes = resliced(fixture('unknown-slicer-post-base.gcode'), 'twice');
    const meta = { name: 'Post base.gcode', source: 'api' as const, by: mittens, endpoint: null };
    const first = await uploads.receive(await store(bytes), meta);
    const second = await uploads.receive(await store(bytes), meta);
    if (first.kind !== 'waiting' || second.kind !== 'waiting') throw new Error('not waiting');
    expect(second.upload.id).toBe(first.upload.id);
    expect(first.upload.reasons).toEqual(['new_plate', 'unknown_slicer']);
  });

  describe('the waiting notice closes once the upload is decided', () => {
    async function waitingNotice(note: string) {
      notifications.length = 0;
      const received = await uploads.receive(await store(resliced(WAND, note)), {
        name: `Decided wand ${note}.gcode`,
        source: 'api',
        by: mittens,
        endpoint: null,
      });
      if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
      const notice = notifications.find((n) => n.kind === 'upload_waiting');
      if (notice === undefined) throw new Error('No notice');
      return { upload: received.upload, notice };
    }

    /** Whether the stored notice is still open, and why the farm said it closed. */
    async function closedAs(id: string) {
      const open = await t.notifications.open(['upload_waiting']);
      return {
        closed: !open.some((n) => n.id === id),
        reason: closed.find((n) => n.id === id)?.closedReason ?? null,
      };
    }

    it('when it is confirmed', async () => {
      const { upload, notice } = await waitingNotice('confirmed');
      await uploads.confirm(upload.id, await confirmWand('Decided wand confirmed'), mittens);
      expect(await closedAs(notice.id)).toEqual({ closed: true, reason: 'upload_decided' });
    });

    it('a notice read back after a restart still names its upload', async () => {
      const { upload, notice } = await waitingNotice('restart');
      const store = createFarmStore({ notifications: t.notifications } as Parameters<
        typeof createFarmStore
      >[0]);
      const open = (await store.openNotifications()).find((n) => n.id === notice.id);
      expect(open?.upload).toMatchObject({ uploadId: upload.id });
    });

    it('when it is discarded, and leaves the notices of other uploads open', async () => {
      const other = await waitingNotice('other');
      const { upload, notice } = await waitingNotice('discarded');
      await uploads.discard(upload.id, mittens);
      expect(await closedAs(notice.id)).toEqual({ closed: true, reason: 'upload_decided' });
      expect(await closedAs(other.notice.id)).toEqual({ closed: false, reason: null });
    });
  });

  it('discarding releases the file', async () => {
    const received = await uploads.receive(await store(resliced(WAND, 'discard')), {
      name: 'Discarded wand.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    await uploads.discard(received.upload.id, mittens);
    expect((await t.uploads.get(received.upload.id))?.state).toBe('discarded');
    const uses = await t.database.db
      .selectFrom('file_usage')
      .select('sha256')
      .where('ref_id', '=', received.upload.id)
      .execute();
    expect(uses).toEqual([]);
    expect(waitingCounts.length).toBeGreaterThan(0);
  });

  it('a waiting upload cannot be confirmed with a slot profile of another printer profile', async () => {
    const received = await uploads.receive(await store(resliced(WAND, 'foreign')), {
      name: 'Foreign wand x4.gcode',
      source: 'browser',
      by: mittens,
      endpoint: null,
    });
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const foreign = await t.colours.createProfile({
      name: 'Kitten PLA',
      printerProfileId: kittenMini,
      material: 'PLA',
    });
    const input = await confirmWand('Foreign wand x4');
    const refused = await uploads
      .confirm(
        received.upload.id,
        {
          ...input,
          slots: [{ slot: 0, filamentProfileId: foreign.id, grams: 41.3, feed: 'tool' }],
        },
        mittens,
      )
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogRuleError);
    expect((refused as CatalogRuleError).code).toBe('foreign_profile');
    expect((await t.uploads.get(received.upload.id))?.state).toBe('waiting');
    expect((await t.plates.list()).some((p) => p.name === 'Foreign wand x4')).toBe(false);
  });

  it('a new part in a file with two slots gets its colour mapped by name', async () => {
    const received = await uploads.receive(
      await store(fixture('prusa-laser-mouse-pause-change.gcode')),
      {
        name: 'Laser mouse shells x8.gcode',
        source: 'browser',
        by: mittens,
        endpoint: null,
      },
    );
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const grey = await t.colours.createProfile({
      name: 'Cat PLA Grey',
      printerProfileId: catTower,
      material: 'PLA',
    });
    const version = await uploads.confirm(
      received.upload.id,
      {
        profileId: catTower,
        plate: { name: 'Laser mouse shells x8', requiredTags: [] },
        objects: received.upload.analysis.objects.map((o) => ({
          object: o.name,
          newPart: { name: 'Mouse shell' },
        })),
        roles: [{ newPart: 'Mouse shell', slot: 1 }],
        slots: [
          { slot: 0, filamentProfileId: grey.id, grams: 12.1, feed: 'pause' },
          { slot: 1, filamentProfileId: grey.id, grams: 3.4, feed: 'pause' },
        ],
        durationS: 3750,
        bedTempC: 60,
      },
      mittens,
    );
    const shell = (await t.parts.list()).find((p) => p.name === 'Mouse shell');
    expect(version.roles).toEqual([{ partId: shell?.id, roleId: shell?.roles[0]?.id, slot: 1 }]);
    expect(version.pauseChanges).toMatchObject([
      { toSlot: 1, share: 0.42 },
      { toSlot: 0, share: 0.77 },
    ]);
  });

  it('a file without objects is confirmed with a count per part', async () => {
    const received = await uploads.receive(
      await store(
        Buffer.from(
          '; generated by OrcaSlicer 2.2.0\nG28\nG1 X10 E1\n; filament_settings_id = "Cat PLA Black"\n; filament_type = PLA\n; printer_settings_id = Cat Tower 0.4\n',
        ),
      ),
      { name: 'Scratching post bases.gcode', source: 'browser', by: mittens, endpoint: null },
    );
    if (received.kind !== 'waiting') throw new Error(`answered ${received.kind}`);
    const version = await uploads.confirm(
      received.upload.id,
      {
        profileId: catTower,
        plate: { name: 'Scratching post bases', requiredTags: [] },
        objects: [{ object: '', newPart: { name: 'Scratching post base' }, count: 2 }],
        slots: [
          { slot: 0, filamentProfileId: await profileId('Cat PLA Black'), grams: 80, feed: 'tool' },
        ],
        durationS: null,
        bedTempC: null,
      },
      mittens,
    );
    expect(Object.values(version.yields)).toEqual([2]);
    expect(await t.plateFiles.objects(version.id)).toEqual([]);
  });
});

/** The garbage collector, exposed for this test only. */
function exposedGc(): (() => void) | null {
  try {
    setFlagsFromString('--expose-gc');
    return runInNewContext('gc') as () => void;
  } catch {
    return null;
  }
}

describe('a large upload', () => {
  const gc = exposedGc();
  it.skipIf(gc === null)(
    'a 400 MiB upload keeps the heap growth under 64 MiB',
    { timeout: 120_000 },
    async () => {
      const line = 'G1 X120.512 Y80.233 E0.04123 ; a move of the scratching post\n';
      const lines = Math.ceil((400 * 1024 * 1024) / line.length);
      async function* big() {
        yield '; generated by OrcaSlicer 2.2.0 on 2026-11-05 at 09:12:44\n';
        yield 'EXCLUDE_OBJECT_DEFINE NAME=post_base CENTER=10,10\n';
        const block = line.repeat(1024);
        for (let i = 0; i < lines / 1024; i++) yield block;
        yield '; filament_settings_id = "Cat PLA Black"\n; filament_type = PLA\n; printer_settings_id = Cat Tower 0.4\n';
      }
      const stored = await t.files.put(Readable.from(big()), GCODE_KIND);
      expect(stored.sizeBytes).toBeGreaterThanOrEqual(400 * 1024 * 1024);
      gc?.();
      const before = process.memoryUsage().heapUsed;
      let peak = before;
      // What the upload holds, without the garbage of the chunks it has read: how much of that lies
      // around at any moment is the collector's choice, and it grew past the limit by itself.
      const timer = setInterval(() => {
        gc?.();
        peak = Math.max(peak, process.memoryUsage().heapUsed);
      }, 100);
      try {
        const result = await uploads.receive(stored, {
          name: 'Big post bases.gcode',
          source: 'api',
          by: mittens,
          endpoint: null,
        });
        expect(result.kind).toBe('waiting');
      } finally {
        clearInterval(timer);
      }
      expect(peak - before).toBeLessThan(64 * 1024 * 1024);
    },
  );
});
