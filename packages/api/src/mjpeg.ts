/** A camera that cannot be reached, answers an error or sends something that is not a picture. */
export class CameraUnreachable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CameraUnreachable';
  }
}

/** The longest header block of one part a camera may send. */
const MAX_HEADER_BYTES = 16 * 1024;

const HEADERS_END = Buffer.from('\r\n\r\n');

/** The boundary of a `multipart/...` content type, or null for any other type. */
export function boundaryOf(contentType: string | null): string | null {
  if (contentType === null || !/^multipart\//i.test(contentType.trim())) return null;
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/**
 * Splits an MJPEG stream (`multipart/x-mixed-replace`) into the bodies of its parts. A part's end is
 * its `Content-Length` when it gives one, else the next boundary. A part over `maxBytes` throws
 * `CameraUnreachable`, so a broken camera cannot fill the server's memory.
 */
export class MjpegSplitter {
  readonly #delimiter: Buffer;
  readonly #nextPart: Buffer;
  readonly #maxBytes: number;
  #pending: Buffer = Buffer.alloc(0);
  #state: 'boundary' | 'headers' | 'body' = 'boundary';
  #length: number | null = null;

  constructor(boundary: string, maxBytes: number) {
    this.#delimiter = Buffer.from(`--${boundary}`);
    this.#nextPart = Buffer.from(`\r\n--${boundary}`);
    this.#maxBytes = maxBytes;
  }

  /** Takes the next chunk of the stream; answers the bodies of the parts it completed. */
  push(chunk: Buffer): Buffer[] {
    this.#pending = this.#pending.length === 0 ? chunk : Buffer.concat([this.#pending, chunk]);
    const frames: Buffer[] = [];
    for (;;) {
      if (this.#state === 'boundary') {
        const at = this.#pending.indexOf(this.#delimiter);
        if (at === -1) {
          // Keep only what may be the start of a boundary split across chunks.
          this.#pending = this.#pending.subarray(
            Math.max(0, this.#pending.length - this.#delimiter.length),
          );
          return frames;
        }
        this.#pending = this.#pending.subarray(at + this.#delimiter.length);
        this.#state = 'headers';
      } else if (this.#state === 'headers') {
        const at = this.#pending.indexOf(HEADERS_END);
        if (at === -1) {
          if (this.#pending.length > MAX_HEADER_BYTES) {
            throw new CameraUnreachable('The camera sent a part without an end to its headers');
          }
          return frames;
        }
        const length = /^content-length:\s*(\d+)\s*$/im.exec(
          this.#pending.subarray(0, at).toString('latin1'),
        );
        this.#length = length?.[1] === undefined ? null : Number(length[1]);
        if (this.#length !== null && this.#length > this.#maxBytes) throw this.#tooLarge();
        this.#pending = this.#pending.subarray(at + HEADERS_END.length);
        this.#state = 'body';
      } else {
        const end = this.#length ?? this.#pending.indexOf(this.#nextPart);
        if (end === -1 || this.#pending.length < end) {
          if (this.#pending.length > this.#maxBytes + this.#nextPart.length) throw this.#tooLarge();
          return frames;
        }
        if (end > this.#maxBytes) throw this.#tooLarge();
        frames.push(Buffer.from(this.#pending.subarray(0, end)));
        this.#pending = this.#pending.subarray(end);
        this.#state = 'boundary';
      }
    }
  }

  #tooLarge(): CameraUnreachable {
    return new CameraUnreachable(`The camera sent a picture over ${this.#maxBytes} bytes`);
  }
}
