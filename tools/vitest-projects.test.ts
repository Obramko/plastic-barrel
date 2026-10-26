import { afterEach, describe, expect, it, vi } from 'vitest';

/** The web project's config, loaded as vitest's main process loads it for a run from the root. */
async function webConfig(): Promise<{ test?: { env?: Record<string, string> } }> {
  // A computed path keeps this package's typecheck out of the web config's imports.
  const path = new URL('../packages/web/vitest.config.ts', import.meta.url).href;
  return (await import(path)).default;
}

describe('vitest project configs', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('put web tests in UTC without changing the zone of the process that loads them', async () => {
    // Vitest loads every project's config in one process, so a config that sets TZ itself puts the
    // tests of every other package in that zone too.
    vi.stubEnv('TZ', 'Etc/GMT-3');
    const config = await webConfig();
    expect(process.env.TZ).toBe('Etc/GMT-3');
    expect(config.test?.env).toEqual({ TZ: 'UTC' });
  });
});
