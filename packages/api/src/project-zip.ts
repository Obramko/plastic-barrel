import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';
import type { ProjectEntries } from '@plastic-barrel/core';
import type { FileStore, StoredFile } from '@plastic-barrel/db';

/** Bytes that can be read at any offset: a stored file or, in tests, a buffer. */
export interface RandomSource {
  size: number;
  /** The bytes from `start` up to, not including, `end`. */
  read(start: number, end: number): Promise<Buffer>;
  /** The same bytes as a stream, for a span too large to hold. */
  stream(start: number, end: number): Promise<Readable>;
}

/** Why a file cannot be read as a 3MF (plate version project design, "Storage and data"). */
export type ProjectZipRefusal = 'not_3mf' | 'too_many_entries' | 'entry_too_large';

export class ProjectZipError extends Error {
  readonly code: ProjectZipRefusal;

  constructor(code: ProjectZipRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

/** The bounds of reading a zip: how many entries it may have and how large an entry read may be. */
export interface ZipLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  /** How much of `3D/3dmodel.model` may be scanned for its build. */
  maxModelBytes?: number;
}

const MAX_ENTRIES = 10_000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
/**
 * A model that keeps its meshes inline, as some projects do, runs to hundreds of MiB; it is scanned
 * as a stream and never held, so it may be larger than an entry that is read whole.
 */
const MAX_MODEL_BYTES = 1024 * 1024 * 1024;
/** The start of the model that is kept, for the application that wrote it. */
const MODEL_HEAD = 64 * 1024;
/** The end record is 22 bytes and a comment after it at most 65 535. */
const END_RECORD = 22;
const MAX_COMMENT = 0xffff;
/** A central directory of 10 000 entries with long names stays well under this. */
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;

interface ZipEntry {
  name: string;
  method: number;
  encrypted: boolean;
  crc: number;
  packedBytes: number;
  plainBytes: number;
  localOffset: number;
}

export function bufferSource(bytes: Buffer): RandomSource {
  return {
    size: bytes.length,
    read: async (start, end) => bytes.subarray(start, end),
    stream: async (start, end) => Readable.from([bytes.subarray(start, end)]),
  };
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** A stored file read by byte ranges, so a zip inside it is never read whole. */
export function storedSource(files: Pick<FileStore, 'open'>, file: StoredFile): RandomSource {
  return {
    size: file.sizeBytes,
    read: async (start, end) =>
      end <= start ? Buffer.alloc(0) : collect(await files.open(file, { start, end: end - 1 })),
    stream: async (start, end) =>
      end <= start ? Readable.from([]) : files.open(file, { start, end: end - 1 }),
  };
}

function notZip(message: string): ProjectZipError {
  return new ProjectZipError('not_3mf', message);
}

/** The end of central directory record: where the directory is and how many entries it has. */
async function findDirectory(
  source: RandomSource,
): Promise<{ entries: number; offset: number; bytes: number }> {
  if (source.size < END_RECORD) throw notZip('The file is too short to be a zip');
  // Slicers write no archive comment, so the record is usually the last 22 bytes.
  let tailStart = source.size - END_RECORD;
  let tail = await source.read(tailStart, source.size);
  let at = tail.readUInt32LE(0) === 0x06054b50 ? 0 : -1;
  if (at < 0) {
    tailStart = Math.max(0, source.size - END_RECORD - MAX_COMMENT);
    tail = await source.read(tailStart, source.size);
    at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (at < 0 || at + END_RECORD > tail.length) throw notZip('The file is not a zip');
  }
  let entries = tail.readUInt16LE(at + 10);
  let bytes = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  if (entries === 0xffff || bytes === 0xffffffff || offset === 0xffffffff) {
    const locatorAt = tailStart + at - 20;
    if (locatorAt < 0) throw notZip('The ZIP64 locator is missing');
    const locator = await source.read(locatorAt, locatorAt + 20);
    if (locator.readUInt32LE(0) !== 0x07064b50) throw notZip('The ZIP64 locator is missing');
    const recordAt = Number(locator.readBigUInt64LE(8));
    if (recordAt + 56 > source.size) throw notZip('The ZIP64 end record is out of the file');
    const record = await source.read(recordAt, recordAt + 56);
    if (record.readUInt32LE(0) !== 0x06064b50) throw notZip('The ZIP64 end record is missing');
    entries = Number(record.readBigUInt64LE(32));
    bytes = Number(record.readBigUInt64LE(40));
    offset = Number(record.readBigUInt64LE(48));
  }
  if (offset + bytes > source.size) throw notZip('The central directory is out of the file');
  return { entries, offset, bytes };
}

/** Values of a ZIP64 extra field, in the order the spec gives for the fields set to all ones. */
function zip64Values(extra: Buffer): bigint[] {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at);
    const size = extra.readUInt16LE(at + 2);
    if (id === 0x0001) {
      const values: bigint[] = [];
      for (let i = at + 4; i + 8 <= at + 4 + size && i + 8 <= extra.length; i += 8) {
        values.push(extra.readBigUInt64LE(i));
      }
      return values;
    }
    at += 4 + size;
  }
  return [];
}

