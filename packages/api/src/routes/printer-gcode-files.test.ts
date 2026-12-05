import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { rectangleBed } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrinterFileService } from '../printer-files.ts';
import { createTestApp, SERVICE_FILES_OFF, type TestApp } from '../test-app.ts';

/** Counts how often Luna's folders are read. */
function readsOfFolders() {
  const adapter = t.farm.adapter(luna) as { gcodeFolder: (dir: string) => Promise<unknown> };
  return vi.spyOn(adapter, 'gcodeFolder');
}

let t: TestApp;
let sim: MoonrakerSim;
let admin: string;
let operator: string;
let viewer: string;
let luna: string;
let mittens: string;
let catTower: string;
let mittensSim: MoonrakerSim;
let service: PrinterFileService;

function fixture(name: string): Uint8Array {
  return new Uint8Array(
    readFileSync(new URL(`../../../core/src/printing/fixtures/${name}`, import.meta.url)),
  );
}

const WAND = fixture('orca-wand-handles-one-slot.gcode');
const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function call(method: 'GET' | 'POST', cookie: string, url: string, payload?: object) {
  return t.app.inject({
    method,
    url,
    cookies: { pb_session: cookie },
    ...(payload === undefined ? {} : { payload }),
  });
}

const list = (dir = '') =>
  call('GET', viewer, `/api/printers/${luna}/gcode-files?dir=${encodeURIComponent(dir)}`);

