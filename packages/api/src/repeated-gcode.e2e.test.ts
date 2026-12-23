import { createGcodeReader, type PrintRun } from '@plastic-barrel/core';
import type { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cancelPrint, pausePrint } from './commands/prints.ts';
import { chatPerson, commandContext } from './commands/test-support.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/** How long a pass of the test's file takes on the simulator, in seconds. */
const PASS_S = 1000;
const STEP_S = 50;
const HANDLES = ['handle_1', 'handle_2', 'handle_3', 'handle_4'];

let farm: PrintFarm;
let admin: string;
let person: string;
let printers = 0;

/** A file of two layers with four handles on the bed, whose slicer counted a metre of filament. */
function belt(begin: string): Buffer {
  const travel = Array.from({ length: 40 }, (_, index) => `G0 X${100 + index} Y100`);
  return Buffer.from(
    [
      'M83',
      ...HANDLES.map((name, at) => `EXCLUDE_OBJECT_DEFINE NAME=${name} CENTER=${10 + at * 20},10`),
      begin,
      ';LAYER_CHANGE',
      ...travel,
      'G1 X10 Y10 E1',
      ';LAYER_CHANGE',
      ...travel,
      'G1 X20 Y20 E1',
      'M808',
      'M84',
      '; filament used [mm] = 1000.00',
      '',
    ].join('\n'),
  );
}

interface Belt {
  plateId: string;
  versionId: string;
  path: string;
}

/** A plate of four handles whose file is read as an upload reads it. */
async function plateOf(name: string, begin: string, clearsItself: boolean): Promise<Belt> {
  const { t } = farm;
  const bytes = belt(begin);
  const made = await farm.plateOf(name, bytes);
  const reader = createGcodeReader();
  for (const line of bytes.toString('utf8').split('\n')) reader.line(line);
  const { repeat } = reader.finish();
  expect(repeat).toMatchObject({ filamentMm: 1000 });
  await t.database.db
    .updateTable('plate_versions')
    .set({ repeat: JSON.stringify(repeat) as never, duration_s: PASS_S })
    .where('id', '=', made.versionId)
    .execute();
  await t.database.db
    .insertInto('plate_version_objects')
    .values(
      HANDLES.map((object, position) => ({
        version_id: made.versionId,
        position,
        name: object,
        outline: null,
        part_id: farm.handle,
      })),
    )
    .execute();
  if (clearsItself) {
    const { statusCode } = await ask('PATCH', `/api/plates/${made.id}`, { clearsItself });
    expect(statusCode).toBe(200);
  }
  return { plateId: made.id, versionId: made.versionId, path: `${name}.gcode` };
}

const ask = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  url: string,
  payload?: Record<string, unknown>,
) =>
  farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: admin },
    ...(payload === undefined ? {} : { payload }),
  });

const scheduler = (mode: 'on' | 'off') => ask('PUT', '/api/scheduler/mode', { mode });
const madeOf = async (rowId: string) =>
  (await farm.t.queues.row(rowId)).progress[farm.handle]?.made;

/** A printer with `[sdcard_loop]` and rows of its own, and what a test does with it. */
class Cat {
  readonly id: string;
  readonly sim: MoonrakerSim;
  readonly queueId: string;

  constructor(id: string, sim: MoonrakerSim, queueId: string) {
    this.id = id;
    this.sim = sim;
    this.queueId = queueId;
  }

  get view() {
    return farm.t.farm.view(this.id);
  }

  get job() {
    return this.view?.snapshot.job;
  }

  /** How often the farm told the printer to end the repeats. */
  get stops(): number {
    return this.sim.sentScripts.filter((line) => line === 'SDCARD_LOOP_DESIST').length;
  }

  async row(plate: Belt, target: number, newAt = 1): Promise<string> {
    const row = await farm.t.queues.addRow(
      this.queueId,
      { plateIds: [plate.plateId], targets: { [farm.handle]: target }, rules: {} },
      { newAt },
    );
    return row.id;
  }

