import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { PROJECT_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { buildProject } from '../test-project.ts';

/** Plates for filled beds, and the files OrcaSlicer sends from them (fill the plate design 6). */

let t: TestApp;
let admin: string;
let tower: string;
let kitten: string;
let handle: string;
let clip: string;
let pla: string;
let address: { segment: string; key: string };

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
  'utf8',
);
let sends = 0;

/** A G-code with `copies` of each object, named as OrcaSlicer names them. */
function gcode(objects: Record<string, number>, filament = 'Cat PLA Black'): Buffer {
  const lines = Object.entries(objects).flatMap(([name, copies], id) =>
    Array.from(
      { length: copies },
      (_, copy) =>
        `EXCLUDE_OBJECT_DEFINE NAME=${name}_id_${id}_copy_${copy} CENTER=70,80 POLYGON=[[60,70],[80,70],[80,90],[60,90]]`,
    ),
  );
  sends += 1;
  return Buffer.from(
    `${WAND.replace(/^EXCLUDE_OBJECT_DEFINE.*\n/gm, '').replaceAll('Cat PLA Black', filament)}\n${lines.join('\n')}\n; send ${sends}\n`,
  );
}

function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  payload?: object,
  session = admin,
) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

function farm(method: 'GET' | 'POST' | 'PATCH', path: string, payload?: object | Buffer) {
  return t.app.inject({
    method,
    url: `/slicer/${address.segment}/farm/${path}`,
    headers: {
      'x-api-key': address.key,
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Sends a file as the OrcaSlicer plugin does and answers what became of it. */
async function send(file: Buffer, fields: object) {
  const opened = await farm('POST', 'sessions', {
    name: 'Cat wand.gcode',
    sizeBytes: file.length,
    plainSizeBytes: file.length,
    encoding: 'identity',
    print: false,
    ...fields,
  });
  expect(opened.statusCode).toBe(201);
  const { id } = opened.json();
  expect((await farm('PATCH', `sessions/${id}?offset=0`, file)).statusCode).toBe(200);
  expect((await farm('POST', `sessions/${id}/finish`)).statusCode).toBe(202);
  for (;;) {
    const state = (await farm('GET', `sessions/${id}`)).json();
    if (state.state !== 'processing') return state.result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The slicer plate of a bed, as the plugin names it. */
const slicerPlate = (fileName: string, bed: string) => ({
  slicerPlate: { projectName: `${fileName}_${bed}`, plateKey: bed },
});

/** A plate with one version of a handle and two clips, with its project. */
async function wand(name: string) {
  const plate = await t.plates.create({ name, printerProfileId: tower, requiredTags: ['small'] });
  const version = await t.plates.addVersion(plate.id, {
    yields: { [handle]: 1, [clip]: 2 },
    slots: [{ slot: 0, filamentProfileId: pla, grams: 41 }],
  });
  await t.uploads.transaction((trx) =>
    t.plateFiles.setObjects(trx, version.id, [
      { name: 'Wand_handle_id_0_copy_0', outline: null, partId: handle },
      { name: 'Clip.stl_id_1_copy_0', outline: null, partId: clip },
      { name: 'Clip.stl_id_1_copy_1', outline: null, partId: clip },
    ]),
  );
  const project = await t.files.put(
    Readable.from([
      buildProject({
        objects: [
          { id: 2, name: 'Wand handle' },
          { id: 4, name: 'Clip.stl' },
        ],
        plates: [
          [
            { object: 2, instance: 0 },
            { object: 4, instance: 0 },
            { object: 4, instance: 1 },
          ],
        ],
      }),
    ]),
    PROJECT_KIND,
  );
  await t.versionProjects.attach(
    version.id,
    project.sha256,
    {
      plateIndex: 1,
      slicer: { name: 'OrcaSlicer', version: '2.5.4', checked: true },
      objectSettings: [],
      differences: [],
    },
    null,
    t.clock.now(),
  );
  return { plateId: plate.id, versionId: version.id };
}

const SET = [
  { name: 'Wand handle', count: 1 },
  { name: 'Clip.stl', count: 2 },
];
const fill = (versionId: string, name: string, counts: number[], over: object = {}) =>
  call('POST', '/api/plates/fill', {
    versionId,
    projects: [{ name, printerProfileId: tower, objects: SET, counts, ...over }],
  });
const plateOf = async (id: string) => (await call('GET', `/api/plates/${id}`)).json();

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  admin = await t.login('whiskers', 'purr-purr');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const profile = { modelId: model.id, variant: '0.4', nozzleDiameters: [0.4] };
  tower = (await t.models.createProfile({ ...profile, name: 'Cat Tower 0.4' })).id;
  const small = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten', bed });
  kitten = (await t.models.createProfile({ modelId: small.id, name: 'Kitten 0.4' })).id;
  pla = (
    await t.colours.createProfile({
      name: 'Cat PLA Black',
      printerProfileId: tower,
      material: 'PLA',
    })
  ).id;
  handle = (await t.parts.create('Handle')).id;
  clip = (await t.parts.create('Clip')).id;
  const mine = (await call('POST', '/api/slicer-endpoints', { printerProfileId: tower })).json();
  address = { segment: mine.endpoint.segment, key: mine.key };
});

beforeEach(async () => {
  // A bed the farm asked for needs no switch.
  await t.settings.setFarm({ plateAutoVersion: 'off' }, t.clock.now());
});

afterAll(async () => {
  await t?.close();
});

describe('POST /api/plates/fill', () => {
  it('gives each bed a plate and says how to name the project', async () => {
    const source = await wand('Cat wand');
    const answer = await fill(source.versionId, 'Cat wand', [1, 5]);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({
      projects: [
        {
          name: 'Cat wand',
          fileName: 'Cat wand Cat Tower 0.4',
          beds: [
            {
              id: expect.any(String),
              count: 1,
              name: 'Cat wand ×1 – Cat Tower 0.4',
              plateId: source.plateId,
              plateName: 'Cat wand',
              made: false,
            },
            {
              id: expect.any(String),
              count: 5,
              name: 'Cat wand ×5 – Cat Tower 0.4',
              plateId: expect.any(String),
              plateName: 'Cat wand ×5 – Cat Tower 0.4',
              made: true,
            },
          ],
        },
      ],
    });
    const five = answer.json().projects[0].beds[1].plateId;
    expect(await plateOf(five)).toMatchObject({
      waitsForFile: true,
      versions: [],
      currentVersionId: null,
      requiredTags: ['small'],
    });
    expect((await plateOf(source.plateId)).waitsForFile).toBe(false);
  });

  it('refuses what it cannot fill and makes nothing', async () => {
    const source = await wand('Refused wand');
    const before = (await call('GET', '/api/plates')).json().length;
    const codes = async (answer: ReturnType<typeof call>) => {
      const { statusCode, json } = await answer;
      return [statusCode, json().code];
    };
    const objects = [{ name: 'Laser mouse', count: 1 }];
    expect(await codes(fill(source.versionId, 'Refused wand', [5], { objects }))).toEqual([
      400,
      'invalid_request',
    ]);
    const nobody = '00000000-0000-4000-8000-000000000000';
    const elsewhere = { printerProfileId: nobody };
    expect(await codes(fill(source.versionId, 'Refused wand', [5], elsewhere))).toEqual([
      400,
      'unknown_profile',
    ]);
    expect(await codes(fill(nobody, 'Refused wand', [5]))).toEqual([404, 'version_not_found']);
    await t.versionProjects.remove(source.versionId);
    expect(await codes(fill(source.versionId, 'Refused wand', [5]))).toEqual([
      404,
      'project_not_found',
    ]);
    expect((await call('GET', '/api/plates')).json()).toHaveLength(before);
  });

  it('needs both rights', async () => {
    const source = await wand('Forbidden wand');
    for (const permissions of [['catalog.manage'], ['files.confirm']]) {
      const name = `only_${permissions[0]?.replace('.', '_')}`;
      await t.accounts.createRole(name, { labels: { en: name }, permissions });
      await t.createUser(name, 'purr-purr', [name]);
      const session = await t.login(name, 'purr-purr');
      const answer = await call(
        'POST',
        '/api/plates/fill',
        {
          versionId: source.versionId,
          projects: [
            { name: 'Forbidden wand', printerProfileId: tower, objects: SET, counts: [5] },
          ],
        },
        session,
      );
      expect([answer.statusCode, answer.json().code]).toEqual([403, 'missing_permission']);
    }
  });
});

describe('a file sent from a filled bed', () => {
  /** Fills a bed with five sets and answers its plate. */
  async function five(name: string) {
    const source = await wand(name);
    const { projects } = (await fill(source.versionId, name, [5])).json();
    return {
      ...source,
      plateId: projects[0].beds[0].plateId as string,
      from: slicerPlate(`${name} Cat Tower 0.4`, `${name} ×5 – Cat Tower 0.4`),
    };
  }
  const FIVE = { Wand_handle: 5, 'Clip.stl': 10 };

  it('is proposed to the plugin and becomes version 1 of its plate by itself', async () => {
    const bed = await five('Feather wand');
    const lookup = await farm('POST', 'plate-links/lookup', {
      ...bed.from.slicerPlate,
      fileName: 'whatever.gcode',
      objects: [...Array(5).fill('Wand handle'), ...Array(10).fill('Clip.stl')],
    });
    expect(lookup.json()).toMatchObject({
      linked: null,
      proposed: { plateId: bed.plateId, plateName: 'Feather wand ×5 – Cat Tower 0.4' },
    });
    expect(await send(gcode(FIVE), bed.from)).toMatchObject({
      kind: 'version_added',
      plateName: 'Feather wand ×5 – Cat Tower 0.4',
      versionNumber: 1,
    });
    const plate = await plateOf(bed.plateId);
    expect(plate).toMatchObject({
      waitsForFile: false,
      versions: [
        {
          yields: { [handle]: 5, [clip]: 10 },
          slots: [{ slot: 0, filamentProfileId: pla }],
          hasFile: true,
        },
      ],
    });
    expect(plate.versions[0].roles).toHaveLength(2);
    const links = (await call('GET', `/api/plates/${bed.plateId}/slicer-links`)).json();
    expect(links).toMatchObject([{ ...bed.from.slicerPlate, madeByName: 'whiskers' }]);
    // From here it is a plate as any other: the farm's switch decides about the next version.
    expect(await send(gcode(FIVE), bed.from)).toMatchObject({ kind: 'waiting' });
    await t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now());
    expect(await send(gcode(FIVE), bed.from)).toMatchObject({ versionNumber: 2 });
  });

  it('goes where the plugin’s window proposed it, without a link when the person wants none', async () => {
    const bed = await five('Window wand');
    const choice = { target: { plateId: bed.plateId }, autoVersion: true, remember: false };
    expect(await send(gcode(FIVE), { ...bed.from, ...choice })).toMatchObject({ versionNumber: 1 });
    expect((await call('GET', `/api/plates/${bed.plateId}/slicer-links`)).json()).toEqual([]);
  });

  it('knows a project made before beds named their printer', async () => {
    const bed = await five('Older wand');
    const from = slicerPlate('Older wand Cat Tower 0.4', 'Older wand ×5');
    expect(await send(gcode(FIVE), from)).toMatchObject({ versionNumber: 1 });
    expect((await plateOf(bed.plateId)).waitsForFile).toBe(false);
  });

  it('waits when the person unticked the version in the window', async () => {
    const bed = await five('Careful wand');
    const choice = { target: { plateId: bed.plateId }, autoVersion: false };
    expect(await send(gcode(FIVE), { ...bed.from, ...choice })).toMatchObject({ kind: 'waiting' });
  });

  it('goes to another plate a person picked', async () => {
    const bed = await five('Picked wand');
    const other = await wand('Another wand');
    const choice = { target: { plateId: other.plateId }, autoVersion: true };
    const { kind, uploadId } = await send(gcode(FIVE), { ...bed.from, ...choice });
    expect(kind).toBe('waiting');
    const { proposal } = (await call('GET', `/api/uploads/${uploadId}`)).json();
    expect(proposal.plateId).toBe(other.plateId);
    expect((await plateOf(bed.plateId)).waitsForFile).toBe(true);
  });

  it('waits with its plate and parts proposed when a filament has no profile', async () => {
    const bed = await five('Odd wand');
    await t.colours.createProfile({
      name: 'cat petg white',
      printerProfileId: tower,
      material: 'PETG',
    });
    const { kind, uploadId } = await send(gcode(FIVE, 'Cat PETG White'), bed.from);
    expect(kind).toBe('waiting');
    const { proposal } = (await call('GET', `/api/uploads/${uploadId}`)).json();
    expect(proposal.plateId).toBe(bed.plateId);
    expect(new Set(proposal.objectMap.map((entry: { partId: string }) => entry.partId))).toEqual(
      new Set([handle, clip]),
    );
  });

  it('counts the parts of the bed when the file names no objects', async () => {
    const bed = await five('Quiet wand');
    expect(await send(gcode({}), bed.from)).toMatchObject({ versionNumber: 1 });
    expect((await plateOf(bed.plateId)).versions[0].yields).toEqual({ [handle]: 5, [clip]: 10 });
  });

  it('does not take a bed with another count, or one of another printer', async () => {
    const bed = await five('Strict wand');
    expect(await send(gcode({ Wand_handle: 4, 'Clip.stl': 8 }), bed.from)).toMatchObject({
      kind: 'waiting',
    });
    await fill(bed.versionId, 'Strict wand', [3], { printerProfileId: kitten });
    const from = slicerPlate('Strict wand Kitten 0.4', 'Strict wand ×3 – Kitten 0.4');
    expect(await send(gcode({ Wand_handle: 3, 'Clip.stl': 6 }), from)).toMatchObject({
      kind: 'waiting',
    });
  });
});

describe('a file from a bed whose parts were renamed', () => {
  const RENAMED = [
    { name: 'Wand handle', count: 1, renamedTo: 'Grip 1' },
    { name: 'Clip.stl', count: 2, renamedTo: 'Grip 2' },
  ];
  const partNames = async () =>
    (await t.parts.list({ archived: false })).map(({ name }) => name).sort();
  const proposalOf = async (uploadId: string) =>
    (await call('GET', `/api/uploads/${uploadId}`)).json().proposal.objectMap as Array<{
      object: string;
      partId: string | null;
      newPartName: string | null;
    }>;

  it('gives the same parts, which keep their names on the farm', async () => {
    const before = await partNames();
    const source = await wand('Renamed wand');
    const answer = await fill(source.versionId, 'Renamed wand', [5], { objects: RENAMED });
    const { plateId } = answer.json().projects[0].beds[0];
    const from = slicerPlate('Renamed wand Cat Tower 0.4', 'Renamed wand ×5 – Cat Tower 0.4');
    expect(await send(gcode({ Grip_1: 5, Grip_2: 10 }), from)).toMatchObject({ versionNumber: 1 });
    expect((await plateOf(plateId)).versions[0].yields).toEqual({ [handle]: 5, [clip]: 10 });
    expect(await partNames()).toEqual(before);
  });

  it('has the parts proposed when it waits, and also when it comes from elsewhere', async () => {
    const source = await wand('Slow wand');
    await fill(source.versionId, 'Slow wand', [5], {
      objects: RENAMED.map((object) => ({ ...object, renamedTo: `Slow ${object.renamedTo}` })),
    });
    const elsewhere = slicerPlate('print', '#1');
    const file = gcode({ Slow_Grip_1: 3, Slow_Grip_2: 3 });
    const { kind, uploadId } = await send(file, elsewhere);
    expect(kind).toBe('waiting');
    expect((await proposalOf(uploadId)).map(({ partId }) => partId)).toEqual([
      ...Array(3).fill(handle),
      ...Array(3).fill(clip),
    ]);
  });

  it('proposes a part the farm does not know under its new name', async () => {
    const source = await wand('Unknown wand');
    // Nobody said what the clip is.
    await t.uploads.transaction((trx) =>
      t.plateFiles.setObjects(trx, source.versionId, [
        { name: 'Wand_handle_id_0_copy_0', outline: null, partId: handle },
      ]),
    );
    const objects = [RENAMED[0], { name: 'Clip.stl', count: 2, renamedTo: 'Handle 7' }];
    await fill(source.versionId, 'Unknown wand', [5], { objects });
    const from = slicerPlate('Unknown wand Cat Tower 0.4', 'Unknown wand ×5 – Cat Tower 0.4');
    const { kind, uploadId } = await send(gcode({ Grip_1: 5, Handle_7: 10 }), from);
    expect(kind).toBe('waiting');
    const proposed = await proposalOf(uploadId);
    expect(proposed[0]).toMatchObject({ partId: handle, newPartName: null });
    expect(proposed[5]).toMatchObject({ partId: null, newPartName: 'Handle 7' });
  });

  it('becomes the next version of the plate the parts came from', async () => {
    const source = await wand('Own wand');
    await t.settings.setFarm({ plateAutoVersion: 'on' }, t.clock.now());
    await fill(source.versionId, 'Own wand', [1], { objects: RENAMED });
    const from = slicerPlate('Own wand Cat Tower 0.4', 'Own wand ×1 – Cat Tower 0.4');
    expect(await send(gcode({ Grip_1: 1, Grip_2: 2 }), from)).toMatchObject({ versionNumber: 2 });
    // The project it came from still knows its parts.
    const old = slicerPlate('Own wand', 'Plate 1');
    const file = gcode({ Wand_handle: 1, 'Clip.stl': 2 });
    const { uploadId } = await send(file, { ...old, name: 'Own wand.gcode' });
    expect((await proposalOf(uploadId)).map(({ partId }) => partId)).toEqual([handle, clip, clip]);
  });
});

describe('the project of a filled bed', () => {
  /** A project with a bed of so many sets for each count, as the page writes it. */
  const threeMf = (counts: number[], note = '', settings?: Record<string, string | string[]>) =>
    buildProject({
      ...(settings === undefined ? {} : { settings }),
      objects: [
        { id: 2, name: `Wand handle${note}` },
        { id: 4, name: 'Clip.stl' },
      ],
      plates: counts.map((count) => [
        ...Array.from({ length: count }, (_, instance) => ({ object: 2, instance })),
        ...Array.from({ length: count * 2 }, (_, instance) => ({ object: 4, instance })),
      ]),
    });
  const keep = (beds: string[], file: Buffer, session = admin) =>
    t.app.inject({
      method: 'PUT',
      url: `/api/plates/fill/project?beds=${beds.join(',')}`,
      cookies: { pb_session: session },
      headers: { 'content-type': 'application/octet-stream' },
      payload: file,
    });
  const bedOf = (plateId: string) => call('GET', `/api/plates/${plateId}/filled-bed`);
  async function filled(name: string, counts: number[]) {
    const source = await wand(name);
    const [project] = (await fill(source.versionId, name, counts)).json().projects;
    const beds = project.beds as Array<{ id: string; plateId: string }>;
    return { source, ids: beds.map(({ id }) => id), plates: beds.map(({ plateId }) => plateId) };
  }

  it('is downloaded from the plate that waits for its file', async () => {
    const { source, ids, plates } = await filled('Kept wand', [1, 5, 10]);
    const [own, five, ten] = plates as [string, string, string];
    expect((await bedOf(five)).json()).toEqual({
      fileName: 'Kept wand Cat Tower 0.4',
      count: 5,
      objects: [
        { name: 'Wand handle', count: 1, partId: handle },
        { name: 'Clip.stl', count: 2, partId: clip },
      ],
      source: { plateId: source.plateId, plateName: 'Kept wand' },
      project: null,
    });
    expect((await call('GET', `/api/plates/${five}/project`)).json().code).toBe(
      'project_not_found',
    );
    const file = threeMf([1, 5, 10]);
    const kept = await keep(ids, file);
    expect([kept.statusCode, kept.json()]).toEqual([200, { plateIds: [five, ten] }]);
    expect((await bedOf(ten)).json().project).toEqual({
      plate: 3,
      plates: 3,
      sizeBytes: file.length,
    });
    const download = await call('GET', `/api/plates/${five}/project`);
    expect(download.rawPayload).toEqual(file);
    // Filled again, the plate has another project under the same address.
    expect(download.headers['cache-control']).toBe('private, no-cache');
    // The farm knows a sent bed by the file's name.
    expect(decodeURIComponent(download.headers['content-disposition'] as string)).toContain(
      'Kept wand Cat Tower 0.4.3mf',
    );
    const other = await bedOf(own);
    expect([other.statusCode, other.json().code]).toEqual([404, 'fill_bed_not_found']);
  });

  it('is refused when its plates are not the beds, and for whoever makes no plates', async () => {
    const { ids } = await filled('Strange wand', [5, 10]);
    const answers = [
      await keep(ids, threeMf([5])),
      await keep(ids, threeMf([10, 5])),
      await keep(ids, threeMf([5, 10], ' of a dog')),
    ];
    for (const answer of answers) {
      expect([answer.statusCode, answer.json().code]).toEqual([409, 'project_mismatch']);
    }
    const nobody = '00000000-0000-4000-8000-000000000000';
    const gone = await keep([nobody], threeMf([5]));
    expect([gone.statusCode, gone.json().code]).toEqual([404, 'fill_bed_not_found']);
    expect((await keep(ids, Buffer.from('a cat'))).json().code).toBe('not_3mf');
    const refused = await keep(
      ids,
      threeMf([5, 10]),
      await t.login('only_files_confirm', 'purr-purr'),
    );
    expect(refused.statusCode).toBe(403);
  });

  it('comes in parts when it is large', async () => {
    const { ids, plates } = await filled('Large wand', [5]);
    const file = threeMf([5]);
    const opened = await call('POST', '/api/plates/fill/project/sessions', {
      name: 'Large wand Cat Tower 0.4.3mf',
      sizeBytes: file.length,
      beds: ids,
    });
    expect(opened.statusCode).toBe(201);
    const url = `/api/upload-sessions/${opened.json().id}`;
    await t.app.inject({
      method: 'PATCH',
      url: `${url}?offset=0`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'application/octet-stream' },
      payload: file,
    });
    await call('POST', `${url}/finish`);
    await expect
      .poll(async () => (await call('GET', url)).json())
      .toMatchObject({
        state: 'done',
        result: { plateIds: plates },
      });
    expect((await bedOf(plates[0] as string)).json().project.sizeBytes).toBe(file.length);
  });

  /** Uploads a file by hand and links it to the plate, as the plate's page does. */
  async function link(plateId: string, objects: Record<string, number>) {
    const sent = await t.app.inject({
      method: 'POST',
      url: '/api/uploads?source=browser&name=sliced.gcode',
      cookies: { pb_session: admin },
      headers: { 'content-type': 'application/octet-stream' },
      payload: gcode(objects),
    });
    const { result } = sent.json();
    expect(result.kind).toBe('waiting');
    const upload = (await call('GET', `/api/uploads/${result.upload.id}`)).json();
    expect(upload.candidates.plates.map(({ id }: { id: string }) => id)).toContain(plateId);
    const confirmed = await call('POST', `/api/uploads/${result.upload.id}/confirm`, {
      profileId: tower,
      plate: { id: plateId },
      objects: upload.proposal.objectMap.map(
        ({ object, partId }: { object: string; partId: string | null }) => ({ object, partId }),
      ),
      slots: [{ slot: 0, filamentProfileId: pla, grams: 41, feed: 'tool' }],
      durationS: 3600,
      bedTempC: 60,
    });
    expect(confirmed.statusCode).toBeLessThan(300);
    return (await plateOf(plateId)).versions[0].id as string;
  }

  it('goes to version 1 when a person adds the sliced file by hand', async () => {
    const { ids, plates } = await filled('Hand wand', [1, 5]);
    const five = plates[1] as string;
    const file = threeMf([1, 5]);
    await keep(ids, file);
    const versionId = await link(five, { Wand_handle: 5, 'Clip.stl': 10 });
    expect((await call('GET', `/api/plate-versions/${versionId}/project`)).rawPayload).toEqual(
      file,
    );
    expect((await t.versionProjects.get(versionId))?.plateIndex).toBe(2);
    expect((await bedOf(five)).statusCode).toBe(404);
  });

  it('does not go to a version sliced from something else', async () => {
    const { ids, plates } = await filled('Changed wand', [5]);
    await keep(ids, threeMf([5]));
    const versionId = await link(plates[0] as string, { Wand_handle: 4, 'Clip.stl': 10 });
    expect(await t.versionProjects.get(versionId)).toBeNull();
    expect((await call('GET', `/api/plates/${plates[0]}/project`)).statusCode).toBe(404);
  });

  it('does not go to a version when it has no settings to have sliced it with', async () => {
    const { ids, plates } = await filled('Bare wand', [5]);
    const settings = { compatible_machine_expression_group: ['1==0', '1==0', ''] };
    expect((await keep(ids, threeMf([5], '', settings))).statusCode).toBe(200);
    expect((await call('GET', `/api/plates/${plates[0]}/project`)).statusCode).toBe(200);
    const versionId = await link(plates[0] as string, { Wand_handle: 5, 'Clip.stl': 10 });
    expect(await t.versionProjects.get(versionId)).toBeNull();
  });

  it('makes way for the one the plugin sends', async () => {
    const { ids, plates } = await filled('Sent wand', [5]);
    await keep(ids, threeMf([5]));
    const from = slicerPlate('Sent wand Cat Tower 0.4', 'Sent wand ×5 – Cat Tower 0.4');
    const { versionId } = await send(gcode({ Wand_handle: 5, 'Clip.stl': 10 }), from);
    expect(await t.versionProjects.get(versionId)).toBeNull();
    expect((await call('GET', `/api/plates/${plates[0]}/project`)).statusCode).toBe(404);
  });
});
