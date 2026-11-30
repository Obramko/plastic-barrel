import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, replacedVariableWarnings } from './config.ts';

const key = randomBytes(32).toString('base64');
const base = {
  DATABASE_URL: 'postgres://cats@localhost/farm',
  PB_SECRET_KEY: key,
  PB_FILES_DIR: '/data/files',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig(base)).toMatchObject({
      databaseUrl: 'postgres://cats@localhost/farm',
      port: 8080,
      host: '0.0.0.0',
      cookieSecure: false,
      bootstrapAdmin: null,
      webDist: null,
      orcaProfilesDir: null,
      filesDir: '/data/files',
      filesAccelPrefix: null,
      trustedProxies: [],
      migrationLockWaitMin: 10,
      commit: null,
      publicUrl: null,
    });
  });

  it('reads the public address without its trailing slash', () => {
    expect(loadConfig({ ...base, PB_WEB_URL: 'https://farm.catfarm.example/' }).publicUrl).toBe(
      'https://farm.catfarm.example',
    );
    expect(loadConfig({ ...base, PB_WEB_URL: ' ' }).publicUrl).toBeNull();
  });

  it('refuses a public address that is not one', () => {
    expect(() => loadConfig({ ...base, PB_WEB_URL: 'farm.catfarm.example' })).toThrow(
      /PB_WEB_URL must be/,
    );
  });

  it('reads the commit the image was built from', () => {
    expect(loadConfig({ ...base, PB_COMMIT: ' 3f1da0ab ' }).commit).toBe('3f1da0ab');
    expect(loadConfig({ ...base, PB_COMMIT: '' }).commit).toBeNull();
  });

  it("reads how long to wait for another copy's migrations", () => {
    expect(loadConfig({ ...base, PB_MIGRATION_LOCK_WAIT_MIN: '3' }).migrationLockWaitMin).toBe(3);
    expect(loadConfig({ ...base, PB_MIGRATION_LOCK_WAIT_MIN: '' }).migrationLockWaitMin).toBe(10);
  });

  it('refuses a migration wait that is not a whole number of minutes from 1 to 1440', () => {
    for (const value of ['0', '-1', '1.5', 'ten', '1441']) {
      expect(() => loadConfig({ ...base, PB_MIGRATION_LOCK_WAIT_MIN: value })).toThrow(
        `PB_MIGRATION_LOCK_WAIT_MIN must be a whole number of minutes from 1 to 1440, got ${value}`,
      );
    }
  });

  it('reads the trusted proxies and refuses an entry it cannot read', () => {
    expect(loadConfig({ ...base, PB_TRUSTED_PROXIES: 'nginx, 10.0.0.0/8' }).trustedProxies).toEqual(
      ['nginx', '10.0.0.0/8'],
    );
    expect(() => loadConfig({ ...base, PB_TRUSTED_PROXIES: '*' })).toThrow(
      /PB_TRUSTED_PROXIES: \* is not an address, a range or a host name/,
    );
  });

  it('lists every problem at once', () => {
    expect(() => loadConfig({ PORT: 'seventy' })).toThrow(
      /DATABASE_URL[\s\S]*PB_SECRET_KEY[\s\S]*PORT[\s\S]*PB_FILES_DIR/,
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

  it('reads a local Orca profiles folder', () => {
    expect(
      loadConfig({ ...base, PB_ORCA_PROFILES_DIR: '/srv/orca/resources/profiles' }).orcaProfilesDir,
    ).toBe('/srv/orca/resources/profiles');
    expect(loadConfig({ ...base, PB_ORCA_PROFILES_DIR: '' }).orcaProfilesDir).toBeNull();
  });

  it('needs the folder for stored files', () => {
    const { PB_FILES_DIR: _dir, ...withoutDir } = base;
    expect(() => loadConfig(withoutDir)).toThrow(/PB_FILES_DIR is not set: point it at the folder/);
    expect(() => loadConfig({ ...base, PB_FILES_DIR: '' })).toThrow(/PB_FILES_DIR is not set/);
  });

  it('refuses a relative folder for stored files', () => {
    expect(() => loadConfig({ ...base, PB_FILES_DIR: '.local-data/files' })).toThrow(
      /PB_FILES_DIR must be an absolute path, got .local-data\/files/,
    );
  });

  it('reads the prefix a front proxy serves stored files from', () => {
    expect(loadConfig({ ...base, PB_FILES_ACCEL_PREFIX: '/_files/' }).filesAccelPrefix).toBe(
      '/_files/',
    );
    expect(loadConfig({ ...base, PB_FILES_ACCEL_PREFIX: '' }).filesAccelPrefix).toBeNull();
    for (const prefix of ['_files', '/_files', '_files/']) {
      expect(() => loadConfig({ ...base, PB_FILES_ACCEL_PREFIX: prefix })).toThrow(
        /PB_FILES_ACCEL_PREFIX must start and end with "\/"/,
      );
    }
  });

  it('reads the secure cookie flag', () => {
    expect(loadConfig({ ...base, PB_COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
  });

  it('warns about a variable that a setting replaced, naming the setting', () => {
    expect(replacedVariableWarnings(base)).toEqual([]);
    expect(replacedVariableWarnings({ ...base, PB_VISIT_TOLERANCE_MIN: '25' })).toEqual([
      'PB_VISIT_TOLERANCE_MIN is no longer read: set the visit tolerance (visitToleranceMin) in ' +
        'Farm settings instead',
    ]);
  });

  it('starts with the removed print write limit still set, ignores it and warns', () => {
    const env = { ...base, PB_PRINT_WRITE_HOSTS: '127.0.0.1' };
    expect(loadConfig(env)).not.toHaveProperty('printWriteHosts');
    expect(replacedVariableWarnings(env)).toEqual([
      'PB_PRINT_WRITE_HOSTS is no longer read: the server may write to every printer it manages',
    ]);
  });
});
