import type { BedLook, BedLookContext, PrinterView, SchedulerPlate } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StartRequest } from './print-start.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

const BED_OFF = 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=0';
const PICTURE = {
  type: 'image/jpeg' as const,
  data: Buffer.from('a cat wand handle on a bed'),
  takenAt: new Date('2026-12-23T10:00:07Z'),
};
const HANDLE: BedLook = { state: 'not_empty', picture: PICTURE };

let farm: PrintFarm;
let plate: SchedulerPlate;
let whiskers: string;
let admin: string;
/** What the camera makes of the bed, one answer for each look; `empty` when they run out. */
let answers: Array<BedLook | (() => Promise<BedLook>)>;
let looks: BedLookContext[];

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

/** A start of the scheduler's own. */
const start = (printerId: string, change: Partial<StartRequest> = {}) =>
  farm.t.printStarts.start({
    printerId,
    target: { kind: 'version', versionId: plate.versionId },
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    by: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });

async function runState(runId: string, state: string): Promise<void> {
  await until(`the run to reach ${state}`, async () => {
    return (await farm.t.runs.get(runId))?.state === state;
  });
}

async function heatUp(id: string, sim: { heatUp(): void }): Promise<void> {
  await until('a bed target', () => (view(id).snapshot.heaters[0]?.target ?? 0) > 0);
  sim.heatUp();
}

const kinds = async (printerId: string) =>
  (
    await farm.t.database.db
      .selectFrom('notifications')
      .select('kind')
      .where('printer_id', '=', printerId)
      .execute()
  ).map(({ kind }) => kind);

const checks = async (printerId: string) =>
  (
    await farm.t.database.db
      .selectFrom('printer_log')
      .select('subject')
      .where('printer_id', '=', printerId)
      .where('condition', '=', 'bed_check')
      .execute()
  ).map(({ subject }) => subject);

const get = (url: string) =>
  farm.t.app.inject({ method: 'GET', url, cookies: { pb_session: admin } });

const homeWhileHeating = async (id: string) => {
  await farm.t.settings.setOverrides('printer', id, { homeWhileHeating: 'on' }, farm.t.clock.now());
  await farm.t.farm.refresh(id);
};

