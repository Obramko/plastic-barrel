import {
  type SchedulerPlate,
  SERVICE_ACTIONS,
  type ServiceAction,
  serviceFileName,
} from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';
import { ServiceActions } from './service-files.ts';

let farm: PrintFarm;
let admin: string;
let plate: SchedulerPlate;
let hookCalls: Array<{ printerId: string; action: ServiceAction; by: string | null }>;

type Cat = { id: string; sim: MoonrakerSim };

function send(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = (id: string) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

let readings = 0;

/**
 * Resolves once the farm has heard everything the cat's printer said so far and its runs followed
 * it: for a test that nothing happened. The printer reports a nozzle temperature no one else sets,
 * which reaches the farm after all that came before, and the reconciliation waits its turn behind
 * the work on the printer's runs.
 */
async function caughtUp(cat: Cat): Promise<void> {
  readings += 1;
  const temperature = 30 + readings / 10;
  const heard = farm.published(cat.id, (seen) =>
    seen.snapshot.heaters.some((heater) => heater.temperature === temperature),
  );
  cat.sim.setStatus({ extruder: { temperature } });
  await heard;
  await farm.t.reconciler.reconcile(cat.id);
}

/** Drops the cat's connection; resolves once it is back and the farm did what a return asks for. */
async function reconnected(cat: Cat): Promise<void> {
  let gone = false;
  const back = farm.published(cat.id, ({ snapshot }) => {
    gone ||= snapshot.connection !== 'online';
    return gone && snapshot.connection === 'online' && snapshot.klippy === 'ready';
  });
  cat.sim.dropConnections();
  await back;
  // Waits behind the sync that the return queued.
  await farm.t.serviceFiles.sync(cat.id);
}

/** Switches a service file on or off for one printer, as the settings page does. */
async function switchFile(cat: Cat, key: string, value: string | null): Promise<void> {
  const response = await send('PUT', `/api/printers/${cat.id}/settings`, { [key]: value });
  expect(response.statusCode).toBe(200);
}

const ROOT_FILES = (cat: Cat) => cat.sim.files.all().map((file) => file.path);

const text = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array());

