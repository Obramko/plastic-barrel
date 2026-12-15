import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeClock } from '@plastic-barrel/core';
import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { beatOnFarmAnswers, HEALTH_MAX_AGE_MS, Heartbeat, healthOf } from './health.ts';

const folders: string[] = [];
function fileIn(): string {
  const folder = mkdtempSync(join(tmpdir(), 'pb-health-'));
  folders.push(folder);
  return join(folder, 'health.json');
}
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('the heartbeat of a chat bot', () => {
  it('is unhealthy until every signal has beaten, then healthy while each is fresh', () => {
    const clock = new FakeClock(new Date('2026-12-15T10:00:00Z'));
    const file = fileIn();
    const heartbeat = new Heartbeat({ file, signals: ['telegram', 'farm'], clock });
    const health = () => healthOf(readFileSync(file, 'utf8'), clock.now());

    heartbeat.beat('farm');
    expect(health()).toEqual({ healthy: false, detail: 'no telegram yet' });
    heartbeat.beat('telegram');
    expect(health().healthy).toBe(true);

    clock.advance(HEALTH_MAX_AGE_MS - 1000);
    heartbeat.beat('telegram');
    clock.advance(2000);
    expect(health()).toEqual({
      healthy: false,
      detail: 'no farm for 121 s',
    });
  });

  it('is unhealthy without a file, or with one it cannot read', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(healthOf(null, now)).toEqual({ healthy: false, detail: 'no heartbeat yet' });
    expect(healthOf('{', now)).toEqual({ healthy: false, detail: 'no heartbeat yet' });
  });

  it('writes a signal that beats often at most once in a few seconds', () => {
    const clock = new FakeClock(new Date('2026-12-15T10:00:00Z'));
    const writes: string[] = [];
    const heartbeat = new Heartbeat({
      file: 'unused',
      signals: ['farm'],
      clock,
      write: (_file, text) => writes.push(text),
    });
    heartbeat.beat('farm');
    clock.advance(1000);
    heartbeat.beat('farm');
    clock.advance(5000);
    heartbeat.beat('farm');
    expect(writes).toHaveLength(2);
  });

  it('reports a file it cannot write and keeps beating', () => {
    const clock = new FakeClock(new Date('2026-12-15T10:00:00Z'));
    const errors: unknown[] = [];
    const heartbeat = new Heartbeat({
      file: join(tmpdir(), 'pb-health-no-such-folder', 'health.json'),
      signals: ['farm'],
      clock,
      onError: (error) => errors.push(error),
    });
    heartbeat.beat('farm');
    expect(errors).toHaveLength(1);
  });
});

describe('the farm signal', () => {
  it('beats on every answer of the farm that is not an error', async () => {
    let status = 200;
    const client = createPlasticBarrelClient('http://farm.example.cat', {
      fetch: async () =>
        new Response('[]', { status, headers: { 'content-type': 'application/json' } }),
    });
    const beats: string[] = [];
    beatOnFarmAnswers(client, { beat: (signal) => beats.push(signal) });
    await client.GET('/api/channel-links/dispatcher-messages', {
      params: { query: { channel: 'telegram' } },
    });
    status = 401;
    await client.GET('/api/channel-links/dispatcher-messages', {
      params: { query: { channel: 'telegram' } },
    });
    expect(beats).toEqual(['farm']);
  });
});
