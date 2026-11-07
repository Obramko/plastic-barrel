import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

const GCODE = Buffer.from(`; cat wand handle\n${'G1 X10 Y10 E0.5\n'.repeat(5000)}`);

let t: TestApp;
let admin: string;
let viewer: string;

const call = (method: 'GET' | 'POST' | 'DELETE', session: string) =>
  t.app.inject({ method, url: '/api/files/repack', cookies: { pb_session: session } });

const idle = () =>
  vi.waitFor(async () => {
    expect((await call('GET', admin)).json().state).toBe('idle');
  });

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('socks', 'meow-meow');
});

afterAll(async () => {
  await t?.close();
});

describe('/api/files/repack', () => {
  it('GET answers anyone signed in', async () => {
    const response = await call('GET', viewer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      state: 'idle',
      pending: { files: 0, bytes: 0, neededBytes: 0 },
      run: null,
    });
  });

  it('GET answers nobody signed out', async () => {
    const response = await t.app.inject({ method: 'GET', url: '/api/files/repack' });
    expect(response.statusCode).toBe(401);
  });

  it('POST and DELETE need settings.manage', async () => {
    expect((await call('POST', viewer)).statusCode).toBe(403);
    expect((await call('DELETE', viewer)).statusCode).toBe(403);
  });

  it('DELETE with no run answers 204', async () => {
    expect((await call('DELETE', admin)).statusCode).toBe(204);
  });

  it('POST answers 409 repack_nothing when every file is in line', async () => {
    const response = await call('POST', admin);
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('repack_nothing');
  });

  it('a change of level puts files out of line and POST brings them back', async () => {
    const file = await t.files.put(Readable.from([GCODE]), GCODE_KIND);
    expect(file.zstdLevel).toBe(3);
    await t.settings.setFarm({ gcodeCompressLevel: 9 }, t.clock.now());
    expect((await call('GET', viewer)).json().pending).toEqual({
      files: 1,
      bytes: GCODE.length,
      neededBytes: 0,
    });
    const statuses: string[] = [];
    t.hooks.fileRepackChanged.tapPromise('test', async ({ status }) => {
      statuses.push(status.run?.stopped ?? status.state);
    });
    expect((await call('POST', admin)).statusCode).toBe(202);
    await idle();
    expect((await t.files.stat(file.sha256))?.zstdLevel).toBe(9);
    expect((await call('GET', viewer)).json()).toMatchObject({
      pending: { files: 0 },
      run: { doneFiles: 1, totalFiles: 1, stopped: 'finished' },
    });
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('finished'));
  });

  it('turning the switch off asks for the room unpacking takes', async () => {
    const files = await call('GET', viewer);
    expect(files.json().pending.files).toBe(0);
    await t.settings.setFarm({ gcodeCompress: 'off' }, t.clock.now());
    const { pending } = (await call('GET', viewer)).json();
    expect(pending.files).toBe(1);
    expect(pending.neededBytes).toBeGreaterThan(0);
    await t.settings.setFarm({ gcodeCompress: 'on', gcodeCompressLevel: 9 }, t.clock.now());
  });
});