/** Prints the plate once on the cat, to the end; the plate waits to be cleared. */
async function printed(cat: Cat, result: 'complete' | 'cancelled' = 'complete'): Promise<string> {
  farm.t.clock.advance(1000);
  const started = await send('POST', `/api/printers/${cat.id}/print`, {
    versionId: plate.versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
  expect(started.statusCode, started.body).toBe(202);
  const runId: string = started.json().runId;
  await until('a bed target', () => (view(cat.id).snapshot.heaters[0]?.target ?? 0) > 0);
  cat.sim.heatUp();
  await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  cat.sim.finishPrint(result);
  await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
  await until('the plate waits', () => view(cat.id).state === 'awaiting_clear');
  farm.t.clock.advance(1000);
  return runId;
}

/** The cat's printer prints a service file, as a person tapping it on the screen does. */
async function tap(cat: Cat, path: string): Promise<void> {
  const before = hookCalls.length;
  cat.sim.startPrint(path);
  await until(`${path} to be noticed`, () => hookCalls.length > before);
}

/** The service file's job ends, as it does on a printer after its second. */
function endService(cat: Cat): void {
  cat.sim.finishPrint('complete');
}

const settled = async (runId: string) => (await farm.t.runs.get(runId))?.settledAt != null;

/** How many good parts a settled run made: none while it waits, failed or waits for numbers. */
async function landed(runId: string): Promise<number> {
  const run = await farm.t.runs.get(runId);
  if (run === null || run.settledAt === null || run.outcome !== 'complete') return 0;
  if (run.details === 'needs_details') return 0;
  const sum = (counts: Record<string, number>) =>
    Object.values(counts).reduce((total, count) => total + count, 0);
  return sum(run.yields) - sum(run.rejects);
}

/** Puts the cat back to idle with no check, so the next test starts clean. */
async function reset(cat: Cat): Promise<void> {
  // Back from repair, as a person does in the app; leaving it latches a check, cleared below.
  await farm.t.farm.setMode(cat.id, 'auto');
  // A service job does not show as a print, so the simulator tells whether one runs.
  if (view(cat.id).snapshot.job.state === 'printing' || cat.sim.files.inUse !== null) {
    cat.sim.finishPrint('complete');
  }
  await farm.t.farm.clearNeedsCheck([cat.id], { userId: null, via: 'web' });
  await until('the plate or idle', () => ['awaiting_clear', 'idle'].includes(view(cat.id).state));
  if (view(cat.id).state === 'awaiting_clear')
    await farm.t.farm.clearPlates([cat.id], { userId: null, via: 'web' });
  await until('idle', () => view(cat.id).state === 'idle');
  await farm.t.farm.endHold({ userId: adminId, username: 'whiskers' });
}

let adminId: string;
let mittens: Cat;
let whiskers: Cat;

beforeAll(async () => {
  farm = await printFarm();
  plate = await farm.plateOf('Wand handles');
  const user = await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  adminId = user.id;
  admin = await farm.t.login('whiskers', 'purr-purr');
  hookCalls = [];
  farm.t.hooks.serviceAction.tapPromise('test', async (call) => {
    hookCalls.push(call);
  });
  mittens = await farm.addPrinter('Mittens');
  whiskers = await farm.addPrinter('Whiskers');
  for (const cat of [mittens, whiskers]) {
    cat.sim.setFileMetadata('Cleared.gcode', { estimated_time: 600 });
  }
  // A whole test server and two printers: building the server compiles every route's schemas,
  // about two seconds of CPU, and several times that on a loaded machine.
}, 30_000);

afterEach(async () => {
  for (const cat of [mittens, whiskers]) {
    await reset(cat);
    for (const key of [
      'serviceFileCleared',
      'serviceFileAllRejected',
      'serviceFileSomeRejected',
      'serviceFileRepeat',
      'serviceFileSpoolReplaced',
      'serviceFileRepair',
      'serviceFileRepairAllRejected',
      'serviceThumbnails',
      'serviceThumbnailStyle',
      'printerFileNamesUtf8',
    ]) {
      await send('PUT', `/api/printers/${cat.id}/settings`, { [key]: null });
    }
  }
  await send('PUT', '/api/settings/farm', { language: 'en' });
  // What a test put there for a person; the farm's own files go by themselves with the switches.
  for (const cat of [mittens, whiskers]) cat.sim.files.delete('Notes.gcode');
  whiskers.sim.files.delete('Cleared.gcode');
  const names = new Set(
    SERVICE_ACTIONS.flatMap((action) => [
      serviceFileName(action, 'en'),
      serviceFileName(action, 'uk'),
      serviceFileName(action, 'uk', false),
    ]),
  );
  const roots = () =>
    [mittens, whiskers].map((cat) => ROOT_FILES(cat).filter((path) => names.has(path)));
  await until('the service files to go', () => roots().every((files) => files.length === 0)).catch(
    (error: unknown) => {
      throw new Error(`${(error as Error).message}: ${JSON.stringify(roots())}`);
    },
  );
  hookCalls.length = 0;
});

afterAll(async () => {
  await farm?.close();
});

describe('putting the service files on a printer', () => {
  it('every service file is on by default and uploads with the farm’s defaults', async () => {
    // A farm that never touched the switches: all six files go on the printer.
    const fresh = await printFarm({}, { serviceFiles: 'default' });
    try {
      const luna = await fresh.addPrinter('Luna');
      const names = [
        'Cleared.gcode',
        'Cleared, all rejected.gcode',
        'Cleared, some rejected.gcode',
        'Cleared, repeat.gcode',
        'Spool replaced.gcode',
        'Repair.gcode',
      ];
      await until('the six files', () => names.every((name) => luna.sim.files.get(name) !== null));
      const body = text(luna.sim.files.get('Repair.gcode'));
      expect(body).toContain('; thumbnail begin 32x32 ');
      expect(body).toContain('; thumbnail begin 300x300 ');
      expect(body).toContain('puts the printer out of service');
      expect(body.split('\n')).toContain('G4 P1000');
      expect(
        luna.sim.files
          .all()
          .map((file) => file.path)
          .sort(),
      ).toEqual([...names].sort());
      await until('the records', async () =>
        (await fresh.t.printerFiles.forPrinter(luna.id)).some(
          (file) => file.path === 'Repair.gcode' && file.serviceAction === 'repair',
        ),
      );
    } finally {
      await fresh.close();
    }
    // A whole test server of its own: more than the default five seconds on a loaded machine.
  }, 30_000);

  it('turning Cleared on puts Cleared.gcode in the root', async () => {
    mittens.sim.files.put('Notes.gcode', new Uint8Array(3));
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const body = text(mittens.sim.files.get('Cleared.gcode'));
    expect(body).toContain('; thumbnail begin 32x32 ');
    expect(body).toContain('; thumbnail begin 300x300 ');
    expect(body.split('\n')).toContain('G4 P1000');
    expect(ROOT_FILES(mittens).sort()).toEqual(['Cleared.gcode', 'Notes.gcode']);
    const recorded = async () =>
      (await farm.t.printerFiles.forPrinter(mittens.id)).filter(
        (file) => file.serviceAction != null,
      );
    await until('the record', async () => (await recorded()).length > 0);
    const [record] = await recorded();
    expect(record).toMatchObject({
      path: 'Cleared.gcode',
      serviceAction: 'cleared',
      versionId: null,
    });
    // The other cat did not ask for it.
    expect(ROOT_FILES(whiskers)).toEqual([]);
  });

  it('the printer’s file list leaves the service files out', async () => {
    mittens.sim.files.put('Notes.gcode', new Uint8Array(3));
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('the record', async () =>
      (await farm.t.printerFiles.forPrinter(mittens.id)).some(
        (file) => file.path === 'Cleared.gcode' && file.serviceAction === 'cleared',
      ),
    );
    const folder = await send('GET', `/api/printers/${mittens.id}/gcode-files`);
    expect(folder.statusCode).toBe(200);
    expect(folder.json().files.map((file: { path: string }) => file.path)).toEqual(['Notes.gcode']);
  });

  it('turning it off removes only the manager’s file', async () => {
    mittens.sim.files.put('Notes.gcode', new Uint8Array(3));
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    await switchFile(mittens, 'serviceFileCleared', 'off');
    await until('Cleared.gcode to go', () => mittens.sim.files.get('Cleared.gcode') === null);
    // The record goes after the file: the manager deletes on the printer first, so a failed delete
    // leaves a file it still knows.
    await until(
      'the record to go',
      async () => (await farm.t.printerFiles.forPrinter(mittens.id)).length === 0,
    );
    expect(ROOT_FILES(mittens)).toEqual(['Notes.gcode']);
  });

  it('never replaces or removes a file of the same name that a person put there', async () => {
    const mine = new TextEncoder().encode('G28\n');
    mittens.sim.files.put('Cleared.gcode', mine);
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await switchFile(mittens, 'serviceFileAllRejected', 'on');
    await until(
      'the second file',
      () => mittens.sim.files.get('Cleared, all rejected.gcode') !== null,
    );
    expect(mittens.sim.files.get('Cleared.gcode')).toEqual(mine);
    await switchFile(mittens, 'serviceFileCleared', 'off');
    await switchFile(mittens, 'serviceFileAllRejected', 'off');
    await until(
      'the manager’s file to go',
      () => mittens.sim.files.get('Cleared, all rejected.gcode') === null,
    );
    expect(mittens.sim.files.get('Cleared.gcode')).toEqual(mine);
    mittens.sim.files.delete('Cleared.gcode');
  });

  it('puts the file again when the sizes, the style or the language change', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const first = text(mittens.sim.files.get('Cleared.gcode'));

    await switchFile(mittens, 'serviceThumbnails', '48x48/PNG');
    await until('the new sizes', () =>
      text(mittens.sim.files.get('Cleared.gcode')).includes('begin 48x48 '),
    );
    expect(text(mittens.sim.files.get('Cleared.gcode'))).not.toContain('300x300');

    await switchFile(mittens, 'serviceThumbnailStyle', 'dark');
    await until('the new style', () => text(mittens.sim.files.get('Cleared.gcode')) !== first);

    await send('PUT', '/api/settings/farm', { language: 'uk' });
    await until('the Ukrainian name', () => mittens.sim.files.get('Знято.gcode') !== null);
    await until('the English name to go', () => mittens.sim.files.get('Cleared.gcode') === null);
    expect(ROOT_FILES(mittens)).toEqual(['Знято.gcode']);
  });

  it('names the file in ASCII on a printer without UTF-8 in file names, and renames it when that changes', async () => {
    await send('PUT', '/api/settings/farm', { language: 'uk' });
    await switchFile(mittens, 'printerFileNamesUtf8', 'off');
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('the ASCII name', () => mittens.sim.files.get('Zniato.gcode') !== null);
    expect(ROOT_FILES(mittens)).toEqual(['Zniato.gcode']);
    await until('the record', async () =>
      (await farm.t.printerFiles.forPrinter(mittens.id)).some(
        (file) => file.path === 'Zniato.gcode' && file.serviceAction === 'cleared',
      ),
    );

    await switchFile(mittens, 'printerFileNamesUtf8', 'on');
    await until('the Ukrainian name', () => mittens.sim.files.get('Знято.gcode') !== null);
    await until('the ASCII name to go', () => mittens.sim.files.get('Zniato.gcode') === null);
    expect(ROOT_FILES(mittens)).toEqual(['Знято.gcode']);
  });

  it('a tap on the ASCII file is a service action, not a print', async () => {
    await send('PUT', '/api/settings/farm', { language: 'uk' });
    await switchFile(mittens, 'printerFileNamesUtf8', 'off');
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('the ASCII name', () => mittens.sim.files.get('Zniato.gcode') !== null);
    await until('the path known', () => farm.t.serviceFiles.paths(mittens.id).has('Zniato.gcode'));
    await tap(mittens, 'Zniato.gcode');
    expect(hookCalls.at(-1)).toMatchObject({ printerId: mittens.id, action: 'cleared' });
    endService(mittens);
  });

  it('does not put a file again when a printer reconnects and nothing changed', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const uploads = mittens.sim.files.uploads.length;
    await farm.t.serviceFiles.sync(mittens.id);
    await reconnected(mittens);
    expect(mittens.sim.files.uploads.length).toBe(uploads);
  });

  it('puts a file that a person deleted back when the printer comes back', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    mittens.sim.files.delete('Cleared.gcode');
    mittens.sim.dropConnections();
    await until('Cleared.gcode again', () => mittens.sim.files.get('Cleared.gcode') !== null);
  });

  it('puts a file that went missing back at the next check, while the printer stays online', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    mittens.sim.files.delete('Cleared.gcode');
    await farm.t.lightSchedule.advance(10 * 60_000);
    await until('Cleared.gcode again', () => mittens.sim.files.get('Cleared.gcode') !== null);
  });

  it('a file a job holds is taken off after the job', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    await tap(mittens, 'Cleared.gcode');
    await switchFile(mittens, 'serviceFileCleared', 'off');
    // Waits behind the sync of the switch, which found the file held and set a timer to try again.
    await farm.t.serviceFiles.sync(mittens.id);
    expect(mittens.sim.files.get('Cleared.gcode')).not.toBeNull();
    endService(mittens);
    farm.t.lightSchedule.advance(6000);
    await until('Cleared.gcode to go', () => mittens.sim.files.get('Cleared.gcode') === null);
  });

  it('a file a job of the manager holds is put again after the job, not forgotten', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    // A start of the file is under way on the printer: the manager's file is busy.
    const holding = await farm.t.runs.create({
      printerId: mittens.id,
      printerName: 'Mittens',
      versionId: null,
      source: 'external',
      startedBy: null,
      path: 'Cleared.gcode',
      state: 'starting',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: farm.t.clock.now(),
    });
    await switchFile(mittens, 'serviceThumbnails', '48x48/PNG');
    // Waits behind the sync of the setting, which found the file held and set a timer to try again.
    await farm.t.serviceFiles.sync(mittens.id);
    expect(text(mittens.sim.files.get('Cleared.gcode'))).not.toContain('begin 48x48 ');
    await farm.t.runs.setState(holding.id, 'ended', farm.t.clock.now(), { outcome: 'error' });
    farm.t.lightSchedule.advance(6000);
    await until('the new sizes', () =>
      text(mittens.sim.files.get('Cleared.gcode')).includes('begin 48x48 '),
    );
  });

  it('a profile’s sizes reach the printers of the profile', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const changed = await send('PUT', `/api/printer-profiles/${farm.catTower}/settings`, {
      serviceThumbnails: '64x64/PNG',
    });
    expect(changed.statusCode).toBe(200);
    await until('the profile’s sizes', () =>
      text(mittens.sim.files.get('Cleared.gcode')).includes('begin 64x64 '),
    );
    await send('PUT', `/api/printer-profiles/${farm.catTower}/settings`, {
      serviceThumbnails: null,
    });
  });
});

