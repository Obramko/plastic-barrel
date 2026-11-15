import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeSize, encodeHeader, TarReader, TarWriter } from './tar.ts';

const MTIME = new Date('2026-11-08T14:30:00Z');
const LONG = `files/${'whiskers/'.repeat(15)}feather.txt`;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pb-tar-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function archive(entries: Array<[string, Buffer]>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  const tar = new TarWriter(out, MTIME);
  for (const [name, body] of entries) await tar.add(name, body.length, Readable.from([body]));
  await tar.finish();
  return Buffer.concat(chunks);
}

async function readAll(bytes: Buffer): Promise<Array<[string, string]>> {
  const tar = new TarReader(Readable.from([bytes]));
  const entries: Array<[string, string]> = [];
  for (let entry = await tar.next(); entry !== null; entry = await tar.next()) {
    entries.push([entry.name, (await tar.readBody()).toString()]);
  }
  return entries;
}

describe('tar', () => {
  it('reads back what it wrote, in order', async () => {
    const bytes = await archive([
      ['manifest.json', Buffer.from('{"cat":"Luna"}')],
      ['empty', Buffer.alloc(0)],
      ['files/blobs/ab/cd/one', Buffer.alloc(513, 'x')],
      [LONG, Buffer.from('a long name')],
    ]);
    expect(bytes.length % 512).toBe(0);
    expect(await readAll(bytes)).toEqual([
      ['manifest.json', '{"cat":"Luna"}'],
      ['empty', ''],
      ['files/blobs/ab/cd/one', 'x'.repeat(513)],
      [LONG, 'a long name'],
    ]);
  });

  it('writes an archive that tar lists and unpacks', async () => {
    const path = join(dir, 'farm.tar');
    await writeFile(
      path,
      await archive([
        ['manifest.json', Buffer.from('{}')],
        [LONG, Buffer.from('a long name')],
      ]),
    );
    const listed = spawnSync('tar', ['-tf', path], { encoding: 'utf8' });
    expect(listed.stdout.trim().split('\n')).toEqual(['manifest.json', LONG]);
    spawnSync('tar', ['-xf', path, '-C', dir]);
    expect(await readFile(join(dir, LONG), 'utf8')).toBe('a long name');
  });

  it('pipes a body into a stream', async () => {
    const bytes = await archive([['big', Buffer.alloc(100_000, 'y')]]);
    const tar = new TarReader(Readable.from([bytes.subarray(0, 700), bytes.subarray(700)]));
    await tar.next();
    const out = new PassThrough();
    const received: Buffer[] = [];
    out.on('data', (chunk: Buffer) => received.push(chunk));
    await tar.pipeBody(out);
    expect(Buffer.concat(received).toString()).toBe('y'.repeat(100_000));
    expect(await tar.next()).toBeNull();
  });

  it('skips a body that was not read', async () => {
    const bytes = await archive([
      ['first', Buffer.alloc(600, 'a')],
      ['second', Buffer.from('b')],
    ]);
    const tar = new TarReader(Readable.from([bytes]));
    await tar.next();
    expect((await tar.next())?.name).toBe('second');
  });

  it('refuses a source that gives another size than it declared', async () => {
    const tar = new TarWriter(new PassThrough(), MTIME);
    await expect(tar.add('short', 10, Readable.from([Buffer.from('cat')]))).rejects.toThrow(
      /short changed while it was read: 3 bytes instead of 10/,
    );
  });

  it('stops when the reader of the archive goes away while it waits to write', async () => {
    // A reader that takes nothing, as a browser that stopped the download.
    const out = new PassThrough({ highWaterMark: 1024 });
    const tar = new TarWriter(out, MTIME);
    const body = Buffer.alloc(64 * 1024, 1);
    const adding = tar.add('files/blobs/feather', body.length, Readable.from([body]));
    setTimeout(() => out.destroy(), 20);
    await expect(adding).rejects.toThrow(/reader went away/);
  });

  it('refuses an archive that ends early', async () => {
    const bytes = await archive([['manifest.json', Buffer.alloc(2000, 'z')]]);
    await expect(readAll(bytes.subarray(0, 1024))).rejects.toThrow(/ends early/);
    await expect(readAll(bytes.subarray(0, bytes.length - 1024))).rejects.toThrow(/ends early/);
  });

  it('refuses a damaged header', async () => {
    const bytes = await archive([['manifest.json', Buffer.from('{}')]]);
    bytes[0] = 'X'.charCodeAt(0);
    await expect(readAll(bytes)).rejects.toThrow(/damaged header/);
  });

  it('refuses an entry that is not a regular file', async () => {
    const bytes = await archive([['link', Buffer.alloc(0)]]);
    const header = encodeHeader('link', 0, MTIME, '2');
    header.copy(bytes, 0);
    await expect(readAll(bytes)).rejects.toThrow(/link is not a regular file/);
  });

  it('keeps sizes over 8 GiB in the base-256 field', () => {
    const size = 20 * 2 ** 30;
    expect(decodeSize(encodeHeader('dump', size, MTIME))).toBe(size);
    expect(decodeSize(encodeHeader('dump', 12345, MTIME))).toBe(12345);
  });
});
