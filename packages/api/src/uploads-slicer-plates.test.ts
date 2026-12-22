import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';
import { type ReceiveMeta, UploadService } from './uploads.ts';

/**
 * What becomes of a file a farm plugin sends from a slicer plate (OrcaSlicer plugin design, release 2,
 * "When a send becomes a version", "A new plate from the slicer" and "Remember").
 */

let t: TestApp;
let uploads: UploadService;
let whiskers: string;
let catTower: string;
let handle: string;

const WAND = readFileSync(
  new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);

/** The wand handles sliced again: other bytes, the same objects and slots. */
const resliced = (note: string) => Buffer.concat([WAND, Buffer.from(`; re-sliced: ${note}\n`)]);

/** The wand handles with a fifth handle on the plate. */
function fiveHandles(note: string): Buffer {
  const text = WAND.toString('utf8').replace(
    /(EXCLUDE_OBJECT_DEFINE NAME=handle_4[^\n]*\n)/,
    '$1EXCLUDE_OBJECT_DEFINE NAME=handle_5 CENTER=190,80 POLYGON=[[180,70],[200,70],[200,90],[180,90]]\n',
  );
  return Buffer.from(`${text}; ${note}\n`);
}

/** The wand handles with the last object renamed to something no part is called. */
function withBell(note: string): Buffer {
  const text = WAND.toString('utf8').replaceAll('NAME=handle_4', 'NAME=bell_1');
  return Buffer.from(`${text}; ${note}\n`);
}

async function store(bytes: Buffer) {
  return t.files.put(Readable.from([bytes]), GCODE_KIND);
}

const KEY = { projectName: 'Cat wand', plateKey: '#1' };

function fromSlicer(
  name: string,
  sent: Partial<NonNullable<ReceiveMeta['slicerPlate']> & NonNullable<ReceiveMeta['choice']>> = {},
): ReceiveMeta {
  const { target = null, autoVersion = false, service, ...slicerPlate } = sent;
  return {
    name,
    source: 'slicer',
    by: whiskers,
    endpoint: { id: null, profileId: catTower },
    slicerPlate: { ...KEY, remember: false, ...slicerPlate },
    choice: { target, autoVersion, ...(service === undefined ? {} : { service }) },
  };
}

/** A plate of Cat Tower 0.4 with version 1 of the wand handles, confirmed by a person. */
async function wandPlate(name: string) {
  const first = await uploads.receive(await store(resliced(`${name} v1`)), {
    name: `${name}.gcode`,
    source: 'browser',
    by: whiskers,
    endpoint: null,
  });
  if (first.kind !== 'waiting') throw new Error(`answered ${first.kind}`);
  const pla = (await t.colours.listProfiles({ printerProfileId: catTower })).find(
    (profile) => profile.name === 'Cat PLA Black',
  );
  if (pla === undefined) throw new Error('No Cat PLA Black');
  const version = await uploads.confirm(
    first.upload.id,
    {
      profileId: catTower,
      plate: { name, requiredTags: ['small bed'] },
      objects: [1, 2, 3, 4].map((n) => ({ object: `handle_${n}`, partId: handle })),
      slots: [{ slot: 0, filamentProfileId: pla.id, grams: 41.3, feed: 'tool' }],
      durationS: 8045,
      bedTempC: 60,
    },
    whiskers,
  );
  return { id: await plateOf(version.id), version };
}

async function plateOf(versionId: string): Promise<string> {
  const found = await t.plates.version(versionId);
  if (found === null) throw new Error(`No version ${versionId}`);
  return found.plateId;
}

const keyOf = (projectName: string, plateKey = '#1') => ({
  printerProfileId: catTower,
  projectName,
  plateKey,
});

beforeAll(async () => {
  t = await createTestApp();
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  // The person decides in the plugin's window; the farm's own switch is not asked.
  await t.settings.setFarm({ plateAutoVersion: 'off' }, t.clock.now());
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
  handle = (await t.parts.create('Handle')).id;
  uploads = new UploadService(t);
});

afterAll(async () => {
  await t?.close();
});

