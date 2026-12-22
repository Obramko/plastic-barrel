import {
  createServer,
  get,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FarmRuntime } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CameraProxy } from '../camera-proxy.ts';
import { createTestApp, type TestApp } from '../test-app.ts';
import { until } from '../test-until.ts';
import { cameraRoutes } from './cameras.ts';

let t: TestApp;
let sim: MoonrakerSim;
let camera: Server;
let cameraUrl: string;
const streams = new Set<ServerResponse>();
const slowStreams = new Set<ServerResponse>();
let admin: string;
let outsider: string;
let printerId: string;

beforeAll(async () => {
  camera = createServer((request, response) => {
    if (request.url === '/snapshot.jpg') {
      return void response.writeHead(200, { 'content-type': 'image/jpeg' }).end('purr');
    }
    if (request.url === '/stream') {
      response.writeHead(200, { 'content-type': 'multipart/x-mixed-replace;boundary=whisker' });
      response.write('--whisker\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\nmouse\r\n');
      streams.add(response);
      response.on('close', () => streams.delete(response));
      return;
    }
    if (request.url === '/slow') {
      // The first frame comes late, then one every 50 ms.
      response.writeHead(200, { 'content-type': 'multipart/x-mixed-replace;boundary=whisker' });
      slowStreams.add(response);
      let timer: ReturnType<typeof setInterval> | undefined;
      const first = setTimeout(() => {
        timer = setInterval(() => {
          response.write(
            '--whisker\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\nnap!\r\n',
          );
        }, 50);
      }, 300);
      response.on('close', () => {
        clearTimeout(first);
        clearInterval(timer);
        slowStreams.delete(response);
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => camera.listen(0, '127.0.0.1', resolve));
  cameraUrl = `http://127.0.0.1:${(camera.address() as AddressInfo).port}`;

  t = await createTestApp();
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sim.setWebcams([
    {
      name: 'Whisker cam',
      service: 'mjpegstreamer',
      stream_url: `${cameraUrl}/stream`,
      snapshot_url: `${cameraUrl}/snapshot.jpg`,
    },
    { name: 'Nap cam', stream_url: `${cameraUrl}/stream`, enabled: false },
    { name: 'Gone cam', service: 'mjpegstreamer', snapshot_url: 'http://127.0.0.1:1/x.jpg' },
  ]);
  await t.accounts.createRole('outsider', { labels: { en: 'Outsider' }, permissions: [] });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('stray', 'hiss-hiss', ['outsider']);
  admin = await t.login('whiskers', 'purr-purr');
  outsider = await t.login('stray', 'hiss-hiss');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Mittens', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  printerId = created.json().id;
  await until('the cameras', () => t.farm.view(printerId)?.cameras.length === 3);
});

afterAll(async () => {
  await t.close();
  await sim.stop();
  for (const response of [...streams, ...slowStreams]) response.destroy();
  await new Promise((resolve) => camera.close(resolve));
});

const snapshotUrl = (name: string, id = printerId) =>
  `/api/printers/${id}/cameras/${encodeURIComponent(name)}/snapshot`;

describe('GET /api/printers/:id/cameras/:name/snapshot', () => {
  it('answers the camera’s picture through the server', async () => {
    const response = await t.app.inject({
      url: snapshotUrl('Whisker cam'),
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toBe('purr');
  });

  it('needs a login and printers.view', async () => {
    expect((await t.app.inject({ url: snapshotUrl('Whisker cam') })).statusCode).toBe(401);
    expect(
      (await t.app.inject({ url: snapshotUrl('Whisker cam'), cookies: { pb_session: outsider } }))
        .statusCode,
    ).toBe(403);
  });

  it.each([
    ['an unknown camera', 'Laser cam', 'camera_not_found'],
    ['a disabled camera', 'Nap cam', 'camera_not_found'],
  ])('answers 404 for %s', async (_, name, code) => {
    const response = await t.app.inject({ url: snapshotUrl(name), cookies: { pb_session: admin } });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe(code);
  });

  it('answers 404 for an unknown printer', async () => {
    const response = await t.app.inject({
      url: snapshotUrl('Whisker cam', '00000000-0000-4000-8000-000000000000'),
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('printer_not_found');
  });

  it('answers 502 when the camera cannot be reached', async () => {
    const response = await t.app.inject({
      url: snapshotUrl('Gone cam'),
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(502);
    expect(response.json().code).toBe('camera_unreachable');
  });

  it('answers 404 for a camera without the address asked for', async () => {
    const response = await t.app.inject({
      url: `/api/printers/${printerId}/cameras/Gone%20cam/stream`,
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('camera_not_found');
  });
});

describe('GET /api/printers/:id/cameras/:name/stream', () => {
  it('streams the camera’s frames under its own boundary, uncompressed and unbuffered', async () => {
    const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(
        `${address}/api/printers/${printerId}/cameras/Whisker%20cam/stream`,
        { headers: { cookie: `pb_session=${admin}`, 'accept-encoding': 'gzip' } },
        resolve,
      ).on('error', reject);
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('multipart/x-mixed-replace; boundary=pbframe');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-accel-buffering']).toBe('no');
    expect(response.headers['content-encoding']).toBeUndefined();
    let text = '';
    response.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    await until('the first frame', () => text.includes('mouse'));
    expect(text).toContain(
      '--pbframe\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\nmouse',
    );
    response.destroy();
  });
});

describe('a viewer who loses access', () => {
  it('stops getting frames when they are blocked', async () => {
    const patches = await t.createUser('patches', 'meow-meow', ['viewer']);
    const session = await t.login('patches', 'meow-meow');
    const address = t.app.server.address() as AddressInfo;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(
        `http://127.0.0.1:${address.port}/api/printers/${printerId}/cameras/Whisker%20cam/stream`,
        { headers: { cookie: `pb_session=${session}` } },
        resolve,
      ).on('error', reject);
    });
    let ended = false;
    response.on('data', () => {});
    response.on('close', () => {
      ended = true;
    });
    response.on('error', () => {});
    const change = (roles: string[]) =>
      t.app.inject({
        method: 'PATCH',
        url: `/api/users/${patches.id}`,
        cookies: { pb_session: admin },
        payload: { roles },
      });
    await change(['operator']);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ended).toBe(false);
    await t.app.inject({
      method: 'POST',
      url: `/api/users/${patches.id}/block`,
      cookies: { pb_session: admin },
    });
    await until('the stream to end', () => ended);
  });
});

describe('a viewer who leaves before the first frame', () => {
  it('lets the connection to the camera close', async () => {
    const proxy = new CameraProxy({
      clock: { now: () => new Date(0) },
      timeouts: { lingerMs: 20 },
    });
    const farm = {
      view: () => ({
        cameras: [
          {
            name: 'Slow cam',
            enabled: true,
            streamFormat: 'mjpeg',
            streamUrl: `${cameraUrl}/slow`,
          },
        ],
      }),
    } as unknown as FarmRuntime;
    const app = Fastify();
    cameraRoutes(app, { farm, proxy });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const request = get(
        `${address}/api/printers/00000000-0000-4000-8000-000000000001/cameras/Slow%20cam/stream`,
      ).on('error', () => {});
      await until('the camera connection', () => slowStreams.size === 1);
      request.destroy();
      await until('the camera connection to close', () => slowStreams.size === 0);
    } finally {
      proxy.close();
      await app.close();
    }
  });
});
