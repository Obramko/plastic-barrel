import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';
import { PART_BYTES } from '../upload-sessions.ts';

let t: TestApp;
let operator: string;
let ginger: string;
let viewer: string;

const WAND = readFileSync(
  new URL('../../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
);

/** The wand handles with comments after them, to `size` bytes. */
function bigWand(size: number, note: string): Buffer {
  const tail = Buffer.from(`; ${note}\n`);
  const padding = Buffer.alloc(size - WAND.length - tail.length, '; purr\n');
  // Whole lines: the padding ends in a newline only by luck, so end it on one.
  padding[padding.length - 1] = 0x0a;
  return Buffer.concat([WAND, padding, tail]);
}

function open(session: string, body: object) {
  return t.app.inject({
    method: 'POST',
    url: '/api/uploads/sessions',
    cookies: { pb_session: session },
    payload: body,
  });
}

function part(session: string, id: string, offset: number, bytes: Buffer) {
  return t.app.inject({
    method: 'PATCH',
    url: `/api/upload-sessions/${id}?offset=${offset}`,
    headers: { 'content-type': 'application/octet-stream' },
    cookies: { pb_session: session },
    payload: bytes,
  });
}

function call(method: 'GET' | 'POST', url: string, session: string) {
  return t.app.inject({ method, url, cookies: { pb_session: session } });
}

/** Asks for the session until the consumer is done with it. */
async function outcome(session: string, id: string) {
  for (;;) {
    const answer = (await call('GET', `/api/upload-sessions/${id}`, session)).json();
    if (answer.state !== 'processing') return answer;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  await t.createUser('ginger', 'ginger-ginger', ['operator']);
  await t.createUser('socks', 'socks-socks', ['viewer']);
  operator = await t.login('mittens', 'mew-mew-mew');
  ginger = await t.login('ginger', 'ginger-ginger');
  viewer = await t.login('socks', 'socks-socks');
});

afterAll(async () => {
  await t.close();
});

describe('uploads in parts', () => {
  it('takes a gcode larger than one part and makes it an upload, as one request would', async () => {
    const file = bigWand(PART_BYTES + PART_BYTES / 2, 'big wand');
    const opened = await open(operator, {
      name: 'big-wand.gcode',
      sizeBytes: file.length,
      source: 'browser',
    });
    expect(opened.statusCode).toBe(201);
    const session = opened.json();
    expect(session).toMatchObject({
      name: 'big-wand.gcode',
      sizeBytes: file.length,
      offsetBytes: 0,
      partBytes: PART_BYTES,
      state: 'receiving',
    });

    let offset = 0;
    while (offset < file.length) {
      const bytes = file.subarray(offset, offset + session.partBytes);
      const sent = await part(operator, session.id, offset, bytes);
      expect(sent.statusCode).toBe(200);
      offset = sent.json().offsetBytes;
    }
    expect(offset).toBe(file.length);

    const finished = await call('POST', `/api/upload-sessions/${session.id}/finish`, operator);
    expect(finished.statusCode).toBe(202);
    const done = await outcome(operator, session.id);
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.result.result).toMatchObject({
      kind: 'waiting',
      upload: { originalName: 'big-wand.gcode', source: 'browser', sentByName: 'mittens' },
    });
    const upload = (
      await call('GET', `/api/uploads/${done.result.result.upload.id}`, operator)
    ).json();
    expect(upload.analysis.objects.length).toBeGreaterThan(0);
  });

  it('refuses a session for a file over the farm’s gcode limit before a byte is sent', async () => {
    const answer = await open(operator, { name: 'huge.gcode', sizeBytes: 2 ** 40 });
    expect(answer.statusCode).toBe(413);
    expect(answer.json().code).toBe('file_too_large');
  });

  it('refuses a binary gcode as soon as its head arrives', async () => {
    const bgcode = Buffer.concat([Buffer.from('GCDE'), Buffer.alloc(8192, 1)]);
    const { id } = (
      await open(operator, { name: 'mouse.bgcode', sizeBytes: bgcode.length })
    ).json();
    const sent = await part(operator, id, 0, bgcode);
    expect(sent.statusCode).toBe(415);
    expect(sent.json().code).toBe('binary_gcode');
    expect((await call('GET', `/api/upload-sessions/${id}`, operator)).json()).toMatchObject({
      state: 'failed',
      error: { status: 415, code: 'binary_gcode' },
    });
  });

  it('tells a client that sent a part from the wrong place where to go on', async () => {
    const file = bigWand(WAND.length + 100, 'wrong offset');
    const { id } = (await open(operator, { name: 'mouse.gcode', sizeBytes: file.length })).json();
    expect((await part(operator, id, 0, file.subarray(0, 5000))).statusCode).toBe(200);
    const again = await part(operator, id, 0, file.subarray(0, 5000));
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('wrong_offset');
    const early = await call('POST', `/api/upload-sessions/${id}/finish`, operator);
    expect(early.statusCode).toBe(409);
    expect(early.json().code).toBe('upload_incomplete');
    expect((await call('GET', `/api/upload-sessions/${id}`, operator)).json().offsetBytes).toBe(
      5000,
    );
  });

  it('keeps a session to the account that opened it', async () => {
    const { id } = (await open(operator, { name: 'mouse.gcode', sizeBytes: 10 })).json();
    const other = await call('GET', `/api/upload-sessions/${id}`, ginger);
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('upload_session_not_found');
    expect((await part(ginger, id, 0, Buffer.from('G28\n'))).statusCode).toBe(404);
  });

  it('opens sessions only for people who may upload', async () => {
    const answer = await open(viewer, { name: 'mouse.gcode', sizeBytes: 10 });
    expect(answer.statusCode).toBe(403);
  });
});
