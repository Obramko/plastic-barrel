import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '@plastic-barrel/api/testing';
import { describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const HEALTH_CHECK = fileURLToPath(
  new URL('../../channel-kit/src/health-check.ts', import.meta.url),
);
const TOKEN = '123456:SECRET-cat-wand-token';

/** The container healthcheck of the bot whose temporary folder is `tmp`. */
function healthCheck(tmp: string): { code: number | null; output: string } {
  const result = spawnSync(process.execPath, [HEALTH_CHECK, 'telegram'], {
    env: { PATH: process.env.PATH ?? '', TMPDIR: tmp },
    encoding: 'utf8',
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

/** Runs the entry point and returns its exit code and everything it wrote. */
function run(env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env.PATH ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      output += String(chunk);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Starts the entry point and keeps it running; `output()` is everything it wrote so far. */
function launch(env: Record<string, string>): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    output += String(chunk);
  });
  return { child, output: () => output };
}

async function until(condition: () => Promise<boolean> | boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
}

describe('main', () => {
  it('exits with an error and keeps the bot token out of the output when Telegram is unreachable', async () => {
    const { code, output } = await run({
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_API_ROOT: 'http://127.0.0.1:9',
      PB_API_URL: 'http://127.0.0.1:9',
      PB_API_TOKEN: 'pb_laser-mouse',
    });
    expect(code).not.toBe(0);
    expect(output).toMatch(/\[telegram\]/);
    expect(output).not.toContain('SECRET-cat-wand-token');
  });

  it('stops with an error, not a crash, when another instance polls with the same token', async () => {
    const telegram = await FakeTelegram.start();
    telegram.pollConflict = true;
    try {
      const { code, output } = await run({
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_ROOT: telegram.apiRoot,
        PB_API_URL: 'http://127.0.0.1:9',
        PB_API_TOKEN: 'pb_laser-mouse',
      });
      expect(code).toBe(1);
      expect(output).toMatch(/polling stopped/);
      expect(output).not.toContain('SECRET-cat-wand-token');
    } finally {
      await telegram.stop();
    }
  });

  it('is healthy for its container once it polls Telegram and the farm answers it', async () => {
    const t = await createTestApp();
    const telegram = await FakeTelegram.start();
    const tmp = mkdtempSync(join(tmpdir(), 'pb-telegram-health-'));
    let running: ChildProcess | undefined;
    try {
      await t.createUser('whiskers', 'purr-purr', ['admin']);
      const admin = await t.login('whiskers', 'purr-purr');
      const token = (
        await t.app.inject({
          method: 'POST',
          url: '/api/tokens',
          cookies: { pb_session: admin },
          payload: {
            name: 'telegram',
            permissions: ['channels.link', 'notifications.view', 'printers.view'],
          },
        })
      ).json().token as string;
      const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });
      expect(healthCheck(tmp)).toEqual({ code: 1, output: 'no heartbeat yet\n' });

      const bot = launch({
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_ROOT: telegram.apiRoot,
        PB_API_URL: baseUrl,
        PB_API_TOKEN: token,
        TMPDIR: tmp,
      });
      running = bot.child;
      await until(() => healthCheck(tmp).code === 0, 'a healthy heartbeat');
    } finally {
      if (running !== undefined) await stopped(running);
      await telegram.stop();
      await t.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20_000);

  it('reports the bot username to the server at start', async () => {
    const t = await createTestApp();
    const telegram = await FakeTelegram.start();
    let running: ChildProcess | undefined;
    try {
      await t.createUser('whiskers', 'purr-purr', ['admin']);
      const admin = await t.login('whiskers', 'purr-purr');
      const token = async (permissions: string[]) =>
        (
          await t.app.inject({
            method: 'POST',
            url: '/api/tokens',
            cookies: { pb_session: admin },
            payload: { name: 'telegram', permissions },
          })
        ).json().token as string;
      const env = async (permissions: string[]) => ({
        TELEGRAM_BOT_TOKEN: TOKEN,
        TELEGRAM_API_ROOT: telegram.apiRoot,
        PB_API_URL: baseUrl,
        PB_API_TOKEN: await token(permissions),
      });
      const baseUrl = await t.app.listen({ port: 0, host: '127.0.0.1' });

      // Without channels.link the server refuses the report; the bot says so and keeps running.
      const narrow = launch(await env(['notifications.view']));
      running = narrow.child;
      await until(() => /refused the bot username \(403\)/.test(narrow.output()), 'the refusal');
      expect(narrow.child.exitCode).toBeNull();
      expect(await t.channels.bot('telegram')).toBeNull();
      await stopped(narrow.child);

      const full = launch(await env(['channels.link', 'notifications.view', 'printers.view']));
      running = full.child;
      await until(async () => (await t.channels.bot('telegram')) !== null, 'the report');
      expect(await t.channels.bot('telegram')).toMatchObject({ username: 'cat_bot' });
      expect(full.output()).not.toContain('SECRET-cat-wand-token');
    } finally {
      if (running !== undefined) await stopped(running);
      await telegram.stop();
      await t.close();
    }
  }, 20_000);
});
