/**
 * Test support: the server's entry points as processes of their own, as they run on a farm.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
/** A server starts in two seconds on a free machine, and in many times that on a loaded one. */
export const WAIT_MS = 60_000;

const children: ChildProcess[] = [];

/** Ends the processes a test left running. */
export function killProcesses(): void {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL');
}

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

export interface Process {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

export interface Server extends Process {
  url: string;
}

/** Runs a script with exactly `env` as its environment. */
export function runScript(script: string, args: string[], env: NodeJS.ProcessEnv): Process {
  const child = spawn(process.execPath, [script, ...args], {
    env,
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
    child.once('close', (code) => resolve(code)),
  );
  return { child, output: () => output, exited };
}

/** Starts the server on a free port. */
export async function startServer(env: NodeJS.ProcessEnv): Promise<Server> {
  const port = await freePort();
  const run = runScript(MAIN, [], { ...env, HOST: '127.0.0.1', PORT: String(port) });
  return { ...run, url: `http://127.0.0.1:${port}` };
}

export async function listening(server: Server): Promise<void> {
  await expect
    .poll(() => (server.child.exitCode === null ? server.output() : `exited: ${server.output()}`), {
      timeout: WAIT_MS,
      interval: 50,
    })
    .toContain('Server listening');
}

/** The exit code, or 'still running' when the server did not stop in time. */
export function exitCode(server: Process): Promise<number | null | 'still running'> {
  return Promise.race([
    server.exited,
    new Promise<'still running'>((resolve) => setTimeout(() => resolve('still running'), WAIT_MS)),
  ]);
}
