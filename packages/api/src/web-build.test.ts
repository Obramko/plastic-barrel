import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createTestApp, type TestApp } from './test-app.ts';
import { readWebBuildId } from './web-build.ts';

const dirs: string[] = [];

function webBuild(id: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'pb-web-build-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Cat farm</title>');
  if (id !== null) writeFileSync(join(dir, 'build-id.txt'), id);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('readWebBuildId', () => {
  it('reads the id the web build wrote', () => {
    expect(readWebBuildId(webBuild('3f1da0ab\n'))).toBe('3f1da0ab');
  });

  it('is null for a build without one, or with an empty one', () => {
    expect(readWebBuildId(webBuild(null))).toBeNull();
    expect(readWebBuildId(webBuild(' \n'))).toBeNull();
  });
});

const listening = new WeakMap<TestApp, Promise<string>>();

async function firstMessage(t: TestApp, cookie: string): Promise<unknown> {
  if (!listening.has(t)) listening.set(t, t.app.listen({ port: 0, host: '127.0.0.1' }));
  const address = (await listening.get(t)) ?? '';
  const socket = new WebSocket(`${address.replace('http', 'ws')}/api/events`, {
    headers: { cookie: `pb_session=${cookie}` },
  });
  try {
    return await new Promise((resolve, reject) => {
      socket.once('message', (data) => resolve(JSON.parse(String(data))));
      socket.once('error', reject);
    });
  } finally {
    socket.close();
  }
}

describe('the event stream', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ webDist: webBuild('whiskers-2') });
    await t.createUser('socks', 'meow-meow', ['viewer']);
    await t.createUser('ghost', 'boo-boo-boo', []);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('names the web build it serves first thing, to anyone signed in', async () => {
    expect(await firstMessage(t, await t.login('socks', 'meow-meow'))).toEqual({
      type: 'build',
      id: 'whiskers-2',
    });
    expect(await firstMessage(t, await t.login('ghost', 'boo-boo-boo'))).toEqual({
      type: 'build',
      id: 'whiskers-2',
    });
  });
});

describe('an event stream with no web build', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
    await t.createUser('socks', 'meow-meow', ['viewer']);
  });

  afterAll(async () => {
    await t?.close();
  });

  it('names no build', async () => {
    expect(await firstMessage(t, await t.login('socks', 'meow-meow'))).toEqual({
      type: 'build',
      id: null,
    });
  });
});
