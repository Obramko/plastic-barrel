import { gzipSync } from 'node:zlib';
import { type FarmNotification, rectangleBed } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from '../print-test-support.ts';
import { resultOut } from './uploads.ts';

/** Print once and service plates from a farm plugin (plain printing 3, 9.2), on simulated printers. */

let farm: PrintFarm;
let whiskersId: string;
let whiskers: string;
let gingerId: string;
let ginger: string;
/** Whiskers may confirm files and start prints. */
let whiskersAddress: { segment: string; key: string };
/** Ginger may only send files. */
let gingerAddress: { segment: string; key: string };
/** Whiskers's address for Kitten Mini 0.6, which the wand handles were not sliced for. */
let miniAddress: { segment: string; key: string };
let luna: string;
let tiger: { id: string; sim: MoonrakerSim };
let pumpkin: string;
const notifications: FarmNotification[] = [];

const WAND = fixture('orca-wand-handles-one-slot.gcode');
let sends = 0;
/** The wand handles with a note that makes the bytes new. */
const unique = () => Buffer.concat([WAND, Buffer.from(`; send ${++sends}\n`)]);

function send(method: 'GET' | 'POST' | 'PUT', url: string, session: string, payload?: object) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
}

function slicer(
  method: 'GET' | 'POST' | 'PATCH',
  address: { segment: string; key: string },
  path: string,
  payload?: object | Buffer,
) {
  return farm.t.app.inject({
    method,
    url: `/slicer/${address.segment}/farm/${path}`,
    headers: {
      'x-api-key': address.key,
      ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

/** Sends a gcode through the address with the plugin's fields and answers the finished session. */
async function sendFile(
  address: { segment: string; key: string },
  fields: object,
  name = 'Keychain cat.gcode',
  plain = unique(),
) {
  const packed = gzipSync(plain);
  const opened = await slicer('POST', address, 'sessions', {
    name,
    sizeBytes: packed.length,
    plainSizeBytes: plain.length,
    encoding: 'gzip',
    print: true,
    ...fields,
  });
  expect(opened.statusCode).toBe(201);
  const id: string = opened.json().id;
  expect((await slicer('PATCH', address, `sessions/${id}?offset=0`, packed)).statusCode).toBe(200);
  expect((await slicer('POST', address, `sessions/${id}/finish`)).statusCode).toBe(202);
  for (;;) {
    const state = (await slicer('GET', address, `sessions/${id}`)).json();
    if (state.state !== 'processing') return state;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function lookup(address: { segment: string; key: string }, projectName: string, extra = {}) {
  return slicer('POST', address, 'plate-links/lookup', {
    projectName,
    plateKey: '#1',
    fileName: 'Keychain cat.gcode',
    objects: [],
    ...extra,
  });
}

const view = (id: string) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

const waitingAbout = (uploadId: string) =>
  notifications.filter((n) => n.kind === 'one_off_waiting' && n.upload?.uploadId === uploadId);

async function address(session: string, printerProfileId: string) {
  const made = (await send('POST', '/api/slicer-endpoints', session, { printerProfileId })).json();
  return { segment: made.endpoint.segment, key: made.key };
}

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  t.hooks.notification.tap('test', (notification) => {
    notifications.push(notification);
  });
  whiskersId = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  whiskers = await t.login('whiskers', 'purr-purr');
  await t.accounts.createRole('slicers', {
    labels: { en: 'Slicers' },
    permissions: ['files.upload', 'printers.view', 'notifications.view'],
  });
  gingerId = (await t.createUser('ginger', 'purr-purr-purr', ['slicers'])).id;
  ginger = await t.login('ginger', 'purr-purr-purr');
  whiskersAddress = await address(whiskers, farm.catTower);
  gingerAddress = await address(ginger, farm.catTower);
  const bed = { polygon: rectangleBed(180, 180), exclude: [], maxHeight: 180 };
  const small = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten Mini', bed });
  const kittenMini = (
    await t.models.createProfile({
      modelId: small.id,
      name: 'Kitten Mini 0.6',
      variant: '0.6',
      nozzleDiameters: [0.6],
    })
  ).id;
  miniAddress = await address(whiskers, kittenMini);
  tiger = await farm.addPrinter('Tiger');
  luna = (await farm.addPrinter('Luna')).id;
  pumpkin = (await farm.addPrinter('Pumpkin', { profileId: kittenMini })).id;
  await t.farm.latchNeedsCheck(luna, 'preheat_timeout');
  const loaded = await send('PUT', `/api/printers/${tiger.id}/filament`, whiskers, {
    filament: { material: 'PLA', colour: 'orange', remainingG: 640 },
  });
  expect(loaded.statusCode).toBe(200);
});

afterAll(async () => {
  await farm?.close();
});

describe('farm/info', () => {
  it('says whether the owner may start prints and send files', async () => {
    expect((await slicer('GET', whiskersAddress, 'info')).json()).toMatchObject({
      canConfirm: true,
      canStart: true,
      canUpload: true,
    });
    expect((await slicer('GET', gingerAddress, 'info')).json()).toMatchObject({
      canConfirm: false,
      canStart: false,
      canUpload: true,
    });
  });
});

describe('the printers of a lookup', () => {
  it('lists the printers that can start first, then the others, with what stops each', async () => {
    // One spool feeds every slot of the file.
    const answer = await lookup(whiskersAddress, 'Printers', { filamentG: [400, 300] });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ oneOff: null });
    expect(answer.json().printers).toEqual([
      {
        id: tiger.id,
        name: 'Tiger',
        canStart: true,
        refusals: [],
        state: 'idle',
        endsAt: null,
        spool: { material: 'PLA', colour: 'orange', name: null, remainingG: 640 },
        // Never a refusal: a person reads it (plain printing 3.2).
        lowFilament: { neededG: 700, remainingG: 640 },
      },
      {
        id: luna,
        name: 'Luna',
        canStart: false,
        refusals: [{ code: 'needs_check', words: 'Needs a check' }],
        state: 'idle',
        endsAt: null,
        spool: null,
        lowFilament: null,
      },
    ]);
  });

  it('says the reasons in the language of the address’s owner', async () => {
    await farm.t.settings.setUser(whiskersId, { language: 'uk' });
    try {
      const answer = await lookup(whiskersAddress, 'Printers');
      expect(answer.json().printers[1].refusals).toEqual([
        { code: 'needs_check', words: 'Потрібна перевірка' },
      ]);
      expect(answer.json().printers[0].lowFilament).toBeNull();
    } finally {
      await farm.t.settings.setUser(whiskersId, { language: 'en' });
    }
  });

  it('says the reasons in the language the plugin asks for', async () => {
    const answer = await lookup(whiskersAddress, 'Printers', { language: 'uk' });
    expect(answer.json().printers[1].refusals).toEqual([
      { code: 'needs_check', words: 'Потрібна перевірка' },
    ]);
    // A language the farm does not have falls back to the owner's.
    const other = await lookup(whiskersAddress, 'Printers', { language: 'xx' });
    expect(other.json().printers[1].refusals).toEqual([
      { code: 'needs_check', words: 'Needs a check' },
    ]);
  });

  it('lists no printers for someone who may not start prints', async () => {
    const answer = await lookup(gingerAddress, 'Printers');
    expect(answer.json().printers).toEqual([]);
  });
});

describe('Print once from the plugin', () => {
  it('starts on a free printer as the person who sent it, and remembers the choice', async () => {
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Keychain cat', plateKey: '#1' },
      oneOff: { printerId: tiger.id },
      remember: true,
    });
    expect(done.state).toBe('done');
    expect(done.result).toEqual({
      kind: 'one_off',
      uploadId: expect.any(String),
      start: {
        printerId: tiger.id,
        printerName: 'Tiger',
        runId: expect.any(String),
        waitingForPower: false,
        refusals: [],
      },
    });
    const { uploadId, start } = done.result;
    expect((await farm.t.uploads.get(uploadId))?.state).toBe('one_off');
    const run = await farm.t.runs.get(start.runId);
    expect(run).toMatchObject({ uploadId, versionId: null, startedBy: whiskersId });
    const stored = await farm.t.database.db
      .selectFrom('print_runs')
      .select('started_via')
      .where('id', '=', start.runId)
      .executeTakeFirstOrThrow();
    expect(stored.started_via).toBe('slicer');
    // The person knows from the plugin: nobody is told that it waits.
    expect(waitingAbout(uploadId)).toEqual([]);
    expect((await lookup(whiskersAddress, 'Keychain cat')).json().oneOff).toEqual({
      printerId: tiger.id,
    });

    await until('a bed target', () => (view(tiger.id).snapshot.heaters[0]?.target ?? 0) > 0);
    tiger.sim.tick(1000);
    await until(
      'the print',
      async () => (await farm.t.runs.get(start.runId))?.state === 'printing',
    );
    tiger.sim.finishPrint('complete');
    await until('the plate waits', () => view(tiger.id).state === 'awaiting_clear');
  });

  it('leaves a one-off file with the reason when the plate is not cleared', async () => {
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Keychain cat', plateKey: '#1' },
      oneOff: { printerId: tiger.id },
    });
    expect(done.result).toEqual({
      kind: 'one_off',
      uploadId: expect.any(String),
      start: {
        printerId: tiger.id,
        printerName: 'Tiger',
        runId: null,
        waitingForPower: false,
        refusals: [{ code: 'not_cleared', words: 'Plate not cleared' }],
      },
    });
    expect((await farm.t.uploads.get(done.result.uploadId))?.state).toBe('one_off');
    expect(waitingAbout(done.result.uploadId)).toEqual([]);
    const printers = (await lookup(whiskersAddress, 'Keychain cat')).json().printers;
    expect(printers[1]).toMatchObject({
      name: 'Tiger',
      canStart: false,
      state: 'awaiting_clear',
      refusals: [{ code: 'not_cleared', words: 'Plate not cleared' }],
    });
  });

  it('says why a start was refused in the language the plugin asks for', async () => {
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Keychain cat', plateKey: '#1' },
      oneOff: { printerId: tiger.id },
      language: 'uk',
    });
    expect(done.result.start).toMatchObject({
      runId: null,
      refusals: [{ code: 'not_cleared', words: 'Друк не знято' }],
    });
  });

  it('with Pick on the farm tells the people who start prints that the file waits', async () => {
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Cat bell', plateKey: '#1' },
      oneOff: { printerId: null },
      remember: true,
    });
    expect(done.result).toEqual({ kind: 'one_off', uploadId: expect.any(String), start: null });
    expect(waitingAbout(done.result.uploadId)).toHaveLength(1);
    expect((await lookup(whiskersAddress, 'Cat bell')).json().oneOff).toEqual({ printerId: null });
  });

  it('ignores the printer of someone who may not start prints, and the file waits', async () => {
    const done = await sendFile(gingerAddress, {
      slicerPlate: { projectName: 'Ginger keychain', plateKey: '#1' },
      oneOff: { printerId: tiger.id },
      remember: true,
    });
    expect(done.result).toEqual({ kind: 'one_off', uploadId: expect.any(String), start: null });
    const [told] = waitingAbout(done.result.uploadId);
    expect(told?.recipientIds).toContain(gingerId);
    // What the farm took is remembered: the farm's pick.
    expect((await lookup(gingerAddress, 'Ginger keychain')).json().oneOff).toEqual({
      printerId: null,
    });
  });

  it('keeps the link of a slicer plate linked to a plate', async () => {
    const plate = await farm.plateOf('Keychain cat x1');
    const key = { printerProfileId: farm.catTower, projectName: 'Linked cat', plateKey: '#1' };
    const link = await farm.t.slicerLinks.put(key, plate.id, whiskersId, farm.t.clock.now());
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Linked cat', plateKey: '#1' },
      oneOff: { printerId: null },
      remember: true,
    });
    expect(done.result.kind).toBe('one_off');
    const answer = (await lookup(whiskersAddress, 'Linked cat')).json();
    expect(answer.linked).toEqual({ id: link.id, plateId: plate.id, plateName: 'Keychain cat x1' });
    expect(answer.oneOff).toBeNull();
  });

  it('makes a file sliced for another profile one-off, and its start says why not', async () => {
    const done = await sendFile(miniAddress, {
      slicerPlate: { projectName: 'Mini keychain', plateKey: '#1' },
      oneOff: { printerId: pumpkin },
    });
    expect(done.result).toMatchObject({
      kind: 'one_off',
      start: { printerId: pumpkin, printerName: 'Pumpkin', runId: null },
    });
    expect(done.result.start.refusals).toContainEqual({
      code: 'other_profile',
      words: 'Sliced for another printer profile',
    });
    expect((await farm.t.uploads.get(done.result.uploadId))?.state).toBe('one_off');
  });
});