describe('a send to a plate the person picked', () => {
  it('becomes the next version with the maps copied when the shape is unchanged', async () => {
    const plate = await wandPlate('Linked wand x4');
    const result = await uploads.receive(
      await store(resliced('linked 2')),
      fromSlicer('Cat wand.gcode', { target: { plateId: plate.id }, autoVersion: true }),
    );
    if (result.kind !== 'version_added') throw new Error(`answered ${result.kind}`);
    expect(result.plateName).toBe('Linked wand x4');
    expect(result.version.number).toBe(2);
    expect(result.version.yields).toEqual({ [handle]: 4 });
    expect(result.version.slots[0]?.filamentProfileId).toBe(
      plate.version.slots[0]?.filamentProfileId,
    );
  });

  it('waits with the plate picked and the reason when the objects changed', async () => {
    const plate = await wandPlate('Five wand x4');
    const result = await uploads.receive(
      await store(fiveHandles('five')),
      fromSlicer('Cat wand.gcode', { target: { plateId: plate.id }, autoVersion: true }),
    );
    if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
    expect(result.upload.proposal.plateId).toBe(plate.id);
    expect(result.upload.reasons).toContain('changed_objects');
  });

  it('waits with the plate picked without New version right away', async () => {
    await t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now());
    try {
      const plate = await wandPlate('Asked wand x4');
      const result = await uploads.receive(
        await store(resliced('asked 2')),
        fromSlicer('Cat wand.gcode', { target: { plateId: plate.id }, autoVersion: false }),
      );
      if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
      expect(result.upload.proposal.plateId).toBe(plate.id);
      expect(result.upload.slicerPlate).toEqual({
        ...KEY,
        remember: false,
        newPlateName: null,
        service: false,
      });
    } finally {
      await t.settings.setFarm({ plateAutoVersion: 'off' }, t.clock.now());
    }
  });
});

describe('a new plate from the slicer', () => {
  it('is made with version 1 when every object finds its part', async () => {
    const result = await uploads.receive(
      await store(resliced('new hollow')),
      fromSlicer('Cat wand.gcode', {
        projectName: 'Hollow wand',
        target: { newPlateName: 'Wand handles x4 hollow' },
        autoVersion: true,
      }),
    );
    if (result.kind !== 'version_added') throw new Error(`answered ${result.kind}`);
    expect(result.plateName).toBe('Wand handles x4 hollow');
    expect(result.version.number).toBe(1);
    expect(result.version.yields).toEqual({ [handle]: 4 });
    const plate = await t.plates.get(await plateOf(result.version.id));
    expect(plate).toMatchObject({ printerProfileId: catTower, requiredTags: [] });
  });

  it('waits with its name filled in when an object finds no part', async () => {
    const result = await uploads.receive(
      await store(withBell('new bell')),
      fromSlicer('Cat wand.gcode', {
        projectName: 'Bell wand',
        target: { newPlateName: 'Wand with a bell' },
        autoVersion: true,
      }),
    );
    if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
    expect(result.upload.proposal).toMatchObject({
      plateId: null,
      newPlateName: 'Wand with a bell',
    });
    expect(result.upload.reasons).toContain('new_plate');
    expect(result.upload.slicerPlate).toMatchObject({ newPlateName: 'Wand with a bell' });
  });

  it('waits without New version right away', async () => {
    const result = await uploads.receive(
      await store(resliced('new asked')),
      fromSlicer('Cat wand.gcode', {
        projectName: 'Asked hollow',
        target: { newPlateName: 'Asked hollow x4' },
        autoVersion: false,
      }),
    );
    expect(result.kind).toBe('waiting');
  });
});