describe('printing a service file', () => {
  it('printing Cleared.gcode clears the plate and the printer is not awaiting a clear afterwards', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const runId = await printed(mittens);
    const runsBefore = (await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length;

    await tap(mittens, 'Cleared.gcode');
    await until('the run to settle', () => settled(runId));
    expect(await landed(runId)).toBe(4);
    expect(hookCalls).toEqual([{ printerId: mittens.id, action: 'cleared', by: null }]);
    // The clear came from the printer, and nobody is known behind it.
    const [action] = await farm.t.database.db
      .selectFrom('farm_actions')
      .selectAll()
      .where('printer_id', '=', mittens.id)
      .orderBy('at', 'desc')
      .limit(1)
      .execute();
    expect(action).toMatchObject({
      kind: 'plate_cleared',
      via: 'printer',
      user_id: null,
      run_id: runId,
    });
    // The job of the service file is no print while it runs ...
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).snapshot.job.state).not.toBe('printing');

    // ... and not after it ends.
    endService(mittens);
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).needsCheck).toBeNull();
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
    expect((await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length).toBe(runsBefore);
    expect(hookCalls).toHaveLength(1);
  });

  it('a service job that is cancelled or fails latches no check', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    await printed(mittens);
    await tap(mittens, 'Cleared.gcode');
    await until('the plate to clear', () => view(mittens.id).state === 'idle');
    mittens.sim.finishPrint('cancelled');
    await caughtUp(mittens);
    expect(view(mittens.id).needsCheck).toBeNull();
    expect(view(mittens.id).state).toBe('idle');
  });

  it('Cleared, some rejected marks the run', async () => {
    await switchFile(mittens, 'serviceFileSomeRejected', 'on');
    await until('the file', () => mittens.sim.files.get('Cleared, some rejected.gcode') !== null);
    const runId = await printed(mittens);
    await tap(mittens, 'Cleared, some rejected.gcode');
    await until('the run to settle', () => settled(runId));
    expect((await farm.t.runs.get(runId))?.details).toBe('needs_details');
    expect(await landed(runId)).toBe(0);
    expect(view(mittens.id).state).toBe('idle');
    endService(mittens);
  });

  it('Cleared, all rejected lands nothing', async () => {
    await switchFile(mittens, 'serviceFileAllRejected', 'on');
    await until('the file', () => mittens.sim.files.get('Cleared, all rejected.gcode') !== null);
    const runId = await printed(mittens);
    await tap(mittens, 'Cleared, all rejected.gcode');
    await until('the run to settle', () => settled(runId));
    expect(await landed(runId)).toBe(0);
    expect((await farm.t.runs.get(runId))?.rejects).toEqual({ [farm.handle]: 4 });
    expect(view(mittens.id).state).toBe('idle');
    endService(mittens);
  });

  it('Cleared, repeat that cannot start clears the plate and tells why', async () => {
    await switchFile(mittens, 'serviceFileRepeat', 'on');
    await until('the file', () => mittens.sim.files.get('Cleared, repeat.gcode') !== null);
    // No spool is known on the printer, so nothing can start.
    const runId = await printed(mittens);
    await tap(mittens, 'Cleared, repeat.gcode');
    await until('the run to settle', () => settled(runId));
    await until('the notification', async () => (await repeatNotifications(mittens.id)).length > 0);
    const [raised] = await repeatNotifications(mittens.id);
    expect(raised).toMatchObject({ reason: 'spool_unknown', printer_name: 'Mittens' });
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
    expect(view(mittens.id).state).toBe('idle');
    endService(mittens);
  });

  it('Cleared, repeat clears the plate and starts it again on the printer', async () => {
    await switchFile(mittens, 'serviceFileRepeat', 'on');
    await until('the file', () => mittens.sim.files.get('Cleared, repeat.gcode') !== null);
    // A repeat starts only on a spool the manager knows.
    await send('PUT', `/api/printers/${mittens.id}/filament`, {
      filament: { material: 'PLA', colour: 'black', remainingG: 800 },
    });
    try {
      const noticesBefore = (await repeatNotifications(mittens.id)).length;
      const runId = await printed(mittens);
      await tap(mittens, 'Cleared, repeat.gcode');
      await until('the run to settle', () => settled(runId));
      expect(await landed(runId)).toBe(4);
      let repeatId = '';
      await until('the repeat to start', async () => {
        const open = await farm.t.runs.open(mittens.id);
        repeatId = open?.id ?? '';
        return open !== null && open.id !== runId;
      });
      // The service job ends after its second, as it does on a printer; the repeat heats, then prints.
      endService(mittens);
      await until('a bed target', () => (view(mittens.id).snapshot.heaters[0]?.target ?? 0) > 0);
      mittens.sim.heatUp();
      await until('the repeat printing', async () => {
        return (await farm.t.runs.get(repeatId))?.state === 'printing';
      });
      expect(await repeatNotifications(mittens.id)).toHaveLength(noticesBefore);
      expect(hookCalls).toEqual([{ printerId: mittens.id, action: 'cleared_repeat', by: null }]);
    } finally {
      await send('PUT', `/api/printers/${mittens.id}/filament`, { filament: null });
    }
  });

  it('Cleared, repeat after the tile cleared the plate does nothing', async () => {
    await switchFile(mittens, 'serviceFileRepeat', 'on');
    await until('the file', () => mittens.sim.files.get('Cleared, repeat.gcode') !== null);
    await send('PUT', `/api/printers/${mittens.id}/filament`, {
      filament: { material: 'PLA', colour: 'black', remainingG: 800 },
    });
    try {
      const noticesBefore = (await repeatNotifications(mittens.id)).length;
      const runId = await printed(mittens);
      const runsBefore = (await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length;
      // The tile wins; the printer's request finds the plate cleared and the run settling.
      await farm.t.clearing.clear([{ printerId: mittens.id, runId }], null);
      await tap(mittens, 'Cleared, repeat.gcode');
      await until('the run to settle', () => settled(runId));
      await caughtUp(mittens);
      expect(await landed(runId)).toBe(4);
      expect(await farm.t.runs.open(mittens.id)).toBeNull();
      expect((await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length).toBe(
        runsBefore,
      );
      expect(await repeatNotifications(mittens.id)).toHaveLength(noticesBefore);
      expect(view(mittens.id).state).toBe('idle');
    } finally {
      await send('PUT', `/api/printers/${mittens.id}/filament`, { filament: null });
    }
  });

  it('Spool replaced fills the spool entered by hand', async () => {
    await switchFile(mittens, 'serviceFileSpoolReplaced', 'on');
    await until('the file', () => mittens.sim.files.get('Spool replaced.gcode') !== null);
    await send('PUT', `/api/printers/${mittens.id}/filament`, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20, fullG: 1000 },
    });
    try {
      await tap(mittens, 'Spool replaced.gcode');
      await until('a full spool', () => view(mittens.id).spool?.remainingG === 1000);
      expect(hookCalls).toEqual([{ printerId: mittens.id, action: 'spool_replaced', by: null }]);
      endService(mittens);
      await caughtUp(mittens);
      expect(view(mittens.id).state).toBe('idle');
      expect(view(mittens.id).needsCheck).toBeNull();
    } finally {
      await send('PUT', `/api/printers/${mittens.id}/filament`, { filament: null });
    }
  });

  it('Cleared with nothing waiting does nothing', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    expect(view(mittens.id).state).toBe('idle');
    const runsBefore = (await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length;
    await tap(mittens, 'Cleared.gcode');
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('idle');
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
    endService(mittens);
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).needsCheck).toBeNull();
    // It is no print, so it is no run, not even an external one.
    expect((await farm.t.runs.list({ printerId: mittens.id, limit: 50 })).length).toBe(runsBefore);
  });

  it('a service job the printer still reports after its file is gone is no print', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    await tap(mittens, 'Cleared.gcode');
    endService(mittens);
    await switchFile(mittens, 'serviceFileCleared', 'off');
    await until('Cleared.gcode to go', () => mittens.sim.files.get('Cleared.gcode') === null);
    // The printer reports the job of the file until the next job starts, also to a manager that
    // asks again after a drop of the connection.
    await reconnected(mittens);
    await caughtUp(mittens);
    expect(mittens.sim.files.get('Cleared.gcode')).toBeNull();
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).needsCheck).toBeNull();
  });

  it('Cleared on a printer that waits for Checked keeps the check', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const runId = await printed(mittens, 'cancelled');
    expect(view(mittens.id).needsCheck).not.toBeNull();
    await tap(mittens, 'Cleared.gcode');
    await until('the run to settle', () => settled(runId));
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).needsCheck).not.toBeNull();
    // A cancelled print lands nothing.
    expect(await landed(runId)).toBe(0);
    endService(mittens);
  });

  it('Cleared during a hold records the clear', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const runId = await printed(mittens);
    await farm.t.farm.setHold({
      note: 'visitors on site',
      endsAt: null,
      by: { userId: adminId, username: 'whiskers' },
    });
    const location = view(mittens.id).location.id;
    const visitBefore = farm.t.farm.lastVisitAt(location);
    farm.t.clock.advance(5000);
    await tap(mittens, 'Cleared.gcode');
    await until('the run to settle', () => settled(runId));
    expect(view(mittens.id).state).toBe('idle');
    expect(await landed(runId)).toBe(4);
    // Like any clear during a hold, it counts as a visit.
    expect(farm.t.farm.lastVisitAt(location)?.getTime()).toBe(farm.t.clock.now().getTime());
    expect(farm.t.farm.lastVisitAt(location)?.getTime()).not.toBe(visitBefore?.getTime());
    endService(mittens);
  });

  it('the service file and the tile in one second settle once', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    const runId = await printed(mittens);
    const tile = farm.t.clearing
      .clear([{ printerId: mittens.id, runId }], null)
      .catch((error: unknown) => error);
    const before = hookCalls.length;
    mittens.sim.startPrint('Cleared.gcode');
    await tile;
    await until('the file to be noticed', () => hookCalls.length > before);
    await until('the run to settle', () => settled(runId));
    await caughtUp(mittens);
    expect(await landed(runId)).toBe(4);
    expect(view(mittens.id).state).toBe('idle');
    endService(mittens);
  });

  it('a file of another printer’s switch is no service file there', async () => {
    await switchFile(mittens, 'serviceFileCleared', 'on');
    await until('Cleared.gcode', () => mittens.sim.files.get('Cleared.gcode') !== null);
    // Whiskers has a file of the same name that a person put there: it is a print like any other.
    whiskers.sim.files.put('Cleared.gcode', new TextEncoder().encode('G4 P1\n'));
    const runId = await printed(whiskers);
    whiskers.sim.startPrint('Cleared.gcode');
    await until('the run of the file', async () => {
      const open = await farm.t.runs.open(whiskers.id);
      return open?.path === 'Cleared.gcode';
    });
    // Someone took the plate off to start it, so the plate settles as good, with no service action.
    await until('the run to settle', () => settled(runId));
    expect(await landed(runId)).toBe(4);
    expect(hookCalls).toEqual([]);
    whiskers.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.open(whiskers.id)) === null);
  });
});