describe('a service plate from the plugin', () => {
  it('is made at once for a file sliced for the address’s profile', async () => {
    const done = await sendFile(whiskersAddress, {
      slicerPlate: { projectName: 'Bed wipe', plateKey: '#1' },
      target: { newPlateName: 'Bed wipe' },
      servicePlate: true,
    });
    expect(done.result).toMatchObject({
      kind: 'version_added',
      plateName: 'Bed wipe',
      versionNumber: 1,
    });
    const version = await farm.t.plates.version(done.result.versionId);
    const plate = await farm.t.plates.get(version?.plateId ?? '');
    expect(plate).toMatchObject({ name: 'Bed wipe', service: true });
    expect(version?.yields).toEqual({});
  });

  it('waits with the name and the box filled in for a file sliced for another profile', async () => {
    const done = await sendFile(miniAddress, {
      slicerPlate: { projectName: 'Mini wipe', plateKey: '#1' },
      target: { newPlateName: 'Mini wipe' },
      servicePlate: true,
    });
    expect(done.result.kind).toBe('waiting');
    const upload = (await send('GET', `/api/uploads/${done.result.uploadId}`, whiskers)).json();
    expect(upload.slicerPlate).toEqual({
      projectName: 'Mini wipe',
      plateKey: '#1',
      remember: false,
      newPlateName: 'Mini wipe',
      service: true,
    });
  });
});