beforeAll(async () => {
  t = await createTestApp();
  // Every service file is on by default; these tests count what lies on the printer.
  await t.settings.setFarm(SERVICE_FILES_OFF, t.clock.now());
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  viewer = await t.login('socks', 'meow-meow');
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const profile = await t.models.createProfile({
    modelId: tower.id,
    name: 'Cat Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  catTower = profile.id;
  const mini = await t.models.createModel({ vendor: 'Whisker Works', name: 'Kitten Mini', bed });
  await t.models.createProfile({
    modelId: mini.id,
    name: 'Kitten Mini 0.6',
    variant: '0.6',
    nozzleDiameters: [0.6],
  });
  sim.files.put('wand.gcode', WAND, 1_800_000_000);
  sim.files.setMetadata('wand.gcode', {
    estimated_time: 8045,
    slicer: 'OrcaSlicer',
    nozzle_diameter: 0.4,
    first_layer_bed_temp: 60,
    thumbnails: [
      { width: 32, height: 32, size: 7, relative_path: '.thumbs/wand-32x32.png' },
      { width: 300, height: 300, size: 7, relative_path: '.thumbs/wand-300x300.png' },
    ],
  });
  sim.files.put('.thumbs/wand-300x300.png', PICTURE);
  sim.files.put('no-picture.gcode', WAND);
  sim.files.put('farm/Cat Café/near.gcode', WAND);
  sim.files.put('Cat Café/far.gcode', WAND);
  const printer = await t.printers.create({
    name: 'Luna',
    adapter: 'moonraker',
    baseUrl: sim.url,
    apiKey: 'cat-key',
    profileId: profile.id,
  });
  luna = printer.id;
  await t.settings.setOverrides('printer', luna, { printerPathPrefix: 'farm' }, t.clock.now());
  await t.farm.reload(luna);
  mittensSim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  mittens = (
    await t.printers.create({
      name: 'Mittens',
      adapter: 'moonraker',
      baseUrl: mittensSim.url,
      apiKey: 'cat-key',
      profileId: profile.id,
    })
  ).id;
  await t.farm.reload(mittens);
  for (const id of [luna, mittens]) {
    for (let i = 0; i < 300 && t.farm.view(id)?.snapshot.connection !== 'online'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  service = new PrinterFileService({
    ...t,
    adapters: (id) => t.farm.adapter(id),
  });
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
  await mittensSim?.stop();
});

describe("a printer's files", () => {
  it('the files on Luna are listed with time and slicer', async () => {
    const answer = await list();
    expect(answer.statusCode).toBe(200);
    const { files, dir } = answer.json();
    expect(dir).toBe('');
    expect(files[1]).toEqual({
      path: 'wand.gcode',
      name: 'wand.gcode',
      sizeBytes: WAND.byteLength,
      modifiedAt: '2027-01-15T08:00:00.000Z',
      estimatedTimeS: 8045,
      slicer: 'OrcaSlicer',
      nozzleMm: 0.4,
      bedTempC: 60,
      recorded: null,
      adopted: false,
      wanted: null,
      thumbnailUrl: `/api/printers/${luna}/gcode-files/thumbnail?path=wand.gcode&v=1800000000000`,
    });
    expect(files[0]).toMatchObject({ path: 'no-picture.gcode', thumbnailUrl: null, slicer: null });
  });

  it('a folder is read on its own and lists its subfolders', async () => {
    const { folders, files, dir } = (await list('farm')).json();
    expect(dir).toBe('farm');
    expect(folders).toEqual([{ name: 'Cat Café', managed: true }]);
    expect(files).toEqual([]);
    const deep = (await list('farm/Cat Café')).json();
    expect(deep.files.map((file: { path: string }) => file.path)).toEqual([
      'farm/Cat Café/near.gcode',
    ]);
  });

  it('the prefix folder farm is managed and Cat Café is not', async () => {
    expect((await list()).json().folders).toEqual([
      { name: 'Cat Café', managed: false },
      { name: 'farm', managed: true },
    ]);
  });

  it('a folder with .. is refused', async () => {
    expect((await list('../config')).statusCode).toBe(400);
  });

  it("a file's thumbnail is served and one without answers 404", async () => {
    const url = `/api/printers/${luna}/gcode-files/thumbnail`;
    const shown = await call('GET', viewer, `${url}?path=wand.gcode`);
    expect(shown.statusCode).toBe(200);
    expect(shown.headers['content-type']).toBe('image/png');
    expect(new Uint8Array(shown.rawPayload)).toEqual(PICTURE);
    expect((await call('GET', viewer, `${url}?path=no-picture.gcode`)).statusCode).toBe(404);
  });

  it('a thumbnail read after its folder does not list the folder again', async () => {
    await list();
    const reads = readsOfFolders();
    const url = `/api/printers/${luna}/gcode-files/thumbnail?path=wand.gcode`;
    expect((await call('GET', viewer, url)).statusCode).toBe(200);
    expect((await call('GET', viewer, url)).statusCode).toBe(200);
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });

  it('a thumbnail with its file’s version may be cached, one without may not', async () => {
    const url = `/api/printers/${luna}/gcode-files/thumbnail?path=wand.gcode`;
    const versioned = await call('GET', viewer, `${url}&v=1800000000000`);
    expect(versioned.headers['cache-control']).toBe('private, max-age=86400');
    expect((await call('GET', viewer, url)).headers['cache-control']).toBeUndefined();
  });

  it('a folder’s pictures come from one read, the newest four at most', async () => {
    for (const [i, name] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      const path = `pictures/${name}.gcode`;
      sim.files.put(path, WAND, 1_800_000_000 + i);
      sim.files.setMetadata(path, {
        thumbnails: [{ width: 32, height: 32, size: 7, relative_path: `.thumbs/${name}.png` }],
      });
    }
    sim.files.put('pictures/plain.gcode', WAND, 1_900_000_000);
    const reads = readsOfFolders();
    const answer = await call(
      'GET',
      viewer,
      `/api/printers/${luna}/gcode-files/pictures?dir=pictures`,
    );
    expect(answer.statusCode).toBe(200);
    const urls: string[] = answer.json().urls;
    expect(urls.map((url) => /path=pictures%2F(\w)/.exec(url)?.[1])).toEqual(['e', 'd', 'c', 'b']);
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
  });

  it('a folder without pictures has none', async () => {
    const answer = await call(
      'GET',
      viewer,
      `/api/printers/${luna}/gcode-files/pictures?dir=${encodeURIComponent('Cat Café')}`,
    );
    expect(answer.json()).toEqual({ urls: [] });
  });

  it('a viewer cannot import', async () => {
    const answer = await call('POST', viewer, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['wand.gcode'],
    });
    expect(answer.statusCode).toBe(403);
  });

  describe('in the background', () => {
    async function importLater(path: string) {
      const answer = await call('POST', operator, `/api/printers/${luna}/gcode-files/import`, {
        paths: [path],
        background: true,
      });
      expect(answer.statusCode).toBe(202);
      return answer.json().jobs[0] as { id: string; path: string };
    }
    async function jobOf(id: string) {
      const jobs = (await call('GET', operator, '/api/imports')).json();
      return jobs.find((job: { id: string }) => job.id === id);
    }
    async function settled(id: string) {
      for (let i = 0; i < 300; i++) {
        const job = await jobOf(id);
        if (job.state !== 'running') return job;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('The import did not settle');
    }

    it('an import answers at once, reports its progress and ends as an upload', async () => {
      const large = new Uint8Array(WAND.length + 4096);
      large.set(WAND);
      sim.files.put('large-wand.gcode', large);
      const release = sim.files.holdDownloads();
      const job = await importLater('large-wand.gcode');

      for (let i = 0; i < 300 && (await jobOf(job.id)).sentBytes === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(await jobOf(job.id)).toMatchObject({
        state: 'running',
        printerId: luna,
        printerName: 'Luna',
        name: 'large-wand.gcode',
        totalBytes: large.length,
      });
      expect((await jobOf(job.id)).sentBytes).toBeGreaterThan(0);

      release();
      const done = await settled(job.id);
      expect(done).toMatchObject({ state: 'done', result: { kind: 'waiting' } });
    });

    it('a cancelled import leaves no upload', async () => {
      const bytes = new Uint8Array(WAND.length + 8192);
      bytes.set(WAND);
      sim.files.put('stopped-wand.gcode', bytes);
      const release = sim.files.holdDownloads();
      const job = await importLater('stopped-wand.gcode');

      const stopped = await call('POST', operator, `/api/imports/${job.id}/cancel`);
      release();

      expect(stopped.statusCode).toBe(200);
      expect(await settled(job.id)).toMatchObject({ state: 'cancelled' });
      const waiting = await t.uploads.list({ state: 'waiting' });
      expect(waiting.map((upload) => upload.sourcePath)).not.toContain('stopped-wand.gcode');
    });

    it('a cancel ends an import still in line at once', async () => {
      const first = new Uint8Array(WAND.length + 12_288);
      first.set(WAND);
      sim.files.put('first-in-line.gcode', first);
      sim.files.put('second-in-line.gcode', WAND);
      const release = sim.files.holdDownloads();
      await importLater('first-in-line.gcode');
      const second = await importLater('second-in-line.gcode');

      await call('POST', operator, `/api/imports/${second.id}/cancel`);

      expect((await jobOf(second.id)).state).toBe('cancelled');
      release();
    });

    it('a cancel ends an import whose printer went silent', async () => {
      const bytes = new Uint8Array(WAND.length + 16_384);
      bytes.set(WAND);
      sim.files.put('silent-wand.gcode', bytes);
      const release = sim.files.holdDownloads();
      const job = await importLater('silent-wand.gcode');
      for (let i = 0; i < 300 && (await jobOf(job.id)).sentBytes === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      await call('POST', operator, `/api/imports/${job.id}/cancel`);

      expect(await settled(job.id)).toMatchObject({ state: 'cancelled' });
      release();
    });

    it('a file that is gone ends as a failed import', async () => {
      const job = await importLater('no-such-file.gcode');
      expect(await settled(job.id)).toMatchObject({ state: 'failed', error: 'not_found' });
    });
  });

  it('importing two files makes two waiting uploads', async () => {
    const other = new Uint8Array([...WAND, ...new TextEncoder().encode('; other\n')]);
    sim.files.put('second.gcode', other);
    const before = { rpc: sim.received.length, http: sim.httpRequests.length };
    const answer = await call('POST', operator, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['wand.gcode', 'second.gcode'],
    });
    expect(answer.statusCode).toBe(200);
    const { results } = answer.json();
    expect(results).toMatchObject([
      { path: 'wand.gcode', result: { kind: 'waiting', upload: { source: 'printer' } } },
      { path: 'second.gcode', result: { kind: 'waiting' } },
    ]);
    const upload = await t.uploads.get(results[0].result.upload.id);
    expect(upload).toMatchObject({ sourcePrinterId: luna, sourcePath: 'wand.gcode' });

    // nothing but GET reaches the printer during an import
    const http = sim.httpRequests.slice(before.http);
    expect(http.length).toBeGreaterThan(0);
    expect(http.every((request) => request.startsWith('GET '))).toBe(true);
    expect(
      sim.received
        .slice(before.rpc)
        .filter(
          (call) => !/^(server\.|printer\.objects|printer\.info|machine\.)/.test(call.method),
        ),
    ).toEqual([]);
    expect(sim.files.uploads).toEqual([]);
  });

  it('a file sliced for Kitten Mini 0.6 on Luna waits with "taken from Luna"', async () => {
    const text = new TextDecoder().decode(WAND).replaceAll('Cat Tower 0.4', 'Kitten Mini 0.6');
    const bytes = new TextEncoder().encode(
      `${text.replace(/nozzle_diameter = [\d.,]+/, 'nozzle_diameter = 0.6')}; kitten\n`,
    );
    sim.files.put('kitten.gcode', bytes);
    const answer = await call('POST', admin, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['kitten.gcode'],
    });
    const { result } = answer.json().results[0];
    expect(result.upload.reasons).toContain('profile_mismatch');
    expect(result.upload.proposal.mismatch).toMatchObject({
      sentThrough: 'Cat Tower 0.4',
      takenFrom: 'Luna',
    });
  });

  it('a file the printer no longer has answers not_found for that path only', async () => {
    const other = new Uint8Array([...WAND, ...new TextEncoder().encode('; third\n')]);
    sim.files.put('third.gcode', other);
    const answer = await call('POST', admin, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['gone.gcode', 'third.gcode'],
    });
    expect(answer.json().results).toMatchObject([
      { path: 'gone.gcode', error: 'not_found' },
      { path: 'third.gcode', result: { kind: 'waiting' } },
    ]);
  });

  it('a download that breaks off answers for that path only', async () => {
    const big = new Uint8Array([...WAND, ...new TextEncoder().encode('; broken\n')]);
    const next = new Uint8Array([...WAND, ...new TextEncoder().encode('; after it\n')]);
    sim.files.put('broken.gcode', big);
    sim.files.put('after.gcode', next);
    sim.files.breakDownloadOnce();
    const answer = await call('POST', admin, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['broken.gcode', 'after.gcode'],
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().results).toMatchObject([
      { path: 'broken.gcode', error: 'unavailable' },
      { path: 'after.gcode', result: { kind: 'waiting' } },
    ]);
  });

  it('a file that is not gcode answers why for that path', async () => {
    sim.files.put('picture.gcode', PICTURE);
    const answer = await call('POST', admin, `/api/printers/${luna}/gcode-files/import`, {
      paths: ['picture.gcode'],
    });
    expect(answer.json().results).toEqual([{ path: 'picture.gcode', error: 'not_gcode' }]);
  });
});

const NEVER = new AbortController().signal;
let uniqueFiles = 0;

/** A file on Luna with bytes of its own, imported and linked to a new plate of that name. */
async function adopt(path: string, plateName: string) {
  uniqueFiles += 1;
  const note = new TextEncoder().encode(`; copy ${uniqueFiles}\n`);
  sim.files.put(path, new Uint8Array([...WAND, ...note]));
  const imported = await call('POST', admin, `/api/printers/${luna}/gcode-files/import`, {
    paths: [path],
  });
  const { upload } = imported.json().results[0].result;
  const filaments = await t.colours.listProfiles({ printerProfileId: catTower });
  const black = filaments.find((filament) => filament.name === 'Cat PLA Black');
  const confirmed = await call('POST', admin, `/api/uploads/${upload.id}/confirm`, {
    profileId: catTower,
    plate: { name: plateName, requiredTags: [] },
    objects: ['handle_1', 'handle_2', 'handle_3', 'handle_4'].map((object) => ({
      object,
      newPart: { name: `${plateName} handle` },
    })),
    slots: [{ slot: 0, filamentProfileId: black?.id, grams: 41.3, feed: 'tool' }],
    durationS: 8045,
    bedTempC: 60,
  });
  expect(confirmed.statusCode).toBe(201);
  const stored = await t.uploads.get(upload.id);
  return { versionId: confirmed.json().id as string, sha256: stored?.sha256 };
}

const fileOn = async (path: string) => {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const { files } = (await list(dir)).json();
  return files.find((file: { path: string }) => file.path === path);
};

const post = (what: 'move' | 'copy', path: string) =>
  call('POST', operator, `/api/printers/${luna}/gcode-files/${what}`, { path });

describe('adopted files', () => {
  it('confirming a file imported from Luna records it as adopted on Luna', async () => {
    const { versionId, sha256 } = await adopt('adopt-me.gcode', 'Adopted wand');
    expect(await t.printerFiles.forPrinter(luna)).toContainEqual(
      expect.objectContaining({ path: 'adopt-me.gcode', versionId, sha256, origin: 'adopted' }),
    );
    expect(await fileOn('adopt-me.gcode')).toMatchObject({
      adopted: true,
      recorded: { versionId, plateName: 'Adopted wand', versionNumber: 1 },
    });
  });

  it('a start on Luna uses the adopted file without an upload', async () => {
    const { versionId } = await adopt('start-here.gcode', 'Start wand');
    const uploads = sim.files.uploads.length;
    expect(await service.ensure(luna, versionId, NEVER)).toEqual({
      path: 'start-here.gcode',
      uploaded: false,
    });
    expect(sim.files.uploads.length).toBe(uploads);
  });

  it("a start on Mittens uploads the marked file at the template's path", async () => {
    const { versionId } = await adopt('elsewhere.gcode', 'Travel wand');
    const placed = await service.ensure(mittens, versionId, NEVER);
    expect(placed).toEqual({ path: 'Shared/Travel wand v1.gcode', uploaded: true });
    const bytes = new TextDecoder().decode(mittensSim.files.get(placed.path) as Uint8Array);
    expect(bytes).toContain(versionId);
  });

  it('an adopted file at another path is listed as misplaced with the path the manager would use', async () => {
    const { versionId } = await adopt('old/place.gcode', 'Misplaced wand');
    const wanted = 'farm/Shared/Misplaced wand v1.gcode';
    expect(await service.misplaced(luna)).toContainEqual({
      path: 'old/place.gcode',
      versionId,
      wanted,
    });
    expect(await fileOn('old/place.gcode')).toMatchObject({ adopted: true, wanted });
  });

  it('Move renames it on the printer and the record follows', async () => {
    const { versionId } = await adopt('move-me.gcode', 'Moved wand');
    const answer = await post('move', 'move-me.gcode');
    expect(answer.statusCode).toBe(200);
    const moved = 'farm/Shared/Moved wand v1.gcode';
    expect(answer.json()).toEqual({ path: moved });
    expect(sim.files.get('move-me.gcode')).toBeNull();
    expect(sim.files.get(moved)).not.toBeNull();
    const records = await t.printerFiles.forPrinter(luna);
    expect(records.filter((record) => record.versionId === versionId)).toMatchObject([
      { path: moved, origin: 'adopted' },
    ]);
    expect(await fileOn(moved)).toMatchObject({ wanted: null });
  });

  it('Move to a path a person\'s file holds gets " v1"', async () => {
    await adopt('crowded.gcode', 'Crowded wand');
    const held = 'farm/Shared/Crowded wand v1.gcode';
    sim.files.put(held, new Uint8Array([1]));
    const answer = await post('move', 'crowded.gcode');
    expect(answer.json()).toEqual({ path: 'farm/Shared/Crowded wand v1 v1.gcode' });
    expect(sim.files.get(held)).toEqual(new Uint8Array([1]));
  });

  it('Copy there uploads the marked file and keeps the adopted one', async () => {
    const { versionId } = await adopt('keep-me.gcode', 'Copied wand');
    const answer = await post('copy', 'keep-me.gcode');
    const copy = 'farm/Shared/Copied wand v1.gcode';
    expect(answer.json()).toEqual({ path: copy });
    expect(sim.files.get('keep-me.gcode')).not.toBeNull();
    expect(new TextDecoder().decode(sim.files.get(copy) as Uint8Array)).toContain(versionId);
    expect(await fileOn('keep-me.gcode')).toMatchObject({ wanted: null });

    // with both, a start uses the copy
    expect(await service.ensure(luna, versionId, NEVER)).toEqual({ path: copy, uploaded: false });
  });

  it('Copy there of a damaged file says so', async () => {
    const { versionId } = await adopt('chewed.gcode', 'Chewed wand');
    // The marked copy keeps no bytes of its own (12.4bm): it is made from the original, so damage that.
    const { original } = await t.plateFiles.files(versionId);
    await writeFile(t.disk.blobPath(original as string), Buffer.from('28b52ffd00', 'hex'));
    const answer = await post('copy', 'chewed.gcode');
    expect(answer.statusCode).toBe(410);
    expect(answer.json().code).toBe('file_damaged');
  });

  it('moving the printing file answers file_printing', async () => {
    await adopt('printing.gcode', 'Printing wand');
    sim.setStatus({ print_stats: { state: 'printing', filename: 'printing.gcode' } });
    for (let i = 0; i < 300 && t.farm.view(luna)?.snapshot.job.state !== 'printing'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const moved = await post('move', 'printing.gcode');
    expect(moved.statusCode).toBe(409);
    expect(moved.json()).toMatchObject({ code: 'file_printing' });
    expect((await post('copy', 'printing.gcode')).statusCode).toBe(409);
    sim.setStatus({ print_stats: { state: 'standby', filename: '' } });
    for (let i = 0; i < 300 && t.farm.view(luna)?.snapshot.job.state === 'printing'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  });

  it('a file the manager never recorded cannot be moved or copied', async () => {
    expect((await post('move', 'no-picture.gcode')).statusCode).toBe(404);
    expect((await post('copy', 'no-picture.gcode')).statusCode).toBe(404);
  });

  it('a viewer cannot move or copy', async () => {
    const answer = await call('POST', viewer, `/api/printers/${luna}/gcode-files/move`, {
      path: 'keep-me.gcode',
    });
    expect(answer.statusCode).toBe(403);
  });
});