describe('Repair', () => {
  it('printing Repair.gcode puts the printer out of service', async () => {
    await switchFile(mittens, 'serviceFileRepair', 'on');
    await until('Repair.gcode', () => mittens.sim.files.get('Repair.gcode') !== null);
    expect(view(mittens.id).mode).toBe('auto');
    await tap(mittens, 'Repair.gcode');
    await until('out of service', () => view(mittens.id).mode === 'out_of_service');
    expect(hookCalls).toEqual([{ printerId: mittens.id, action: 'repair', by: null }]);
    // The job of the file is no print, before or after it ends, and no run.
    expect(view(mittens.id).state).toBe('idle');
    endService(mittens);
    await caughtUp(mittens);
    expect(view(mittens.id).mode).toBe('out_of_service');
    expect(view(mittens.id).state).toBe('idle');
    expect(view(mittens.id).needsCheck).toBeNull();
    expect(await farm.t.runs.open(mittens.id)).toBeNull();
  });

  it('Repair leaves a waiting plate waiting', async () => {
    await switchFile(mittens, 'serviceFileRepair', 'on');
    await until('Repair.gcode', () => mittens.sim.files.get('Repair.gcode') !== null);
    const runId = await printed(mittens);
    await tap(mittens, 'Repair.gcode');
    await until('out of service', () => view(mittens.id).mode === 'out_of_service');
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('awaiting_clear');
    expect(await settled(runId)).toBe(false);
    expect(await landed(runId)).toBe(0);
    endService(mittens);
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('awaiting_clear');
  });

  it('coming back from repair is the app’s, and the plate is cleared there as before', async () => {
    await switchFile(mittens, 'serviceFileRepair', 'on');
    await until('Repair.gcode', () => mittens.sim.files.get('Repair.gcode') !== null);
    const runId = await printed(mittens);
    await tap(mittens, 'Repair.gcode');
    await until('out of service', () => view(mittens.id).mode === 'out_of_service');
    endService(mittens);
    await farm.t.farm.setMode(mittens.id, 'auto');
    expect(view(mittens.id).state).toBe('awaiting_clear');
    expect(view(mittens.id).needsCheck?.reason).toBe('left_out_of_service');
    await farm.t.clearing.clear([{ printerId: mittens.id, runId }], null);
    await until('the run to settle', () => settled(runId));
  });
});