  /** The scheduler starts the first row; the filament is linked to nothing, so a person confirms it. */
  async started(): Promise<Loop> {
    await farm.t.farm.setMode(this.id, 'auto');
    await scheduler('on');
    await this.waits();
    const { statusCode } = await ask('POST', `/api/printers/${this.id}/start-confirmation`, {});
    expect(statusCode).toBe(200);
    await until('the start', async () => (await farm.t.runs.open(this.id)) !== null);
    const run = await farm.t.runs.open(this.id);
    if (run === null) throw new Error('No run');
    return this.prints(run.id);
  }

  /** A person starts the plate from its page, for no row. */
  async startedByHand(plate: Belt): Promise<Loop> {
    const runId = await farm.t.printStarts.start({
      printerId: this.id,
      target: { kind: 'version', versionId: plate.versionId },
      slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
      by: person,
      overrideBlock: false,
      power: 'wait',
    });
    return this.prints(runId);
  }

  /** The scheduler chose a start for the printer, which waits for a person to look at the filament. */
  async waits(): Promise<string> {
    const decision = async () =>
      (await ask('GET', '/api/scheduler/decisions'))
        .json()
        .decisions.find((one: { printerId: string }) => one.printerId === this.id);
    await until('the decision', async () => (await decision())?.outcome === 'waiting');
    return (await decision()).start.plateId;
  }

  async prints(runId: string): Promise<Loop> {
    await until('the bed target', () => (this.view?.snapshot.heaters[0]?.target ?? 0) > 0);
    this.sim.heatUp();
    await until('the print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
    return new Loop(this, runId);
  }
}

/** A print of a belt file, by the run of its first pass. */
class Loop {
  readonly cat: Cat;
  readonly id: string;

  constructor(cat: Cat, id: string) {
    this.cat = cat;
    this.id = id;
  }

  runs(): Promise<PrintRun[]> {
    return farm.t.runs.ofLoop(this.id);
  }

  /** The printer prints on for `STEP_S`; the farm has seen it and, in time, decided what follows. */
  async step(decides = true): Promise<void> {
    const { sim } = this.cat;
    farm.t.clock.advance(STEP_S * 1000);
    sim.tick(STEP_S);
    const { print_stats: job } = sim.status() as {
      print_stats: { state: string; print_duration: number };
    };
    await until('the farm to see the step', () =>
      job.state === 'printing'
        ? this.cat.job?.printDurationS === job.print_duration
        : this.cat.job?.state === job.state,
    );
    if (decides && this.ends) await farm.t.player.run();
  }

  /** The pass under way ends within the time the farm decides ahead. */
  get ends(): boolean {
    return (this.cat.view?.passes?.remainingS ?? PASS_S) <= 120;
  }

  /** Prints on until this many passes are over. */
  async passes(count: number): Promise<void> {
    const over = async () =>
      (await this.runs()).filter((run) => run.state === 'ended').length === count;
    let ended = (await this.runs()).filter((run) => run.state === 'ended').length;
    for (let steps = 0; steps < 60 * count; steps += 1) {
      const before = this.cat.job?.progress ?? 0;
      await this.step();
      if ((this.cat.job?.progress ?? 0) >= before && this.cat.job?.state === 'printing') continue;
      ended += 1;
      if (ended < count) continue;
      await until('the passes to end', over);
      return;
    }
    throw new Error(`Pass ${count} never ended`);
  }

