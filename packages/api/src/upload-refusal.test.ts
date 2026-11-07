import { connect, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyReply } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { REFUSED_UPLOAD_READ_MS, readRestOfUpload } from './files.ts';
import { createTestApp, type TestApp } from './test-app.ts';

/** A chunk that is clearly no gcode, sent again and again. */
const CHUNK = Buffer.alloc(64 * 1024);
/** How long a connection gets to show that it closes. */
const SETTLE_MS = 100;

let t: TestApp;
let session: string;
let port: number;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  session = await t.login('mittens', 'mew-mew-mew');
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = Number(new URL(address).port);
});

afterAll(async () => {
  await t?.close();
});

interface Upload {
  socket: Socket;
  /** Everything the server answered so far. */
  answer: () => string;
  /** Whether the server has ended or dropped the connection. */
  closed: () => boolean;
}

/**
 * Starts an upload the way a proxy that passes the body on as it arrives does: it asks for the
 * connection to close after the answer, and goes on sending. Resolves once the answer is there.
 */
async function startUpload(request: string, body: Buffer): Promise<Upload> {
  const socket = connect(port, '127.0.0.1');
  let answer = '';
  let closed = false;
  socket.on('data', (data) => {
    answer += data.toString();
  });
  for (const event of ['end', 'close', 'error']) {
    socket.on(event, () => {
      closed = true;
    });
  }
  socket.write(`${request}\r\nHost: cat.local\r\nConnection: close\r\n\r\n`);
  socket.write(body);
  for (let i = 0; i < 500 && !answer.includes('\r\n\r\n') && !closed; i++) await delay(10);
  return { socket, answer: () => answer, closed: () => closed };
}

async function expectOpenUntilTheBodyIsIn(upload: Upload) {
  for (let i = 0; i < 4; i++) {
    upload.socket.write(CHUNK);
    await delay(SETTLE_MS / 4);
    expect(upload.closed()).toBe(false);
  }
  upload.socket.destroy();
}

const cookie = () => `Cookie: pb_session=${session}`;

describe('a refused upload', () => {
  const length = 100 * CHUNK.length;

  it('answers 415 and keeps reading a raw body that is still arriving', async () => {
    const upload = await startUpload(
      [
        'POST /api/uploads?name=cat.gcode HTTP/1.1',
        cookie(),
        'Content-Type: application/octet-stream',
        `Content-Length: ${length}`,
      ].join('\r\n'),
      CHUNK,
    );
    expect(upload.answer()).toMatch(/^HTTP\/1\.1 415 /);
    await expectOpenUntilTheBodyIsIn(upload);
  });

  it('answers 415 and keeps reading a form that is still arriving', async () => {
    const boundary = 'cat-wand-boundary';
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="cat.gcode"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const upload = await startUpload(
      [
        'POST /api/uploads HTTP/1.1',
        cookie(),
        `Content-Type: multipart/form-data; boundary=${boundary}`,
        `Content-Length: ${head.length + length}`,
      ].join('\r\n'),
      Buffer.concat([head, CHUNK]),
    );
    expect(upload.answer()).toMatch(/^HTTP\/1\.1 415 /);
    await expectOpenUntilTheBodyIsIn(upload);
  });

  it('answers 413 for a declared size over the limit and keeps reading', async () => {
    const upload = await startUpload(
      [
        'POST /api/uploads?name=cat.gcode HTTP/1.1',
        cookie(),
        'Content-Type: application/octet-stream',
        `Content-Length: ${1024 * 1024 * 1024}`,
      ].join('\r\n'),
      CHUNK,
    );
    expect(upload.answer()).toMatch(/^HTTP\/1\.1 413 /);
    await expectOpenUntilTheBodyIsIn(upload);
  });

  it('answers 403 for a wrong slicer key and keeps reading', async () => {
    const boundary = 'cat-wand-boundary';
    const upload = await startUpload(
      [
        'POST /slicer/no-such-endpoint/api/files/local HTTP/1.1',
        'X-Api-Key: not-a-key',
        `Content-Type: multipart/form-data; boundary=${boundary}`,
        `Content-Length: ${length}`,
      ].join('\r\n'),
      CHUNK,
    );
    expect(upload.answer()).toMatch(/^HTTP\/1\.1 403 /);
    await expectOpenUntilTheBodyIsIn(upload);
  });

  describe('reading the rest', () => {
    function refused(complete: boolean) {
      const socket = { destroy: vi.fn() };
      const raw = Object.assign(new PassThrough(), { complete, socket });
      const header = vi.fn();
      readRestOfUpload({ request: { raw }, header } as unknown as FastifyReply);
      return { raw, socket, header };
    }

    it('drops the connection of a body that never finishes', () => {
      vi.useFakeTimers();
      try {
        const { socket } = refused(false);
        vi.advanceTimersByTime(REFUSED_UPLOAD_READ_MS - 1);
        expect(socket.destroy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(socket.destroy).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('leaves the connection alone once the body is in', () => {
      vi.useFakeTimers();
      try {
        const { raw, socket } = refused(false);
        raw.emit('close');
        vi.advanceTimersByTime(REFUSED_UPLOAD_READ_MS);
        expect(socket.destroy).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('changes nothing for a body that has arrived whole', () => {
      const { header } = refused(true);
      expect(header).not.toHaveBeenCalled();
    });
  });
});