describe('Repair, all rejected', () => {
  it('rejects every part of the waiting plate and sends the printer to repair', async () => {
    await switchFile(mittens, 'serviceFileRepairAllRejected', 'on');
    const file = 'Repair, all rejected.gcode';
    await until('the file', () => mittens.sim.files.get(file) !== null);
    const runId = await printed(mittens);
    await tap(mittens, file);
    await until('out of service', () => view(mittens.id).mode === 'out_of_service');
    await until('the run to settle', () => settled(runId));
    expect(await landed(runId)).toBe(0);
    expect(view(mittens.id).repair).toMatchObject({ via: 'printer', reasons: [], note: null });
    endService(mittens);
    await caughtUp(mittens);
    expect(view(mittens.id).state).toBe('idle');
    await farm.t.farm.setMode(mittens.id, 'auto');
    await farm.t.farm.clearNeedsCheck([mittens.id], { userId: null, via: 'web' });
  });

  it('with nothing waiting only sends the printer to repair', async () => {
    await switchFile(mittens, 'serviceFileRepairAllRejected', 'on');
    const file = 'Repair, all rejected.gcode';
    await until('the file', () => mittens.sim.files.get(file) !== null);
    await tap(mittens, file);
    await until('out of service', () => view(mittens.id).mode === 'out_of_service');
    endService(mittens);
    await farm.t.farm.setMode(mittens.id, 'auto');
    await farm.t.farm.clearNeedsCheck([mittens.id], { userId: null, via: 'web' });
  });
});