describe('Print once of a file the farm has', () => {
  it('keeps bytes of a version’s file as a one-off file all the same, and remembers the choice', async () => {
    const bytes = unique();
    const made = await sendFile(
      whiskersAddress,
      {
        slicerPlate: { projectName: 'Wipe again', plateKey: '#1' },
        target: { newPlateName: 'Wipe again' },
        servicePlate: true,
      },
      'Wipe again.gcode',
      bytes,
    );
    expect(made.result.kind).toBe('version_added');
    const done = await sendFile(
      whiskersAddress,
      {
        slicerPlate: { projectName: 'Wipe again', plateKey: '#2' },
        oneOff: { printerId: null },
        remember: true,
      },
      'Wipe again.gcode',
      bytes,
    );
    expect(done.result).toEqual({ kind: 'one_off', uploadId: expect.any(String), start: null });
    expect((await farm.t.uploads.get(done.result.uploadId))?.state).toBe('one_off');
    expect((await lookup(whiskersAddress, 'Wipe again', { plateKey: '#2' })).json().oneOff).toEqual(
      { printerId: null },
    );
  });

  it('sends the same bytes again to the one-off file the farm keeps, not to a deleted one', async () => {
    const bytes = unique();
    const fields = { oneOff: { printerId: null } };
    const first = await sendFile(whiskersAddress, fields, 'Twice cat.gcode', bytes);
    const again = await sendFile(whiskersAddress, fields, 'Twice cat.gcode', bytes);
    expect(again.result.uploadId).toBe(first.result.uploadId);
    await farm.t.uploads.markDiscarded(first.result.uploadId, null);
    const after = await sendFile(whiskersAddress, fields, 'Twice cat.gcode', bytes);
    expect(after.result.uploadId).not.toBe(first.result.uploadId);
    expect((await farm.t.uploads.get(after.result.uploadId))?.state).toBe('one_off');
  });

  it('answers a one-off upload where the upload routes answer a received file', async () => {
    const done = await sendFile(whiskersAddress, { oneOff: { printerId: null } });
    const upload = await farm.t.uploads.get(done.result.uploadId);
    if (upload === null) throw new Error('No upload');
    expect(resultOut({ kind: 'one_off', upload }, new Map())).toMatchObject({
      kind: 'one_off',
      upload: { id: upload.id, state: 'one_off' },
    });
  });
});

