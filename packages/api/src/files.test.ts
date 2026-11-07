import { createHash } from 'node:crypto';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { FakeClock } from '@plastic-barrel/core';
import {
  DatabaseBackend,
  DiskBackend,
  type FileKind,
  FileStorageError,
  FileStore,
} from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from '@plastic-barrel/db/testing';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerErrorHandler } from './errors.ts';
import {
  receiveNamedUpload,
  receiveUpload,
  registerUploadParsers,
  sendFileError,
  sendStored,
} from './files.ts';

/** A cat toy file starts with `MEOW`. */
const catToy: FileKind = {
  name: 'cat toy',
  maxBytes: 64,
  headBytes: 4,
  detect: (head) =>
    Buffer.from(head).toString('latin1') === 'MEOW' ? 'application/x-cat-toy' : null,
  defaultBackend: 'disk',
};

const TOY_TYPE = 'application/x-cat-toy';
const wand = Buffer.from('MEOW0123456789');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

let database: TestDatabase;
let clock: FakeClock;
let storage: TestFiles;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

/** A bare app: a route that stores an upload and one that sends a stored file. */
async function buildApp(files: FileStore): Promise<FastifyInstance> {
  const instance = Fastify();
  registerErrorHandler(instance);
  registerUploadParsers(instance, [TOY_TYPE]);
  instance.post('/toys', async (request, reply) => {
    try {
      const file = await receiveUpload(request, files, catToy);
      return { sha256: file.sha256, size: file.sizeBytes, mediaType: file.mediaType };
    } catch (error) {
      if (error instanceof FileStorageError) return sendFileError(reply, error);
      throw error;
    }
  });
  instance.get<{ Params: { sha: string } }>('/toys/:sha', async (request, reply) => {
    const file = await files.stat(request.params.sha);
    if (file === null) return reply.code(404).send();
    return sendStored(request, reply, files, file, { downloadName: 'feather wand (2).bin' });
  });
  await instance.ready();
  return instance;
}

beforeEach(async () => {
  clock = new FakeClock(new Date('2026-10-31T04:00:00Z'));
  await sql`truncate stored_files cascade`.execute(database.db);
  storage = await createTestFiles(database.db, { clock });
  app = await buildApp(storage.files);
});

afterEach(async () => {
  await app.close();
  await storage.remove();
});

const tmpFiles = () => readdir(`${storage.dir}/tmp`);

function multipart(parts: string[]): { payload: Buffer; headers: Record<string, string> } {
  const boundary = 'catnip';
  const body = `${parts.map((part) => `--${boundary}\r\n${part}\r\n`).join('')}--${boundary}--\r\n`;
  return {
    payload: Buffer.from(body),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

const field = (name: string, value: string) =>
  `Content-Disposition: form-data; name="${name}"\r\n\r\n${value}`;
const filePart = (name: string, bytes: Buffer) =>
  `Content-Disposition: form-data; name="${name}"; filename="wand.bin"\r\n` +
  `Content-Type: application/octet-stream\r\n\r\n${bytes.toString('latin1')}`;

async function store(bytes = wand): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/toys',
    payload: bytes,
    headers: { 'content-type': TOY_TYPE },
  });
  expect(response.statusCode).toBe(200);
  return response.json().sha256;
}