describe('a spool replaced that the farm refuses', () => {
  it('is told to the log with the printer and the reason', async () => {
    expect(view(whiskers.id).spool).toBeNull();
    const refused: Array<{ printerId: string; reason: string }> = [];
    // Not started: it acts when told to, so the app's own listener is not asked twice.
    const actions = new ServiceActions({
      farm: farm.t.farm,
      hooks: farm.t.hooks,
      runs: farm.t.runs,
      clearing: farm.t.clearing,
      settings: { farm: async () => ({}) },
      onHookError: (error) => {
        throw error;
      },
      onRefused: (printerId, reason) => refused.push({ printerId, reason }),
    });
    await actions.act(whiskers.id, 'spool_replaced', null);
    expect(refused).toEqual([{ printerId: whiskers.id, reason: 'no_filament_known' }]);
  });
});

describe('macros', () => {
  it('the console line of PB_CLEARED clears the plate', async () => {
    const runId = await printed(whiskers);
    whiskers.sim.emitConsole('// action:plastic_barrel_cleared');
    await until('the run to settle', () => settled(runId));
    expect(await landed(runId)).toBe(4);
    expect(view(whiskers.id).state).toBe('idle');
    expect(hookCalls).toEqual([{ printerId: whiskers.id, action: 'cleared', by: null }]);
  });

  it('the console line of PB_CLEARED_SOME_REJECTED marks the run', async () => {
    const runId = await printed(whiskers);
    whiskers.sim.emitConsole('// action:plastic_barrel_cleared_some_rejected');
    await until('the run to settle', () => settled(runId));
    expect((await farm.t.runs.get(runId))?.details).toBe('needs_details');
  });

  it('a console line of something else does nothing', async () => {
    const runId = await printed(whiskers);
    whiskers.sim.emitConsole('// purr');
    await caughtUp(whiskers);
    expect(view(whiskers.id).state).toBe('awaiting_clear');
    expect(await settled(runId)).toBe(false);
    expect(hookCalls).toEqual([]);
  });

  it('a macro with nothing waiting does nothing', async () => {
    whiskers.sim.emitConsole('// action:plastic_barrel_cleared');
    await until('the line to be heard', () => hookCalls.length === 1);
    await caughtUp(whiskers);
    expect(view(whiskers.id).state).toBe('idle');
  });

  it('PB_REPAIR does the same as the file', async () => {
    const runId = await printed(whiskers);
    whiskers.sim.emitConsole('// action:plastic_barrel_repair');
    await until('out of service', () => view(whiskers.id).mode === 'out_of_service');
    expect(hookCalls).toEqual([{ printerId: whiskers.id, action: 'repair', by: null }]);
    // The plate waits as it did.
    await caughtUp(whiskers);
    expect(view(whiskers.id).state).toBe('awaiting_clear');
    expect(await settled(runId)).toBe(false);
  });

  it('PB_SPOOL_REPLACED fills the spool entered by hand', async () => {
    await send('PUT', `/api/printers/${whiskers.id}/filament`, {
      filament: { material: 'PLA', colour: 'black', remainingG: 20, fullG: 1000 },
    });
    whiskers.sim.emitConsole('// action:plastic_barrel_spool_replaced');
    await until('a full spool', () => view(whiskers.id).spool?.remainingG === 1000);
    await send('PUT', `/api/printers/${whiskers.id}/filament`, { filament: null });
  });
});

