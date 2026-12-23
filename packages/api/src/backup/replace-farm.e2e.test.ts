import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setAside } from '@plastic-barrel/db';
import type { TestDatabase } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exitCode,
  killProcesses,
  listening,
  runScript,
  type Server,
  startServer,
  WAIT_MS,
} from '../process-test-support.ts';
import { cleanUp, database, folder, KEY, query, toolsEnv, useFarms } from './farm-test-support.ts';

/**
 * Replacing a farm, and restoring one without its key, end to end (restore over a farm design, section 8): the server and the command run
 * as processes of their own, against simulated printers.
 */
const COMMAND = fileURLToPath(new URL('../backup.ts', import.meta.url));

useFarms();

let test: TestDatabase;
let env: NodeJS.ProcessEnv;
let work: string;
let sims: Record<'Luna' | 'Tigger', MoonrakerSim>;

beforeAll(async () => {
  sims = { Luna: await MoonrakerSim.start(), Tigger: await MoonrakerSim.start() };
}, WAIT_MS);

afterAll(async () => {
  killProcesses();
  await cleanUp();
  for (const sim of Object.values(sims)) await sim.stop();
});

/** A server that answers, with an admin signed in. */
async function serve() {
  const server = await startServer(env);
  await listening(server);
  const signedIn = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'whiskers', password: 'purr-purr-purr' }),
  });
  expect(signedIn.status).toBe(200);
  const cookie = (signedIn.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const ask = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${server.url}${path}`, {
      method,
      headers: {
        cookie,
        origin: server.url,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
    return text === '' ? null : JSON.parse(text);
  };
  const printers = async (): Promise<Record<string, { state: string; needsCheck: unknown }>> =>
    Object.fromEntries(
      (await ask('GET', '/api/printers')).map(
        (printer: { name: string; state: string; needsCheck: unknown }) => [
          printer.name,
          { state: printer.state, needsCheck: printer.needsCheck },
        ],
      ),
    );
  /** A person looks at every printer and returns it. */
  const check = async () => {
    const ids = (await ask('GET', '/api/printers')).map((printer: { id: string }) => printer.id);
    await ask('POST', '/api/printers/needs-check/clear', { ids });
  };
  return { server, ask, printers, check };
}

async function stop(server: Server): Promise<void> {
  server.child.kill('SIGTERM');
  expect(await exitCode(server)).toBe(0);
}

async function command(...args: string[]): Promise<{ code: unknown; output: string }> {
  const run = runScript(COMMAND, args, env);
  return { code: await exitCode(run), output: run.output() };
}

const partNames = async (ask: Awaited<ReturnType<typeof serve>>['ask']) =>
  (await ask('GET', '/api/parts')).map((part: { name: string }) => part.name);

describe('replacing a farm with its own older archive', () => {
  it(
    'brings the old farm back, asks for a check of every printer and starts nothing by itself',
    async () => {
      test = await database({ empty: true });
      work = await folder();
      env = {
        PATH: toolsEnv().PATH ?? '',
        DATABASE_URL: test.url,
        PB_SECRET_KEY: KEY.toString('base64'),
        PB_FILES_DIR: await folder(),
        PB_BOOTSTRAP_ADMIN: 'whiskers',
        PB_BOOTSTRAP_PASSWORD: 'purr-purr-purr',
      };
      const archive = join(work, 'sunday.tar');
      const copy = join(work, 'wednesday.tar');

      // Sunday: two printers, one part, automatic starts on.
      const sunday = await serve();
      for (const [name, sim] of Object.entries(sims)) {
        await sunday.ask('POST', '/api/printers', { name, baseUrl: sim.url, apiKey: null });
      }
      await expect
        .poll(async () => Object.values(await sunday.printers()).map((p) => p.state), {
          timeout: WAIT_MS,
        })
        .toEqual(['idle', 'idle']);
      await sunday.check();
      await sunday.ask('POST', '/api/parts', { name: 'Handle' });
      await sunday.ask('PUT', '/api/scheduler/mode', { mode: 'on' });
      await stop(sunday.server);
      expect(await command('backup', archive)).toMatchObject({ code: 0 });

      // Wednesday: one more part, and Luna prints a file the farm did not start.
      const wednesday = await serve();
      await wednesday.ask('POST', '/api/parts', { name: 'Laser lens' });
      sims.Luna.files.put('cat.gcode', new Uint8Array(1));
      sims.Luna.startPrint('cat.gcode');
      await expect
        .poll(async () => (await wednesday.printers()).Luna?.state, { timeout: WAIT_MS })
        .toBe('printing');
      await expect
        .poll(
          () =>
            query(test.url, (db) => db.selectFrom('print_runs').select('state').execute()).then(
              (runs) => runs.map((run) => run.state),
            ),
          { timeout: WAIT_MS },
        )
        .toEqual(['printing']);
      await stop(wednesday.server);

      const refused = await command('restore', archive);
      expect(refused.code).toBe(1);
      expect(refused.output).toMatch(/parts +2, of them 1 newer than the archive/);
      expect(refused.output).toContain('--replace --copy-to');
      const printing = await command('restore', '--replace', '--copy-to', copy, archive);
      expect(printing.code).toBe(1);
      expect(printing.output).toMatch(/were printing.*\n {2}Luna/);
      expect(existsSync(copy)).toBe(false);

      const replaced = await command(
        'restore',
        '--replace',
        '--copy-to',
        copy,
        '--while-printing',
        archive,
      );
      expect(replaced.output).toContain('Every printer needs a check');
      expect(replaced.output).toContain('Auto starts are off');
      expect(replaced.output).toContain(copy);
      expect(replaced.code).toBe(0);
      expect(existsSync(copy)).toBe(true);

      const restored = await serve();
      expect(await partNames(restored.ask)).toEqual(['Handle']);
      expect((await restored.ask('GET', '/api/scheduler/mode')).mode).toBe('off');
      await expect.poll(restored.printers, { timeout: WAIT_MS }).toEqual({
        Luna: { state: 'printing', needsCheck: { reason: 'restored' } },
        Tigger: { state: 'idle', needsCheck: { reason: 'restored' } },
      });
      // The print goes on, and the restored farm records it as one it did not start.
      expect(sims.Luna.status().print_stats).toMatchObject({ state: 'printing' });
      await expect
        .poll(
          () =>
            query(test.url, (db) =>
              db.selectFrom('print_runs').select(['source', 'state', 'path']).execute(),
            ),
          { timeout: WAIT_MS },
        )
        .toEqual([{ source: 'external', state: 'printing', path: 'cat.gcode' }]);

      // A checked printer stays checked at the next start: the restore is over.
      await restored.check();
      await stop(restored.server);

      // A later restore that dies halfway is undone by the next start of the server.
      await query(test.url, setAside);
      const after = await serve();
      expect(await partNames(after.ask)).toEqual(['Handle']);
      expect((await after.printers()).Tigger?.needsCheck).toBeNull();
      await stop(after.server);
    },
    10 * WAIT_MS,
  );
});

describe('restoring an archive whose key is lost', () => {
  it(
    'brings the farm back on a new machine and lists the secrets until they are entered',
    async () => {
      const luna = await MoonrakerSim.start({ apiKey: 'luna-key' });
      try {
        const old = await database({ empty: true });
        const archive = join(await folder(), 'cat-farm.tar');
        const shared = {
          PATH: toolsEnv().PATH ?? '',
          PB_BOOTSTRAP_ADMIN: 'whiskers',
          PB_BOOTSTRAP_PASSWORD: 'purr-purr-purr',
        };
        env = {
          ...shared,
          DATABASE_URL: old.url,
          PB_SECRET_KEY: KEY.toString('base64'),
          PB_FILES_DIR: await folder(),
        };
        const before = await serve();
        await before.ask('POST', '/api/printers', {
          name: 'Luna',
          baseUrl: luna.url,
          apiKey: 'luna-key',
        });
        // Tigger was given a key its Moonraker never asks for.
        await before.ask('POST', '/api/printers', {
          name: 'Tigger',
          baseUrl: sims.Tigger.url,
          apiKey: 'tigger-key',
        });
        // An AI client's token is kept as a hash, so it does not depend on the key.
        await before.ask('PUT', '/api/settings/farm', { aiClientsFeature: 'on' });
        const { token } = await before.ask('POST', '/api/ai-clients/tokens', {
          name: 'Night helper',
          parts: ['printers'],
        });
        await expect
          .poll(async () => Object.values(await before.printers()).map((p) => p.state), {
            timeout: WAIT_MS,
          })
          .toEqual(['idle', 'idle']);
        await before.check();
        await stop(before.server);
        expect(await command('backup', archive)).toMatchObject({ code: 0 });

        // The machine burns down, and .env with it.
        const fresh = await database({ empty: true });
        env = {
          ...shared,
          DATABASE_URL: fresh.url,
          PB_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'),
          PB_FILES_DIR: await folder(),
        };
        const refused = await command('restore', archive);
        expect(refused.code).toBe(1);
        expect(refused.output).toContain('--without-secrets');
        const restored = await command('restore', '--without-secrets', archive);
        expect(restored.output).toContain('the API key of the printer Luna');
        expect(restored.output).toContain('the API key of the printer Tigger');
        expect(restored.code).toBe(0);

        const after = await serve();
        const missing = async () =>
          (await after.ask('GET', '/api/backup/restore')).missingSecrets.map(
            (secret: { name: string }) => secret.name,
          );
        await expect.poll(missing, { timeout: WAIT_MS }).toEqual(['Luna']);
        expect((await after.printers()).Luna?.state).toBe('offline');
        const reads = await fetch(`${after.server.url}/mcp`, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        expect(reads.status).toBe(200);
        const { id } = (await after.ask('GET', '/api/printers')).find(
          (printer: { name: string }) => printer.name === 'Luna',
        );
        await after.ask('PATCH', `/api/printers/${id}`, { apiKey: 'luna-key' });
        expect(await missing()).toEqual([]);
        await expect
          .poll(async () => (await after.printers()).Luna, { timeout: WAIT_MS })
          .toEqual({ state: 'idle', needsCheck: { reason: 'restored' } });
        await stop(after.server);
      } finally {
        await luna.stop();
      }
    },
    10 * WAIT_MS,
  );
});
