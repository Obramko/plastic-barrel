import { afterEach, describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import { FakeClock } from './clock.ts';
import {
  type ConfigBackupStore,
  ConfigBackups,
  type ConfigFileSource,
  type ConfigFileVersion,
  sha256Hex,
} from './config-backups.ts';
import { createFarmHooks, type FarmHooks, type PrinterView } from './hooks.ts';
import { CONFIG_FILE_MAX_BYTES, PrinterFileError } from './host.ts';
import type { ConnectionState } from './printer.ts';

const MITTENS = 'mittens';
const HOUR_MS = 3600_000;

/** A printer's config folder that the test changes between runs; `null` stands for "unreachable". */
class FakePrinters implements ConfigFileSource {
  files = new Map<string, Map<string, string>>();
  reachable = true;
  reads: string[] = [];
  /** Files that time out: the printer stays connected but does not send them. */
  slow = new Set<string>();
  /** The file the power goes at: from it on nothing answers, though the farm still sees it online. */
  powerCutAt: string | null = null;
  /** Resolves a pending listing when set; lets a test hold a run open. */
  gate: Promise<void> | null = null;

  set(printerId: string, files: Record<string, string>): void {
    this.files.set(printerId, new Map(Object.entries(files)));
  }

  async configFiles(printerId: string) {
    await this.gate;
    if (!this.reachable) throw new PrinterFileError('unavailable', 'The printer is away');
    const files = this.files.get(printerId);
    if (files === undefined) return null;
    return [...files].map(([path, content]) => ({
      path,
      sizeBytes: new TextEncoder().encode(content).length,
      modifiedAt: new Date('2026-10-26T07:33:20Z'),
    }));
  }

  async readConfigFile(printerId: string, path: string, maxBytes: number) {
    this.reads.push(path);
    if (path === this.powerCutAt) this.reachable = false;
    if (this.slow.has(path) || !this.reachable) {
      throw new PrinterFileError('unavailable', `Timed out on ${path}`);
    }
    const content = this.files.get(printerId)?.get(path);
    if (content === undefined) throw new PrinterFileError('not_found', path);
    if (new TextEncoder().encode(content).length > maxBytes) {
      throw new PrinterFileError('too_large', path);
    }
    return content;
  }
}

interface Saved {
  printerId: string;
  takenAt: Date;
  versions: ConfigFileVersion[];
  keep: number;
}

class FakeStore implements ConfigBackupStore {
  saved: Saved[] = [];
  logged: Array<{ printerId: string; paths: string[]; at: Date }> = [];
  unread: Array<{ printerId: string; paths: string[]; at: Date }> = [];

  async latest(printerId: string) {
    const latest = new Map<string, string | null>();
    for (const save of this.saved.filter((entry) => entry.printerId === printerId)) {
      for (const version of save.versions) latest.set(version.path, version.sha256);
    }
    return latest;
  }

  async save(printerId: string, takenAt: Date, versions: ConfigFileVersion[], keep: number) {
    this.saved.push({ printerId, takenAt, versions, keep });
  }

  async logChange(printerId: string, paths: string[], at: Date) {
    this.logged.push({ printerId, paths, at });
  }

  async logUnread(printerId: string, paths: string[], at: Date) {
    this.unread.push({ printerId, paths, at });
  }

  /** Versions stored by the latest save, by path. */
  lastVersions(): Record<string, string | null> {
    const last = this.saved.at(-1);
    return Object.fromEntries((last?.versions ?? []).map((v) => [v.path, v.content]));
  }
}

function view(id: string, connection: ConnectionState): PrinterView {
  return { id, snapshot: emptySnapshot(connection) } as unknown as PrinterView;
}

let backups: ConfigBackups | null = null;

function setup(): {
  printers: FakePrinters;
  store: FakeStore;
  clock: FakeClock;
  hooks: FarmHooks;
  backups: ConfigBackups;
  errors: unknown[];
} {
  const printers = new FakePrinters();
  const store = new FakeStore();
  const clock = new FakeClock(new Date('2026-10-27T08:00:00Z'));
  const hooks = createFarmHooks();
  const errors: unknown[] = [];
  backups = new ConfigBackups({
    files: printers,
    store,
    hooks,
    clock,
    onError: (error) => errors.push(error),
    checkMs: 3_600_000,
  });
  backups.start();
  return { printers, store, clock, hooks, backups, errors };
}

afterEach(async () => {
  await backups?.stop();
  backups = null;
});

describe('sha256Hex', () => {
  it('hashes the UTF-8 bytes of the text', async () => {
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(await sha256Hex('мяу')).toHaveLength(64);
  });
});

describe('ConfigBackups', () => {
  it('takes a first copy of every text file and logs nothing for it', async () => {
    const { printers, store, backups } = setup();
    printers.set(MITTENS, {
      'printer.cfg': '[printer]\nkinematics: corexy\n',
      'macros/purr.cfg': '[gcode_macro PURR]\n',
      'backups/old.zip': 'PK',
      'huge.cfg': 'x'.repeat(CONFIG_FILE_MAX_BYTES + 1),
    });

    const run = await backups.run(MITTENS);

    expect(run?.changes).toEqual([
      { path: 'printer.cfg', change: 'added' },
      { path: 'macros/purr.cfg', change: 'added' },
    ]);
    expect(run?.skipped).toEqual([
      { path: 'backups/old.zip', reason: 'binary' },
      { path: 'huge.cfg', reason: 'too_large' },
    ]);
    expect(printers.reads).toEqual(['printer.cfg', 'macros/purr.cfg']);
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]?.keep).toBe(50);
    expect(store.saved[0]?.versions[0]).toEqual({
      path: 'printer.cfg',
      sha256: await sha256Hex('[printer]\nkinematics: corexy\n'),
      content: '[printer]\nkinematics: corexy\n',
      sizeBytes: 29,
      modifiedAt: new Date('2026-10-26T07:33:20Z'),
    });
    expect(store.logged).toEqual([]);
    expect(backups.lastRun(MITTENS)).toEqual(run);
  });

  it('stores nothing new when nothing changed', async () => {
    const { printers, store, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': '[printer]\n' });
    await backups.run(MITTENS);
    const run = await backups.run(MITTENS);
    expect(run?.changes).toEqual([]);
    // The save still runs, so a lower retention setting applies at once.
    expect(store.saved[1]?.versions).toEqual([]);
    expect(store.logged).toEqual([]);
  });

  it('stores changed, new and removed files and logs them once', async () => {
    const { printers, store, clock, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n', 'old.cfg': 'b\n', 'same.cfg': 'c\n' });
    await backups.run(MITTENS);
    printers.set(MITTENS, { 'printer.cfg': 'a2\n', 'same.cfg': 'c\n', 'new.cfg': 'd\n' });
    clock.advance(HOUR_MS);

    const run = await backups.run(MITTENS);

    expect(run?.changes).toEqual([
      { path: 'printer.cfg', change: 'changed' },
      { path: 'new.cfg', change: 'added' },
      { path: 'old.cfg', change: 'removed' },
    ]);
    expect(store.lastVersions()).toEqual({
      'printer.cfg': 'a2\n',
      'new.cfg': 'd\n',
      'old.cfg': null,
    });
    expect(store.logged).toEqual([
      { printerId: MITTENS, paths: ['printer.cfg', 'new.cfg', 'old.cfg'], at: clock.now() },
    ]);
  });

  it('never marks a skipped file as removed', async () => {
    const { printers, store, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    await backups.run(MITTENS);
    printers.set(MITTENS, { 'printer.cfg': 'x'.repeat(CONFIG_FILE_MAX_BYTES + 1) });
    const run = await backups.run(MITTENS);
    expect(run?.changes).toEqual([]);
    expect(run?.skipped).toEqual([{ path: 'printer.cfg', reason: 'too_large' }]);
    expect(store.logged).toEqual([]);
  });

  describe('a file the printer does not send', () => {
    const ONLINE = view(MITTENS, 'online');

    it('keeps the other files and names the slow one', async () => {
      const { printers, store, hooks, backups, clock } = setup();
      printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n', 'purr.cfg': 'c\n' });
      printers.slow.add('macros.cfg');
      await hooks.printerUpdated.promise(ONLINE);
      await backups.whenIdle();
      const run = backups.lastRun(MITTENS);
      expect(run?.skipped).toEqual([{ path: 'macros.cfg', reason: 'no_answer' }]);
      expect(run?.changes.map((change) => change.path)).toEqual(['printer.cfg', 'purr.cfg']);
      expect(store.saved.at(-1)?.versions.map((version) => version.path)).toEqual([
        'printer.cfg',
        'purr.cfg',
      ]);
      expect(store.unread).toEqual([
        { printerId: MITTENS, paths: ['macros.cfg'], at: clock.now() },
      ]);
    });

    it('does not make it look removed: its last copy stays the newest', async () => {
      const { printers, store, hooks, backups } = setup();
      printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n', 'old.cfg': 'c\n' });
      await hooks.printerUpdated.promise(ONLINE);
      await backups.whenIdle();
      printers.set(MITTENS, { 'printer.cfg': 'a2\n', 'macros.cfg': 'b\n' });
      printers.slow.add('macros.cfg');
      const run = await backups.run(MITTENS);
      expect(run?.changes).toEqual([
        { path: 'printer.cfg', change: 'changed' },
        { path: 'old.cfg', change: 'removed' },
      ]);
      expect(store.saved.at(-1)?.versions.map((version) => version.path)).toEqual([
        'printer.cfg',
        'old.cfg',
      ]);
      expect(store.logged.at(-1)?.paths).toEqual(['printer.cfg', 'old.cfg']);
    });

    it('copies it again once the printer sends it, with no change when it stayed the same', async () => {
      const { printers, store, hooks, backups } = setup();
      printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n' });
      await hooks.printerUpdated.promise(ONLINE);
      await backups.whenIdle();
      printers.slow.add('macros.cfg');
      await backups.run(MITTENS);
      printers.slow.clear();
      const run = await backups.run(MITTENS);
      expect(run).toMatchObject({ changes: [], skipped: [] });
      expect(store.unread).toHaveLength(1);
    });

    it('writes nothing to the log for a file it skips on purpose', async () => {
      const { printers, store, hooks, backups } = setup();
      printers.set(MITTENS, { 'printer.cfg': 'x'.repeat(CONFIG_FILE_MAX_BYTES + 1) });
      await hooks.printerUpdated.promise(ONLINE);
      await backups.whenIdle();
      expect(store.unread).toEqual([]);
    });

    it.each(['macros.cfg', 'purr.cfg'])(
      'stores nothing when the power goes at %s, before the farm sees the printer gone',
      async (file) => {
        const { printers, store, hooks, backups } = setup();
        printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n', 'purr.cfg': 'c\n' });
        await hooks.printerUpdated.promise(ONLINE);
        await backups.whenIdle();
        printers.set(MITTENS, { 'printer.cfg': 'a2\n', 'macros.cfg': 'b2\n', 'purr.cfg': 'c2\n' });
        printers.powerCutAt = file;
        await expect(backups.run(MITTENS)).rejects.toBeInstanceOf(PrinterFileError);
        expect(store.saved).toHaveLength(1);
        expect(store.unread).toEqual([]);
      },
    );

    it('fails the run when the printer went away, storing nothing', async () => {
      const { printers, store, hooks, backups } = setup();
      printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n' });
      await hooks.printerUpdated.promise(ONLINE);
      await backups.whenIdle();
      await hooks.printerUpdated.promise(view(MITTENS, 'unreachable'));
      printers.slow.add('macros.cfg');
      await expect(backups.run(MITTENS)).rejects.toBeInstanceOf(PrinterFileError);
      expect(store.saved).toHaveLength(1);
      expect(store.unread).toEqual([]);
    });
  });

  it('stores nothing and keeps the last copies when the printer cannot be asked', async () => {
    const { printers, store, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    await backups.run(MITTENS);
    printers.reachable = false;
    await expect(backups.run(MITTENS)).rejects.toBeInstanceOf(PrinterFileError);
    expect(store.saved).toHaveLength(1);
  });

  it('answers null for a printer the farm does not know', async () => {
    const { backups } = setup();
    expect(await backups.run('tom')).toBeNull();
  });

  it('runs one backup of a printer at a time; a second request shares the running one', async () => {
    const { printers, store, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    let open = () => {};
    printers.gate = new Promise((resolve) => {
      open = resolve;
    });
    const first = backups.run(MITTENS);
    const second = backups.run(MITTENS);
    open();
    expect(await second).toBe(await first);
    expect(store.saved).toHaveLength(1);
  });

  it('backs a printer up when it connects, then once per interval while it stays online', async () => {
    const { printers, store, clock, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    backups.setSchedule({ intervalH: 6, keepVersions: 10 });

    await hooks.printerUpdated.promise(view(MITTENS, 'connecting'));
    await backups.whenIdle();
    expect(store.saved).toHaveLength(0);

    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]?.keep).toBe(10);

    clock.advance(6 * HOUR_MS - 1);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);

    clock.advance(1);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(2);
  });

  it('tries a file that did not arrive once more an hour later, then waits for the interval', async () => {
    const { printers, store, clock, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n' });
    printers.slow.add('macros.cfg');
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(store.unread).toHaveLength(1);

    clock.advance(HOUR_MS - 1);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);

    clock.advance(1);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(2);
    expect(store.unread).toHaveLength(2);

    clock.advance(HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(2);

    clock.advance(23 * HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(3);
  });

  it('copies the file an hour later once the printer sends it', async () => {
    const { printers, store, clock, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n', 'macros.cfg': 'b\n' });
    printers.slow.add('macros.cfg');
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    printers.slow.clear();
    clock.advance(HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.lastVersions()).toEqual({ 'macros.cfg': 'b\n' });
    expect(backups.lastRun(MITTENS)?.skipped).toEqual([]);
  });

  it('tries a backup that failed once more an hour later while the printer stays online', async () => {
    const { printers, store, clock, hooks, backups, errors } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    printers.reachable = false;
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(errors).toHaveLength(1);

    printers.reachable = true;
    clock.advance(HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);
  });

  it('backs up again on every new connection and not while the printer is away', async () => {
    const { printers, store, clock, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    await hooks.printerUpdated.promise(view(MITTENS, 'unreachable'));
    clock.advance(48 * HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);

    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(store.saved).toHaveLength(2);
  });

  it('forgets a removed printer', async () => {
    const { printers, store, clock, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    await hooks.printerRemoved.promise({ id: MITTENS });
    clock.advance(48 * HOUR_MS);
    backups.tick();
    await backups.whenIdle();
    expect(store.saved).toHaveLength(1);
    expect(backups.lastRun(MITTENS)).toBeNull();
  });

  it('reports a failed background run to the error handler', async () => {
    const { printers, hooks, backups, errors } = setup();
    printers.reachable = false;
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(PrinterFileError);
  });

  it('does nothing once stopped', async () => {
    const { printers, store, hooks, backups } = setup();
    printers.set(MITTENS, { 'printer.cfg': 'a\n' });
    await backups.stop();
    await hooks.printerUpdated.promise(view(MITTENS, 'online'));
    await backups.whenIdle();
    expect(store.saved).toHaveLength(0);
  });
});
