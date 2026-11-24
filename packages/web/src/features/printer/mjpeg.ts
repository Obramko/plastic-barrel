/** The longest header block of one part a stream may send. */
const MAX_HEADER_BYTES = 16 * 1024;

const HEADERS_END = new TextEncoder().encode('\r\n\r\n');

/** The boundary of a `multipart/...` content type, or null for any other type. */
export function boundaryOf(contentType: string | null): string | null {
  if (contentType === null || !/^multipart\//i.test(contentType.trim())) return null;
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

/** Where `needle`, which is not empty, starts in `haystack`, or -1. */
function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  const first = needle[0] as number;
  const last = haystack.length - needle.length;
  for (
    let at = haystack.indexOf(first);
    at !== -1 && at <= last;
    at = haystack.indexOf(first, at + 1)
  ) {
    if (needle.every((byte, i) => haystack[at + i] === byte)) return at;
  }
  return -1;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const joined = new Uint8Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
}

/**
 * Splits an MJPEG stream (`multipart/x-mixed-replace`) into the bodies of its parts, as the
 * server's camera proxy does. A part's end is its `Content-Length` when it gives one, else the
 * next boundary. A part over `maxBytes` throws.
 */
export class MjpegSplitter {
  readonly #delimiter: Uint8Array;
  readonly #nextPart: Uint8Array;
  readonly #maxBytes: number;
  #pending: Uint8Array = new Uint8Array(0);
  #state: 'boundary' | 'headers' | 'body' = 'boundary';
  #length: number | null = null;

  constructor(boundary: string, maxBytes: number) {
    const encoder = new TextEncoder();
    this.#delimiter = encoder.encode(`--${boundary}`);
    this.#nextPart = encoder.encode(`\r\n--${boundary}`);
    this.#maxBytes = maxBytes;
  }

  /** Takes the next chunk of the stream; answers the bodies of the parts it completed. */
  push(chunk: Uint8Array): Uint8Array<ArrayBuffer>[] {
    this.#pending = this.#pending.length === 0 ? chunk : concat(this.#pending, chunk);
    const frames: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      if (this.#state === 'boundary') {
        const at = indexOf(this.#pending, this.#delimiter);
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
        const at = indexOf(this.#pending, HEADERS_END);
        if (at === -1) {
          if (this.#pending.length > MAX_HEADER_BYTES) {
            throw new Error('The stream sent a part without an end to its headers');
          }
          return frames;
        }
        const headers = new TextDecoder('latin1').decode(this.#pending.subarray(0, at));
        const length = /^content-length:\s*(\d+)\s*$/im.exec(headers);
        this.#length = length?.[1] === undefined ? null : Number(length[1]);
        if (this.#length !== null && this.#length > this.#maxBytes) throw this.#tooLarge();
        this.#pending = this.#pending.subarray(at + HEADERS_END.length);
        this.#state = 'body';
      } else {
        const end = this.#length ?? indexOf(this.#pending, this.#nextPart);
        if (end === -1 || this.#pending.length < end) {
          if (this.#pending.length > this.#maxBytes + this.#nextPart.length) throw this.#tooLarge();
          return frames;
        }
        if (end > this.#maxBytes) throw this.#tooLarge();
        frames.push(this.#pending.slice(0, end));
        this.#pending = this.#pending.subarray(end);
        this.#state = 'boundary';
      }
    }
  }

  #tooLarge(): Error {
    return new Error(`The stream sent a picture over ${this.#maxBytes} bytes`);
  }
}
