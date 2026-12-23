import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { applyRestore, noteRestore } from './after-restore.ts';
import { PrinterRepository } from './printers.ts';
import { SchedulerModeChangeRepository } from './scheduler-mode-changes.ts';
import { SettingsRepository } from './settings.ts';
import { SystemStateRepository } from './system.ts';
import { createTestDatabase, createTestFiles, type TestDatabase } from './test-db.ts';

const KEY = Buffer.alloc(32, 7);
const NOW = new Date('2026-12-23T12:00:00Z');

let test: TestDatabase;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await test.drop();
});

/** Printers by name, each with the check it had when the archive was made. */
async function farmWith(checks: Record<string, string | null>): Promise<PrinterRepository> {
  test = await createTestDatabase();
  const files = await createTestFiles(test.db);
  cleanups.push(files.remove);
  const printers = new PrinterRepository(test.db, KEY, files.files);
  for (const [name, reason] of Object.entries(checks)) {
    const { id } = await printers.create({
      name,
      adapter: 'moonraker',
      baseUrl: 'http://127.0.0.1:17101',
      apiKey: null,
    });
    await test.db
      .updateTable('printers')
      .set({ needs_check_reason: reason })
      .where('id', '=', id)
      .execute();
  }
  return printers;
}

async function checks(): Promise<Record<string, string | null>> {
  const rows = await test.db
    .selectFrom('printers')
    .select(['name', 'needs_check_reason'])
    .execute();
  return Object.fromEntries(rows.map((row) => [row.name, row.needs_check_reason]));
}

async function schedulerOn(): Promise<void> {
  await new SettingsRepository(test.db).setFarm({ schedulerMode: 'on' }, NOW);
}

describe('applyRestore', () => {
  it('asks for a check of every printer, whatever the archive said', async () => {
    await farmWith({
      Luna: null,
      Mittens: 'restart',
      Tigger: 'reconnected',
      Socks: 'print_failed',
    });
    await test.db.updateTable('printers').set({ mode: 'out_of_service' }).execute();
    await noteRestore(test.db, { replaced: false, files: null });

    expect(await applyRestore(test.db, NOW)).toEqual({ replaced: false, printers: 3 });
    expect(await checks()).toEqual({
      Luna: 'restored',
      Mittens: 'restored',
      Tigger: 'restored',
      Socks: 'print_failed',
    });
  });

  it('leaves an archived printer alone', async () => {
    await farmWith({ Luna: null });
    await test.db.updateTable('printers').set({ archived_at: NOW }).execute();
    await noteRestore(test.db, { replaced: false, files: null });
    await applyRestore(test.db, NOW);
    expect(await checks()).toEqual({ Luna: null });
  });

  it('forgets the last clean stop, which belongs to the past', async () => {
    await farmWith({});
    const system = new SystemStateRepository(test.db);
    await system.markStopped({ at: NOW, printers: {} });
    await noteRestore(test.db, { replaced: false, files: null });
    await applyRestore(test.db, NOW);
    expect(await system.takeLastStop()).toBeNull();
  });

  it('turns automatic starts off after a farm was replaced, and records it', async () => {
    await farmWith({});
    await schedulerOn();
    await noteRestore(test.db, { replaced: true, files: null });
    await applyRestore(test.db, NOW);
    expect((await new SettingsRepository(test.db).farm()).schedulerMode).toBe('off');
    expect(await new SchedulerModeChangeRepository(test.db).latest()).toMatchObject({
      from: 'on',
      to: 'off',
      byId: null,
      by: 'restore',
      at: NOW,
    });
  });

  it('records nothing when automatic starts were off already', async () => {
    await farmWith({});
    await noteRestore(test.db, { replaced: true, files: null });
    await applyRestore(test.db, NOW);
    expect(await new SchedulerModeChangeRepository(test.db).latest()).toBeNull();
  });

  it('leaves automatic starts as the archive has them after a restore into an empty farm', async () => {
    await farmWith({});
    await schedulerOn();
    await noteRestore(test.db, { replaced: false, files: null });
    await applyRestore(test.db, NOW);
    expect((await new SettingsRepository(test.db).farm()).schedulerMode).toBe('on');
  });

  it('happens once: the next start changes nothing', async () => {
    await farmWith({ Luna: null });
    await noteRestore(test.db, { replaced: true, files: null });
    await applyRestore(test.db, NOW);
    await sql`update printers set needs_check_reason = null`.execute(test.db);
    await schedulerOn();
    expect(await applyRestore(test.db, NOW)).toBeNull();
    expect(await checks()).toEqual({ Luna: null });
    expect((await new SettingsRepository(test.db).farm()).schedulerMode).toBe('on');
  });
});
