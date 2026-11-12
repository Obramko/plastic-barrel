import { randomBytes } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { closeApp } from './stop.ts';
import { createTestApp, type TestApp } from './test-app.ts';

// The app is closed by the tests themselves, so it is not shared with the other event tests.
let t: TestApp;
let port: number;
let cookie: string;
let silent: Socket | undefined;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('whiskers', 'meow-meow', ['viewer']);
  cookie = await t.login('whiskers', 'meow-meow');
  port = Number(new URL(await t.app.listen({ port: 0, host: '127.0.0.1' })).port);
});

afterAll(async () => {
  silent?.destroy();
  await t?.close();
});

/**
 * Opens the stream and then never reads or answers again, as a phone that went to sleep or left
 * the network.
 */
async function openSilently(): Promise<Socket> {
  const socket = connect(port, '127.0.0.1');
  silent = socket;
  const upgraded = new Promise<string>((resolve) =>
    socket.once('data', (data) => resolve(String(data).split('\r\n')[0] ?? '')),
  );
  socket.write(
    [
      'GET /api/events HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
      'Sec-WebSocket-Version: 13',
      `Cookie: pb_session=${cookie}`,
      '',
      '',
    ].join('\r\n'),
  );
  expect(await upgraded).toBe('HTTP/1.1 101 Switching Protocols');
  socket.pause();
  return socket;
}

describe('stopping with event streams open', () => {
  it('does not wait for a stream that never answers its close', async () => {
    const live = new WebSocket(`ws://127.0.0.1:${port}/api/events`, {
      headers: { cookie: `pb_session=${cookie}` },
    });
    const liveClosed = new Promise<void>((resolve) => live.once('close', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      live.once('open', () => resolve());
      live.once('error', reject);
    });
    await openSilently();

    // A request limit well past the race, so only the streams can hold the stop up.
    const stopped = closeApp(t.app, 60_000).then(() => 'stopped');
    expect(await Promise.race([stopped, delay(5_000).then(() => 'still waiting')])).toBe('stopped');
    await liveClosed;
  }, 10_000);
});
