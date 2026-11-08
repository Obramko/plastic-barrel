import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CameraProxy } from './camera-proxy.ts';
import { CameraUnreachable } from './mjpeg.ts';

/** A camera on a cat tree: answers snapshots and MJPEG streams the test controls. */
class FakeCamera {
  readonly server: Server;
  snapshots = 0;
  streams = 0;
  /** What `/snapshot` answers: a picture, an error, HTML or nothing at all. */
  snapshotMode: 'picture' | 'error' | 'html' | 'silent' = 'picture';
  readonly open = new Set<ServerResponse>();

  constructor() {
    this.server = createServer((request, response) => {
      if (request.url === '/snapshot') {
        this.snapshots += 1;
        if (this.snapshotMode === 'silent') return;
        if (this.snapshotMode === 'error') return void response.writeHead(500).end();
        if (this.snapshotMode === 'html') {
          return void response.writeHead(200, { 'content-type': 'text/html' }).end('<p>meow</p>');
        }
        return void response
          .writeHead(200, { 'content-type': 'image/jpeg' })
          .end(`snapshot ${this.snapshots}`);
      }
      if (request.url === '/stream') {
        this.streams += 1;
        response.writeHead(200, { 'content-type': 'multipart/x-mixed-replace;boundary=whisker' });
        this.open.add(response);
        response.on('close', () => this.open.delete(response));
        return;
      }
      response.writeHead(404).end();
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Sends one frame to every open stream. */
  frame(body: string): void {
    for (const response of this.open) {
      response.write(
        `--whisker\r\nContent-Type: image/jpeg\r\nContent-Length: ${body.length}\r\n\r\n${body}\r\n`,
      );
    }
  }
}

/** Collects what a viewer's stream sends, as text. */
function collect(stream: Readable): { text: () => string; ended: Promise<void> } {
  let text = '';
  stream.on('data', (chunk: Buffer) => {
    text += chunk.toString();
  });
  const ended = new Promise<void>((resolve) => {
    stream.on('close', resolve);
    stream.on('end', resolve);
  });
  return { text: () => text, ended };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(10);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

let camera: FakeCamera;
let base: string;
let clock: FakeClock;
let proxy: CameraProxy;

beforeAll(async () => {
  camera = new FakeCamera();
  base = await camera.start();
});

afterAll(async () => {
  for (const response of camera.open) response.destroy();
  await new Promise((resolve) => camera.server.close(resolve));
});

function newProxy() {
  clock = new FakeClock(new Date('2026-11-08T10:00:00Z'));
  proxy = new CameraProxy({
    clock,
    timeouts: { answerMs: 300, lingerMs: 150, stallMs: 400, snapshotCacheMs: 1000 },
  });
  camera.snapshots = 0;
  camera.streams = 0;
  camera.snapshotMode = 'picture';
}

afterEach(async () => {
  proxy.close();
  await until('every stream to close', () => camera.open.size === 0);
});

describe('snapshots', () => {
  it('asks the camera once a second, however many ask', async () => {
    newProxy();
    const [first, second] = await Promise.all([
      proxy.snapshot(`${base}/snapshot`),
      proxy.snapshot(`${base}/snapshot`),
    ]);
    expect(first.body.toString()).toBe('snapshot 1');
    expect(first.type).toBe('image/jpeg');
    expect(second.body.toString()).toBe('snapshot 1');
    clock.advance(999);
    expect((await proxy.snapshot(`${base}/snapshot`)).body.toString()).toBe('snapshot 1');
    clock.advance(1);
    expect((await proxy.snapshot(`${base}/snapshot`)).body.toString()).toBe('snapshot 2');
    expect(camera.snapshots).toBe(2);
  });

  it.each([
    ['an error', 'error'],
    ['a page instead of a picture', 'html'],
    ['nothing in time', 'silent'],
  ] as const)('refuses a camera that answers %s, and asks again next time', async (_, mode) => {
    newProxy();
    camera.snapshotMode = mode;
    await expect(proxy.snapshot(`${base}/snapshot`)).rejects.toBeInstanceOf(CameraUnreachable);
    camera.snapshotMode = 'picture';
    expect((await proxy.snapshot(`${base}/snapshot`)).body.toString()).toMatch(/^snapshot/);
  });

  it('refuses a camera nobody listens at', async () => {
    newProxy();
    await expect(proxy.snapshot('http://127.0.0.1:1/snapshot')).rejects.toBeInstanceOf(
      CameraUnreachable,
    );
  });
});

describe('streams', () => {
  it('shares one upstream between viewers and starts a new viewer at the latest frame', async () => {
    newProxy();
    const watching = proxy.watch(`${base}/stream`);
    await until('the upstream', () => camera.streams === 1 && camera.open.size === 1);
    camera.frame('mouse');
    const first = await watching;
    const one = collect(first.stream);
    await until('the first frame', () => one.text().includes('mouse'));
    const second = await proxy.watch(`${base}/stream`);
    const two = collect(second.stream);
    await until('the latest frame for the second viewer', () => two.text().includes('mouse'));
    camera.frame('feather');
    await until(
      'the next frame',
      () => one.text().includes('feather') && two.text().includes('feather'),
    );
    expect(camera.streams).toBe(1);
    expect(one.text()).toContain(
      '--pbframe\r\nContent-Type: image/jpeg\r\nContent-Length: 5\r\n\r\nmouse\r\n',
    );
    first.stop();
    second.stop();
  });

  it('closes the upstream a while after the last viewer left, not before', async () => {
    newProxy();
    const watching = proxy.watch(`${base}/stream`);
    await until('the upstream', () => camera.streams === 1 && camera.open.size === 1);
    camera.frame('mouse');
    const first = await watching;
    const second = await proxy.watch(`${base}/stream`);
    first.stop();
    await wait(250);
    expect(camera.open.size).toBe(1);
    second.stop();
    await wait(50);
    expect(camera.open.size).toBe(1);
    await until('the upstream to close', () => camera.open.size === 0);
  });

  it('keeps the upstream for a viewer who comes back within the grace time', async () => {
    newProxy();
    const watching = proxy.watch(`${base}/stream`);
    await until('the upstream', () => camera.streams === 1 && camera.open.size === 1);
    camera.frame('mouse');
    (await watching).stop();
    const again = await proxy.watch(`${base}/stream`);
    await wait(250);
    expect(camera.streams).toBe(1);
    again.stop();
  });

  it('ends the viewers when no frame comes for a while', async () => {
    newProxy();
    const watching = proxy.watch(`${base}/stream`);
    await until('the upstream', () => camera.streams === 1 && camera.open.size === 1);
    camera.frame('mouse');
    const viewer = collect((await watching).stream);
    await viewer.ended;
    await until('the upstream to close', () => camera.open.size === 0);
  });

  it('refuses a stream that sends no frame in time', async () => {
    newProxy();
    await expect(proxy.watch(`${base}/stream`)).rejects.toBeInstanceOf(CameraUnreachable);
  });

  it('refuses a stream that is not multipart', async () => {
    newProxy();
    await expect(proxy.watch(`${base}/snapshot`)).rejects.toBeInstanceOf(CameraUnreachable);
  });

  it('ends every viewer and upstream on close', async () => {
    newProxy();
    const watching = proxy.watch(`${base}/stream`);
    await until('the upstream', () => camera.streams === 1 && camera.open.size === 1);
    camera.frame('mouse');
    const viewer = collect((await watching).stream);
    proxy.close();
    await viewer.ended;
    await until('the upstream to close', () => camera.open.size === 0);
  });
});