async function readDirectory(source: RandomSource, limits: Required<ZipLimits>) {
  const { entries: count, offset, bytes } = await findDirectory(source);
  if (count > limits.maxEntries) {
    throw new ProjectZipError(
      'too_many_entries',
      `The archive has more than ${limits.maxEntries} entries`,
    );
  }
  if (bytes > MAX_DIRECTORY_BYTES) throw notZip('The central directory is too large');
  const directory = await source.read(offset, offset + bytes);
  const entries = new Map<string, ZipEntry>();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) {
      throw notZip('The central directory is damaged');
    }
    const nameBytes = directory.readUInt16LE(at + 28);
    const extraBytes = directory.readUInt16LE(at + 30);
    const commentBytes = directory.readUInt16LE(at + 32);
    const name = directory.subarray(at + 46, at + 46 + nameBytes).toString('utf8');
    const extra = directory.subarray(at + 46 + nameBytes, at + 46 + nameBytes + extraBytes);
    let plainBytes = directory.readUInt32LE(at + 24);
    let packedBytes = directory.readUInt32LE(at + 20);
    let localOffset = directory.readUInt32LE(at + 42);
    if (plainBytes === 0xffffffff || packedBytes === 0xffffffff || localOffset === 0xffffffff) {
      const values = zip64Values(extra);
      if (plainBytes === 0xffffffff) plainBytes = Number(values.shift() ?? 0n);
      if (packedBytes === 0xffffffff) packedBytes = Number(values.shift() ?? 0n);
      if (localOffset === 0xffffffff) localOffset = Number(values.shift() ?? 0n);
    }
    entries.set(name.replace(/^\/+/, ''), {
      name,
      method: directory.readUInt16LE(at + 10),
      encrypted: (directory.readUInt16LE(at + 8) & 0x1) !== 0,
      crc: directory.readUInt32LE(at + 16),
      packedBytes,
      plainBytes,
      localOffset,
    });
    at += 46 + nameBytes + extraBytes + commentBytes;
  }
  return entries;
}

/** Where the packed bytes of an entry start, after its local header. */
async function dataStart(source: RandomSource, entry: ZipEntry): Promise<number> {
  const header = await source.read(entry.localOffset, entry.localOffset + 30);
  if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50) {
    throw notZip(`The local header of ${entry.name} is damaged`);
  }
  const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.packedBytes > source.size) throw notZip(`${entry.name} is out of the file`);
  return start;
}

/**
 * The parts of `3D/3dmodel.model` the farm reads, from a stream of it: its start, which names the
 * application, and its build, which comes after the meshes. Everything between is passed over.
 */
