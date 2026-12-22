import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_LOCK_KEY } from '@plastic-barrel/db';
import { createTestDatabase, type TestDatabase } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

let database: TestDatabase;
let filesDir: string;
const secretKey = randomBytes(32).toString('base64');
const children: ChildProcess[] = [];
/** A server starts in two seconds on a free machine, and in many times that on a loaded one. */
const WAIT_MS = 60_000;

beforeAll(async () => {
  database = await createTestDatabase();
  filesDir = await mkdtemp(join(tmpdir(), 'pb-main-'));
});

afterAll(async () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  await database?.drop();
  if (filesDir !== undefined) await rm(filesDir, { recursive: true, force: true });
});

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

interface Server {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

/** Starts the server entry point on the test database; one more copy of the same farm. */
async function start(): Promise<Server> {
  const child = spawn(process.execPath, [MAIN], {
    env: {
      PATH: process.env.PATH ?? '',
      DATABASE_URL: database.url,
      PB_SECRET_KEY: secretKey,
      PB_FILES_DIR: filesDir,
      HOST: '127.0.0.1',
      PORT: String(await freePort()),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code)),
  );
  return { child, output: () => output, exited };
}

async function listening(server: Server): Promise<void> {
  await expect
    .poll(() => (server.child.exitCode === null ? server.output() : `exited: ${server.output()}`), {
      timeout: WAIT_MS,
      interval: 50,
    })
    .toContain('Server listening');
}

/** The exit code, or 'still running' when the server did not stop in time. */
function exitCode(server: Server): Promise<number | null | 'still running'> {
  return Promise.race([
    server.exited,
    new Promise<'still running'>((resolve) => setTimeout(() => resolve('still running'), WAIT_MS)),
  ]);
}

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
