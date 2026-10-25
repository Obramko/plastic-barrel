import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FakeTelegram } from './fake-telegram.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const TOKEN = '123456:SECRET-cat-wand-token';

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
});
