import { Readable } from 'node:stream';
import { rectangleBed } from '@plastic-barrel/core';
import { FILE_GRACE_MS, IMAGE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let viewer: string;
let operator: string;

const PNG_HEAD = Buffer.from('89504e470d0a1a0a', 'hex');

beforeAll(async () => {
  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
  operator = await t.login('tiger', 'roar-roar');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

async function waitForOnline(id: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (t.farm.view(id)?.snapshot.klippy === 'ready') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('printer never came online');
}

const archivePrinter = (session: string, printerId: string) =>
  t.app.inject({
    method: 'POST',
    url: `/api/printers/${printerId}/archive`,
    cookies: { pb_session: session },
  });

const deletePrinter = (session: string, printerId: string) =>
  t.app.inject({
    method: 'DELETE',
    url: `/api/printers/${printerId}`,
    cookies: { pb_session: session },
  });

describe('printer routes', () => {
  let id: string;

  it('creates a printer without ever echoing its key', async () => {
    const shelf = await t.places.create({ name: 'Cat tower', kind: 'rack', rows: 2, columns: 2 });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: {
        name: 'Mittens',
        baseUrl: sim.url,
        apiKey: 'cat-key',
        tags: ['small'],
        placement: { placeId: shelf.id, row: 1, column: 0 },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain('cat-key');
    id = created.json().id;
    await waitForOnline(id);
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/printers',
      cookies: { pb_session: viewer },
    });
    expect(list.body).not.toContain('cat-key');
    expect(list.json()[0]).toMatchObject({
      name: 'Mittens',
      tags: ['small'],
      place: { id: shelf.id, name: 'Cat tower', row: 1, column: 0 },
    });
    expect(list.json()[0].snapshot.klippy).toBe('ready');
  });

  it('shows the bed level check of a printer, off until someone turns it on', async () => {
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/printers',
      cookies: { pb_session: viewer },
    });
    expect(list.json()[0].bedLevel).toMatchObject({
      enabled: false,
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    });
    expect(['available', 'no_bed_mesh', 'no_probe', 'unknown']).toContain(
      list.json()[0].bedLevel.availability,
    );
  });

  it('says whether the file on the printer has a thumbnail, with the file time', async () => {
    sim.setFileMetadata('feather-clips.gcode', {
      estimated_time: 7200,
      modified: 1794700000,
      thumbnails: [{ width: 300, height: 300, relative_path: '.thumbs/feather-clips-300x300.png' }],
    });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'feather-clips.gcode', print_duration: 10 },
    });
    for (let i = 0; i < 200 && t.farm.view(id)?.snapshot.job.thumbnail == null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: viewer },
    });
    expect(response.json().snapshot.job.thumbnail).toEqual({ modifiedS: 1794700000 });
    sim.setStatus({ print_stats: { state: 'standby', filename: '', print_duration: 0 } });
  });

  it('lets a viewer look but not change modes', async () => {
    const response = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/mode`,
      cookies: { pb_session: viewer },
      payload: { mode: 'manual' },
    });
    expect(response.statusCode).toBe(403);
  });

  it('changes modes and clears checks for an operator', async () => {
    const mode = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/mode`,
      cookies: { pb_session: operator },
      payload: { mode: 'manual' },
    });
    expect(mode.json().mode).toBe('manual');
    const cleared = await t.app.inject({
      method: 'POST',
      url: '/api/printers/needs-check/clear',
      cookies: { pb_session: operator },
      payload: { ids: [id] },
    });
    expect(cleared.json()[0].needsCheck).toBeNull();
    expect((await t.printers.get(id))?.needsCheck).toBeNull();
  });

  it('records a first-connection notification', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/notifications',
      cookies: { pb_session: viewer },
    });
    expect(response.json()).toContainEqual(
      expect.objectContaining({ kind: 'needs_check', reason: 'first_connection' }),
    );
    const ids = response.json().map((n: { id: string }) => n.id);
    await t.app.inject({
      method: 'POST',
      url: '/api/notifications/read',
      cookies: { pb_session: viewer },
      payload: { ids },
    });
    const unread = await t.app.inject({
      method: 'GET',
      url: '/api/notifications?unread=true',
      cookies: { pb_session: viewer },
    });
    expect(unread.json()).toEqual([]);
  });

  it('clears a plate for an operator, never while a print is on it', async () => {
    const clear = (session: string, ids: string[]) =>
      t.app.inject({
        method: 'POST',
        url: '/api/printers/plate-cleared',
        cookies: { pb_session: session },
        payload: { printers: ids.map((printer) => ({ id: printer })) },
      });
    sim.setStatus({ print_stats: { state: 'printing', filename: 'laser-mouse.gcode' } });
    for (let i = 0; i < 200 && t.farm.view(id)?.state !== 'printing'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await clear(viewer, [id])).statusCode).toBe(403);
    const refused = await clear(operator, [id]);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe(
      'Cannot clear the plate while a print is on it: Mittens is printing or paused.',
    );
    expect(refused.json().code).toBe('plate_in_use');

    sim.setStatus({ print_stats: { state: 'complete' } });
    for (let i = 0; i < 200 && t.farm.view(id)?.state !== 'awaiting_clear'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(t.farm.view(id)?.state).toBe('awaiting_clear');
    const cleared = await clear(operator, [id]);
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().printers[0].state).toBe('idle');
    expect(cleared.json().repeats).toEqual([]);
    expect((await t.printers.get(id))?.plateCleared).toBe(true);
    expect(t.farm.lastVisitAt()).toEqual(t.clock.now());
  });

  it('records a plate cleared during a clearing hold, as a visit', async () => {
    sim.setStatus({ print_stats: { state: 'printing', filename: 'laser-mouse.gcode' } });
    for (let i = 0; i < 200 && t.farm.view(id)?.state !== 'printing'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    sim.setStatus({ print_stats: { state: 'complete' } });
    for (let i = 0; i < 200 && t.farm.view(id)?.state !== 'awaiting_clear'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const whiskers = await t.accounts.findUserByUsername('whiskers');
    await t.farm.setHold({
      note: 'visitors on site',
      endsAt: new Date('2026-10-26T17:00:00Z'),
      by: { userId: whiskers?.id ?? '', username: 'whiskers' },
    });

    const recorded = await t.app.inject({
      method: 'POST',
      url: '/api/printers/plate-cleared',
      cookies: { pb_session: operator },
      payload: { printers: [{ id }] },
    });
    expect(recorded.statusCode).toBe(200);
    expect(recorded.json().printers).toMatchObject([{ id, state: 'idle' }]);
    expect(t.farm.lastVisitAt()).toEqual(t.clock.now());
    expect(t.farm.hold()?.note).toBe('visitors on site');
  });

  it('repair, all rejected clears the plate and sends the printer to repair with the reasons', async () => {
    const clear = (session: string, printer: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url: '/api/printers/plate-cleared',
        cookies: { pb_session: session },
        payload: { printers: [{ id, outcome: 'repair_all_rejected', ...printer }] },
      });
    // A viewer may not clear: nothing is cleared and the mode stays.
    expect((await clear(viewer, {})).statusCode).toBe(403);
    expect((await clear(admin, { reasons: ['hairball'] })).json()).toMatchObject({
      code: 'invalid_request',
    });
    expect((await clear(admin, { reasons: ['adhesion'], rejects: {} })).statusCode).toBe(400);
    expect(t.farm.view(id)?.mode).not.toBe('out_of_service');

    const sent = await clear(admin, { reasons: ['other', 'clogged_nozzle'], note: ' fan duct ' });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().printers[0]).toMatchObject({
      mode: 'out_of_service',
      repair: {
        name: 'whiskers',
        via: 'web',
        reasons: ['clogged_nozzle', 'other'],
        note: 'fan duct',
      },
    });
    expect((await t.printers.get(id))?.repair?.reasons).toEqual(['clogged_nozzle', 'other']);
    const back = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/mode`,
      cookies: { pb_session: admin },
      payload: { mode: 'auto' },
    });
    expect(back.json()).toMatchObject({
      needsCheck: { reason: 'left_out_of_service' },
      repair: { reasons: ['clogged_nozzle', 'other'] },
    });
    await t.app.inject({
      method: 'POST',
      url: '/api/printers/needs-check/clear',
      cookies: { pb_session: admin },
      payload: { ids: [id] },
    });
  });

  it('names unknown printers when clearing plates', async () => {
    const missing = '00000000-0000-4000-8000-0000000000ff';
    const response = await t.app.inject({
      method: 'POST',
      url: '/api/printers/plate-cleared',
      cookies: { pb_session: operator },
      payload: { printers: [{ id }, { id: missing }] },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe(`No such printers: ${missing}`);
  });

  it('refuses a clear that names a run no longer waiting, or rejects without their outcome', async () => {
    const clear = (printer: Record<string, unknown>) =>
      t.app.inject({
        method: 'POST',
        url: '/api/printers/plate-cleared',
        cookies: { pb_session: operator },
        payload: { printers: [{ id, ...printer }] },
      });
    const gone = '00000000-0000-4000-8000-0000000000ee';
    const stale = await clear({ runId: gone });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'stale_clear' });
    expect(stale.json().error).toContain('Mittens');

    const part = '00000000-0000-4000-8000-0000000000dd';
    expect((await clear({ rejects: { [part]: 1 } })).json()).toMatchObject({
      code: 'invalid_request',
    });
    expect((await clear({ outcome: 'rejects' })).statusCode).toBe(400);
    const above = await clear({ outcome: 'rejects', rejects: { [part]: 1 } });
    expect(above.statusCode).toBe(400);
    expect(above.json()).toMatchObject({ code: 'reject_above_yield' });
  });

  it('stores no API key when the request gives an empty one or null', async () => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Pumpkin', baseUrl: sim.url, apiKey: null },
    });
    const pumpkin = created.json().id;
    expect(await t.printers.getSecret(pumpkin)).toBeNull();

    for (const apiKey of ['cat-key', null, 'cat-key', '']) {
      await t.app.inject({
        method: 'PATCH',
        url: `/api/printers/${pumpkin}`,
        cookies: { pb_session: admin },
        payload: { apiKey },
      });
      expect(await t.printers.getSecret(pumpkin)).toBe(apiKey === '' ? null : apiKey);
    }
    expect((await archivePrinter(admin, pumpkin)).statusCode).toBe(200);
    expect((await deletePrinter(admin, pumpkin)).statusCode).toBe(204);
  });

  it('shows a manager where the printer connects, never its key', async () => {
    const shown = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/connection`,
      cookies: { pb_session: admin },
    });
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toEqual({ adapter: 'moonraker', baseUrl: sim.url, hasApiKey: true });
    expect(shown.body).not.toContain('cat-key');

    for (const session of [viewer, operator]) {
      const refused = await t.app.inject({
        method: 'GET',
        url: `/api/printers/${id}/connection`,
        cookies: { pb_session: session },
      });
      expect(refused.statusCode).toBe(403);
    }

    await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: { apiKey: null },
    });
    const withoutKey = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/connection`,
      cookies: { pb_session: admin },
    });
    expect(withoutKey.json().hasApiKey).toBe(false);

    const unknown = await t.app.inject({
      method: 'GET',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/connection',
      cookies: { pb_session: admin },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('reconnects a printer whose API key changes', async () => {
    const changed = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: { apiKey: 'cat-key' },
    });
    expect(changed.statusCode).toBe(200);
    // A fresh adapter has not connected yet when the answer goes out.
    expect(changed.json().snapshot.klippy).not.toBe('ready');
    await waitForOnline(id);
  });

  it('keeps a printer connected when it moves or is renamed', async () => {
    const shelf = t.farm.view(id)?.place?.id;
    const moved = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: {
        name: 'Mittens the Second',
        tags: ['small', 'cat'],
        placement: { placeId: shelf, row: 0, column: 1 },
      },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({
      name: 'Mittens the Second',
      tags: ['small', 'cat'],
      place: { id: shelf, row: 0, column: 1 },
      snapshot: { klippy: 'ready' },
    });
    expect(t.farm.view(id)?.snapshot.klippy).toBe('ready');
  });

  it('serves the temperature history of a printer to viewers', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/temperatures?minutes=30`,
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    const history = response.json();
    expect(history.intervalS).toBe(5);
    expect(history.from).toBe('2026-10-26T03:00:00.000Z');
    expect(history.series).toContainEqual({
      id: 'heater_bed',
      kind: 'bed',
      temperatures: [22],
      targets: [0],
      powers: [0],
    });

    const tooLong = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/temperatures?minutes=121`,
      cookies: { pb_session: viewer },
    });
    expect(tooLong.statusCode).toBe(400);
    const unknown = await t.app.inject({
      method: 'GET',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/temperatures',
      cookies: { pb_session: viewer },
    });
    expect(unknown.statusCode).toBe(404);
    const anonymous = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}/temperatures`,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('shows the printer’s cameras with URLs a browser can load', async () => {
    sim.setWebcams([{ name: 'Whisker cam', stream_url: '/webcam/?action=stream', rotation: 180 }]);
    for (let i = 0; i < 200 && (t.farm.view(id)?.cameras.length ?? 0) === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const seen = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: viewer },
    });
    expect(seen.json().cameras).toEqual([
      {
        name: 'Whisker cam',
        enabled: true,
        service: 'mjpegstreamer',
        streamFormat: 'mjpeg',
        streamUrl: `${sim.url}/webcam/?action=stream`,
        snapshotUrl: null,
        rotation: 180,
        flipHorizontal: false,
        flipVertical: false,
        aspectRatio: 4 / 3,
      },
    ]);
  });

  it('keeps cameras hidden from the printer page for everyone, across a restart', async () => {
    expect(t.farm.view(id)?.hiddenCameras).toEqual([]);
    const refused = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-cameras`,
      cookies: { pb_session: viewer },
      payload: { cameras: ['Whisker cam'] },
    });
    expect(refused.statusCode).toBe(403);

    const hidden = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-cameras`,
      cookies: { pb_session: operator },
      payload: { cameras: ['Whisker cam', 'Tail cam', 'Whisker cam'] },
    });
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json().hiddenCameras).toEqual(['Whisker cam', 'Tail cam']);
    // A reload reads the printer from storage again, as a restart does.
    await t.farm.reload(id);
    const seen = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: viewer },
    });
    expect(seen.json().hiddenCameras).toEqual(['Whisker cam', 'Tail cam']);

    const shown = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-cameras`,
      cookies: { pb_session: operator },
      payload: { cameras: [] },
    });
    expect(shown.json().hiddenCameras).toEqual([]);
    const unknown = await t.app.inject({
      method: 'PUT',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/hidden-cameras',
      cookies: { pb_session: operator },
      payload: { cameras: [] },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('keeps the temperature series hidden on the chart for everyone, across a restart', async () => {
    expect(t.farm.view(id)?.hiddenTemperatureSeries).toEqual([]);
    const refused = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-temperature-series`,
      cookies: { pb_session: viewer },
      payload: { series: ['mcu'] },
    });
    expect(refused.statusCode).toBe(403);

    const hidden = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-temperature-series`,
      cookies: { pb_session: operator },
      payload: { series: ['mcu', 'temperature_sensor host', 'mcu'] },
    });
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json().hiddenTemperatureSeries).toEqual(['mcu', 'temperature_sensor host']);
    // A reload reads the printer from storage again, as a restart does.
    await t.farm.reload(id);
    const seen = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: viewer },
    });
    expect(seen.json().hiddenTemperatureSeries).toEqual(['mcu', 'temperature_sensor host']);

    const shown = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/hidden-temperature-series`,
      cookies: { pb_session: operator },
      payload: { series: [] },
    });
    expect(shown.json().hiddenTemperatureSeries).toEqual([]);
    const unknown = await t.app.inject({
      method: 'PUT',
      url: '/api/printers/00000000-0000-4000-8000-000000000000/hidden-temperature-series',
      cookies: { pb_session: operator },
      payload: { series: [] },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('updates and deletes a printer', async () => {
    const updated = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
      payload: { name: 'Mittens II' },
    });
    expect(updated.json().name).toBe('Mittens II');
    expect((await archivePrinter(admin, id)).statusCode).toBe(200);
    const removed = await deletePrinter(admin, id);
    expect(removed.statusCode).toBe(204);
    expect(t.farm.view(id)).toBeNull();
    const missing = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${id}`,
      cookies: { pb_session: admin },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('refuses to delete a printer with an open print block', async () => {
    const added = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Tiger', baseUrl: 'http://127.0.0.1:9', apiKey: null, placement: null },
    });
    const tiger = added.json().id;
    // Archiving lifts the blocks on a printer; a block set afterwards still stops the delete.
    expect((await archivePrinter(admin, tiger)).statusCode).toBe(200);
    await t.printBlocks.create(
      {
        scope: { kind: 'printer', id: tiger },
        note: 'moving Tiger',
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
      },
      t.clock.now(),
    );
    const refused = await deletePrinter(admin, tiger);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('printer_has_blocks');
    expect(await t.printers.getArchived(tiger)).not.toBeNull();
  });

  it('delete of an active printer answers 409 not_archived and removes nothing', async () => {
    const printerId = await newPrinter('Ginger');
    const refused = await deletePrinter(admin, printerId);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('not_archived');
    expect(await t.printers.get(printerId)).not.toBeNull();
    expect(t.farm.view(printerId)).not.toBeNull();
  });

  it('delete answers 404 for a printer that does not exist', async () => {
    const gone = await deletePrinter(admin, '00000000-0000-4000-8000-000000000000');
    expect(gone.statusCode).toBe(404);
    expect(gone.json().code).toBe('printer_not_found');
  });

  it('delete needs printers.delete', async () => {
    await t.accounts.createRole('manage_only', {
      labels: { en: 'Manage only' },
      permissions: ['printers.view', 'printers.manage'],
    });
    await t.accounts.createRole('archive_only', {
      labels: { en: 'Archive only' },
      permissions: ['printers.view', 'printers.archive'],
    });
    await t.accounts.createRole('delete_only', {
      labels: { en: 'Delete only' },
      permissions: ['printers.view', 'printers.delete'],
    });
    await t.createUser('ginger', 'nap-nap-nap', ['manage_only']);
    await t.createUser('toffee', 'nap-nap-nap', ['archive_only']);
    await t.createUser('biscuit', 'nap-nap-nap', ['delete_only']);
    const printerId = await newPrinter('Marble');
    expect((await archivePrinter(admin, printerId)).statusCode).toBe(200);
    for (const name of ['ginger', 'toffee']) {
      const session = await t.login(name, 'nap-nap-nap');
      expect((await deletePrinter(session, printerId)).statusCode).toBe(403);
    }
    expect(await t.printers.getArchived(printerId)).not.toBeNull();
    const session = await t.login('biscuit', 'nap-nap-nap');
    expect((await deletePrinter(session, printerId)).statusCode).toBe(204);
    expect(await t.printers.getArchived(printerId)).toBeNull();
  });

  it('gives a printer a profile and shows its model’s picture until it has its own photo', async () => {
    const model = await t.models.createModel({
      vendor: 'Whiskers Works',
      name: 'Pounce 220',
      bed: { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 },
    });
    const picture = (
      await t.files.put(
        Readable.from([Buffer.from('89504e470d0a1a0a706f756e6365', 'hex')]),
        IMAGE_KIND,
      )
    ).sha256;
    await t.models.setModelImage(model.id, picture, t.clock.now());
    const profile = await t.models.createProfile({ modelId: model.id, name: 'Pounce 0.4' });

    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name: 'Pounce', baseUrl: sim.url, apiKey: 'cat-key', profileId: profile.id },
    });
    expect(created.json()).toMatchObject({
      profileId: profile.id,
      photo: { id: picture, inherited: true },
    });
    const printerId: string = created.json().id;

    const photo = Buffer.from('ffd8ffe0706f756e6365', 'hex');
    const uploaded = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${printerId}/photo`,
      cookies: { pb_session: admin },
      headers: { 'content-type': 'image/jpeg' },
      payload: photo,
    });
    expect(uploaded.statusCode).toBe(200);
    expect(uploaded.json().photo).toMatchObject({ inherited: false });
    expect(t.farm.view(printerId)?.photo?.inherited).toBe(false);

    const back = await t.app.inject({
      method: 'DELETE',
      url: `/api/printers/${printerId}/photo`,
      cookies: { pb_session: admin },
    });
    expect(back.json().photo).toEqual({ id: picture, inherited: true });

    const noProfile = await t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${printerId}`,
      cookies: { pb_session: admin },
      payload: { profileId: null },
    });
    expect(noProfile.json()).toMatchObject({ profileId: null, photo: null });
  });

  async function newPrinter(name: string): Promise<string> {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
    });
    expect(created.statusCode).toBe(201);
    return created.json().id;
  }

  async function putPhoto(printerId: string, bytes: Buffer, cookie = admin) {
    return t.app.inject({
      method: 'PUT',
      url: `/api/printers/${printerId}/photo`,
      cookies: { pb_session: cookie },
      headers: { 'content-type': 'image/png' },
      payload: bytes,
    });
  }

  const shown = (sha256: string) =>
    t.app.inject({ method: 'GET', url: `/api/images/${sha256}`, cookies: { pb_session: viewer } });

  it('replacing one printer’s photo keeps the other’s', async () => {
    const first = await newPrinter('Biscuit');
    const second = await newPrinter('Toffee');
    const shared = Buffer.concat([PNG_HEAD, Buffer.from('shared')]);
    const one = await putPhoto(first, shared);
    const two = await putPhoto(second, shared);
    expect(one.statusCode).toBe(200);
    const sha256: string = one.json().photo.id;
    expect(two.json().photo.id).toBe(sha256);

    // Past the grace, so the only thing keeping the file is a use.
    t.clock.advance(FILE_GRACE_MS + 1000);
    expect(
      (await putPhoto(first, Buffer.concat([PNG_HEAD, Buffer.from('other')]))).statusCode,
    ).toBe(200);
    const kept = await shown(sha256);
    expect(kept.statusCode).toBe(200);
    expect(kept.rawPayload.equals(shared)).toBe(true);
    expect(t.farm.view(second)?.photo).toEqual({ id: sha256, inherited: false });

    const removed = await t.app.inject({
      method: 'DELETE',
      url: `/api/printers/${second}/photo`,
      cookies: { pb_session: admin },
    });
    expect(removed.statusCode).toBe(200);
    expect((await shown(sha256)).statusCode).toBe(404);
    expect(await t.files.stat(sha256)).toBeNull();
  });

  it('releases the photo of a printer that is deleted', async () => {
    const printerId = await newPrinter('Marmalade');
    const uploaded = await putPhoto(printerId, Buffer.concat([PNG_HEAD, Buffer.from('gone')]));
    const sha256: string = uploaded.json().photo.id;
    t.clock.advance(FILE_GRACE_MS + 1000);
    expect((await archivePrinter(admin, printerId)).statusCode).toBe(200);
    expect((await deletePrinter(admin, printerId)).statusCode).toBe(204);
    expect(await t.files.stat(sha256)).toBeNull();
  });

  it('refuses a photo that is no picture, or too big, and keeps the old one', async () => {
    const printerId = await newPrinter('Pepper');
    const current = await putPhoto(printerId, Buffer.concat([PNG_HEAD, Buffer.from('keep')]));
    const sha256: string = current.json().photo.id;

    const svg = await putPhoto(printerId, Buffer.from('<svg onload="alert(1)"/>'));
    expect(svg.statusCode).toBe(415);
    expect(svg.json().code).toBe('file_type_not_allowed');
    const big = await putPhoto(printerId, Buffer.concat([PNG_HEAD, Buffer.alloc(6 * 1024 * 1024)]));
    expect(big.statusCode).toBe(413);
    expect(big.json().code).toBe('file_too_large');
    expect(t.farm.view(printerId)?.photo).toEqual({ id: sha256, inherited: false });
  });

  it('refuses an unknown profile and a photo from someone who may not manage printers', async () => {
    const refused = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: {
        name: 'Ghost',
        baseUrl: sim.url,
        apiKey: null,
        profileId: '00000000-0000-4000-8000-000000000000',
      },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('unknown_profile');

    const any = t.farm.views()[0];
    const photo = await t.app.inject({
      method: 'PUT',
      url: `/api/printers/${any?.id}/photo`,
      cookies: { pb_session: operator },
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from('89504e470d0a1a0a', 'hex'),
    });
    expect(photo.statusCode).toBe(403);
  });
});

describe('a files folder shared between printers', () => {
  let owner: string;
  let sharer: string;

  const patch = (session: string, id: string, payload: object) =>
    t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${id}`,
      cookies: { pb_session: session },
      payload,
    });

  const add = async (name: string) => {
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: admin },
      payload: { name, baseUrl: sim.url, apiKey: 'cat-key' },
    });
    return created.json().id as string;
  };

  beforeAll(async () => {
    owner = await add('Folder Whiskers');
    sharer = await add('Folder Tom');
    await waitForOnline(owner);
    await waitForOnline(sharer);
  });

  it('a printer takes its files from another for someone who manages printers', async () => {
    expect((await patch(operator, sharer, { filesFromPrinterId: owner })).statusCode).toBe(403);
    const set = await patch(admin, sharer, { filesFromPrinterId: owner });
    expect(set.statusCode).toBe(200);
    expect(set.json().filesFromPrinterId).toBe(owner);
    expect(t.farm.view(sharer)?.filesFromPrinterId).toBe(owner);
  });

  it('a printer with an open run keeps its folder', async () => {
    const busy = await add('Folder Pumpkin');
    const run = await t.runs.create({
      printerId: busy,
      printerName: 'Folder Pumpkin',
      versionId: null,
      source: 'printer',
      startedBy: null,
      path: 'wand.gcode',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: t.clock.now(),
    });
    const refused = await patch(admin, busy, { filesFromPrinterId: owner });
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'printer_has_run']);
    expect((await patch(admin, busy, { name: 'Folder Pumpkin II' })).statusCode).toBe(200);
    await t.runs.setState(run.id, 'ended', t.clock.now(), { outcome: 'complete' });
    expect((await patch(admin, busy, { filesFromPrinterId: owner })).statusCode).toBe(200);
    await patch(admin, busy, { filesFromPrinterId: null });
  });

  it('says why a printer cannot take that folder', async () => {
    const third = await add('Folder Felix');
    const answers = await Promise.all([
      patch(admin, third, { filesFromPrinterId: third }),
      patch(admin, third, { filesFromPrinterId: sharer }),
      patch(admin, owner, { filesFromPrinterId: third }),
      patch(admin, third, { filesFromPrinterId: '00000000-0000-4000-8000-000000000000' }),
    ]);
    expect(answers.map((answer) => [answer.statusCode, answer.json().code])).toEqual([
      [409, 'printer_folder_self'],
      [409, 'printer_folder_not_own'],
      [409, 'printer_folder_in_use'],
      [409, 'printer_folder_gone'],
    ]);
  });

  it('the listing of a printer says that the folder is shared', async () => {
    const shared = {
      owner: { id: owner, name: 'Folder Whiskers' },
      sharers: [{ id: sharer, name: 'Folder Tom' }],
    };
    const listed = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${sharer}/gcode-files`,
      cookies: { pb_session: viewer },
    });
    expect(listed.json().sharedFolder).toEqual(shared);
  });

  it('archiving the owner hands the folder to the oldest sharer', async () => {
    const check = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${owner}/archive-check`,
      cookies: { pb_session: admin },
    });
    expect(check.json().folderHeir).toBe('Folder Tom');
    expect((await archivePrinter(admin, owner)).statusCode).toBe(200);
    expect(t.farm.view(sharer)?.filesFromPrinterId).toBeNull();
  });

  it('a printer goes back to a folder of its own', async () => {
    const other = await add('Folder Oscar');
    await patch(admin, other, { filesFromPrinterId: sharer });
    const cleared = await patch(admin, other, { filesFromPrinterId: null });
    expect(cleared.json().filesFromPrinterId).toBeNull();
  });
});
