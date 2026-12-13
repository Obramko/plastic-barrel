import {
  createServer,
  get,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CameraFeedService, FarmRuntime } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeedLight } from '../camera-feeds.ts';
import { CameraProxy } from '../camera-proxy.ts';
import { createTestApp, type TestApp } from '../test-app.ts';
import { cameraFeedRoutes } from './camera-feeds.ts';

let t: TestApp;
let sim: MoonrakerSim;
let camera: Server;
let cameraUrl: string;
const streams = new Set<ServerResponse>();
const slowStreams = new Set<ServerResponse>();
let admin: string;
let viewer: string;
let printerId: string;

async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function open(url: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get(url, resolve).on('error', reject);
  });
}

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
      response.writeHead(200, { 'content-type': 'multipart/x-mixed-replace;boundary=whisker' });
      // The first frame comes late, then one every 50 ms.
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
      name: 'Cam',
      uid: 'u1',
      service: 'mjpegstreamer',
      stream_url: `${cameraUrl}/stream`,
      snapshot_url: `${cameraUrl}/snapshot.jpg`,
    },
    { name: 'Nose', uid: 'u2', service: 'webrtc-go2rtc', stream_url: '/n' },
  ]);
  sim.setDatabaseItem('fluidd', 'webcams.activeWebcam', 'u1');
  await t.accounts.createRole('watcher', {
    labels: { en: 'Watcher' },
    permissions: ['printers.view'],
  });
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('tom', 'meow-meow', ['watcher']);
  admin = await t.login('whiskers', 'purr-purr');
  viewer = await t.login('tom', 'meow-meow');
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/printers',
    cookies: { pb_session: admin },
    payload: { name: 'Mittens', baseUrl: sim.url, apiKey: 'cat-key' },
  });
  printerId = created.json().id;
  await until('the cameras', () => t.farm.view(printerId)?.cameras.length === 2);
});

afterAll(async () => {
  await t.close();
  await sim.stop();
  for (const response of [...streams, ...slowStreams]) response.destroy();
  await new Promise((resolve) => camera.close(resolve));
});

const list = async () =>
  (await t.app.inject({ url: '/api/camera-feeds', cookies: { pb_session: admin } })).json();

describe('cameras in other apps', () => {
  it('needs lights.manage for the list and its actions', async () => {
    const asViewer = { cookies: { pb_session: viewer } };
    expect((await t.app.inject({ url: '/api/camera-feeds', ...asViewer })).statusCode).toBe(403);
    expect(
      (
        await t.app.inject({
          method: 'PUT',
          url: `/api/camera-feeds/${printerId}/Cam`,
          ...asViewer,
        })
      ).statusCode,
    ).toBe(403);
  });

  it('turns nothing on without a public address', async () => {
    expect((await list()).publicUrlSet).toBe(false);
    const response = await t.app.inject({
      method: 'PUT',
      url: `/api/camera-feeds/${printerId}/Cam`,
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('public_url_missing');
    expect(sim.webcams()).toHaveLength(2);
  });

  it('writes the entry, moves Fluidd to it and streams by its key with any site allowed', async () => {
    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { publicUrl: 'https://farm.catfarm.example' },
    });
    expect(saved.statusCode).toBeLessThan(300);
    const refused = await t.app.inject({
      method: 'PUT',
      url: `/api/camera-feeds/${printerId}/Nose`,
      cookies: { pb_session: admin },
    });
    expect(refused.json().code).toBe('not_mjpeg');

    const turned = await t.app.inject({
      method: 'PUT',
      url: `/api/camera-feeds/${printerId}/Cam`,
      cookies: { pb_session: admin },
    });
    expect(turned.statusCode).toBe(200);
    const entry = sim.webcams().find((webcam) => webcam.name === 'Cam (farm)');
    const stream = String(entry?.stream_url);
    expect(stream).toMatch(
      /^https:\/\/farm\.catfarm\.example\/api\/camera-feeds\/[A-Za-z0-9_-]{43}\/stream$/,
    );
    expect(sim.databaseItem('fluidd', 'webcams.activeWebcam')).toBe(entry?.uid);
    await until('the entry read back', async () =>
      (await list()).rows.some((row: { status: string }) => row.status === 'on'),
    );
    expect(t.farm.view(printerId)?.cameras.map((one) => one.name)).toEqual(['Cam', 'Nose']);

    const key = stream.split('/').at(-2);
    const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const response = await open(`${address}/api/camera-feeds/${key}/stream`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(response.headers['cache-control']).toBe('no-store');
    let text = '';
    response.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    await until('the first frame', () => text.includes('mouse'));
    response.destroy();

    const picture = await t.app.inject({ url: `/api/camera-feeds/${key}/snapshot` });
    expect(picture.statusCode).toBe(200);
    expect(picture.body).toBe('purr');
    expect(picture.headers['access-control-allow-origin']).toBe('*');

    const off = await t.app.inject({
      method: 'DELETE',
      url: `/api/camera-feeds/${printerId}/Cam`,
      cookies: { pb_session: admin },
    });
    expect(off.statusCode).toBe(204);
    expect(sim.webcams().map((webcam) => webcam.name)).toEqual(['Cam', 'Nose']);
    expect(sim.databaseItem('fluidd', 'webcams.activeWebcam')).toBe('u1');
    const gone = await t.app.inject({ url: `/api/camera-feeds/${key}/stream` });
    expect(gone.statusCode).toBe(404);
    expect(gone.json().code).toBe('camera_not_found');
    expect(gone.headers['access-control-allow-origin']).toBe('*');
  });

  it('answers 404 for a key nobody holds', async () => {
    const response = await t.app.inject({ url: `/api/camera-feeds/${'a'.repeat(43)}/snapshot` });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('camera_not_found');
  });
});

describe('the light of a feed viewer', () => {
  async function stand(streamPath: string) {
    const proxy = new CameraProxy({
      clock: { now: () => new Date(0) },
      timeouts: { lingerMs: 20 },
    });
    let held = 0;
    const light: FeedLight = {
      hold: async () => {
        held++;
        return () => {
          held--;
        };
      },
      picture: (_printer, _camera, action) => action(),
    };
    const farm = {
      view: () => ({
        cameras: [
          {
            name: 'Cam',
            enabled: true,
            streamFormat: 'mjpeg',
            streamUrl: `${cameraUrl}${streamPath}`,
          },
        ],
      }),
    } as unknown as FarmRuntime;
    const feeds = {
      byKey: async () => ({ printerId: 'mittens', camera: 'Cam' }),
    } as unknown as CameraFeedService;
    const app = Fastify();
    cameraFeedRoutes(app, { feeds, farm, proxy, light });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const close = async () => {
      proxy.close();
      await app.close();
    };
    return { address, held: () => held, close };
  }

  it('holds the light while the stream is open and gives it back when the viewer leaves', async () => {
    const { address, held, close } = await stand('/stream');
    try {
      const response = await open(`${address}/api/camera-feeds/${'k'.repeat(43)}/stream`);
      await until('the light held', () => held() === 1);
      response.destroy();
      await until('the light given back', () => held() === 0);
    } finally {
      await close();
    }
  });

  it('takes no light for a viewer who leaves before the first frame', async () => {
    const { address, held, close } = await stand('/slow');
    try {
      const request = get(`${address}/api/camera-feeds/${'k'.repeat(43)}/stream`).on(
        'error',
        () => {},
      );
      await until('the camera connection', () => slowStreams.size === 1);
      request.destroy();
      await until('the camera connection to close', () => slowStreams.size === 0);
      expect(held()).toBe(0);
    } finally {
      await close();
    }
  });
});
