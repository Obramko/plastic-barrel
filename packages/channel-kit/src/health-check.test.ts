import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const HEALTH_CHECK = fileURLToPath(new URL('./health-check.ts', import.meta.url));

/** Prints every module the process loaded, on its last line, when it exits. */
const RECORD_LOADS = `
import { registerHooks } from 'node:module';
const loaded = [];
registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });
process.on('exit', () => process.stderr.write('LOADED ' + JSON.stringify(loaded) + '\\n'));
`;

// Docker runs it every 30 s with a 10 s timeout. On a slow ARM board, and under QEMU, loading the
// whole of core took longer than that, so a bot that was beating reported unhealthy.
it('loads no more of core than its clock', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'health-check-'));
  try {
    const result = spawnSync(
      process.execPath,
      [
        `--import=data:text/javascript,${encodeURIComponent(RECORD_LOADS)}`,
        HEALTH_CHECK,
        'telegram',
      ],
      { env: { PATH: process.env.PATH ?? '', TMPDIR: tmp }, encoding: 'utf8' },
    );
    expect(result.stdout).toContain('no heartbeat yet');
    const line = result.stderr.split('\n').find((text) => text.startsWith('LOADED '));
    const loaded = JSON.parse(line?.slice('LOADED '.length) ?? '[]') as string[];
    const core = loaded
      .filter((url) => url.includes('/packages/core/'))
      .map((url) => url.slice(url.indexOf('/packages/core/')));
    expect(core).toEqual(['/packages/core/src/clock.ts']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