const repeatNotifications = async (printerId: string) =>
  farm.t.database.db
    .selectFrom('notifications')
    .selectAll()
    .where('printer_id', '=', printerId)
    .where('kind', '=', 'repeat_not_started')
    .execute();

describe('service files of a shared folder', () => {
  it('follow the folder owner’s UTF-8 setting', async () => {
    const fresh = await printFarm();
    try {
      await fresh.t.createUser('tabby', 'purr-purr', ['admin']);
      const session = await fresh.t.login('tabby', 'purr-purr');
      const put = async (url: string, payload: Record<string, unknown>) => {
        const response = await fresh.t.app.inject({
          method: 'PUT',
          url,
          cookies: { pb_session: session },
          payload,
        });
        expect(response.statusCode, response.body).toBe(200);
      };
      await put('/api/settings/farm', { language: 'uk', serviceFileCleared: 'on' });
      const owner = await fresh.addPrinter('Folder owner');
      const sharer = await fresh.addPrinter('Folder sharer', {}, owner.sim.files);
      await fresh.t.printers.update(sharer.id, { filesFromPrinterId: owner.id });
      await until('the UTF-8 name', () => owner.sim.files.get('Знято.gcode') !== null);

      // Only the sharer takes no UTF-8: the owner leads, so the name stays.
      await put(`/api/printers/${sharer.id}/settings`, { printerFileNamesUtf8: 'off' });
      await fresh.t.serviceFiles.sync(sharer.id);
      await fresh.t.serviceFiles.sync(owner.id);
      expect(owner.sim.files.get('Zniato.gcode')).toBeNull();
      expect(owner.sim.files.get('Знято.gcode')).not.toBeNull();

      // The owner takes none: the folder's one file is renamed.
      await put(`/api/printers/${owner.id}/settings`, { printerFileNamesUtf8: 'off' });
      await until('the ASCII name', () => owner.sim.files.get('Zniato.gcode') !== null);
      await until('the UTF-8 name to go', () => owner.sim.files.get('Знято.gcode') === null);
      await fresh.t.serviceFiles.sync(sharer.id);
      expect(owner.sim.files.all().map((file) => file.path)).toEqual(['Zniato.gcode']);
    } finally {
      await fresh.close();
    }
    // A whole test server of its own: more than the default five seconds on a loaded machine.
  }, 30_000);
});