  async ended(): Promise<PrintRun[]> {
    await until('the end', async () => (await this.runs()).at(-1)?.state === 'ended');
    return this.runs();
  }
}

async function cat(): Promise<Cat> {
  printers += 1;
  const { id, sim } = await farm.addPrinter(`Mittens ${printers}`, {}, undefined, (made) =>
    made.addLoops(),
  );
  for (const { path } of [five, endless, waiting]) {
    sim.setFileMetadata(path, { estimated_time: PASS_S, filament_total: 1000 });
  }
  const { own } = await farm.t.queues.forPrinter(id);
  const manual = own.find((queue) => queue.preset === 'manual');
  if (manual === undefined) throw new Error('No Manual queue');
  current = new Cat(id, sim, manual.id);
  return current;
}

let current: Cat | null = null;
/** Five passes, and a file without an end; both clear their plate themselves. */
let five: Belt;
let endless: Belt;
/** A file without an end whose plate waits for a person. */
let waiting: Belt;

beforeAll(async () => {
  farm = await printFarm();
  person = (await farm.t.createUser('pumpkin', 'purr-purr-purr', ['admin'])).id;
  admin = await farm.t.login('pumpkin', 'purr-purr-purr');
  five = await plateOf('Belt handles five', 'M808 L5', true);
  endless = await plateOf('Belt handles endless', 'M808 L0', true);
  waiting = await plateOf('Belt handles waiting', 'M808 L0', false);
}, 30_000);

afterEach(async () => {
  await scheduler('off');
  if (current !== null) await farm.t.farm.setMode(current.id, 'manual');
});

afterAll(async () => {
  await farm?.close();
});

describe('a file that prints its plate again and again, started by the scheduler', {
  timeout: 40_000,
}, () => {
  it('counts a print for each pass and ends once its row has enough, with nobody to clear', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(endless, 10);
    await mittens.row(five, 4, 2);
    const loop = await mittens.started();
    for (const made of [1, 2]) {
      await loop.passes(made);
      await until('the parts', async () => (await madeOf(rowId)) === made * 4);
      expect(mittens.stops).toBe(0);
    }
    while (!loop.ends) await loop.step(false);
    await until('the farm to end the repeats by itself', () => mittens.stops === 1);
    await loop.passes(3);
    expect(
      (await loop.ended()).map(({ outcome, rowId: row, loop: at }) => [row, outcome, at?.pass]),
    ).toEqual([1, 2, 3].map((pass) => [rowId, 'complete', pass]));
    await until('the parts', async () => (await madeOf(rowId)) === 12);
    expect(mittens.stops).toBe(1);
    // Nobody cleared the plate, and the scheduler has the next one ready.
    expect(mittens.view?.state).toBe('idle');
    expect(await mittens.waits()).toBe(five.plateId);
  });

  it('waits for a person after its last pass when the code does not clear the plate', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(waiting, 8);
    const loop = await mittens.started();
    await loop.passes(2);
    await loop.ended();
    await until('the plate to wait', () => mittens.view?.state === 'awaiting_clear');
    expect(await loop.runs()).toMatchObject([{ rowId }, { rowId, settledAt: null }]);
    expect(mittens.stops).toBe(1);
  });

  it('ends by itself after the passes in it', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(five, 40);
    const loop = await mittens.started();
    await loop.passes(5);
    expect(await loop.ended()).toHaveLength(5);
    await until('the parts', async () => (await madeOf(rowId)) === 20);
    expect(mittens.stops).toBe(0);
    expect(await mittens.waits()).toBe(five.plateId);
  });

  it('ends after the pass under way when auto starts are switched off', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(endless, 40);
    const loop = await mittens.started();
    await loop.passes(1);
    await scheduler('off');
    await loop.passes(2);
    expect(await loop.ended()).toHaveLength(2);
    expect(await madeOf(rowId)).toBe(8);
    expect(mittens.stops).toBe(1);
  });

  it('counts fewer parts of the passes after an object was skipped, and prints more of them', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(endless, 10);
    const loop = await mittens.started();
    await loop.passes(1);
    await loop.step();
    mittens.sim.excludeObject('handle_3');
    mittens.sim.excludeObject('handle_4');
    await until(
      'the skipped objects',
      async () => (await loop.runs()).at(-1)?.excludedObjects?.length === 2,
    );
    // 4, then 2 a pass: the fourth brings the tenth handle, where three would have been enough.
    await loop.passes(4);
    expect(await loop.ended()).toHaveLength(4);
    await until('the parts', async () => (await madeOf(rowId)) === 10);
    expect(mittens.stops).toBe(1);
  });

  it('says so once when the printer goes on, and counts those passes for no row', async () => {
    const mittens = await cat();
    const rowId = await mittens.row(endless, 4);
    const loop = await mittens.started();
    mittens.sim.ignoreLoopStop();
    await loop.passes(3);
    await until(
      'the notice',
      async () => (await farm.t.notifications.open(['repeats_go_on'])).length === 1,
    );
    expect(mittens.stops).toBe(1);
    expect((await loop.runs()).map((run) => run.rowId)).toEqual([
      rowId,
      undefined,
      undefined,
      undefined,
    ]);
    expect(await madeOf(rowId)).toBe(4);
  });
});

