import { PassThrough, type Readable, Transform, type TransformCallback } from 'node:stream';
import { constants, createZstdCompress, createZstdDecompress } from 'node:zlib';
import type { ByteRange } from './backend.ts';
import { FileStorageError } from './errors.ts';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** Compresses into a standard zstd frame with its checksum on, so damage is seen when it is read. */
export function packStream(level: number): Transform {
  return createZstdCompress({
    params: {
      [constants.ZSTD_c_compressionLevel]: level,
      [constants.ZSTD_c_checksumFlag]: 1,
    },
  });
}

/** Passes bytes through unchanged and counts them. */
export class ByteCounter extends Transform {
  #bytes = 0;

  get bytes(): number {
    return this.#bytes;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.#bytes += chunk.length;
    callback(null, chunk);
  }
}

/**
 * Pipes `first` through `rest` and gives the last stream, which fails when a stream before it does
 * and closes those before it when it closes.
 */
export function chained(first: Readable, ...rest: Transform[]): Readable {
  return rest.reduce<Readable>((previous, next) => {
    previous.on('error', (error) => next.destroy(error));
    next.once('close', () => previous.destroy());
    return previous.pipe(next);
  }, first);
}

/** Whether bytes start like a zstd frame. No accepted file does, so this tells a file's form. */
export function isZstdFrame(head: Uint8Array): boolean {
  return Buffer.from(head.subarray(0, ZSTD_MAGIC.length)).equals(ZSTD_MAGIC);
}

/** Whether a failure came from zstd reading bad bytes, not from reading the bytes at all. */
function isBadFrame(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (code.startsWith('ZSTD_error') || code === 'Z_BUF_ERROR');
}

/** The first bytes of a stream, put back so it still reads whole; null for an empty stream. */
async function peek(stream: Readable): Promise<Buffer | null> {
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => {
      stream.off('readable', settle);
      stream.off('end', settle);
      stream.off('error', settle);
      if (error === undefined) resolve();
      else reject(error);
    };
    stream.once('readable', settle);
    stream.once('end', settle);
    stream.once('error', settle);
  });
  const head = stream.read() as Buffer | null;
  if (head !== null) stream.unshift(head);
  return head;
}

/**
 * The plain bytes of what a backend holds: unpacked when it is a zstd frame, else as they are. Damage
 * in the first block rejects here, so a caller can still answer with an error; later damage fails the
 * stream with `file_damaged`.
 */
export async function plainStream(stored: Readable, sha256: string): Promise<Readable> {
  const head = await peek(stored);
  if (head === null || !isZstdFrame(head)) return stored;
  const unpack = createZstdDecompress();
  const plain = new PassThrough();
  stored.once('error', (error) => unpack.destroy(error));
  unpack.once('error', (error) => {
    plain.destroy(
      isBadFrame(error)
        ? new FileStorageError('file_damaged', 'The stored file is damaged', { sha256 })
        : error,
    );
  });
  // A reader that lets go closes the file as well.
  plain.once('close', () => {
    unpack.destroy();
    stored.destroy();
  });
  stored.pipe(unpack).pipe(plain);
  await peek(plain);
  return plain;
}

/** Keeps only the bytes of `range`, both ends included. */
export function sliceStream(range: ByteRange): Transform {
  let position = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const from = Math.max(range.start - position, 0);
      const to = Math.min(range.end + 1 - position, chunk.length);
      position += chunk.length;
      callback(null, from < to ? chunk.subarray(from, to) : undefined);
    },
  });
}
