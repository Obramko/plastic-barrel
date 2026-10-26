import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const key = randomBytes(32).toString('base64');
const base = { DATABASE_URL: 'postgres://cats@localhost/farm', PB_SECRET_KEY: key };

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(base)).toMatchObject({
      databaseUrl: 'postgres://cats@localhost/farm',
      port: 8080,
      host: '0.0.0.0',
      cookieSecure: false,
      bootstrapAdmin: null,
      webDist: null,
      visitToleranceMin: 20,
    });
  });

  it('lists every problem at once', () => {
    expect(() => loadConfig({ PORT: 'seventy' })).toThrow(
      /DATABASE_URL[\s\S]*PB_SECRET_KEY[\s\S]*PORT/,
    );
  });

  it('needs both bootstrap variables and a long enough password', () => {
    expect(() => loadConfig({ ...base, PB_BOOTSTRAP_ADMIN: 'whiskers' })).toThrow(
      /PB_BOOTSTRAP_PASSWORD/,
    );
    expect(() =>
      loadConfig({ ...base, PB_BOOTSTRAP_ADMIN: 'whiskers', PB_BOOTSTRAP_PASSWORD: 'short' }),
    ).toThrow(/8 characters/);
    expect(
      loadConfig({ ...base, PB_BOOTSTRAP_ADMIN: 'whiskers', PB_BOOTSTRAP_PASSWORD: 'purr-purr' })
        .bootstrapAdmin,
    ).toEqual({ username: 'whiskers', password: 'purr-purr' });
  });

  it('reads where the web app is built', () => {
    expect(loadConfig({ ...base, PB_WEB_DIST: '/srv/cat-tree' }).webDist).toBe('/srv/cat-tree');
  });

  it('reads the visit tolerance and keeps it within 0-240 minutes', () => {
    expect(loadConfig({ ...base, PB_VISIT_TOLERANCE_MIN: '0' }).visitToleranceMin).toBe(0);
    expect(loadConfig({ ...base, PB_VISIT_TOLERANCE_MIN: '45' }).visitToleranceMin).toBe(45);
    for (const value of ['241', '-1', '7.5', 'nap']) {
      expect(() => loadConfig({ ...base, PB_VISIT_TOLERANCE_MIN: value })).toThrow(
        /PB_VISIT_TOLERANCE_MIN/,
      );
    }
  });

  it('takes an empty visit tolerance as unset', () => {
    expect(loadConfig({ ...base, PB_VISIT_TOLERANCE_MIN: '' }).visitToleranceMin).toBe(20);
  });

  it('reads the secure cookie flag', () => {
    expect(loadConfig({ ...base, PB_COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
  });
});
