import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, expect, it } from 'vitest';
import { FileStorageError } from './errors.ts';
import type { FileKind } from './kind.ts';
import { FileMeter } from './meter.ts';

const decoder = new TextDecoder();

/** A kind that accepts bytes starting with `MEOW`; `heads` records what `detect` was given. */
function catToyKind(heads: Uint8Array[] = []): FileKind {
  return {
    name: 'catToy',
    maxBytes: 10,
    headBytes: 4,
    defaultBackend: 'disk',
    detect(head) {
      heads.push(head);
      return decoder.decode(head) === 'MEOW' ? 'application/x-cat-toy' : null;
    },
  };
}

/** Runs the chunks through the meter; resolves with what reached the far end, or the failure. */
async function run(meter: FileMeter, chunks: Uint8Array[]) {
  const received: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      received.push(chunk);
      callback();
    },
  });
  let error: unknown;
  try {
    await pipeline(Readable.from(chunks, { objectMode: false }), meter, sink);
  } catch (caught) {
    error = caught;
  }
  return { received: Buffer.concat(received), error };
}

const bytes = (text: string) => new TextEncoder().encode(text);
const oneByteChunks = (text: string) => [...bytes(text)].map((byte) => Uint8Array.of(byte));

describe('FileMeter', () => {
  it('passes the bytes through unchanged and reports hash, size and media type', async () => {
    const meter = new FileMeter(catToyKind());
    const { received, error } = await run(meter, [bytes('MEOW pur'), bytes('r')]);

    expect(error).toBeUndefined();
    expect(received.toString()).toBe('MEOW purr');
    expect(meter.result).toEqual({
      sha256: createHash('sha256').update('MEOW purr').digest('hex'),
      size: 9,
      mediaType: 'application/x-cat-toy',
    });
  });

  it('detects MEOW split over chunks of one byte', async () => {
    const heads: Uint8Array[] = [];
    const meter = new FileMeter(catToyKind(heads));
    const { received, error } = await run(meter, oneByteChunks('MEOW!'));

    expect(error).toBeUndefined();
    expect(received.toString()).toBe('MEOW!');
    expect(heads).toHaveLength(1);
    expect(meter.result.mediaType).toBe('application/x-cat-toy');
  });

  it('refuses a file shorter than headBytes after detecting on the short head', async () => {
    const heads: Uint8Array[] = [];
    const meter = new FileMeter(catToyKind(heads));
    const { received, error } = await run(meter, [bytes('MEO')]);

    expect(heads.map((head) => head.length)).toEqual([3]);
    expect(error).toBeInstanceOf(FileStorageError);
    expect((error as FileStorageError).code).toBe('file_type_not_allowed');
    expect(received.length).toBe(0);
  });

  it('fails with file_type_not_allowed before any byte is pushed downstream', async () => {
    const meter = new FileMeter(catToyKind());
    const { received, error } = await run(meter, oneByteChunks('WOOF and more'));

    expect(error).toBeInstanceOf(FileStorageError);
    expect((error as FileStorageError).code).toBe('file_type_not_allowed');
    expect((error as FileStorageError).message).toBe('The file is not an accepted catToy file');
    expect(received.length).toBe(0);
  });

  it('fails with file_too_large and never pushes the 11th byte', async () => {
    const meter = new FileMeter(catToyKind());
    const { received, error } = await run(meter, [bytes('MEOW123456'), bytes('7')]);

    expect(error).toBeInstanceOf(FileStorageError);
    const failure = error as FileStorageError;
    expect(failure.code).toBe('file_too_large');
    expect(failure.details.limitBytes).toBe(10);
    expect(received.length).toBeLessThanOrEqual(10);
    expect(received.toString()).not.toContain('7');
  });

  it('lets 15 bytes through when the limit is raised to 20', async () => {
    const meter = new FileMeter(catToyKind(), 20);
    const { received, error } = await run(meter, [bytes('MEOW'), bytes('12345678901')]);

    expect(error).toBeUndefined();
    expect(received.length).toBe(15);
    expect(meter.result.size).toBe(15);
  });

  it('refuses to report a result before the stream ended', () => {
    expect(() => new FileMeter(catToyKind()).result).toThrow();
  });
});
