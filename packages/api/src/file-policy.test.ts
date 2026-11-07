import { type FileKind, SettingsRepository } from '@plastic-barrel/db';
import { createTestDatabase, type TestDatabase } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filePolicy } from './file-policy.ts';

let database: TestDatabase;
let settings: SettingsRepository;

beforeAll(async () => {
  database = await createTestDatabase();
  settings = new SettingsRepository(database.db);
});

afterAll(async () => {
  await database.drop();
});

/** A kind that only has a name, since the policy looks at nothing else. */
const kind = (name: string): FileKind => ({
  name,
  maxBytes: 1,
  headBytes: 0,
  detect: () => null,
  defaultBackend: 'disk',
});

const NOW = new Date('2026-10-31T10:00:00Z');

describe('file policy', () => {
  it('follows the defaults on an empty database', async () => {
    const policy = filePolicy(settings);
    expect(await policy.backendFor(kind('image'))).toBe('disk');
    expect(await policy.backendFor(kind('config'))).toBe('database');
    expect(await policy.reserveBytes()).toBe(1024 * 1024 * 1024);
  });

  it('reads the farm settings at the time of the call', async () => {
    const policy = filePolicy(settings);
    await settings.setFarm({ fileBackendImage: 'database', fileBackendConfig: 'disk' }, NOW);
    expect(await policy.backendFor(kind('image'))).toBe('database');
    expect(await policy.backendFor(kind('config'))).toBe('disk');
    await settings.setFarm({ fileBackendImage: 'disk' }, NOW);
    expect(await policy.backendFor(kind('image'))).toBe('disk');
  });

  it('answers null for a kind that has no setting, so the kind keeps its default', async () => {
    const policy = filePolicy(settings);
    expect(await policy.backendFor(kind('cat toy'))).toBeNull();
  });

  it('gcode files go to the backend fileBackendGcode names', async () => {
    const policy = filePolicy(settings);
    expect(await policy.backendFor(kind('gcode'))).toBe('disk');
    await settings.setFarm({ fileBackendGcode: 'database' }, NOW);
    expect(await policy.backendFor(kind('gcode'))).toBe('database');
    await settings.setFarm({ fileBackendGcode: 'disk' }, NOW);
  });

  it('only gcode gets a compression level', async () => {
    const policy = filePolicy(settings);
    expect(await policy.compressionLevel(kind('gcode'))).toBe(3);
    expect(await policy.compressionLevel(kind('image'))).toBeNull();
    expect(await policy.compressionLevel(kind('config'))).toBeNull();
    expect(policy.compressibleMediaTypes).toEqual(['text/x-gcode']);
  });

  it('the level follows the farm setting, and the switch off gives no level', async () => {
    const policy = filePolicy(settings);
    await settings.setFarm({ gcodeCompressLevel: 9 }, NOW);
    expect(await policy.compressionLevel(kind('gcode'))).toBe(9);
    await settings.setFarm({ gcodeCompress: 'off' }, NOW);
    expect(await policy.compressionLevel(kind('gcode'))).toBeNull();
    await settings.setFarm({ gcodeCompress: 'on', gcodeCompressLevel: 3 }, NOW);
  });

  it('turns the reserve from MiB into bytes', async () => {
    const policy = filePolicy(settings);
    await settings.setFarm({ fileReserveMiB: 256 }, NOW);
    expect(await policy.reserveBytes()).toBe(256 * 1024 * 1024);
    await settings.setFarm({ fileReserveMiB: 0 }, NOW);
    expect(await policy.reserveBytes()).toBe(0);
  });
});
