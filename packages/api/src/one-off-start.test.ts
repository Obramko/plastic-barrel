import type { FarmNotification } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';
import { UploadService } from './uploads.ts';

let farm: PrintFarm;
let ginger: string;

const view = (id: string) => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

beforeAll(async () => {
  farm = await printFarm();
  ginger = (await farm.t.createUser('ginger', 'purr-purr', ['operator'])).id;
});

afterAll(async () => {
  await farm?.close();
});

describe('starting a one-off file with nobody at the start dialog', () => {
  it('starts on the loaded spool, as the slicer and the person who sent it', async () => {
    const { id, sim } = await farm.addPrinter('Tiger');
    const session = await farm.t.login('ginger', 'purr-purr');
    await farm.t.app.inject({
      method: 'PUT',
      url: `/api/printers/${id}/filament`,
      cookies: { pb_session: session },
      // Less than the file needs: a warning a person reads, never a refusal (plain printing 3.2).
      payload: { filament: { material: 'PLA', colour: 'orange', remainingG: 30 } },
    });
    const uploadId = await farm.oneOffOf('Keychain cat.gcode');
    const result = await farm.t.oneOffStarts.start({
      printerId: id,
      uploadId,
      by: ginger,
      via: 'slicer',
    });
    expect(result).toEqual({ started: true, runId: expect.any(String) });
    if (!result.started) throw new Error('Not started');
    await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
    sim.tick(1000);
    await until(
      'the print',
      async () => (await farm.t.runs.get(result.runId))?.state === 'printing',
    );
    const run = await farm.t.runs.get(result.runId);
    expect(run).toMatchObject({ uploadId, versionId: null, startedBy: ginger });
    expect(run?.slots).toEqual([
      expect.objectContaining({ slot: 0, manual: expect.objectContaining({ colour: 'orange' }) }),
    ]);
    const stored = await farm.t.database.db
      .selectFrom('print_runs')
      .select('started_via')
      .where('id', '=', result.runId)
      .executeTakeFirstOrThrow();
    expect(stored.started_via).toBe('slicer');
  });

  it('closes the notice that the file waits to be printed', async () => {
    const { id } = await farm.addPrinter('Pumpkin');
    const closed: FarmNotification[] = [];
    farm.t.hooks.notificationClosed.tap('one-off notice', (notification) => {
      closed.push(notification);
    });
    const uploadId = await farm.oneOffOf('Keychain cat.gcode');
    await new UploadService(farm.t).oneOffWaiting(uploadId);
    const result = await farm.t.oneOffStarts.start({
      printerId: id,
      uploadId,
      by: ginger,
      via: 'slicer',
    });
    expect(result).toMatchObject({ started: true });
    await until('the notice to close', () =>
      closed.some((n) => n.kind === 'one_off_waiting' && n.upload?.uploadId === uploadId),
    );
    expect(closed.find((n) => n.kind === 'one_off_waiting')?.closedReason).toBe('print_started');
  });

  it('says why when the printer cannot start, and starts nothing', async () => {
    const { id } = await farm.addPrinter('Luna');
    await farm.t.farm.latchNeedsCheck(id, 'preheat_timeout');
    const uploadId = await farm.oneOffOf('Keychain cat.gcode');
    expect(
      await farm.t.oneOffStarts.start({ printerId: id, uploadId, by: ginger, via: 'slicer' }),
    ).toEqual({ started: false, reasons: ['needs_check'] });
    const paused = await farm.oneOffOf(
      'Laser mice.gcode',
      fixture('prusa-laser-mouse-pause-change.gcode'),
    );
    await farm.t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
    expect(
      await farm.t.oneOffStarts.start({
        printerId: id,
        uploadId: paused,
        by: ginger,
        via: 'slicer',
      }),
    ).toEqual({ started: false, reasons: ['bed_too_small', 'one_off_pause_change'] });
    expect(await farm.t.runs.open(id)).toBeNull();
  });

  it('refuses a file that is no longer one-off', async () => {
    const { id } = await farm.addPrinter('Mittens');
    const uploadId = await farm.oneOffOf('Gone cat.gcode');
    await farm.t.uploads.markDiscarded(uploadId, null);
    expect(
      await farm.t.oneOffStarts.start({ printerId: id, uploadId, by: ginger, via: 'slicer' }),
    ).toEqual({ started: false, reasons: ['upload_not_one_off'] });
  });

  it('refuses under a print block, which only a person at the dialog may override', async () => {
    const { id } = await farm.addPrinter('Socks');
    await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
    const session = await farm.t.login('whiskers', 'purr-purr');
    const created = await farm.t.app.inject({
      method: 'POST',
      url: '/api/print-blocks',
      cookies: { pb_session: session },
      payload: {
        scope: { kind: 'printer', id },
        note: 'cat nap',
        timing: { kind: 'once', until: null },
      },
    });
    expect(created.statusCode).toBe(201);
    const uploadId = await farm.oneOffOf('Keychain cat.gcode');
    expect(
      await farm.t.oneOffStarts.start({ printerId: id, uploadId, by: ginger, via: 'slicer' }),
    ).toEqual({ started: false, reasons: ['print_blocked'] });
  });

  it('says what stops any one-off file on a printer before the file is known', async () => {
    const { id } = await farm.addPrinter('Nibbles');
    expect(await farm.t.oneOffStarts.printerRefusals(id)).toEqual([]);
    await farm.t.farm.latchNeedsCheck(id, 'preheat_timeout');
    expect(await farm.t.oneOffStarts.printerRefusals(id)).toEqual(['needs_check']);
    await farm.t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
    expect(
      await farm.t.oneOffStarts.printerRefusals('00000000-0000-4000-8000-000000000000'),
    ).toEqual(['printer_not_found']);
  });
});
