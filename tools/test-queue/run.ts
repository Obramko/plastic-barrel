/**
 * Runs a command after every other queued test run on this clone has finished.
 *
 * Several sessions or worktrees running the whole suite at once overload the machine, and database tests
 * then time out. The lock lives in the clone's shared git directory, so all worktrees of one clone queue
 * behind each other. Set PB_TEST_QUEUE=off to run without waiting (for example in CI).
 *
 * Before the command starts, it drops the test databases that earlier runs left behind
 * (`cleanTestDatabases`, the same as `pnpm db:clean-tests`).
 *
 * Usage: node tools/test-queue/run.ts <command> [args...]
 */
import { execFileSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { cleanTestDatabases } from '@plastic-barrel/db/testing';
import { releaseLock, tryLock } from './lock.ts';

const WAIT_MS = 2000;

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  console.error('Usage: node tools/test-queue/run.ts <command> [args...]');
  process.exit(2);
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const lockDir = (): string => {
  const gitDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
    encoding: 'utf8',
  }).trim();
  return join(resolve(gitDir), 'plastic-barrel-test-queue');
};

const queued = process.env.PB_TEST_QUEUE !== 'off';
const dir = queued ? lockDir() : null;

if (dir !== null) {
  let told = false;
  for (;;) {
    const attempt = tryLock(dir, process.pid, isAlive);
    if (attempt.locked) break;
    if (!told) {
      console.error(`Waiting for another test run to finish (pid ${attempt.holder})...`);
      told = true;
    }
    await new Promise((done) => setTimeout(done, WAIT_MS));
  }
}

try {
  const { dropped } = await cleanTestDatabases();
  if (dropped.length > 0) console.error(`Dropped ${dropped.length} old test databases.`);
} catch (error) {
  // Without the database the tests say what is wrong themselves.
  console.error(`Did not clean old test databases: ${(error as Error).message}`);
}

const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
const release = () => {
  if (dir !== null) releaseLock(dir, process.pid);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  release();
  process.exit(code ?? (signal === null ? 1 : 128));
});
child.on('error', (error) => {
  release();
  console.error(error.message);
  process.exit(1);
});