async function scanModel(source: RandomSource, entry: ZipEntry, maxBytes: number): Promise<string> {
  if (entry.encrypted) throw notZip(`${entry.name} is encrypted`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw notZip(`${entry.name} is packed in a way 3MF does not use`);
  }
  if (entry.plainBytes > maxBytes) {
    throw new ProjectZipError('entry_too_large', `${entry.name} is larger than ${maxBytes} bytes`);
  }
  const start = await dataStart(source, entry);
  const packed = await source.stream(start, start + entry.packedBytes);
  const plain = entry.method === 0 ? packed : packed.pipe(createInflateRaw());
  if (plain !== packed) packed.on('error', (error) => plain.destroy(error));
  const decoder = new StringDecoder('utf8');
  let head = '';
  let build: string | null = null;
  let carry = '';
  let seen = 0;
  let crc = 0;
  try {
    for await (const chunk of plain) {
      seen += (chunk as Buffer).length;
      crc = crc32(chunk as Buffer, crc);
      if (seen > maxBytes) {
        throw new ProjectZipError(
          'entry_too_large',
          `${entry.name} is larger than ${maxBytes} bytes`,
        );
      }
      const text = decoder.write(chunk as Buffer);
      if (head.length < MODEL_HEAD) head += text.slice(0, MODEL_HEAD - head.length);
      if (build !== null) {
        build += text;
        if (build.length > MAX_ENTRY_BYTES) throw notZip(`The build of ${entry.name} is too large`);
        continue;
      }
      const window = carry + text;
      const at = window.indexOf('<build');
      if (at >= 0) build = window.slice(at);
      else carry = window.slice(-8);
    }
  } catch (error) {
    if (error instanceof ProjectZipError) throw error;
    throw notZip(`${entry.name} does not unpack`);
  } finally {
    plain.destroy();
  }
  if (seen !== entry.plainBytes || crc !== entry.crc) throw notZip(`${entry.name} is damaged`);
  return `${head}\n${build ?? ''}`;
}

/** The plain bytes of one entry, checked against its CRC, within `maxBytes`. */
async function readEntry(source: RandomSource, entry: ZipEntry, maxBytes: number): Promise<Buffer> {
  if (entry.encrypted) throw notZip(`${entry.name} is encrypted`);
  if (entry.plainBytes > maxBytes || entry.packedBytes > maxBytes + 1024 * 1024) {
    throw new ProjectZipError('entry_too_large', `${entry.name} is larger than ${maxBytes} bytes`);
  }
  const start = await dataStart(source, entry);
  const packed = await source.read(start, start + entry.packedBytes);
  let plain: Buffer;
  if (entry.method === 0) plain = packed;
  else if (entry.method === 8) {
    try {
      plain = inflateRawSync(packed, { maxOutputLength: maxBytes });
    } catch (error) {
      if (error instanceof RangeError) {
        throw new ProjectZipError(
          'entry_too_large',
          `${entry.name} is larger than ${maxBytes} bytes`,
        );
      }
      throw notZip(`${entry.name} does not unpack`);
    }
  } else throw notZip(`${entry.name} is packed in a way 3MF does not use`);
  if (plain.length !== entry.plainBytes || crc32(plain) !== entry.crc) {
    throw notZip(`${entry.name} is damaged`);
  }
  return plain;
}

/**
 * The entries of a 3MF the farm reads (plate version project design, "Storage and data"): the
 * central directory first, then only those entries, each within the limit. The meshes are never
 * read: the model entry is scanned as a stream for its start and its build. Throws `ProjectZipError`: `not_3mf` for what is no zip or has no `3D/3dmodel.model`,
 * `too_many_entries` and `entry_too_large` over the limits.
 */
export async function readProjectEntries(
  source: RandomSource,
  limits: ZipLimits = {},
): Promise<ProjectEntries> {
  const bounds = {
    maxEntries: limits.maxEntries ?? MAX_ENTRIES,
    maxEntryBytes: limits.maxEntryBytes ?? MAX_ENTRY_BYTES,
    maxModelBytes: limits.maxModelBytes ?? MAX_MODEL_BYTES,
  };
  const entries = await readDirectory(source, bounds);
  const model = entries.get('3D/3dmodel.model');
  if (model === undefined) throw notZip('The archive has no 3D/3dmodel.model');
  const text = async (name: string) => {
    const entry = entries.get(name);
    if (entry === undefined) return null;
    return (await readEntry(source, entry, bounds.maxEntryBytes)).toString('utf8');
  };
  return {
    model: await scanModel(source, model, bounds.maxModelBytes),
    modelSettings: await text('Metadata/model_settings.config'),
    projectSettings: await text('Metadata/project_settings.config'),
    layerRanges: await text('Metadata/layer_config_ranges.xml'),
    prusaConfig: entries.has('Metadata/Slic3r_PE.config'),
  };
}
