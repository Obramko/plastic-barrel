import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { Clock } from '@plastic-barrel/core';
import { clearSecrets, MissingSecretRepository, PrinterRepository } from '@plastic-barrel/db';
import {
  createTestDatabase,
  createTestFiles,
  seedCatalog,
  type TestDatabase,
} from '@plastic-barrel/db/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { backupFarm, type FarmLocation } from '../backup/farm-backup.ts';
import { pendingRestoreDir, runPendingRestore } from '../backup/pending-restore.ts';
import { type PgTools, pgTools } from '../backup/pg-tools-support.ts';
import { TarReader } from '../backup/tar.ts';
import { createTestApp, type TestApp } from '../test-app.ts';

const KEY = Buffer.alloc(32, 7);
const clock: Clock = { now: () => new Date('2026-11-08T14:30:00Z') };
/** Round trips run pg_dump and pg_restore, through `docker run` on a machine without them. */
const SLOW = { timeout: 60_000 };

let tools: PgTools;
const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  tools = await pgTools();
});

afterAll(async () => {
  await tools.remove();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}, 30_000);

async function app(options: Parameters<typeof createTestApp>[0] = {}): Promise<TestApp> {
  const t = await createTestApp({ ...options, backup: { env: tools.env, ...options.backup } });
  cleanups.push(() => t.close());
  return t;
}

async function signIn(t: TestApp, roles: string[] = ['admin']): Promise<string> {
  await t.createUser('whiskers', 'catnip-catnip', roles);
  return t.login('whiskers', 'catnip-catnip');
}

/** Another farm, with a catalog, files and a printer whose key is encrypted with `KEY`. */
async function sourceFarm(): Promise<{ test: TestDatabase; farm: FarmLocation }> {
  const test = await createTestDatabase();
  cleanups.push(test.drop);
  const stored = await createTestFiles(test.db);
  cleanups.push(stored.remove);
  await stored.disk.claim(test.db);
  await seedCatalog(test.db, stored.files);
  await new PrinterRepository(test.db, KEY, stored.files).create({
    name: 'Luna',
    adapter: 'moonraker',
    baseUrl: 'http://127.0.0.1:17101',
    apiKey: 'luna-api-key',
  });
  return { test, farm: { databaseUrl: test.url, secretKey: KEY, filesDir: stored.dir } };
}

async function archiveOf(farm: FarmLocation, withKey = false): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const out = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  await backupFarm(farm, out, { clock, env: tools.env, withKey });
  return Buffer.concat(chunks);
}

async function entries(archive: Buffer): Promise<Map<string, Buffer>> {
  const reader = new TarReader(Readable.from([archive]));
  const found = new Map<string, Buffer>();
  for (let entry = await reader.next(); entry !== null; entry = await reader.next()) {
    found.set(entry.name, await reader.readBody());
  }
  return found;
}

async function manifestOf(archive: Buffer): Promise<Record<string, unknown>> {
  return JSON.parse((await entries(archive)).get('manifest.json')?.toString() ?? 'null');
}

/** Each file under `dir` but `tmp/`, with the SHA-256 of its bytes. */
async function fileDigests(dir: string): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(dir, join(entry.parentPath, entry.name));
    if (path.startsWith('tmp/')) continue;
    digests[path] = createHash('sha256')
      .update(await readFile(join(dir, path)))
      .digest('hex');
  }
  return digests;
}

function openRestore(
  t: TestApp,
  cookie: string,
  body: { manifest: unknown; sizeBytes?: number; secretKey?: string; withoutSecrets?: boolean },
) {
  return t.app.inject({
    method: 'POST',
    url: '/api/backup/restore/sessions',
    cookies: { pb_session: cookie },
    payload: { name: 'cat-farm.tar', sizeBytes: body.sizeBytes ?? 1024, ...body },
  });
}

