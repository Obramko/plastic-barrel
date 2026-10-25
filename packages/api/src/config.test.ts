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

  it('reads the secure cookie flag', () => {
    expect(loadConfig({ ...base, PB_COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
  });
});