describe('remember', () => {
  it('links the slicer plate to the plate picked, and moves the link', async () => {
    const first = await wandPlate('Remembered wand x4');
    const second = await wandPlate('Remembered wand x4 hollow');
    await uploads.receive(
      await store(resliced('remember 1')),
      fromSlicer('Remember.gcode', {
        projectName: 'Remember',
        target: { plateId: first.id },
        remember: true,
      }),
    );
    expect(await t.slicerLinks.find(keyOf('Remember'))).toMatchObject({
      plateId: first.id,
      madeBy: whiskers,
    });
    await uploads.receive(
      await store(resliced('remember 2')),
      fromSlicer('Remember.gcode', {
        projectName: 'Remember',
        target: { plateId: second.id },
        remember: true,
      }),
    );
    expect(await t.slicerLinks.find(keyOf('Remember'))).toMatchObject({ plateId: second.id });
  });

  it('leaves the link as it is without remember', async () => {
    const first = await wandPlate('Kept link x4');
    const other = await wandPlate('Kept link x4 try');
    await t.slicerLinks.put(keyOf('Kept link'), first.id, whiskers, t.clock.now());
    await uploads.receive(
      await store(resliced('kept 1')),
      fromSlicer('Kept.gcode', { projectName: 'Kept link', target: { plateId: other.id } }),
    );
    expect(await t.slicerLinks.find(keyOf('Kept link'))).toMatchObject({ plateId: first.id });
  });

  it('links a new plate made at once', async () => {
    const result = await uploads.receive(
      await store(resliced('remember new')),
      fromSlicer('Cat wand.gcode', {
        projectName: 'Remember new',
        target: { newPlateName: 'Remembered new x4' },
        autoVersion: true,
        remember: true,
      }),
    );
    if (result.kind !== 'version_added') throw new Error(`answered ${result.kind}`);
    expect(await t.slicerLinks.find(keyOf('Remember new'))).toMatchObject({
      plateId: await plateOf(result.version.id),
    });
  });
});

describe('a send without a target', () => {
  it('proposes the linked plate', async () => {
    const plate = await wandPlate('Proposed wand x4');
    await t.slicerLinks.put(keyOf('Proposed'), plate.id, whiskers, t.clock.now());
    const result = await uploads.receive(
      await store(resliced('proposed')),
      fromSlicer('Something else.gcode', { projectName: 'Proposed' }),
    );
    if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
    expect(result.upload.proposal.plateId).toBe(plate.id);
    expect(result.upload.reasons).not.toContain('new_plate');
  });
});

describe('confirming a waiting upload from a slicer plate', () => {
  it('makes or moves the link when asked, to the plate made', async () => {
    const plate = await wandPlate('Confirmed wand x4');
    const sent = await uploads.receive(
      await store(withBell('confirm bell')),
      fromSlicer('Bell.gcode', {
        projectName: 'Confirmed',
        target: { newPlateName: 'Confirmed bell' },
        autoVersion: true,
        remember: true,
      }),
    );
    if (sent.kind !== 'waiting') throw new Error(`answered ${sent.kind}`);
    const pla = plate.version.slots[0]?.filamentProfileId ?? '';
    const version = await uploads.confirm(
      sent.upload.id,
      {
        profileId: catTower,
        plate: { name: 'Confirmed bell', requiredTags: [] },
        objects: [
          ...[1, 2, 3].map((n) => ({ object: `handle_${n}`, partId: handle })),
          { object: 'bell_1', newPart: { name: 'Bell' } },
        ],
        slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3, feed: 'tool' }],
        durationS: 8045,
        bedTempC: 60,
        rememberSlicerPlate: true,
      },
      whiskers,
    );
    expect(await t.slicerLinks.find(keyOf('Confirmed'))).toMatchObject({
      plateId: await plateOf(version.id),
    });
  });

  it('leaves the link without being asked', async () => {
    const plate = await wandPlate('Unasked wand x4');
    const other = await wandPlate('Unasked wand x4 other');
    await t.slicerLinks.put(keyOf('Unasked'), plate.id, whiskers, t.clock.now());
    const sent = await uploads.receive(
      await store(fiveHandles('unasked')),
      fromSlicer('Unasked.gcode', { projectName: 'Unasked' }),
    );
    if (sent.kind !== 'waiting') throw new Error(`answered ${sent.kind}`);
    await uploads.confirm(
      sent.upload.id,
      {
        profileId: catTower,
        plate: { id: other.id },
        objects: [1, 2, 3, 4, 5].map((n) => ({ object: `handle_${n}`, partId: handle })),
        slots: [
          {
            slot: 0,
            filamentProfileId: plate.version.slots[0]?.filamentProfileId ?? '',
            grams: 41.3,
            feed: 'tool',
          },
        ],
        durationS: 8045,
        bedTempC: 60,
        rememberSlicerPlate: false,
      },
      whiskers,
    );
    expect(await t.slicerLinks.find(keyOf('Unasked'))).toMatchObject({ plateId: plate.id });
  });
});