describe('receiveUpload', () => {
  it('stores a raw body and answers the hash', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: wand,
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      sha256: sha(wand),
      size: wand.length,
      mediaType: TOY_TYPE,
    });
    expect(await storage.files.stat(sha(wand))).not.toBeNull();
    expect(await tmpFiles()).toEqual([]);
  });

  it('stores a body that arrives without a length', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: Readable.from([wand.subarray(0, 5), wand.subarray(5)]),
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().sha256).toBe(sha(wand));
  });

  it('stores the file of a multipart form that has a text field before it', async () => {
    const { payload, headers } = multipart([
      field('title', 'feather wand'),
      filePart('file', wand),
    ]);
    const response = await app.inject({ method: 'POST', url: '/toys', payload, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json().sha256).toBe(sha(wand));
    expect(await tmpFiles()).toEqual([]);
  });

  it('stores the first file of a form and ignores the rest', async () => {
    const other = Buffer.from('MEOWlaser mouse');
    const { payload, headers } = multipart([
      filePart('file', wand),
      field('note', 'after the file'),
      filePart('more', other),
    ]);
    const response = await app.inject({ method: 'POST', url: '/toys', payload, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json().sha256).toBe(sha(wand));
    expect(await storage.files.stat(sha(other))).toBeNull();
  });

  it('answers 400 when a form has no file', async () => {
    const { payload, headers } = multipart([field('title', 'feather wand')]);
    const response = await app.inject({ method: 'POST', url: '/toys', payload, headers });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('answers 400 for a form with more parts than an upload needs', async () => {
    const fields = Array.from({ length: 30 }, (_, i) => field(`note${i}`, 'purr'));
    const { payload, headers } = multipart([...fields, filePart('file', wand)]);
    const response = await app.inject({ method: 'POST', url: '/toys', payload, headers });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
    expect(await storage.files.stat(sha(wand))).toBeNull();
  });

  it('answers 400 when a form has no boundary', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: 'MEOW',
      headers: { 'content-type': 'multipart/form-data' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('invalid_request');
  });

  it('answers 413 for a body over the limit and leaves tmp empty', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: Buffer.concat([wand, Buffer.alloc(100, 'x')]),
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().code).toBe('file_too_large');
    expect(await tmpFiles()).toEqual([]);
  });

  it('refuses a body whose declared length is over the limit before reading it', async () => {
    let read = false;
    const body = new Readable({
      read() {
        read = true;
        this.push(null);
      },
    });
    const request = {
      body,
      headers: { 'content-type': TOY_TYPE, 'content-length': '1000' },
    } as unknown as FastifyRequest;
    await expect(
      Promise.resolve().then(() => receiveUpload(request, storage.files, catToy)),
    ).rejects.toMatchObject({ code: 'file_too_large', details: { limitBytes: 64 } });
    expect(read).toBe(false);
  });

  it('answers 413 for a form file over the limit and for a body without a length', async () => {
    const big = Buffer.concat([wand, Buffer.alloc(100, 'x')]);
    const form = multipart([filePart('file', big)]);
    const inForm = await app.inject({ method: 'POST', url: '/toys', ...form });
    expect(inForm.statusCode).toBe(413);
    const streamed = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: Readable.from([big.subarray(0, 40), big.subarray(40)]),
      headers: { 'content-type': TOY_TYPE },
    });
    expect(streamed.statusCode).toBe(413);
    expect(await tmpFiles()).toEqual([]);
  });

  it('answers 415 for bytes the kind refuses', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/toys',
      payload: Buffer.from('WOOF0123'),
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().code).toBe('file_type_not_allowed');
    expect(await tmpFiles()).toEqual([]);
  });

  it('answers 507 when the disk would drop below the reserve', async () => {
    const small = await createTestFiles(database.db, {
      clock,
      freeBytes: 1000,
      policy: { reserveBytes: async () => 1000 },
    });
    const crowded = await buildApp(small.files);
    const response = await crowded.inject({
      method: 'POST',
      url: '/toys',
      payload: wand,
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(507);
    expect(response.json().code).toBe('storage_full');
    await crowded.close();
    await small.remove();
  });

  it('passes a lower limit on to the store', async () => {
    const limited = Fastify();
    registerUploadParsers(limited, [TOY_TYPE]);
    limited.post('/toys', async (request, reply) => {
      try {
        return await receiveUpload(request, storage.files, catToy, { maxBytes: 8 });
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
    });
    const response = await limited.inject({
      method: 'POST',
      url: '/toys',
      payload: wand,
      headers: { 'content-type': TOY_TYPE },
    });
    expect(response.statusCode).toBe(413);
    await limited.close();
  });
});

describe('sendStored', () => {
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers });

  it('sends the bytes with the headers of an immutable file', async () => {
    const hash = await store();
    const response = await get(`/toys/${hash}`);
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.equals(wand)).toBe(true);
    expect(response.headers).toMatchObject({
      etag: `"${hash}"`,
      'cache-control': 'private, max-age=31536000, immutable',
      'content-type': TOY_TYPE,
      'content-length': String(wand.length),
      'accept-ranges': 'bytes',
      'content-disposition': "inline; filename*=UTF-8''feather%20wand%20%282%29.bin",
    });
  });

  it('leaves out the disposition when the consumer gives no name', async () => {
    const hash = await store();
    const bare = Fastify();
    bare.get('/', async (request, reply) => {
      const file = await storage.files.stat(hash);
      return sendStored(request, reply, storage.files, file as NonNullable<typeof file>);
    });
    const response = await bare.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toBeUndefined();
    await bare.close();
  });

  it('answers 304 when the client has the file', async () => {
    const hash = await store();
    for (const header of [`"${hash}"`, `W/"${hash}"`, `"other", "${hash}"`, '*']) {
      const response = await get(`/toys/${hash}`, { 'if-none-match': header });
      expect(response.statusCode).toBe(304);
      expect(response.body).toBe('');
      expect(response.headers.etag).toBe(`"${hash}"`);
    }
    const other = await get(`/toys/${hash}`, { 'if-none-match': '"0000"' });
    expect(other.statusCode).toBe(200);
  });

  it('answers one range with 206 and its Content-Range', async () => {
    const hash = await store();
    const cases: Array<[string, string, string]> = [
      ['bytes=2-4', 'bytes 2-4/14', 'OW0'],
      ['bytes=-3', 'bytes 11-13/14', '789'],
      ['bytes=5-', 'bytes 5-13/14', '123456789'],
      ['bytes=10-999', 'bytes 10-13/14', '6789'],
      ['bytes=-999', 'bytes 0-13/14', wand.toString()],
    ];
    for (const [range, contentRange, text] of cases) {
      const response = await get(`/toys/${hash}`, { range });
      expect(response.statusCode, range).toBe(206);
      expect(response.headers['content-range'], range).toBe(contentRange);
      expect(response.headers['content-length'], range).toBe(String(text.length));
      expect(response.body, range).toBe(text);
      expect(response.headers.etag).toBe(`"${hash}"`);
    }
  });

  it('answers 416 for a range past the end', async () => {
    const hash = await store();
    for (const range of ['bytes=999-', 'bytes=14-20', 'bytes=-0']) {
      const response = await get(`/toys/${hash}`, { range });
      expect(response.statusCode, range).toBe(416);
      expect(response.headers['content-range'], range).toBe('bytes */14');
    }
  });

  it('ignores a range it cannot follow', async () => {
    const hash = await store();
    for (const range of ['bytes=0-1,4-5', 'bytes=x', 'bytes=-', 'bytes=5-2', 'items=0-1']) {
      const response = await get(`/toys/${hash}`, { range });
      expect(response.statusCode, range).toBe(200);
      expect(response.rawPayload.equals(wand), range).toBe(true);
      expect(response.headers['content-range'], range).toBeUndefined();
    }
  });

  it('sends the headers of a HEAD request without opening the file', async () => {
    const hash = await store();
    const response = await app.inject({ method: 'HEAD', url: `/toys/${hash}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-length']).toBe(String(wand.length));
    expect(response.body).toBe('');
  });

  it('answers 410 file_missing when the bytes are gone, without caching headers', async () => {
    const hash = await store();
    await rm(storage.disk.blobPath(hash));
    const response = await get(`/toys/${hash}`);
    expect(response.statusCode).toBe(410);
    expect(response.json().code).toBe('file_missing');
    expect(response.headers['cache-control']).toBeUndefined();
    expect(response.headers.etag).toBeUndefined();
  });

  it('hands a file to the front proxy when the disk backend has a prefix', async () => {
    const hash = await store();
    const disk = new DiskBackend({ dir: storage.dir, accelPrefix: '/_files/' });
    const accel = await buildApp(
      new FileStore({
        db: database.db,
        backends: [disk, new DatabaseBackend(database.db)],
        clock,
        policy: {
          backendFor: async () => null,
          reserveBytes: async () => 0,
          compressionLevel: async () => null,
          compressibleMediaTypes: [],
        },
      }),
    );
    const response = await accel.inject({ method: 'GET', url: `/toys/${hash}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-accel-redirect']).toBe(
      `/_files/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`,
    );
    expect(response.body).toBe('');
    expect(response.headers).toMatchObject({
      etag: `"${hash}"`,
      'content-type': TOY_TYPE,
      'cache-control': 'private, max-age=31536000, immutable',
    });
    const ranged = await accel.inject({
      method: 'GET',
      url: `/toys/${hash}`,
      headers: { range: 'bytes=2-4' },
    });
    expect(ranged.statusCode).toBe(200);
    expect(ranged.headers['x-accel-redirect']).toBeDefined();
    const cached = await accel.inject({
      method: 'GET',
      url: `/toys/${hash}`,
      headers: { 'if-none-match': `"${hash}"` },
    });
    expect(cached.statusCode).toBe(304);
    await accel.close();
  });

  it('answers 410 file_missing instead of handing a missing file to the front proxy', async () => {
    const hash = await store();
    await rm(storage.disk.blobPath(hash));
    const disk = new DiskBackend({ dir: storage.dir, accelPrefix: '/_files/' });
    const accel = await buildApp(
      new FileStore({
        db: database.db,
        backends: [disk, new DatabaseBackend(database.db)],
        clock,
        policy: {
          backendFor: async () => null,
          reserveBytes: async () => 0,
          compressionLevel: async () => null,
          compressibleMediaTypes: [],
        },
      }),
    );
    const response = await accel.inject({ method: 'GET', url: `/toys/${hash}` });
    expect(response.statusCode).toBe(410);
    expect(response.json().code).toBe('file_missing');
    expect(response.headers['x-accel-redirect']).toBeUndefined();
    await accel.close();
  });

  describe('a compressed file', () => {
    const plain = Buffer.concat([Buffer.from('MEOW'), Buffer.alloc(40, 'purr ')]);

    async function compressed() {
      const test = await createTestFiles(database.db, {
        clock,
        policy: { compressionLevel: async () => 3, compressibleMediaTypes: [TOY_TYPE] },
      });
      const file = await test.files.put(Readable.from([plain]), catToy);
      const instance = await buildApp(test.files);
      return { test, file, instance };
    }

    it('answers with the plain length and ETag', async () => {
      const { test, file, instance } = await compressed();
      const response = await instance.inject({ method: 'GET', url: `/toys/${file.sha256}` });
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload.equals(plain)).toBe(true);
      expect(response.headers['content-length']).toBe(String(plain.length));
      expect(response.headers.etag).toBe(`"${sha(plain)}"`);
      await instance.close();
      await test.remove();
    });

    it('a Range request answers 206 with the plain bytes', async () => {
      const { test, file, instance } = await compressed();
      const response = await instance.inject({
        method: 'GET',
        url: `/toys/${file.sha256}`,
        headers: { range: 'bytes=4-8' },
      });
      expect(response.statusCode).toBe(206);
      expect(response.body).toBe('purr ');
      expect(response.headers['content-range']).toBe(`bytes 4-8/${plain.length}`);
      await instance.close();
      await test.remove();
    });
  });

  it('answers a file damaged from the start with 410 and no cache headers', async () => {
    const plain = Buffer.concat([Buffer.from('MEOW'), Buffer.alloc(40, 'purr ')]);
    const test = await createTestFiles(database.db, {
      clock,
      policy: { compressionLevel: async () => 3, compressibleMediaTypes: [TOY_TYPE] },
    });
    const file = await test.files.put(Readable.from([plain]), catToy);
    await writeFile(test.disk.blobPath(file.sha256), Buffer.from('28b52ffd00', 'hex'));
    const instance = await buildApp(test.files);
    const response = await instance.inject({ method: 'GET', url: `/toys/${file.sha256}` });
    expect(response.statusCode).toBe(410);
    expect(response.json().code).toBe('file_damaged');
    expect(response.headers['cache-control']).toBeUndefined();
    await instance.close();
    await test.remove();
  });

  it('answers file_damaged with 410', async () => {
    const instance = Fastify();
    instance.get('/toy', (_request, reply) =>
      sendFileError(reply, new FileStorageError('file_damaged', 'The file is damaged')),
    );
    const response = await instance.inject({ method: 'GET', url: '/toy' });
    expect(response.statusCode).toBe(410);
    expect(response.json().code).toBe('file_damaged');
    await instance.close();
  });

  it('streams a file from the database backend', async () => {
    const dbBackend = await createTestFiles(database.db, {
      clock,
      policy: { backendFor: async () => 'database' },
    });
    const inDb = await buildApp(dbBackend.files);
    const upload = await inDb.inject({
      method: 'POST',
      url: '/toys',
      payload: wand,
      headers: { 'content-type': TOY_TYPE },
    });
    expect((await dbBackend.files.stat(upload.json().sha256))?.backend).toBe('database');
    const response = await inDb.inject({
      method: 'GET',
      url: `/toys/${upload.json().sha256}`,
      headers: { range: 'bytes=2-4' },
    });
    expect(response.statusCode).toBe(206);
    expect(response.body).toBe('OW0');
    await inDb.close();
    await dbBackend.remove();
  });
});