beforeAll(async () => {
  farm = await printFarm();
  whiskers = (await farm.t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  admin = await farm.t.login('whiskers', 'purr-purr');
  plate = await farm.plateOf('Wand handles x4');
  farm.t.hooks.lookAtBed.tapPromise('test camera', async (context) => {
    looks.push(context);
    const answer = answers.shift() ?? { state: 'empty' };
    return typeof answer === 'function' ? answer() : answer;
  });
});

beforeEach(() => {
  answers = [];
  looks = [];
});

afterAll(async () => {
  await farm?.close();
});

describe('a look at the bed before the farm starts a print', () => {
  it('an empty bed prints, and the log says so', async () => {
    const { id, sim } = await farm.addPrinter('Luna');
    const runId = await start(id);
    await heatUp(id, sim);
    await runState(runId, 'printing');
    expect(looks).toHaveLength(1);
    expect(await checks(id)).toEqual(['empty']);
  });

  it('something on the bed holds the start: the heat goes off and a person has to look', async () => {
    const { id, sim } = await farm.addPrinter('Mochi');
    answers = [HANDLE];
    const runId = await start(id);
    await runState(runId, 'ended');
    expect(await farm.t.runs.get(runId)).toMatchObject({
      outcome: 'cancelled',
      reason: 'bed_not_empty',
    });
    await until('the check', () => view(id).needsCheck !== null);
    expect(view(id).needsCheck).toEqual({ reason: 'bed_not_empty' });
    expect(sim.sentScripts.at(-1)).toBe(BED_OFF);
    expect(sim.printStarts).toEqual([]);
    expect(await checks(id)).toEqual(['not_empty']);
    await until('the notification', async () => (await kinds(id)).includes('needs_check'));
    expect(await kinds(id)).not.toContain('print_start_failed');

    const picture = await get(`/api/printers/${id}/bed-check/picture`);
    expect(picture.statusCode).toBe(200);
    expect(picture.rawPayload.equals(PICTURE.data)).toBe(true);
    expect(picture.headers).toMatchObject({
      'content-type': 'image/jpeg',
      'cache-control': 'no-store',
      'last-modified': 'Wed, 23 Dec 2026 10:00:07 GMT',
    });
  });

  it('a person’s word stands until a print begins, then the farm looks again', async () => {
    const { id, sim } = await farm.addPrinter('Biscuit');
    answers = [HANDLE];
    await runState(await start(id), 'ended');
    await until('the check', () => view(id).needsCheck !== null);
    await farm.t.farm.clearNeedsCheck([id], { userId: whiskers, via: 'web' });
    expect((await get(`/api/printers/${id}/bed-check/picture`)).json()).toMatchObject({
      code: 'bed_picture_not_found',
    });

    const next = await start(id);
    await heatUp(id, sim);
    await runState(next, 'printing');
    expect(looks).toHaveLength(1);

    await until('the print', () => view(id).state === 'printing');
    sim.finishPrint('complete');
    await until('the plate', () => view(id).state === 'awaiting_clear');
    await farm.t.farm.clearPlates([id], { userId: whiskers, via: 'web' });
    const third = await start(id);
    await heatUp(id, sim);
    await runState(third, 'printing');
    expect(looks).toHaveLength(2);
  });

  it('a look that cannot tell is repeated once, five seconds later, and the print goes on', async () => {
    const { id, sim } = await farm.addPrinter('Pepper');
    answers = [{ state: 'cannot_tell' }, { state: 'cannot_tell' }];
    const runId = await start(id);
    await heatUp(id, sim);
    await until('the pause', () => farm.t.lightSchedule.delays.includes(5_000));
    expect(looks).toHaveLength(1);
    await farm.t.lightSchedule.advance(5_000);
    await runState(runId, 'printing');
    expect(looks).toHaveLength(2);
    expect(await checks(id)).toEqual(['cannot_tell']);
  });

  it('the second look can hold the start too', async () => {
    const { id } = await farm.addPrinter('Olive');
    const before = farm.t.lightSchedule.delays.length;
    answers = [{ state: 'cannot_tell' }, HANDLE];
    const runId = await start(id);
    await until('the pause', () => farm.t.lightSchedule.delays.slice(before).includes(5_000));
    await farm.t.lightSchedule.advance(5_000);
    await runState(runId, 'ended');
    await until('the check', () => view(id).needsCheck?.reason === 'bed_not_empty');
  });

  it('a look that breaks lets the print go on', async () => {
    const { id, sim } = await farm.addPrinter('Nacho');
    const before = farm.t.lightSchedule.delays.length;
    const broken = async (): Promise<BedLook> => {
      throw new Error('no camera');
    };
    answers = [broken, broken];
    const runId = await start(id);
    await heatUp(id, sim);
    await until('the pause', () => farm.t.lightSchedule.delays.slice(before).includes(5_000));
    await farm.t.lightSchedule.advance(5_000);
    await runState(runId, 'printing');
    expect(await checks(id)).toEqual(['failed']);
  });

  it('a look that hangs holds the start for a minute at most', async () => {
    const { id, sim } = await farm.addPrinter('Tofu');
    const before = farm.t.lightSchedule.delays.length;
    answers = [() => new Promise(() => {})];
    const runId = await start(id);
    await heatUp(id, sim);
    await until('the limit', () => farm.t.lightSchedule.delays.slice(before).includes(60_000));
    await until('the look', () => looks.length === 1);
    expect(sim.printStarts).toEqual([]);
    await farm.t.lightSchedule.advance(60_000);
    await runState(runId, 'printing');
    expect(looks[0]?.signal.aborted).toBe(true);
  });

  it('a printer that homes while it heats is looked at before and after the homing', async () => {
    const { id, sim } = await farm.addPrinter('Saffron');
    await homeWhileHeating(id);
    let homed: boolean[] = [];
    const seen = async (): Promise<BedLook> => {
      homed = [...homed, sim.sentScripts.includes('G28')];
      return { state: 'empty' };
    };
    answers = [seen, seen];
    const runId = await start(id);
    await heatUp(id, sim);
    await runState(runId, 'printing');
    expect(homed).toEqual([false, true]);
    expect(await checks(id)).toEqual(['empty']);
  });

  it('something seen before the homing keeps the nozzle where it is', async () => {
    const { id, sim } = await farm.addPrinter('Paprika');
    await homeWhileHeating(id);
    answers = [HANDLE];
    const runId = await start(id);
    await runState(runId, 'ended');
    await until('the check', () => view(id).needsCheck?.reason === 'bed_not_empty');
    expect(sim.sentScripts).not.toContain('G28');
  });

  it('a start a person asked for is not looked at, nor one with the check switched off', async () => {
    const { id, sim } = await farm.addPrinter('Ginger');
    answers = [HANDLE];
    const byHand = await start(id, { by: whiskers });
    await heatUp(id, sim);
    await runState(byHand, 'printing');

    const { id: off, sim: offSim } = await farm.addPrinter('Clove');
    await farm.t.settings.setOverrides(
      'printer',
      off,
      { cameraBedCheck: 'off' },
      farm.t.clock.now(),
    );
    await farm.t.farm.refresh(off);
    const unseen = await start(off);
    await heatUp(off, offSim);
    await runState(unseen, 'printing');
    expect(looks).toEqual([]);
  });

  it('a start that failed meanwhile ends its look, and nothing homes after it', async () => {
    const { id, sim } = await farm.addPrinter('Cocoa');
    await homeWhileHeating(id);
    const before = farm.t.lightSchedule.delays.length;
    answers = [() => new Promise(() => {})];
    const runId = await start(id);
    await until('the look', () => looks.length === 1);
    const limitMs = (farm.t.farm.printerSettings(id)?.preheatMin.value ?? 0) * 3 * 60_000;
    await until('the limit', () => farm.t.lightSchedule.delays.slice(before).includes(limitMs));
    await farm.t.lightSchedule.advance(limitMs);
    await runState(runId, 'ended');
    await until('the look to end', () => looks[0]?.signal.aborted === true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sim.sentScripts).not.toContain('G28');
    expect(looks).toHaveLength(1);
    expect(await checks(id)).toEqual([]);
  });

  it('a cancelled start ends its look', async () => {
    const { id } = await farm.addPrinter('Sesame');
    answers = [() => new Promise(() => {})];
    const runId = await start(id);
    await until('the look', () => looks.length === 1);
    await farm.t.printStarts.cancel(runId, whiskers);
    await runState(runId, 'ended');
    expect(looks[0]?.signal.aborted).toBe(true);
    expect(view(id).needsCheck).toBeNull();
  });
});

describe('the farm’s own look, from the camera to the answer', () => {
  it('asks the picked AI about the camera’s picture, holds the start and shows that picture', async () => {
    const asked: string[] = [];
    const cats = await printFarm({
      aiFetch: async (_url, init) => {
        asked.push(String(init?.body));
        return Response.json({ choices: [{ message: { content: 'not_empty' } }] });
      },
    });
    try {
      const { t } = cats;
      await t.createUser('tiger', 'purr-purr', ['admin']);
      const cookie = await t.login('tiger', 'purr-purr');
      const send = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
        const answer = await t.app.inject({
          method,
          url,
          cookies: { pb_session: cookie },
          ...(payload === undefined ? {} : { payload }),
        });
        expect(answer.statusCode).toBeLessThan(300);
        return answer;
      };
      const { id: connectionId } = (
        await send('POST', '/api/settings/ai-connections', {
          name: 'Whisker mini',
          preset: 'kilo',
          model: 'tabby/whisker-mini',
          acceptsImages: true,
        })
      ).json();
      await send('PUT', '/api/settings/ai-uses/bed_check', { connectionId });
      const { versionId } = await cats.plateOf('Wand handles x4');
      const { id, sim } = await cats.addPrinter('Whiskers');
      sim.setWebcams([
        {
          name: 'Cam',
          service: 'mjpegstreamer',
          stream_url: '',
          snapshot_url: '/webcam/?action=snapshot',
        },
      ]);
      await until('the camera', () => t.farm.view(id)?.cameras.length === 1);
      asked.length = 0;

      const runId = await t.printStarts.start({
        printerId: id,
        target: { kind: 'version', versionId },
        slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
        by: null,
        overrideBlock: false,
        power: 'wait',
      });
      // The second picture comes a second after the first; they agree.
      await until('the first picture', () => t.lightSchedule.delays.includes(1_000));
      await t.lightSchedule.advance(1_000);
      await until('the end', async () => (await t.runs.get(runId))?.state === 'ended');
      expect(t.farm.view(id)?.needsCheck).toEqual({ reason: 'bed_not_empty' });
      expect(sim.printStarts).toEqual([]);

      const { rawPayload } = await send('GET', `/api/printers/${id}/bed-check/picture`);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(rawPayload.toString('base64'));
      expect(asked[0]).not.toContain('Whiskers');
    } finally {
      await cats.close();
    }
  });
});
