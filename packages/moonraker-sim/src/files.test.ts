import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { MoonrakerSim } from './sim.ts';

const started: MoonrakerSim[] = [];

async function startSim(apiKey?: string): Promise<MoonrakerSim> {
  const sim = await MoonrakerSim.start(apiKey === undefined ? {} : { apiKey });
  started.push(sim);
  return sim;
}

afterEach(async () => {
  await Promise.all(started.splice(0).map((sim) => sim.stop()));
});

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function upload(
  sim: MoonrakerSim,
  input: { name: string; bytes: Uint8Array; path?: string; checksum?: string },
): Promise<Response> {
  const form = new FormData();
  form.set('root', 'gcodes');
  if (input.path !== undefined) form.set('path', input.path);
  if (input.checksum !== undefined) form.set('checksum', input.checksum);
  form.set('file', new Blob([input.bytes]), input.name);
  return fetch(`${sim.url}/server/files/upload`, { method: 'POST', body: form });
}

/** One JSON-RPC call over a socket of its own. */
async function rpc(sim: MoonrakerSim, method: string, params: unknown): Promise<unknown> {
  const socket = new WebSocket(`${sim.url.replace('http', 'ws')}/websocket`);
  await new Promise((resolve) => socket.once('open', resolve));
  socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
  const message = await new Promise<{ result?: unknown; error?: { message: string } }>((resolve) =>
    socket.once('message', (data) => resolve(JSON.parse(String(data)))),
  );
  socket.close();
  if (message.error !== undefined) throw new Error(message.error.message);
  return message.result;
}

const WAND = new TextEncoder().encode('; a wand handle\nG28\n');