describe('receiveNamedUpload', () => {
  let named: TestFiles;
  beforeEach(async () => {
    named = await createTestFiles(database.db, {
      clock: new FakeClock(new Date('2026-11-05T10:00:00Z')),
    });
  });
  afterEach(async () => {
    await named.remove();
  });

  const BOUNDARY = 'cat-toy-boundary';
  const head = Buffer.from(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="wand.toy"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const request = (body: Readable) =>
    ({
      body,
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    }) as unknown as FastifyRequest;

  /** Settles within a second, or says it hung. */
  const settled = (work: Promise<unknown>) =>
    Promise.race([
      work.then(
        () => 'resolved',
        () => 'rejected',
      ),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);

  it('a form that breaks off in the middle of the file fails at once', async () => {
    const body = new Readable({ read() {} });
    const received = receiveNamedUpload(request(body), named.files, catToy);
    body.push(Buffer.concat([head, Buffer.from('MEOW part of a feather')]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    body.destroy(new Error('aborted'));
    expect(await settled(received)).toBe('rejected');
  });

  it('a refused file is answered before the rest of the form arrives', async () => {
    const body = new Readable({ read() {} });
    const received = receiveNamedUpload(request(body), named.files, catToy);
    // Not a cat toy: the kind refuses it on its first bytes; the form is never finished.
    body.push(Buffer.concat([head, Buffer.from('DOGTOY '.repeat(4096))]));
    expect(await settled(received)).toBe('rejected');
    body.destroy();
  });
});
