import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type OpenInput,
  type SessionView,
  UploadSessionError,
  UploadSessions,
} from './upload-sessions.ts';

const whiskers = { userId: 'whiskers', permissions: new Set(['files.upload']) };
const ginger = { userId: 'ginger', permissions: new Set(['files.upload']) };

let dir: string;
let clock: FakeClock;
let room: number[];
let sessions: UploadSessions;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pb-sessions-'));
  clock = new FakeClock(new Date('2026-11-14T10:00:00Z'));
  room = [];
  sessions = new UploadSessions({
    dir,
    clock,
    room: async (bytes) => {
      room.push(bytes);
      if (bytes > 1000) {
        throw new UploadSessionError(507, 'storage_full', 'Not enough free space');
      }
    },
  });
});

afterEach(async () => {
  await sessions.stop();
  await rm(dir, { recursive: true, force: true });
});

const bytes = (text: string) => Readable.from([Buffer.from(text)]);

/** Collects the finished bytes into a string and answers it. */
function keep(extra: Partial<OpenInput> = {}): OpenInput {
  return {
    owner: whiskers.userId,
    permission: 'files.upload',
    name: 'laser-mouse.gcode',
    sizeBytes: 12,
    finish: async (source) => {
      let text = '';
      for await (const chunk of source) text += String(chunk);
      return { text };
    },
    ...extra,
  };
}

async function settled(id: string): Promise<SessionView> {
  await sessions.settled(id);
  return sessions.get(id, whiskers);
}

