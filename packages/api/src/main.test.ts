import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SERVER_LOCK_KEY } from '@plastic-barrel/db';
import { createTestDatabase, type TestDatabase } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exitCode,
  killProcesses,
  listening,
  startServer,
  WAIT_MS,
} from './process-test-support.ts';

let database: TestDatabase;
let filesDir: string;
const secretKey = randomBytes(32).toString('base64');

beforeAll(async () => {
  database = await createTestDatabase();
  filesDir = await mkdtemp(join(tmpdir(), 'pb-main-'));
});

afterAll(async () => {
  killProcesses();
  await database?.drop();
  if (filesDir !== undefined) await rm(filesDir, { recursive: true, force: true });
});

/** Starts the server entry point on the test database; one more copy of the same farm. */
const start = () =>
  startServer({
    PATH: process.env.PATH ?? '',
    DATABASE_URL: database.url,
    PB_SECRET_KEY: secretKey,
    PB_FILES_DIR: filesDir,
  });

describe('the server entry point', () => {
  it(
    'refuses a second server on the same database and starts again after a crash',
    async () => {
      const whiskers = await start();
      await listening(whiskers);

      const mittens = await start();
      expect(await exitCode(mittens)).toBe(1);
      expect(mittens.output()).toContain(
        `server lock (PostgreSQL advisory lock ${SERVER_LOCK_KEY})`,
      );
      expect(mittens.output()).toContain('Stop the other server');
      expect(mittens.output()).not.toContain('Server listening');
      expect(whiskers.child.exitCode).toBeNull();

      // A crash: no shutdown, PostgreSQL ends the session and lets go of the lock.
      whiskers.child.kill('SIGKILL');
      await whiskers.exited;
      const tom = await start();
      await listening(tom);
      tom.child.kill('SIGTERM');
      expect(await exitCode(tom)).toBe(0);
    },
    4 * WAIT_MS,
  );
});