describe('a printer that stops later', () => {
  it('says until when a print block holds it', async () => {
    const bella = (await farm.addPrinter('Bella')).id;
    const until = '2026-10-26T08:00:00.000Z';
    const created = await send('POST', '/api/print-blocks', whiskers, {
      scope: { kind: 'printer', id: bella },
      note: 'cat nap',
      timing: { kind: 'once', until },
    });
    expect(created.statusCode).toBe(201);
    const blocked = { code: 'print_blocked', words: 'Print block until 08:00', until };
    const printers = (await lookup(whiskersAddress, 'Blocked')).json().printers;
    expect(printers.find((p: { id: string }) => p.id === bella)?.refusals).toEqual([blocked]);
    const done = await sendFile(whiskersAddress, { oneOff: { printerId: bella } });
    expect(done.result.start).toMatchObject({ runId: null, refusals: [blocked] });
  });

  it('says that a start waits for power', async () => {
    const location = await farm.t.locations.default();
    const source = await farm.t.powerSources.create({
      locationId: location.id,
      name: 'Cat socket',
      capacity: 1,
    });
    await farm.t.farm.announcePowerChanged(source.id);
    const heater = await farm.addPrinter('Socks', { powerSourceId: source.id });
    heater.sim.setHeatRate('heater_bed', 0);
    const held = await farm.t.oneOffStarts.start({
      printerId: heater.id,
      uploadId: await farm.oneOffOf('Socks warm-up.gcode'),
      by: null,
      via: 'slicer',
    });
    if (!held.started) throw new Error(`Not started: ${held.reasons.join(', ')}`);
    await until(
      'the pre-heat',
      async () => (await farm.t.runs.get(held.runId))?.state === 'preheating',
    );
    const cleo = (await farm.addPrinter('Cleo', { powerSourceId: source.id })).id;
    const done = await sendFile(whiskersAddress, { oneOff: { printerId: cleo } });
    expect(done.result.start).toMatchObject({
      printerName: 'Cleo',
      runId: expect.any(String),
      waitingForPower: true,
      refusals: [],
    });
  });
});