describe('UploadSessions', () => {
  it('takes a file in parts and hands the whole of it to the consumer', async () => {
    const opened = await sessions.open(keep());
    expect(opened).toMatchObject({ offsetBytes: 0, sizeBytes: 12, state: 'receiving' });
    expect(opened.partBytes).toBe(8 * 1024 * 1024);
    expect((await sessions.append(opened.id, whiskers, 0, bytes('G28 '))).offsetBytes).toBe(4);
    expect((await sessions.append(opened.id, whiskers, 4, bytes('G1 X1 '))).offsetBytes).toBe(10);
    await sessions.append(opened.id, whiskers, 10, bytes(';\n'));
    expect(sessions.finish(opened.id, whiskers).state).toBe('processing');
    const done = await settled(opened.id);
    expect(done).toMatchObject({ state: 'done', result: { text: 'G28 G1 X1 ;\n' }, error: null });
    // The consumer has the bytes now; the staged copy goes.
    expect(await readdir(join(dir))).toEqual([]);
  });

  it('refuses a part that does not start where the file has come to', async () => {
    const { id } = await sessions.open(keep());
    await sessions.append(id, whiskers, 0, bytes('G28 '));
    await expect(sessions.append(id, whiskers, 0, bytes('G28 '))).rejects.toMatchObject({
      status: 409,
      code: 'wrong_offset',
    });
    expect(sessions.get(id, whiskers).offsetBytes).toBe(4);
  });

  it('ends the session when the parts go past the declared size', async () => {
    const { id } = await sessions.open(keep({ sizeBytes: 4 }));
    await expect(sessions.append(id, whiskers, 0, bytes('G28 G1'))).rejects.toMatchObject({
      status: 413,
      code: 'past_declared_size',
    });
    expect(sessions.get(id, whiskers)).toMatchObject({
      state: 'failed',
      error: { code: 'past_declared_size', status: 413 },
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it('checks the head of the file as soon as it has arrived', async () => {
    const { id } = await sessions.open(
      keep({
        head: {
          bytes: 6,
          check: (head) =>
            Buffer.from(head).toString().startsWith('GCDE')
              ? { status: 415, code: 'binary_gcode', message: 'Binary gcode' }
              : null,
        },
      }),
    );
    // Four bytes are not the head yet.
    await sessions.append(id, whiskers, 0, bytes('GCDE'));
    await expect(sessions.append(id, whiskers, 4, bytes('\u0001\u0000'))).rejects.toMatchObject({
      status: 415,
      code: 'binary_gcode',
    });
    expect(sessions.get(id, whiskers).state).toBe('failed');
  });

  it('checks the head of a file shorter than the head', async () => {
    const { id } = await sessions.open(
      keep({
        sizeBytes: 3,
        head: { bytes: 6, check: () => ({ status: 415, code: 'not_gcode', message: 'No' }) },
      }),
    );
    await expect(sessions.append(id, whiskers, 0, bytes('cat'))).rejects.toMatchObject({
      code: 'not_gcode',
    });
  });

  it('hides a session from another account', async () => {
    const { id } = await sessions.open(keep());
    expect(() => sessions.get(id, ginger)).toThrow(
      expect.objectContaining({ status: 404, code: 'upload_session_not_found' }),
    );
    await expect(sessions.append(id, ginger, 0, bytes('G28 '))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('refuses a part from an account that lost the permission', async () => {
    const { id } = await sessions.open(keep());
    const demoted = { userId: whiskers.userId, permissions: new Set<string>() };
    await expect(sessions.append(id, demoted, 0, bytes('G28 '))).rejects.toMatchObject({
      status: 403,
      code: 'missing_permission',
    });
    expect(() => sessions.finish(id, demoted)).toThrow(
      expect.objectContaining({ code: 'missing_permission' }),
    );
  });

  it('finishes only with every byte in, and once', async () => {
    const { id } = await sessions.open(keep());
    await sessions.append(id, whiskers, 0, bytes('G28 '));
    expect(() => sessions.finish(id, whiskers)).toThrow(
      expect.objectContaining({ status: 409, code: 'upload_incomplete' }),
    );
    await sessions.append(id, whiskers, 4, bytes('G1 X1 ;\n'));
    sessions.finish(id, whiskers);
    // A client that did not hear the first answer asks again and is told how it goes.
    expect(sessions.finish(id, whiskers).state).toBe('processing');
    await settled(id);
    await expect(sessions.append(id, whiskers, 12, bytes('x'))).rejects.toMatchObject({
      status: 409,
      code: 'upload_session_closed',
    });
  });

  it('keeps the consumer’s refusal as the session’s error', async () => {
    const { id } = await sessions.open(
      keep({
        sizeBytes: 4,
        finish: async () => {
          throw new UploadSessionError(415, 'not_gcode', 'This is not a gcode file');
        },
      }),
    );
    await sessions.append(id, whiskers, 0, bytes('meow'));
    sessions.finish(id, whiskers);
    expect(await settled(id)).toMatchObject({
      state: 'failed',
      result: null,
      error: { status: 415, code: 'not_gcode', message: 'This is not a gcode file' },
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it('answers an unexpected failure of the consumer as a server error', async () => {
    const failures: unknown[] = [];
    const quiet = new UploadSessions({
      dir,
      clock,
      room: async () => {},
      onError: (error) => failures.push(error),
    });
    const { id } = await quiet.open(
      keep({
        sizeBytes: 4,
        finish: async () => {
          throw new Error('the cat sat on the keyboard');
        },
      }),
    );
    await quiet.append(id, whiskers, 0, bytes('meow'));
    quiet.finish(id, whiskers);
    await quiet.settled(id);
    expect(quiet.get(id, whiskers).error).toMatchObject({ status: 500 });
    expect(failures).toHaveLength(1);
    await quiet.stop();
  });

  it('asks for room for the file and for what other open sessions still have to send', async () => {
    const first = await sessions.open(keep({ sizeBytes: 400 }));
    await sessions.append(first.id, whiskers, 0, bytes('G28 '));
    await sessions.open(keep({ sizeBytes: 300 }));
    expect(room).toEqual([400, 300 + 396]);
    await expect(sessions.open(keep({ sizeBytes: 500 }))).rejects.toMatchObject({
      code: 'storage_full',
    });
  });

  it('asks for the room a consumer needs beyond the file itself', async () => {
    await sessions.open(keep({ sizeBytes: 400, roomBytes: 800 }));
    expect(room).toEqual([800]);
  });

  it('lets the consumer move the finished file away once it has read it', async () => {
    const kept = await mkdtemp(join(tmpdir(), 'pb-kept-'));
    try {
      const { id } = await sessions.open(
        keep({
          finish: async (source, path) => {
            for await (const _chunk of source);
            await rename(path, join(kept, 'archive'));
            return { moved: true };
          },
        }),
      );
      await sessions.append(id, whiskers, 0, bytes('G28 G1 X10 Y'));
      sessions.finish(id, whiskers);
      expect((await settled(id)).state).toBe('done');
      expect(await readFile(join(kept, 'archive'), 'utf8')).toBe('G28 G1 X10 Y');
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(kept, { recursive: true, force: true });
    }
  });

  it('keeps the bytes of a broken part, so the client goes on from there', async () => {
    const { id } = await sessions.open(keep());
    const source = new PassThrough();
    const sending = sessions.append(id, whiskers, 0, source);
    source.write('G28 G1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    source.destroy(new Error('the link broke'));
    await expect(sending).rejects.toThrow();
    expect(sessions.get(id, whiskers).offsetBytes).toBe(6);
  });

  it('stops a part still arriving when the client sends the next one', async () => {
    const { id } = await sessions.open(keep());
    const stale = new PassThrough();
    const old = sessions.append(id, whiskers, 0, stale);
    stale.write('G28 ');
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The client gave up on the old request and sends from what it knows.
    await expect(sessions.append(id, whiskers, 0, bytes('G28 '))).rejects.toMatchObject({
      code: 'wrong_offset',
    });
    await expect(old).rejects.toMatchObject({ code: 'part_interrupted' });
    await sessions.append(id, whiskers, 4, bytes('G1 X1 ;\n'));
    sessions.finish(id, whiskers);
    expect((await settled(id)).result).toEqual({ text: 'G28 G1 X1 ;\n' });
  });

  it('ends a session nobody touched for an hour, with its bytes', async () => {
    const idle = await sessions.open(keep());
    await sessions.append(idle.id, whiskers, 0, bytes('G28 '));
    clock.advance(30 * 60_000);
    const busy = await sessions.open(keep());
    expect(idle.expiresAt).toEqual(new Date('2026-11-14T11:00:00Z'));
    clock.advance(31 * 60_000);
    expect(await sessions.sweep()).toBe(1);
    expect(() => sessions.get(idle.id, whiskers)).toThrow(
      expect.objectContaining({ code: 'upload_session_not_found' }),
    );
    expect(sessions.get(busy.id, whiskers).state).toBe('receiving');
    expect(await readdir(dir)).toEqual([busy.id]);
  });

  it('reads nothing into memory: the bytes are on the disk until the finish', async () => {
    const { id } = await sessions.open(keep());
    await sessions.append(id, whiskers, 0, bytes('G28 '));
    expect(await readFile(join(dir, id), 'utf8')).toBe('G28 ');
  });

  it('counts the open sessions and their bytes, and writes its steps to the debug log', async () => {
    const written: Array<[string, Record<string, unknown>]> = [];
    const logged = new UploadSessions({
      dir,
      clock,
      room: async () => {},
      debug: {
        on: () => true,
        write: (_category, msg, fields) => written.push([msg, fields ?? {}]),
      },
    });
    const first = await logged.open(keep());
    await logged.append(first.id, whiskers, 0, bytes('laser '));
    await logged.open(keep({ name: 'cat-wand-handle.gcode' }));
    expect(logged.stats()).toEqual({ open: 2, receiving: 2, bytes: 6 });
    await logged.append(first.id, whiskers, 6, bytes('mouse!'));
    logged.finish(first.id, whiskers);
    await logged.settled(first.id);
    expect(logged.stats()).toEqual({ open: 2, receiving: 1, bytes: 0 });
    clock.advance(2 * 60 * 60_000);
    await logged.sweep();
    expect(logged.stats()).toEqual({ open: 0, receiving: 0, bytes: 0 });
    expect(written.map(([msg]) => msg)).toEqual([
      'Upload session opened',
      'Upload session opened',
      'Upload session finished',
      'Upload sessions swept',
    ]);
    expect(written[0]?.[1]).toMatchObject({ name: 'laser-mouse.gcode', sizeBytes: 12 });
    expect(written[2]?.[1]).toMatchObject({ state: 'done' });
    await logged.stop();
  });
});
