import { createHash, type Hash } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';
import { FileStorageError } from './errors.ts';
import type { FileKind } from './kind.ts';

/** What the meter learned about a file that went through it. */
export interface Metered {
  sha256: string;
  size: number;
  mediaType: string;
}

/**
 * Passes bytes through unchanged while it checks the kind, counts the size and hashes the content.
 * It holds the first `headBytes` bytes back until `kind.detect` has accepted them, so a refused file
 * never reaches whatever is written downstream. Fails the stream with a `FileStorageError`
 * (`file_type_not_allowed`, `file_too_large`); a chunk that would cross the limit is not pushed.
 */
export class FileMeter extends Transform {
  readonly #kind: FileKind;
  readonly #maxBytes: number;
  readonly #hash: Hash = createHash('sha256');
  #held: Buffer[] = [];
  #heldBytes = 0;
  #size = 0;
  #mediaType: string | null = null;
  #result: Metered | null = null;

  constructor(kind: FileKind, maxBytes: number = kind.maxBytes) {
    super();
    this.#kind = kind;
    this.#maxBytes = maxBytes;
  }

  /** Hash, size and media type of the finished file; throws until the stream has ended. */
  get result(): Metered {
    if (this.#result === null) throw new Error('The file has not been fully read yet');
    return this.#result;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    if (this.#size + chunk.length > this.#maxBytes) {
      callback(
        new FileStorageError('file_too_large', `The file is larger than ${this.#maxBytes} bytes`, {
          limitBytes: this.#maxBytes,
        }),
      );
      return;
    }
    this.#size += chunk.length;
    this.#hash.update(chunk);

    if (this.#mediaType !== null) {
      callback(null, chunk);
      return;
    }
    this.#held.push(chunk);
    this.#heldBytes += chunk.length;
    if (this.#heldBytes < this.#kind.headBytes) {
      callback();
      return;
    }
    callback(this.#release());
  }

  override _flush(callback: TransformCallback): void {
    // A file shorter than `headBytes` is judged on what there is.
    if (this.#mediaType === null) {
      const failure = this.#release();
      if (failure !== null) {
        callback(failure);
        return;
      }
    }
    this.#result = {
      sha256: this.#hash.digest('hex'),
      size: this.#size,
      mediaType: this.#mediaType ?? '',
    };
    callback();
  }

  /** Runs `detect` on the held head; on success pushes the held chunks. Returns the failure, if any. */
  #release(): FileStorageError | null {
    const held = Buffer.concat(this.#held);
    const mediaType = this.#kind.detect(held.subarray(0, this.#kind.headBytes));
    if (mediaType === null) {
      return new FileStorageError(
        'file_type_not_allowed',
        `The file is not an accepted ${this.#kind.name} file`,
        { kind: this.#kind.name },
      );
    }
    this.#mediaType = mediaType;
    this.#held = [];
    this.#heldBytes = 0;
    this.push(held);
    return null;
  }
}
