import {
  type BedLookContext,
  type Camera,
  type CameraLightDeps,
  FakeClock,
  FakeScheduler,
  type PrinterView,
} from '@plastic-barrel/core';
import { decode, encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { bedLooker } from './bed-look.ts';
import { CameraUnreachable } from './mjpeg.ts';

const camera: Camera = {
  name: 'Whisker cam',
  enabled: true,
  service: 'mjpegstreamer',
  streamFormat: 'mjpeg',
  streamUrl: null,
  snapshotUrl: 'http://camera/snapshot',
  rotation: 0,
  flipHorizontal: false,
  flipVertical: false,
  aspectRatio: null,
};

/** A picture of one grey. */
function grey(value: number, width = 64, height = 48): Buffer {
  const data = Buffer.alloc(width * height * 4, value);
  return encode({ width, height, data }, 90).data;
}

function setup(
  options: {
    pictures?: Array<Buffer | Error>;
    answer?: string | Error | (() => Promise<Response>);
    cameras?: Camera[];
    hidden?: string[];
    connected?: boolean;
  } = {},
) {
  const clock = new FakeClock(new Date('2026-12-23T10:00:00Z'));
  const schedule = new FakeScheduler(clock);
  const pictures = options.pictures ?? [grey(90), grey(90)];
  const seen = {
    taken: [] as string[],
    leases: [] as string[],
    requests: [] as Array<{ messages: Array<{ content: Array<Record<string, unknown>> }> }>,
    keys: [] as unknown[],
  };
  const light: CameraLightDeps = {
    openSystemLease: async ({ purpose }) => {
      seen.leases.push(`open ${purpose}`);
      return { leaseId: 'lease', lightIds: ['lamp'], active: true };
    },
    renew: () => {},
    release: () => seen.leases.push('release'),
    waitReady: async () => ({ failed: [] }),
    onDelayS: () => 0,
    schedule,
  };
  const { answer = 'empty' } = options;
  const look = bedLooker({
    proxy: {
      snapshot: async (url) => {
        const picture = pictures[Math.min(seen.taken.length, pictures.length - 1)];
        seen.taken.push(url);
        if (picture === undefined || picture instanceof Error) throw picture;
        return { type: 'image/jpeg', body: Buffer.from(picture) };
      },
    },
    light,
    connections: {
      connectionFor: async (use) =>
        options.connected === false || use !== 'bed_check'
          ? null
          : {
              id: 'connection',
              acceptsImages: true,
              config: {
                kind: 'anthropic',
                baseUrl: 'http://ai',
                model: 'claude-haiku-4-5',
                key: 'purr',
              },
            },
    } as Parameters<typeof bedLooker>[0]['connections'],
    recordCheck: async (_id, outcome) => seen.keys.push(outcome),
    fetchFn: async (_url, init) => {
      seen.requests.push(JSON.parse(String(init?.body)));
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'function') return answer();
      return Response.json({
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: answer }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
    limitMs: 1_000,
    clock,
    schedule,
    onError: () => {},
  });
  const start = new AbortController();
  const context: BedLookContext = {
    printer: {
      id: 'whiskers',
      cameras: options.cameras ?? [camera],
      hiddenCameras: options.hidden ?? [],
    } as unknown as PrinterView,
    signal: start.signal,
  };
  /** Runs the look, moving the clock whenever it waits. */
  const run = async () => {
    let over = false;
    const looking = look(context).finally(() => {
      over = true;
    });
    looking.catch(() => {});
    while (!over) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (!over && schedule.pending > 1) await schedule.advance(1_000);
    }
    return looking;
  };
  return { run, look, context, start, seen, schedule };
}

describe('bedLooker', () => {
  it('lights the camera, waits until two pictures agree and asks about the last', async () => {
    const { run, seen } = setup({
      pictures: [grey(238), grey(180), grey(90), grey(91)],
      answer: 'not_empty',
    });
    const look = await run();
    expect(look).toMatchObject({ state: 'not_empty', picture: { type: 'image/jpeg' } });
    expect(seen.taken).toHaveLength(4);
    expect(seen.leases).toEqual(['open bed_check', 'release']);
    expect(seen.requests).toHaveLength(1);
    const [first] = seen.requests[0]?.messages[0]?.content ?? [];
    expect(first).toMatchObject({ type: 'image' });
    expect(seen.keys).toEqual([{ ok: true }]);
  });

  it('takes at most eight pictures of a camera that never settles', async () => {
    const pictures = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => grey(n % 2 === 0 ? 60 : 200));
    const { run, seen } = setup({ pictures });
    expect(await run()).toMatchObject({ state: 'empty' });
    expect(seen.taken).toHaveLength(8);
  });

  it('keeps a black picture at the farm', async () => {
    const { run, seen } = setup({ pictures: [grey(2), grey(2)] });
    expect(await run()).toEqual({ state: 'cannot_tell' });
    expect(seen.requests).toEqual([]);
  });

  it('sends the picture upright', async () => {
    const { run } = setup({
      pictures: [grey(90, 64, 32), grey(90, 64, 32)],
      cameras: [{ ...camera, rotation: 90 }],
    });
    const look = await run();
    expect(decode(Buffer.from(look?.picture?.data ?? []))).toMatchObject({ width: 32, height: 64 });
  });

  it('cannot look without a connection or a camera with pictures that is not hidden', async () => {
    for (const options of [
      { connected: false },
      { cameras: [] },
      { cameras: [{ ...camera, enabled: false }] },
      { cameras: [{ ...camera, snapshotUrl: null }] },
      { hidden: ['Whisker cam'] },
    ]) {
      const { run, seen } = setup(options);
      expect(await run()).toBeUndefined();
      expect(seen.taken).toEqual([]);
      expect(seen.leases).toEqual([]);
    }
  });

  it('gives the light back when the camera does not answer', async () => {
    const { run, seen } = setup({ pictures: [new CameraUnreachable('gone')] });
    await expect(run()).rejects.toThrow('gone');
    expect(seen.leases).toEqual(['open bed_check', 'release']);
    expect(seen.requests).toEqual([]);
  });

  it('fails with the provider and notes how the key did', async () => {
    const { run, seen } = setup({
      answer: async () => Response.json({ error: { message: 'bad key' } }, { status: 401 }),
    });
    await expect(run()).rejects.toThrow();
    expect(seen.keys).toEqual([{ ok: false, failure: 'key_rejected' }]);
  });

  it('gives the light back at once when the start is called off', async () => {
    const { look, context, start, seen, schedule } = setup({ pictures: [grey(200), grey(60)] });
    const looking = look(context);
    looking.catch(() => {});
    while (seen.taken.length === 0 || schedule.pending < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    start.abort(new Error('cancelled'));
    await expect(looking).rejects.toThrow('cancelled');
    expect(seen.leases).toEqual(['open bed_check', 'release']);
    expect(seen.requests).toEqual([]);
    expect(schedule.pending).toBe(0);
  });
});