/** Sends `archive` through an open session in `parts` parts, finishes it and waits for the end. */
async function sendInParts(t: TestApp, cookie: string, id: string, archive: Buffer, parts: number) {
  const size = Math.ceil(archive.length / parts);
  for (let offset = 0; offset < archive.length; offset += size) {
    const part = await t.app.inject({
      method: 'PATCH',
      url: `/api/upload-sessions/${id}?offset=${offset}`,
      cookies: { pb_session: cookie },
      headers: { 'content-type': 'application/octet-stream' },
      payload: archive.subarray(offset, offset + size),
    });
    expect(part.statusCode, part.body).toBe(200);
  }
  const finish = await t.app.inject({
    method: 'POST',
    url: `/api/upload-sessions/${id}/finish`,
    cookies: { pb_session: cookie },
  });
  expect(finish.statusCode, finish.body).toBe(202);
  for (;;) {
    const read = await t.app.inject({
      method: 'GET',
      url: `/api/upload-sessions/${id}`,
      cookies: { pb_session: cookie },
    });
    const session = read.json();
    if (session.state === 'done' || session.state === 'failed') return session;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('downloading the farm', SLOW, () => {
  it('streams an archive of the farm, without the key unless asked for', async () => {
    const t = await app();
    const cookie = await signIn(t);
    const plain = await t.app.inject({
      method: 'GET',
      url: '/api/backup',
      cookies: { pb_session: cookie },
    });
    expect(plain.statusCode, plain.body).toBe(200);
    expect(plain.headers['content-type']).toBe('application/x-tar');
    expect(plain.headers['content-disposition']).toBe(
      'attachment; filename="plastic-barrel-20261026-0300.tar"',
    );
    expect(plain.headers['cache-control']).toBe('no-store');
    expect(plain.headers['x-accel-buffering']).toBe('no');
    const found = await entries(plain.rawPayload);
    expect([...found.keys()].slice(0, 2)).toEqual(['manifest.json', 'database.pgdump']);
    expect(await manifestOf(plain.rawPayload)).not.toHaveProperty('secretKey');

    const withKey = await t.app.inject({
      method: 'GET',
      url: '/api/backup?withKey=true',
      cookies: { pb_session: cookie },
    });
    expect((await manifestOf(withKey.rawPayload)).secretKey).toBe(t.secretKey.toString('base64'));
  });

  it('needs farm.backup', async () => {
    const t = await app();
    const cookie = await signIn(t, ['operator']);
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/backup',
      cookies: { pb_session: cookie },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('restoring an archive', SLOW, () => {
  it('says whether the farm is empty, and needs farm.restore', async () => {
    const t = await app();
    const cookie = await signIn(t);
    const read = () =>
      t.app.inject({ method: 'GET', url: '/api/backup/restore', cookies: { pb_session: cookie } });
    expect((await read()).json()).toEqual({
      refusal: null,
      waiting: false,
      outcome: null,
      missingSecrets: [],
    });
    await t.printers.create({
      name: 'Tom',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17102',
      apiKey: null,
    });
    expect((await read()).json().refusal).toMatchObject({
      code: 'farm_not_empty',
      message: expect.stringMatching(/printers: 1/),
    });

    const other = await app();
    const operator = await signIn(other, ['operator']);
    const refused = await other.app.inject({
      method: 'GET',
      url: '/api/backup/restore',
      cookies: { pb_session: operator },
    });
    expect(refused.statusCode).toBe(403);
    expect((await openRestore(other, operator, { manifest: {} })).statusCode).toBe(403);
  });

  it('tells anyone, signed in or not, how the restore at the last start went', async () => {
    const t = await app({
      backup: {
        outcome: {
          state: 'failed',
          finishedAt: new Date('2026-11-15T12:00:00Z'),
          archiveCreatedAt: null,
          code: 'farm_in_use',
          message: 'Something else is connected to the database',
        },
      },
    });
    const outcome = await t.app.inject({ method: 'GET', url: '/api/backup/restore/outcome' });
    expect(outcome.json()).toEqual({ state: 'failed', finishedAt: '2026-11-15T12:00:00.000Z' });
    const cookie = await signIn(t);
    const detail = await t.app.inject({
      method: 'GET',
      url: '/api/backup/restore',
      cookies: { pb_session: cookie },
    });
    expect(detail.json().outcome).toEqual({
      state: 'failed',
      finishedAt: '2026-11-15T12:00:00.000Z',
      archiveCreatedAt: null,
      code: 'farm_in_use',
      message: 'Something else is connected to the database',
    });
  });

  it('refuses at the start what the manifest already shows', async () => {
    const source = await sourceFarm();
    const manifest = await manifestOf(await archiveOf(source.farm));
    const t = await app();
    const cookie = await signIn(t);
    const refused = async (body: Parameters<typeof openRestore>[2]) => {
      const response = await openRestore(t, cookie, body);
      return [response.statusCode, response.json().code];
    };
    expect(await refused({ manifest: { format: 'cat-photos' } })).toEqual([422, 'not_a_backup']);
    expect(await refused({ manifest: { ...manifest, formatVersion: 2 } })).toEqual([
      422,
      'backup_format_unknown',
    ]);
    expect(await refused({ manifest: { ...manifest, lastMigration: '9999-laser-mouse' } })).toEqual(
      [422, 'backup_from_newer_build'],
    );
    expect(await refused({ manifest })).toEqual([422, 'secret_key_needed']);
    expect(await refused({ manifest, secretKey: Buffer.alloc(32, 3).toString('base64') })).toEqual([
      422,
      'secret_key_mismatch',
    ]);
    expect(await refused({ manifest, secretKey: 'meow' })).toEqual([422, 'secret_key_mismatch']);

    await t.printers.create({
      name: 'Tom',
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17102',
      apiKey: null,
    });
    expect(await refused({ manifest, secretKey: KEY.toString('base64') })).toEqual([
      409,
      'farm_not_empty',
    ]);
  });

  it('takes an archive in parts and restores it at the next start, under this server’s key', async () => {
    const source = await sourceFarm();
    const archive = await archiveOf(source.farm);
    let restarts = 0;
    const t = await app({ backup: { restart: () => restarts++ } });
    const cookie = await signIn(t);

    const opened = await openRestore(t, cookie, {
      manifest: await manifestOf(archive),
      sizeBytes: archive.length,
      secretKey: KEY.toString('base64'),
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const session = await sendInParts(t, cookie, opened.json().id, archive, 3);
    expect(session.state, JSON.stringify(session.error)).toBe('done');
    expect(session.result).toEqual({
      createdAt: '2026-11-08T14:30:00.000Z',
      appVersion: '0.0.0',
      acceptedAt: '2026-10-26T03:00:00.000Z',
      restartInMs: 0,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(restarts).toBe(1);

    // Until the restart, the farm takes no other restore.
    const state = await t.app.inject({
      method: 'GET',
      url: '/api/backup/restore',
      cookies: { pb_session: cookie },
    });
    expect(state.json().waiting).toBe(true);
    const again = await openRestore(t, cookie, {
      manifest: await manifestOf(archive),
      secretKey: KEY.toString('base64'),
    });
    expect([again.statusCode, again.json().code]).toEqual([409, 'restore_running']);

    // The next start: the same volume, a database nobody else is connected to yet.
    const next = await createTestDatabase({ empty: true });
    cleanups.push(next.drop);
    const filesDir = await mkdtemp(join(tmpdir(), 'pb-next-start-'));
    cleanups.push(() => rm(filesDir, { recursive: true, force: true }));
    await mkdir(join(filesDir, 'tmp'));
    await rename(pendingRestoreDir(t.filesDir), pendingRestoreDir(filesDir));
    const farm = { databaseUrl: next.url, secretKey: t.secretKey, filesDir };
    const outcome = await runPendingRestore(farm, { clock, env: tools.env });
    expect(outcome).toMatchObject({
      state: 'restored',
      archiveCreatedAt: '2026-11-08T14:30:00.000Z',
    });
    expect(existsSync(pendingRestoreDir(filesDir))).toBe(false);

    expect(await fileDigests(filesDir)).toEqual(await fileDigests(source.farm.filesDir));
    const stored = await createTestFiles(next.db);
    cleanups.push(stored.remove);
    const printers = new PrinterRepository(next.db, t.secretKey, stored.files);
    const [luna] = await printers.list();
    expect(luna?.name).toBe('Luna');
    expect(await printers.getSecret(luna?.id as string)).toBe('luna-api-key');
  });

  it('restores without the key when it is lost, and carries that to the next start', async () => {
    const source = await sourceFarm();
    const archive = await archiveOf(source.farm);
    const t = await app();
    const cookie = await signIn(t);
    const opened = await openRestore(t, cookie, {
      manifest: await manifestOf(archive),
      sizeBytes: archive.length,
      withoutSecrets: true,
    });
    expect(opened.statusCode, opened.body).toBe(201);
    const session = await sendInParts(t, cookie, opened.json().id, archive, 2);
    expect(session.state, JSON.stringify(session.error)).toBe('done');

    const next = await createTestDatabase({ empty: true });
    cleanups.push(next.drop);
    const filesDir = await mkdtemp(join(tmpdir(), 'pb-next-start-'));
    cleanups.push(() => rm(filesDir, { recursive: true, force: true }));
    await mkdir(join(filesDir, 'tmp'));
    await rename(pendingRestoreDir(t.filesDir), pendingRestoreDir(filesDir));
    const farm = { databaseUrl: next.url, secretKey: t.secretKey, filesDir };
    expect(await runPendingRestore(farm, { clock, env: tools.env })).toMatchObject({
      state: 'restored',
    });
    expect(await new MissingSecretRepository(next.db).list(() => false)).toMatchObject([
      { kind: 'printer', name: 'Luna' },
    ]);
  });

  it('lists the secrets to enter again until they are entered or the list is hidden', async () => {
    const t = await app();
    const cookie = await signIn(t);
    const printer = (name: string) =>
      t.printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: `http://127.0.0.1:1710${name.length}`,
        apiKey: 'purr',
      });
    const luna = await printer('Luna');
    await printer('Tigger');
    await clearSecrets(t.database.db);
    const send = (method: 'GET' | 'DELETE', as = cookie) =>
      t.app.inject({
        method,
        url: `/api/backup/restore${method === 'GET' ? '' : '/missing-secrets'}`,
        cookies: { pb_session: as },
      });
    const listed = async () =>
      (await send('GET')).json().missingSecrets.map((secret: { name: string }) => secret.name);
    expect(await listed()).toEqual(['Luna', 'Tigger']);
    await t.printers.update(luna.id, { apiKey: 'new-purr' });
    expect(await listed()).toEqual(['Tigger']);

    await t.createUser('mittens', 'catnip-catnip', ['operator']);
    const operator = await t.login('mittens', 'catnip-catnip');
    expect((await send('DELETE', operator)).statusCode).toBe(403);
    expect((await send('DELETE')).statusCode).toBe(204);
    expect(await listed()).toEqual([]);
  });

  it('refuses at the finish an archive other than the one it was started with', async () => {
    const source = await sourceFarm();
    const archive = await archiveOf(source.farm, true);
    const t = await app();
    const cookie = await signIn(t);
    const manifest = { ...(await manifestOf(archive)), createdAt: '2026-11-09T00:00:00.000Z' };
    const opened = await openRestore(t, cookie, { manifest, sizeBytes: archive.length });
    expect(opened.statusCode, opened.body).toBe(201);
    const session = await sendInParts(t, cookie, opened.json().id, archive, 2);
    expect(session.state).toBe('failed');
    expect(session.error).toMatchObject({ status: 422, code: 'backup_changed' });
    expect(existsSync(pendingRestoreDir(t.filesDir))).toBe(false);
  });
});
