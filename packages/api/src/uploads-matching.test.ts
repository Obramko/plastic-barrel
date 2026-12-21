import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';
import { type ConfirmInput, UploadService } from './uploads.ts';

/**
 * Which plate and which parts the farm proposes for a file (M2b spec 2.3, 2.4): by what the file
 * holds, and by what people confirmed on any plate. Many projects arrive as `print.gcode`, so
 * most files here are called that.
 */

let t: TestApp;
let uploads: UploadService;
let whiskers: string;
let session: string;
let catTower: string;
let kittenMini: string;

const WAND = readFileSync(
  new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
  'utf8',
);

let sliced = 0;
/** A file with these objects; every call gives other bytes. */
function sliceOf(objects: string[]): Buffer {
  const lines = WAND.split('\n').filter((line) => !line.startsWith('EXCLUDE_OBJECT_DEFINE'));
  const at = WAND.split('\n').findIndex((line) => line.startsWith('EXCLUDE_OBJECT_DEFINE'));
  lines.splice(at, 0, ...objects.map((name) => `EXCLUDE_OBJECT_DEFINE NAME=${name} CENTER=10,10`));
  sliced += 1;
  return Buffer.from(`${lines.join('\n')}; sliced ${sliced}\n`);
}

const HANDLE = 'WAND_HANDLE.stl_id_0_copy_0';
const clips = (count: number) =>
  Array.from({ length: count }, (_, i) => `FEATHER_CLIP.stl_id_${i}_copy_0`);

async function send(
  objects: string[],
  { profileId = catTower, projectName = 'print', plateKey = '#9', name = 'print.gcode' } = {},
) {
  const file = await t.files.put(Readable.from([sliceOf(objects)]), GCODE_KIND);
  const result = await uploads.receive(file, {
    name,
    source: 'slicer',
    by: whiskers,
    endpoint: { id: null, profileId },
    slicerPlate: { projectName, plateKey, target: null, autoVersion: false, remember: false },
  });
  if (result.kind !== 'waiting') throw new Error(`answered ${result.kind}`);
  return result.upload;
}

type Sent = Awaited<ReturnType<typeof send>>;

/** Confirms a file into a plate the way a person does; answers the plate's id. */
async function confirm(upload: Sent, plate: string, part: { partId: string } | { name: string }) {
  const profileId = upload.proposal.profileId ?? '';
  const pla = (await t.colours.listProfiles({ printerProfileId: profileId })).find(
    (profile) => profile.name === 'Cat PLA Black',
  );
  const objects: ConfirmInput['objects'] = upload.analysis.objects.map(({ name: object }) =>
    'partId' in part ? { object, partId: part.partId } : { object, newPart: { name: part.name } },
  );
  const version = await uploads.confirm(
    upload.id,
    {
      profileId,
      plate: { name: plate, requiredTags: [] },
      objects,
      slots: [{ slot: 0, filamentProfileId: pla?.id ?? '', grams: 10, feed: 'tool' }],
      durationS: 600,
      bedTempC: 60,
    },
    whiskers,
  );
  return {
    plateId: (await t.plates.version(version.id))?.plateId ?? '',
    partId: Object.keys(version.yields)[0] ?? '',
  };
}

let handlePlate: { plateId: string; partId: string };
let clipPlate: { plateId: string; partId: string };

beforeAll(async () => {
  t = await createTestApp();
  whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  session = await t.login('whiskers', 'purr-purr');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const profile = async (name: string) => {
    const model = await t.models.createModel({ vendor: 'Whisker Works', name, bed });
    const made = await t.models.createProfile({
      modelId: model.id,
      name: `${name} 0.4`,
      variant: '0.4',
      nozzleDiameters: [0.4],
    });
    return made.id;
  };
  catTower = await profile('Cat Tower');
  kittenMini = await profile('Kitten Mini');
  uploads = new UploadService(t);
  // The part's name says nothing about the object's, as on a farm with Ukrainian part names.
  handlePlate = await confirm(await send([HANDLE]), 'Ручка x1', { name: 'Ручка' });
});

afterAll(async () => {
  await t?.close();
});

describe('a file called print.gcode', () => {
  it('with five clips is a new plate, not a version of the handle’s', async () => {
    const first = await send(clips(5));
    const second = await send(clips(1));
    expect(first.proposal.plateId).toBeNull();
    expect(first.reasons).toEqual(['new_plate']);
    expect(second.proposal.plateId).toBeNull();

    clipPlate = await confirm(second, 'Затискач x1', { name: 'Затискач' });
    // The file that waited meanwhile knows the clip once a person opens it.
    const opened = await t.app.inject({
      method: 'GET',
      url: `/api/uploads/${first.id}`,
      cookies: { pb_session: session },
    });
    expect(opened.json().proposal.objectMap).toEqual(
      clips(5).map((object) => ({ object, partId: clipPlate.partId, newPartName: null })),
    );
    // One clip and five clips are two plates.
    expect((await send(clips(5))).proposal.plateId).toBeNull();
  });

  it('with the handle again is the handle’s next version', async () => {
    const again = await send([HANDLE]);
    expect(again.proposal.plateId).toBe(handlePlate.plateId);
    expect(again.reasons).toEqual([]);
  });

  it('brings a known object to another printer profile as the same part', async () => {
    const other = await send([...clips(2), HANDLE], { profileId: kittenMini });
    expect(other.proposal.plateId).toBeNull();
    expect(other.proposal.objectMap.map((entry) => entry.partId)).toEqual([
      clipPlate.partId,
      clipPlate.partId,
      handlePlate.partId,
    ]);
  });
});

describe('a remembered link', () => {
  const key = { projectName: 'print', plateKey: '#1' };

  beforeAll(async () => {
    await t.slicerLinks.put(
      { printerProfileId: catTower, ...key },
      handlePlate.plateId,
      whiskers,
      t.clock.now(),
    );
  });

  it('stands for the plate’s object in another count, and for objects nobody knows', async () => {
    const two = await send([HANDLE, 'WAND_HANDLE.stl_id_1_copy_0'], key);
    expect(two.proposal.plateId).toBe(handlePlate.plateId);
    expect((await send(['tail_id_0_copy_0'], key)).proposal.plateId).toBe(handlePlate.plateId);
  });

  it('gives way to objects known as other parts, in the plugin’s window too, and stays', async () => {
    expect((await send(clips(1), key)).proposal.plateId).toBe(clipPlate.plateId);
    expect(await t.slicerLinks.find({ printerProfileId: catTower, ...key })).toMatchObject({
      plateId: handlePlate.plateId,
    });
  });
});

describe('with plateAutoVersion on', () => {
  beforeAll(() => t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now()));

  it('the same parts under another file name wait for a person', async () => {
    const waits = await send([HANDLE], { name: 'toy.gcode', projectName: 'toy' });
    expect(waits.proposal.plateId).toBe(handlePlate.plateId);
    expect(waits.reasons).toEqual([]);
  });

  it('the same parts under the plate’s file name become its version', async () => {
    await expect(send([HANDLE])).rejects.toThrow('version_added');
  });
});