describe('a file that prints its plate again and again, started by a person', {
  timeout: 40_000,
}, () => {
  it('prints all its passes, though auto starts are off', async () => {
    const mittens = await cat();
    const loop = await mittens.startedByHand(five);
    await loop.passes(5);
    expect(await loop.ended()).toHaveLength(5);
    expect(mittens.stops).toBe(0);
  });

  it('cancelled in the third pass loses that pass only', async () => {
    const mittens = await cat();
    const loop = await mittens.startedByHand(five);
    await loop.passes(2);
    await loop.step();
    mittens.sim.finishPrint('cancelled');
    expect((await loop.ended()).map(({ outcome }) => outcome)).toEqual([
      'complete',
      'complete',
      'cancelled',
    ]);
    await until('the plate to wait', () => mittens.view?.state === 'awaiting_clear');
  });

  it('is one print for a command, whichever pass it is at', async () => {
    const mittens = await cat();
    const loop = await mittens.startedByHand(five);
    await loop.passes(2);
    await until('the view', () => mittens.view?.passes?.number === 3);
    const name = mittens.view?.name ?? '';
    const chat = () =>
      commandContext(farm, chatPerson(person, ['printers.view', 'prints.pause', 'prints.cancel']));
    const words = { printers: [{ words: name, names: [] }] };
    const input = await cancelPrint.start({ action: 'cancel_print', ...words }, chat());
    const card = await cancelPrint.resolve(input, chat());
    if (card.kind !== 'card') throw new Error(JSON.stringify(card));
    expect(card.text).toContain('It prints Belt handles five, pass 3 of 5, until about ');

    await loop.passes(3);
    await until('the view', () => mittens.view?.passes?.number === 4);
    const later = await cancelPrint.resolve(input, chat());
    if (later.kind !== 'card') throw new Error(JSON.stringify(later));
    expect(later.text).toContain('pass 4 of 5');
    expect(cancelPrint.holds?.(card.same, later.same)).toBe(true);

    const paused = await cancelPrint.run(input, 'run', chat());
    await until('the pause', () => mittens.job?.state === 'paused');
    const next = await cancelPrint.resolve({ ...input, ...paused.patch }, chat());
    expect(next).toMatchObject({
      kind: 'card',
      text:
        `${name} is paused. What next?\n` +
        'Cancelling stops the whole file, now at pass 4 of 5. The passes already printed count.',
    });
    await cancelPrint.run(input, 'cancel', chat());
    expect((await loop.ended()).map(({ outcome }) => outcome)).toEqual([
      'complete',
      'complete',
      'complete',
      'cancelled',
    ]);
  });

  it('is named by its pass alone while the number of passes is open', async () => {
    const mittens = await cat();
    const loop = await mittens.startedByHand(endless);
    await loop.passes(1);
    await until('the view', () => mittens.view?.passes?.number === 2);
    const chat = commandContext(farm, chatPerson(person, ['printers.view', 'prints.pause']));
    const words = { printers: [{ words: mittens.view?.name ?? '', names: [] }] };
    const input = await pausePrint.start({ action: 'pause_print', ...words }, chat);
    expect(await pausePrint.resolve(input, chat)).toMatchObject({
      kind: 'card',
      text: `Pause ${mittens.view?.name}? It prints Belt handles endless, pass 2.`,
    });
    mittens.sim.finishPrint('cancelled');
    await loop.ended();
  });

  it('counts the passes that ended while the farm could not see the printer', async () => {
    const mittens = await cat();
    const loop = await mittens.startedByHand(five);
    await loop.step();
    const klippy = () => mittens.view?.snapshot.klippy;
    mittens.sim.setKlippy('disconnected');
    await until('the printer to go', () => klippy() !== 'ready');
    farm.t.clock.advance(2 * PASS_S * 1000);
    mittens.sim.tick(2 * PASS_S);
    mittens.sim.setKlippy('ready');
    await until('the printer to come back', () => klippy() === 'ready');
    await farm.t.reconciler.reconcile(mittens.id);
    await until('the missed passes', async () => (await loop.runs()).length === 3);
    expect((await loop.runs()).map(({ state, details }) => [state, details])).toEqual([
      ['ended', 'check_rejects'],
      ['ended', 'check_rejects'],
      ['printing', null],
    ]);
  });
});
