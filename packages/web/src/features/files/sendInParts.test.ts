import { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import { describe, expect, it } from 'vitest';
import { sendInParts } from './sendInParts.ts';

const RESULT = { kind: 'already', plateName: 'Laser mouse', versionNumber: 2 };

/**
 * A server that takes a session as the API does. `trouble` is told of each part before it is taken
 * and may break it: `'drop'` keeps half the bytes and fails the request, `'error'` answers 503.
 */
function farm(
  options: {
    partBytes?: number;
    trouble?: (offset: number, attempt: number) => 'drop' | 'error' | null;
    outcome?: { state: 'failed'; error: object };
  } = {},
) {
  const received: number[] = [];
  let stored = new Uint8Array(0);
  let size = 0;
  let state = 'receiving';
  let polls = 0;
  let attempts = 0;
  const view = () => ({
    id: 'session-1',
    name: 'laser-mouse.gcode',
    sizeBytes: size,
    offsetBytes: stored.length,
    partBytes: options.partBytes ?? 4,
    state,
    result: state === 'done' ? { result: RESULT } : null,
    error: null,
    expiresAt: '2026-11-14T11:00:00.000Z',
  });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/api/uploads/sessions') {
      size = (await request.json()).sizeBytes;
      return json(201, view());
    }
    if (request.method === 'PATCH') {
      const offset = Number(url.searchParams.get('offset'));
      const bytes = new Uint8Array(await request.arrayBuffer());
      attempts += 1;
      const trouble = options.trouble?.(offset, attempts) ?? null;
      if (offset !== stored.length) {
        return json(409, { error: 'Wrong offset', code: 'wrong_offset' });
      }
      if (trouble === 'error') return json(503, { error: 'Busy' });
      const taken = trouble === 'drop' ? bytes.subarray(0, bytes.length / 2) : bytes;
      stored = new Uint8Array([...stored, ...taken]);
      received.push(taken.length);
      if (trouble === 'drop') throw new TypeError('Failed to fetch');
      return json(200, view());
    }
    if (request.method === 'POST' && url.pathname.endsWith('/finish')) {
      state = 'processing';
      return json(202, view());
    }
    if (request.method === 'GET') {
      polls += 1;
      if (state === 'processing' && polls > 1) {
        if (options.outcome?.state === 'failed') {
          state = 'failed';
          return json(200, { ...view(), result: null, error: options.outcome.error });
        }
        state = 'done';
      }
      return json(200, view());
    }
    return json(404, { error: 'Not found' });
  };
  return {
    api: createPlasticBarrelClient('http://farm.test', { fetch: fetch as typeof globalThis.fetch }),
    received,
    text: () => new TextDecoder().decode(stored),
  };
}

const file = new File(['G28\nG1 X10\n;purr\n'], 'laser-mouse.gcode');
const noWait = async () => {};

describe('sendInParts', () => {
  it('sends the file part by part and answers what the server made of it', async () => {
    const server = farm();
    const progress: number[] = [];
    const answer = await sendInParts(server.api, file, {
      wait: noWait,
      onProgress: (sent) => progress.push(sent),
    });
    expect(answer).toEqual({ result: RESULT });
    expect(server.text()).toBe('G28\nG1 X10\n;purr\n');
    expect(server.received).toEqual([4, 4, 4, 4, 1]);
    expect(progress).toEqual([4, 8, 12, 16, 17]);
  });

  it('goes on from what arrived when a part breaks off', async () => {
    const server = farm({
      trouble: (offset, attempt) => (offset === 4 && attempt === 2 ? 'drop' : null),
    });
    const waits: number[] = [];
    const answer = await sendInParts(server.api, file, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(answer).toEqual({ result: RESULT });
    expect(server.text()).toBe('G28\nG1 X10\n;purr\n');
    expect(waits[0]).toBe(1000);
  });

  it('tries again after a server error, waiting longer each time', async () => {
    const server = farm({ trouble: (_offset, attempt) => (attempt <= 3 ? 'error' : null) });
    const waits: number[] = [];
    const answer = await sendInParts(server.api, file, {
      wait: async (ms) => {
        if (ms >= 1000) waits.push(ms);
      },
    });
    expect(answer).toEqual({ result: RESULT });
    expect(waits.slice(0, 3)).toEqual([1000, 2000, 4000]);
  });

  it('gives up after ten failures in a row', async () => {
    const server = farm({ trouble: () => 'error' });
    const answer = await sendInParts(server.api, file, { wait: noWait });
    expect(answer).toMatchObject({ error: { error: 'Busy' } });
  });

  it('answers the server’s refusal of the finished file', async () => {
    const server = farm({
      outcome: {
        state: 'failed',
        error: { status: 415, code: 'not_gcode', message: 'This is not a gcode file' },
      },
    });
    const answer = await sendInParts(server.api, file, { wait: noWait });
    expect(answer).toEqual({ error: { error: 'This is not a gcode file', code: 'not_gcode' } });
  });
});
