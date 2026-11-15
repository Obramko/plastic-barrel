/**
 * The tar files of farm backups (backup and restore design, section 2): POSIX ustar with regular
 * files only, read and written as streams, so an archive never has to fit in memory or on a seekable
 * file. Sizes of 8 GiB and more use the GNU base-256 size field, which GNU tar and bsdtar read.
 */
import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';

const BLOCK = 512;
/** The largest size the 11 octal digits of the ustar size field hold. */
const OCTAL_SIZE_LIMIT = 8 ** 11;

export interface TarEntry {
  name: string;
  size: number;
}

export class TarWriter {
  readonly #out: Writable;
  readonly #mtime: Date;

  /** Every entry gets `mtime`, the time of the backup. */
  constructor(out: Writable, mtime: Date) {
    this.#out = out;
    this.#mtime = mtime;
  }

  /** Adds a file of `size` bytes; stops when `source` gives more or fewer. */
  async add(name: string, size: number, source: Readable): Promise<void> {
    await this.#write(encodeHeader(name, size, this.#mtime));
    let written = 0;
    for await (const chunk of source) {
      const bytes = chunk as Buffer;
      written += bytes.length;
      if (written > size) break;
      await this.#write(bytes);
    }
    if (written !== size) {
      source.destroy();
      throw new Error(`${name} changed while it was read: ${written} bytes instead of ${size}`);
    }
    await this.#write(Buffer.alloc(padding(size)));
  }

  /** Writes the end of the archive: two empty blocks. */
  async finish(): Promise<void> {
    await this.#write(Buffer.alloc(2 * BLOCK));
  }

  /** Writes and waits while the reader is behind; stops when the reader has gone away. */
  async #write(bytes: Buffer): Promise<void> {
    const gone = () => new Error("The archive's reader went away");
    if (this.#out.destroyed) throw gone();
    if (bytes.length === 0 || this.#out.write(bytes)) return;
    const waiting = new AbortController();
    const { signal } = waiting;
    try {
      await Promise.race([
        once(this.#out, 'drain', { signal }),
        once(this.#out, 'close', { signal }).then(() => {
          throw gone();
        }),
      ]);
    } finally {
      waiting.abort();
    }
  }
}

/** Reads entries one by one. A body that is not read is skipped by the next `next`. */
export class TarReader {
  readonly #chunks: AsyncIterator<Buffer>;
  #pending: Buffer = Buffer.alloc(0);
  /** Bytes of the current body and its padding not read yet. */
  #left = 0;
  #bodyLeft = 0;

  constructor(input: Readable) {
    this.#chunks = input[Symbol.asyncIterator]();
  }

  /** The next entry, or null at the end of the archive. */
  async next(): Promise<TarEntry | null> {
    await this.#skip(this.#left);
    const header = await this.#take(BLOCK);
    if (header.every((byte) => byte === 0)) {
      const second = await this.#take(BLOCK);
      if (!second.every((byte) => byte === 0)) throw new Error('The archive has a damaged header');
      return null;
    }
    const entry = decodeHeader(header);
    this.#bodyLeft = entry.size;
    this.#left = entry.size + padding(entry.size);
    return entry;
  }

  /** The whole body of the current entry, for small entries such as the manifest. */
  async readBody(): Promise<Buffer> {
    const body = await this.#take(this.#bodyLeft);
    this.#left -= this.#bodyLeft;
    this.#bodyLeft = 0;
    return body;
  }

  /** Streams the body of the current entry into `target` and ends it. */
  async pipeBody(target: Writable): Promise<void> {
    const failed = new Promise<never>((_, reject) => target.once('error', reject));
    failed.catch(() => {});
    while (this.#bodyLeft > 0) {
      if (this.#pending.length === 0) this.#pending = await this.#pull();
      const piece = this.#pending.subarray(0, this.#bodyLeft);
      this.#pending = this.#pending.subarray(piece.length);
      this.#bodyLeft -= piece.length;
      this.#left -= piece.length;
      if (!target.write(piece)) await Promise.race([once(target, 'drain'), failed]);
    }
    target.end();
    await Promise.race([once(target, 'finish'), failed]);
  }

  async #pull(): Promise<Buffer> {
    const { value, done } = await this.#chunks.next();
    if (done === true) throw new Error('The archive ends early: it is incomplete');
    return value;
  }

  async #take(n: number): Promise<Buffer> {
    const parts = [this.#pending];
    let have = this.#pending.length;
    while (have < n) {
      const chunk = await this.#pull();
      parts.push(chunk);
      have += chunk.length;
    }
    const all = parts.length === 1 ? this.#pending : Buffer.concat(parts);
    this.#pending = all.subarray(n);
    return all.subarray(0, n);
  }

  async #skip(n: number): Promise<void> {
    let left = n;
    while (left > 0) {
      if (this.#pending.length === 0) this.#pending = await this.#pull();
      const step = Math.min(left, this.#pending.length);
      this.#pending = this.#pending.subarray(step);
      left -= step;
    }
    this.#left = 0;
    this.#bodyLeft = 0;
  }
}

function padding(size: number): number {
  return (BLOCK - (size % BLOCK)) % BLOCK;
}

/** A ustar header. `type` is the type flag, `0` for a regular file. */
export function encodeHeader(name: string, size: number, mtime: Date, type = '0'): Buffer {
  const header = Buffer.alloc(BLOCK);
  const [prefix, rest] = splitName(name);
  header.write(rest, 0, 100, 'utf8');
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  if (size < OCTAL_SIZE_LIMIT) {
    header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  } else {
    // GNU base-256: the high bit of the first byte set, then the size big-endian.
    let left = BigInt(size);
    for (let i = 135; i > 124; i--) {
      header[i] = Number(left & 0xffn);
      left >>= 8n;
    }
    header[124] = 0x80;
  }
  const seconds = Math.floor(mtime.getTime() / 1000);
  header.write(`${seconds.toString(8).padStart(11, '0')}\0`, 136, 'ascii');
  header.write(type, 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.write(prefix, 345, 155, 'utf8');
  header.write(`${checksum(header).toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

/** ustar keeps 100 bytes of name and 155 of prefix, split at a slash. */
function splitName(name: string): [string, string] {
  if (Buffer.byteLength(name) <= 100) return ['', name];
  for (let i = name.indexOf('/'); i !== -1; i = name.indexOf('/', i + 1)) {
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) return [prefix, rest];
  }
  throw new Error(`The name is too long for the archive: ${name}`);
}

function checksum(header: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : (header[i] as number);
  return sum;
}

function text(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString('utf8');
}

export function decodeSize(header: Buffer): number {
  if (((header[124] as number) & 0x80) !== 0) {
    let size = 0n;
    for (let i = 125; i < 136; i++) size = (size << 8n) | BigInt(header[i] as number);
    return Number(size);
  }
  return Number.parseInt(text(header, 124, 12).trim() || '0', 8);
}

function decodeHeader(header: Buffer): TarEntry {
  const stored = Number.parseInt(text(header, 148, 8).trim(), 8);
  if (stored !== checksum(header) || !text(header, 257, 6).startsWith('ustar')) {
    throw new Error('The archive has a damaged header');
  }
  const prefix = text(header, 345, 155);
  const rest = text(header, 0, 100);
  const name = prefix === '' ? rest : `${prefix}/${rest}`;
  const type = String.fromCharCode(header[156] as number);
  if (type !== '0' && type !== '\0') throw new Error(`${name} is not a regular file`);
  return { name, size: decodeSize(header) };
}