describe('files on the simulated printer', () => {
  it('an upload lands with its size and time', async () => {
    const sim = await startSim();
    const response = await upload(sim, {
      name: 'Wand handles x4 v3.gcode',
      path: 'farm/Cat Café',
      bytes: WAND,
      checksum: sha256(WAND),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      item: {
        path: 'farm/Cat Café/Wand handles x4 v3.gcode',
        root: 'gcodes',
        modified: expect.any(Number),
        size: WAND.byteLength,
        permissions: 'rw',
      },
      action: 'create_file',
    });
    expect(sim.files.get('farm/Cat Café/Wand handles x4 v3.gcode')).toEqual(WAND);
    const { files } = sim.files.list('farm/Cat Café');
    expect(files).toEqual([
      {
        filename: 'Wand handles x4 v3.gcode',
        size: WAND.byteLength,
        modified: expect.any(Number),
        permissions: 'rw',
      },
    ]);
    expect(sim.files.uploads).toEqual([
      {
        path: 'farm/Cat Café/Wand handles x4 v3.gcode',
        sizeBytes: WAND.byteLength,
        checksum: sha256(WAND),
        contentLength: expect.any(Number),
      },
    ]);
  });

  it('a wrong checksum answers 422 and stores nothing', async () => {
    const sim = await startSim();
    const response = await upload(sim, { name: 'a.gcode', bytes: WAND, checksum: 'f'.repeat(64) });
    expect(response.status).toBe(422);
    expect(sim.files.get('a.gcode')).toBeNull();
  });

  it('an armed checksum failure answers 422 once', async () => {
    const sim = await startSim();
    sim.files.failChecksumOnce();
    const first = await upload(sim, { name: 'a.gcode', bytes: WAND, checksum: sha256(WAND) });
    const second = await upload(sim, { name: 'a.gcode', bytes: WAND, checksum: sha256(WAND) });
    expect([first.status, second.status]).toEqual([422, 201]);
    expect(sim.files.uploads).toHaveLength(2);
  });

  it('the printing file answers 403', async () => {
    const sim = await startSim();
    sim.files.put('a.gcode', WAND);
    sim.files.inUse = 'a.gcode';
    const response = await upload(sim, { name: 'a.gcode', bytes: new Uint8Array([1]) });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('File is loaded, upload not permitted');
    expect(sim.files.get('a.gcode')).toEqual(WAND);
  });

  it('a directory lists files and folders', async () => {
    const sim = await startSim();
    sim.files.put('top.gcode', WAND, 1_800_000_000);
    sim.files.put('farm/Cat Café/deep.gcode', WAND);
    sim.files.put('farm/near.gcode', WAND);
    expect(sim.files.list('').dirs.map((dir) => dir.dirname)).toEqual(['farm']);
    expect(sim.files.list('').files).toEqual([
      { filename: 'top.gcode', size: WAND.byteLength, modified: 1_800_000_000, permissions: 'rw' },
    ]);
    const farm = sim.files.list('farm');
    expect(farm.dirs.map((dir) => dir.dirname)).toEqual(['Cat Café']);
    expect(farm.files.map((file) => file.filename)).toEqual(['near.gcode']);
  });

  it('get_directory answers from the files and a missing folder is an error', async () => {
    const sim = await startSim();
    sim.files.put('farm/near.gcode', WAND);
    expect(await rpc(sim, 'server.files.get_directory', { path: 'gcodes/farm' })).toMatchObject({
      dirs: [],
      files: [{ filename: 'near.gcode' }],
    });
    await expect(rpc(sim, 'server.files.get_directory', { path: 'gcodes/none' })).rejects.toThrow(
      'does not exist',
    );
    expect(await rpc(sim, 'server.files.list', { root: 'gcodes' })).toMatchObject([
      { path: 'farm/near.gcode', size: WAND.byteLength },
    ]);
  });

  it('a name with spaces, # and % keeps its bytes as sent', async () => {
    const sim = await startSim();
    const name = 'Laser mouse #2 50%.gcode';
    const response = await upload(sim, { name, path: 'Котик', bytes: WAND });
    expect(response.status).toBe(201);
    expect(sim.files.get(`Котик/${name}`)).toEqual(WAND);
  });

  it('asks for the API key', async () => {
    const sim = await startSim('dev-key');
    const response = await upload(sim, { name: 'a.gcode', bytes: WAND });
    expect(response.status).toBe(401);
    expect(sim.files.get('a.gcode')).toBeNull();
  });

  it('serves a file over HTTP and answers 404 for one it lacks', async () => {
    const sim = await startSim('dev-key');
    sim.files.put('farm/Laser mouse #2 50%.gcode', WAND);
    const path = `/server/files/gcodes/farm/${encodeURIComponent('Laser mouse #2 50%.gcode')}`;
    const headers = { 'X-Api-Key': 'dev-key' };
    const found = await fetch(`${sim.url}${path}`, { headers });
    expect(new Uint8Array(await found.arrayBuffer())).toEqual(WAND);
    const gone = await fetch(`${sim.url}/server/files/gcodes/none.gcode`, { headers });
    expect(gone.status).toBe(404);
    expect((await fetch(`${sim.url}${path}`)).status).toBe(401);
  });

  it("get_directory adds a file's metadata when asked for it", async () => {
    const sim = await startSim();
    sim.files.put('wand.gcode', WAND);
    sim.files.setMetadata('wand.gcode', { slicer: 'OrcaSlicer' });
    const plain = await rpc(sim, 'server.files.get_directory', { path: 'gcodes' });
    expect(plain).toMatchObject({ files: [{ filename: 'wand.gcode' }] });
    expect(JSON.stringify(plain)).not.toContain('OrcaSlicer');
    const extended = await rpc(sim, 'server.files.get_directory', {
      path: 'gcodes',
      extended: true,
    });
    expect(extended).toMatchObject({ files: [{ slicer: 'OrcaSlicer' }] });
  });

  it('breaks an upload that starts while another is still in progress', async () => {
    const sim = await startSim();
    const release = sim.files.holdUploads();
    const first = upload(sim, { name: 'wand.gcode', bytes: WAND });
    await vi.waitFor(() => expect(sim.files.uploading).toBe(1));
    const second = upload(sim, { name: 'mouse.gcode', bytes: WAND });
    await vi.waitFor(() => expect(sim.files.uploading).toBe(2));
    release();
    expect((await first).status).toBe(201);
    const refused = await second;
    expect(refused.status).toBe(500);
    expect(await refused.text()).toContain('Upload Write Error');
    expect(sim.files.get('mouse.gcode')).toBeNull();
    expect(sim.files.uploading).toBe(0);
    expect((await upload(sim, { name: 'mouse.gcode', bytes: WAND })).status).toBe(201);
  });

  it('a garbled upload stores other bytes and answers as if all were well', async () => {
    const sim = await startSim();
    sim.files.garbleNextUpload();
    const response = await upload(sim, { name: 'wand.gcode', bytes: WAND, checksum: sha256(WAND) });
    expect(response.status).toBe(201);
    const stored = sim.files.get('wand.gcode');
    expect(stored).not.toEqual(WAND);
    expect(((await response.json()) as { item: { size: number } }).item.size).toBe(
      stored?.byteLength,
    );
    expect((await upload(sim, { name: 'wand.gcode', bytes: WAND })).status).toBe(201);
    expect(sim.files.get('wand.gcode')).toEqual(WAND);
  });

  it('a held download sends its start and waits', async () => {
    const sim = await startSim();
    sim.files.put('big.gcode', new Uint8Array(1024 * 1024));
    const release = sim.files.holdDownloads();
    const response = await fetch(`${sim.url}/server/files/gcodes/big.gcode`);
    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(first?.value?.byteLength).toBeGreaterThan(0);
    expect(first?.value?.byteLength).toBeLessThan(1024 * 1024);
    release();
    await reader?.cancel();
  });

  it('a disk of a set size fills with the files it holds and refuses an upload that does not fit', async () => {
    const sim = await startSim();
    sim.files.setDiskSize(1000, 600);
    const disk = async () =>
      (
        (await rpc(sim, 'server.files.get_directory', { path: 'gcodes' })) as {
          disk_usage: unknown;
        }
      ).disk_usage;
    expect(await disk()).toEqual({ total: 1000, used: 600, free: 400 });
    sim.files.put('Laser mouse shell.gcode', new Uint8Array(150));
    expect(await disk()).toEqual({ total: 1000, used: 750, free: 250 });
    const tooLarge = new Uint8Array(300);
    const refused = await upload(sim, { name: 'Wand handles x4 v3.gcode', bytes: tooLarge });
    expect(refused.status).toBe(507);
    expect(sim.files.get('Wand handles x4 v3.gcode')).toBeNull();
    await rpc(sim, 'server.files.delete_file', { path: 'gcodes/Laser mouse shell.gcode' });
    expect(await disk()).toEqual({ total: 1000, used: 600, free: 400 });
    const fits = await upload(sim, { name: 'Wand handles x4 v3.gcode', bytes: tooLarge });
    expect(fits.status).toBe(201);
    expect(await disk()).toEqual({ total: 1000, used: 900, free: 100 });
  });
});
