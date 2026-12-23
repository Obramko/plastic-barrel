import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { ColourRule } from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { catSpoolStock, type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';
import { Repeats, type RepeatsDeps } from './repeat.ts';

/**
 * A plate that two heads print on a simulated printer with `T0` and `T1` (untracked filament per
 * head design 10): "Two-colour mice" has bodies on slot 0 and ears on slot 1. Spool 1 is pink PLA
 * on T0, spool 2 grey PETG on T1, spool 3 plain PLA on the shelf.
 */
let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let operator: string;
let twins: { id: string; sim: MoonrakerSim };
let profileId: string;
let pink: string;
let grey: string;
let plain: string;
let mouse: string;
/** Both heads, then the plate T0 prints alone and the one sliced for both that only T1 prints. */
let mice: string;
let bodies: string;
let ears: string;

function send(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const view = () => {
  const found = farm.t.farm.view(twins.id);
  if (found === null) throw new Error('No printer');
  return found;
};
const head = (number: number) => view().tools?.find((one) => one.tool === number);
const load = (payload: object) => send('PUT', `/api/printers/${twins.id}/loaded`, payload);
const listed = (filamentProfileId: string, tool: number) =>
  load({ kind: 'untracked', entries: [{ filamentProfileId, namedColourIds: [] }], tool });
const print = (target: object) =>
  send('POST', `/api/printers/${twins.id}/print`, {
    ...target,
    spool: null,
    overrideBlock: false,
    power: 'wait',
  });
const repeat = async () => (await send('POST', `/api/printers/${twins.id}/repeat`)).json();
const spoolsOf = async (runId: string) =>
  (await farm.t.runs.get(runId))?.slots.map(({ slot, spoolId }) => [slot, spoolId]);

async function finish(): Promise<void> {
  await send('PUT', '/api/scheduler/mode', { mode: 'off' });
  await farm.t.farm.setMode(twins.id, 'manual');
  for (const row of queued.splice(0)) await farm.t.queues.removeRow(row);
  if ((await farm.t.runs.open(twins.id)) !== null) {
    await until('printing', () => {
      if ((view().snapshot.heaters[0]?.target ?? 0) > 0) twins.sim.heatUp();
      return view().state === 'printing';
    });
    twins.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.open(twins.id)) === null);
  }
  await farm.t.farm.clearPlates([twins.id], { userId: null, via: 'web' });
  farm.t.clock.advance(1000);
}

const queued: string[] = [];

/** Puts a plate into the manual queue with the printer in auto and automatic starts on. */
async function queue(versionId: string, rules: Record<string, ColourRule[]> = {}): Promise<void> {
  const { t } = farm;
  const { location } = await t.queues.forPrinter(twins.id);
  const manual = location.find((one) => one.preset === 'manual');
  const version = await t.plates.version(versionId);
  const row = await t.queues.addRow(
    manual?.id ?? '',
    { plateIds: [version?.plateId ?? ''], targets: { ...version?.yields }, rules },
    { newAt: 1 },
  );
  queued.push(row.id);
  // A row added past the API tells nobody; a printer that comes to auto makes the player decide.
  await t.farm.setMode(twins.id, 'manual');
  await t.farm.setMode(twins.id, 'auto');
  await send('PUT', '/api/scheduler/mode', { mode: 'on' });
}

const decision = async () =>
  (await send('GET', '/api/scheduler/decisions')).json().decisions[0] ?? null;

/** Prints the target to the end and clears the plate, so "Repeat" repeats it. */
async function printed(target: object): Promise<string> {
  const started = await print(target);
  expect(started.statusCode, started.body).toBe(202);
  await finish();
  return started.json().runId;
}

/** A plate of four of a part, whose slots print these filament profiles, each colour from a slot. */
async function plateOf(
  name: string,
  slots: Array<[profile: string, grams: number]>,
  partId: string,
  colours: number[],
  feed: 'tool' | 'pause' = 'tool',
) {
  const { t } = farm;
  const plate = await t.plates.create({ name, printerProfileId: profileId, requiredTags: [] });
  const roles = (await t.parts.get(partId))?.roles ?? [];
  const version = await t.plates.addVersion(plate.id, {
    yields: { [partId]: 4 },
    slots: slots.map(([filamentProfileId, grams], slot) => ({
      slot,
      filamentProfileId,
      grams,
      feed,
    })),
    roles: roles.map((role, at) => ({ partId, roleId: role.id, slot: colours[at] ?? 0 })),
    bedTempC: 60,
    durationS: 600,
  });
  const stored = await t.files.put(Readable.from([Buffer.from(`G1 X1 ; ${name}\n`)]), GCODE_KIND);
  await t.database.db.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  return version.id;
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(5)).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  operator = await t.login('whiskers', 'purr-purr');
  await send('POST', '/api/external-services', {
    type: 'spoolman',
    name: 'Shelf Spoolman',
    url: spoolman.url,
  });
  const bed = {
    polygon: [
      [0, 0],
      [300, 0],
      [300, 300],
      [0, 300],
    ] as Array<[number, number]>,
    exclude: [],
    maxHeight: 250,
  };
  const model = await t.models.createModel({ vendor: 'Whisker Works', name: 'Twin Tower', bed });
  const profile = await t.models.createProfile({
    modelId: model.id,
    name: 'Twin Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4, 0.4],
  });
  profileId = profile.id;
  const filament = async (name: string, material: string, filamentId: string) => {
    const made = await t.colours.createProfile({ name, printerProfileId: profileId, material });
    await t.colours.linkProfile(made.id, [filamentId]);
    return made.id;
  };
  pink = await filament('Cat PLA Pink', 'PLA', '2');
  grey = await filament('Tabby PETG Grey', 'PETG', '3');
  plain = await filament('Cat PLA Plain', 'PLA', '4');
  mouse = (await t.parts.create('Laser mouse')).id;
  await t.parts.renameRole(mouse, (await t.parts.get(mouse))?.roles[0]?.id ?? '', 'Body');
  await t.parts.addRole(mouse, 'Ears');
  const body = (await t.parts.create('Mouse body')).id;
  const ear = (await t.parts.create('Mouse ear')).id;
  twins = await farm.addPrinter(
    'Twins',
    { profileId },
    undefined,
    (sim) => {
      sim.giveTools([
        { spoolId: 1, savedId: 1 },
        { spoolId: 2, savedId: 2 },
      ]);
      sim.setStatus({
        toolhead: { extruder: 'extruder' },
        'filament_switch_sensor right': { filament_detected: true, enabled: true },
      });
    },
    { spoolman: spoolman.asPrinterSpoolman(1) },
  );
  const both: Array<[string, number]> = [
    [pink, 30],
    [grey, 12],
  ];
  mice = await plateOf('Two-colour mice x4', both, mouse, [0, 1]);
  bodies = await plateOf('Mouse bodies x4', [[pink, 30]], body, [0]);
  const second: Array<[string, number]> = [
    [pink, 0],
    [grey, 12],
  ];
  ears = await plateOf('Mouse ears x4', second, ear, [1]);
  await until('both tools', () => head(0)?.spool?.id === '1' && head(1)?.spool?.id === '2');
});

beforeEach(async () => {
  await finish();
  twins.sim.setStatus({ toolhead: { extruder: 'extruder' } });
  for (const [tool, spoolId] of [
    [0, '1'],
    [1, '2'],
  ] as const) {
    if (head(tool)?.spool?.id !== spoolId) {
      const put = await send('PUT', `/api/printers/${twins.id}/filament`, { spoolId, tool });
      expect(put.statusCode, put.body).toBe(200);
    }
  }
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('a filament sensor that watches one head', () => {
  const patch = (sensorTools: Record<string, number>, cookie = operator) =>
    farm.t.app.inject({
      method: 'PATCH',
      url: `/api/printers/${twins.id}`,
      cookies: { pb_session: cookie },
      payload: { sensorTools },
    });
  const right = async (present: boolean) => {
    twins.sim.setStatus({ 'filament_switch_sensor right': { filament_detected: present } });
    await until('the sensor', () =>
      view().snapshot.filamentSensors.some(
        (sensor) => sensor.name === 'right' && sensor.filamentDetected === present,
      ),
    );
  };

  afterAll(async () => {
    await right(true);
    await patch({});
  });

  it('is kept, for a head the printer has and a person who may edit it', async () => {
    const unknown = await patch({ right: 5 });
    expect([unknown.statusCode, unknown.json().code]).toEqual([409, 'no_such_tool']);
    await farm.t.createUser('paws', 'purr-purr', ['viewer']);
    const viewer = await farm.t.login('paws', 'purr-purr');
    expect((await patch({ right: 1 }, viewer)).statusCode).toBe(403);
    const set = await patch({ right: 1 });
    expect([set.statusCode, set.json().sensorTools]).toEqual([200, { right: 1 }]);
    await farm.t.farm.reload(twins.id);
    expect(view().sensorTools).toEqual({ right: 1 });
    await until('the check after it', () => view().needsCheck !== null);
    await farm.t.farm.clearNeedsCheck([twins.id], { userId: null, via: 'web' });
  });

  // Before anything prints the bodies: a print of no length leaves the plate without a print time.
  it('lets the player start the plate of the other head and names its own as empty', async () => {
    await right(false);
    await patch({ right: 1 });
    await queue(mice);
    await until('a decision', async () => (await decision())?.nothing?.emptyTools?.[0] === 1);
    expect(await farm.t.runs.open(twins.id)).toBeNull();
    await queue(bodies);
    await until('the bodies', async () => (await farm.t.runs.open(twins.id)) !== null);
    expect((await farm.t.runs.open(twins.id))?.versionId).toBe(bodies);
  });

  it('stops only the plates of that head', async () => {
    await printed({ versionId: bodies });
    await patch({ right: 1 });
    await right(false);
    const again = await repeat();
    expect(again, JSON.stringify(again)).toMatchObject({ started: true });
    await finish();
    const both = await print({ versionId: mice });
    expect(both.json().code).toBe('no_filament');
    await patch({});
    expect(await repeat()).toMatchObject({ started: false, reasons: ['no_filament'] });
    await patch({ right: 1 });
  });

  it('a pause while T0 prints is no runout for the empty T1', async () => {
    await patch({ right: 1 });
    await right(false);
    expect((await print({ versionId: bodies })).statusCode).toBe(202);
    await until('printing', () => {
      if ((view().snapshot.heaters[0]?.target ?? 0) > 0) twins.sim.heatUp();
      return view().state === 'printing';
    });
    const pauseAndCause = async () => {
      twins.sim.pausePrint();
      await until('the pause', () => view().state === 'paused');
      const { pauseCause, snapshot } = view();
      twins.sim.resumePrint();
      await until('it to go on', () => view().state === 'printing');
      return [pauseCause, snapshot.job.pauseCause];
    };
    expect(await pauseAndCause()).toEqual([null, null]);
    await patch({});
    expect(await pauseAndCause()).toEqual(['runout', 'runout']);
  });

  it('a sensor given to a head the printer lost does not stop a change of another', async () => {
    await farm.t.printers.update(twins.id, { sensorTools: { gone: 5 } });
    const set = await patch({ gone: 5, right: 1 });
    expect([set.statusCode, set.json().sensorTools]).toEqual([200, { gone: 5, right: 1 }]);
    expect((await patch({ gone: 5, right: 5 })).json().code).toBe('no_such_tool');
  });
});

// Before anything prints these plates by hand: see the note on the bodies above.
describe('the player and a plate that both heads print', () => {
  /** The run the player started, which prints `versionId`. */
  async function started(versionId: string) {
    await until('the start', async () => (await farm.t.runs.open(twins.id)) !== null);
    const run = await farm.t.runs.open(twins.id);
    expect(run?.versionId).toBe(versionId);
    return run?.id ?? '';
  }

  it('starts nothing while T1 is empty, and neither does a person', async () => {
    await load({ kind: 'empty', tool: 1 });
    await queue(mice);
    await until('a decision', async () => (await decision())?.nothing?.why === 'colour');
    const { nothing, sentence } = await decision();
    expect(nothing.emptyTools).toEqual([1]);
    expect(sentence).toBe("Nothing in Twins's queues can print: T1 is empty.");
    expect((await print({ versionId: mice })).json().code).toBe('no_filament');
    expect(await farm.t.runs.open(twins.id)).toBeNull();
  });

  it('names T1 alone when its filament is the wrong one', async () => {
    await send('PUT', `/api/printers/${twins.id}/filament`, { spoolId: '3', tool: 1 });
    const ears = (await farm.t.parts.get(mouse))?.roles[1]?.id ?? '';
    const petg = { roleId: ears, materials: ['PETG'], mode: 'any', values: [], effects: null };
    await queue(mice, { [mouse]: [petg as ColourRule] });
    await until('a decision', async () => (await decision())?.nothing?.why === 'colour');
    const { nothing, sentence } = await decision();
    expect(nothing.emptyTools).toBeUndefined();
    expect(sentence).toMatch(/fits its T1 .*PLA\.$/);
    expect(sentence).not.toContain('T0');
  });

  it('starts it with the spool of each head', async () => {
    await queue(mice);
    expect(await spoolsOf(await started(mice))).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
  });

  it('starts it from the list of a head without tracking, with no spool for that head', async () => {
    const both: Array<[string, number]> = [
      [pink, 30],
      [grey, 12],
    ];
    const kittens = await plateOf('Two-colour kittens x4', both, mouse, [0, 1]);
    await listed(pink, 0);
    await queue(kittens);
    expect(await spoolsOf(await started(kittens))).toEqual([
      [0, null],
      [1, '2'],
    ]);
  });
});

describe('"Repeat" of a plate that both heads print', () => {
  it('starts it again and records the spool of each head', async () => {
    await printed({ versionId: mice });
    const again = await repeat();
    expect(again).toMatchObject({ started: true });
    expect(await spoolsOf(again.runId)).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
  });

  it('records no spool for the head without tracking', async () => {
    await printed({ versionId: mice });
    await listed(pink, 0);
    const again = await repeat();
    expect(again).toMatchObject({ started: true });
    expect(await spoolsOf(again.runId)).toEqual([
      [0, null],
      [1, '2'],
    ]);
  });

  it('says which head stops it, in its answer, the notification and what it would meet', async () => {
    await printed({ versionId: mice });
    await listed(plain, 1);
    const tools = [{ tool: 1, reasons: ['not_on_list'] }];
    expect(await repeat()).toMatchObject({ started: false, reasons: ['not_on_list'], tools });
    expect(await farm.t.repeats.outlook(twins.id)).toEqual({
      obstacles: ['not_on_list'],
      tools,
      runouts: [],
    });
    await farm.t.repeats.repeat(twins.id, null, 'printer');
    const told = await farm.t.database.db
      .selectFrom('notifications')
      .select('reason')
      .where('kind', '=', 'repeat_not_started')
      .execute();
    expect(told.map(({ reason }) => reason)).toEqual(['not_on_list@1']);
  });

  it('goes ahead only when every short spool is one to use up', async () => {
    const both: Array<[string, number]> = [
      [pink, 5000],
      [grey, 5000],
    ];
    await printed({ versionId: await plateOf('Endless mice', both, mouse, [0, 1]) });
    const repeats = (second: 'leave_it' | 'change_now') => {
      const { t } = farm;
      const runout = {
        from: new Date(0),
        to: new Date(1),
        untilEnd: false,
        idleS: 0,
        swapAt: null,
      };
      return new Repeats({
        ...t,
        spoolman: { spools: async () => [], filaments: async () => [] },
        densities: { on: async () => () => null },
        blocks: { schedule: { at: () => ({ blocking: [] }) } },
        startRunouts: async () => [
          { ...runout, slot: 0, advice: 'leave_it' },
          { ...runout, slot: 1, advice: second },
        ],
      } as unknown as RepeatsDeps);
    };
    expect(await repeats('change_now').repeat(twins.id, null, 'web')).toMatchObject({
      started: false,
      reasons: ['may_run_short'],
      tools: [{ tool: 1, reasons: ['may_run_short'] }],
    });
    expect(await repeats('leave_it').repeat(twins.id, null, 'web')).toMatchObject({
      started: true,
    });
  });

  it('a plate that T1 prints alone records no spool for T0', async () => {
    const first = await printed({ versionId: ears });
    const alone = [
      [0, null],
      [1, '2'],
    ];
    expect(await spoolsOf(first)).toEqual(alone);
    expect(await spoolsOf((await repeat()).runId)).toEqual(alone);
  });

  it('an empty head stops the plates that use it and no other', async () => {
    await printed({ versionId: ears });
    await load({ kind: 'empty', tool: 0 });
    const again = await repeat();
    expect(again).toMatchObject({ started: true });
    expect((await spoolsOf(again.runId))?.[1]).toEqual([1, '2']);
    await finish();
    await load({ kind: 'empty', tool: 1 });
    expect(await repeat()).toMatchObject({
      started: false,
      reasons: ['no_filament'],
      tools: [{ tool: 1, reasons: ['no_filament'] }],
    });
  });

  it('a one-off file for both heads repeats too', async () => {
    const bytes = readFileSync(
      new URL(
        '../../core/src/printing/fixtures/superslicer-twins-two-tools.gcode',
        import.meta.url,
      ),
    );
    const uploadId = await farm.oneOffOf('Twin cats.gcode', bytes, { profileId });
    const started = await print({ uploadId });
    expect(started.statusCode, started.body).toBe(202);
    await finish();
    const again = await repeat();
    expect(again).toMatchObject({ started: true });
    expect(await spoolsOf(again.runId)).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
  });
});

describe('the start dialog’s plates', () => {
  it('a plate fits the loaded spools when each head has its own', async () => {
    const fits = async () => {
      const { printable } = (await send('GET', `/api/printers/${twins.id}/plates`)).json();
      const of = (versionId: string) =>
        printable.find((one: { versionId: string }) => one.versionId === versionId)?.spoolFits;
      return [of(mice), of(bodies), of(ears)];
    };
    expect(await fits()).toEqual([true, true, true]);
    await send('PUT', `/api/printers/${twins.id}/filament`, { spoolId: '3', tool: 1 });
    expect(await fits()).toEqual([false, true, false]);
  });
});

describe('a print of a two-head file started at the printer', () => {
  /** Starts the file of the last run of `versionId` from the printer's own screen, T1 active. */
  async function startedAtPrinter(target: object) {
    const last = await farm.t.runs.get(await printed(target));
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    twins.sim.setActiveSpool(2);
    await until('T1', () => view().snapshot.activeTool === 1 && view().spool?.id === '2');
    twins.sim.startPrint(last?.path ?? '');
    await until('the run', async () => (await farm.t.runs.open(twins.id)) !== null);
    return farm.t.runs.open(twins.id);
  }

  it('records the spool of each head', async () => {
    const run = await startedAtPrinter({ versionId: mice });
    expect(run).toMatchObject({ source: 'printer', versionId: mice });
    expect(await spoolsOf(run?.id ?? '')).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
  });

  it('keeps the spool of the head that prints while another is active', async () => {
    const run = await startedAtPrinter({ versionId: bodies });
    twins.sim.setActiveSpool(1);
    await until('spool 1 active', () => view().spool?.id === '1');
    await finish();
    const ended = await farm.t.runs.get(run?.id ?? '');
    expect(ended?.slots.map(({ spoolId }) => spoolId)).toEqual(['1']);
    expect(ended?.spoolChanges).toEqual([]);
  });

  it('a one-off file that T0 prints keeps its spool while T1 is active', async () => {
    const bytes = readFileSync(
      new URL('../../core/src/printing/fixtures/orca-wand-handles-one-slot.gcode', import.meta.url),
    );
    const uploadId = await farm.oneOffOf('Cat bell.gcode', bytes, { profileId });
    const run = await startedAtPrinter({ uploadId });
    expect(run?.uploadId).toBe(uploadId);
    twins.sim.setActiveSpool(1);
    await until('spool 1 active', () => view().spool?.id === '1');
    await finish();
    const ended = await farm.t.runs.get(run?.id ?? '');
    expect(ended?.slots.map(({ spoolId }) => spoolId)).toEqual(['1']);
    expect(ended?.spoolChanges).toEqual([]);
  });

  it('a file unknown keeps the active spool, until the file says which version it is', async () => {
    twins.sim.files.put('Cat cube.gcode', new Uint8Array(8));
    twins.sim.setActiveSpool(2);
    await until('spool 2 active', () => view().spool?.id === '2');
    twins.sim.startPrint('Cat cube.gcode');
    await until('the run', async () => (await farm.t.runs.open(twins.id)) !== null);
    const run = await farm.t.runs.open(twins.id);
    expect(await spoolsOf(run?.id ?? '')).toEqual([[0, '2']]);
    twins.sim.emitConsole(`// action:plastic_barrel_version ${mice}`);
    await until(
      'the version',
      async () => (await farm.t.runs.get(run?.id ?? ''))?.versionId === mice,
    );
    expect(await spoolsOf(run?.id ?? '')).toEqual([
      [0, '1'],
      [1, '2'],
    ]);
  });
});

describe('a start that waits because a filament profile is linked to nothing', () => {
  // T0 holds pink PLA, T1 grey PETG.
  const profile = async (name: string, material = 'PLA') => {
    const made = await farm.t.colours.createProfile({
      name,
      printerProfileId: profileId,
      material,
    });
    return made.id;
  };
  const links = async (id: string) => (await farm.t.colours.getProfile(id))?.filamentIds;
  /** Queues the plate and resolves with its start once it waits for a person. */
  async function waiting(versionId: string) {
    await queue(versionId);
    await until('the start to wait', async () => (await decision())?.outcome === 'waiting');
    return (await decision()).start;
  }
  async function save() {
    const url = `/api/printers/${twins.id}/start-confirmation`;
    const saved = await send('POST', url, { saveCompatibility: true });
    expect(saved.statusCode, saved.body).toBe(200);
    await until('the start', async () => (await farm.t.runs.open(twins.id)) !== null);
    return saved
      .json()
      .linked.map((one: { slot: number; filamentId: string }) => [one.slot, one.filamentId]);
  }

  it('shows what each head holds and links each profile to its own', async () => {
    const [rose, ash] = [await profile('Rose mouse'), await profile('Ash mouse', 'PETG')];
    const both: Array<[string, number]> = [
      [rose, 30],
      [ash, 12],
    ];
    const start = await waiting(await plateOf('New mice', both, mouse, [0, 1]));
    expect(start.loadedSpool).toBeNull();
    expect(start.loadedTools).toMatchObject([
      { tool: 0, spool: { spoolId: '1', filamentId: '2' }, untracked: null },
      { tool: 1, spool: { spoolId: '2', filamentId: '3' }, untracked: null },
    ]);
    expect(start.unmappedSlots).toMatchObject([
      { slot: 0, tool: 0, filamentProfileId: rose },
      { slot: 1, tool: 1, filamentProfileId: ash },
    ]);
    expect(await save()).toEqual([
      [0, '2'],
      [1, '3'],
    ]);
    expect([await links(rose), await links(ash)]).toEqual([['2'], ['3']]);
  });

  it('a head without tracking shows its list and links nothing', async () => {
    const [rose, ash] = [await profile('Rose kitten'), await profile('Ash kitten', 'PETG')];
    await listed(rose, 0);
    const both: Array<[string, number]> = [
      [rose, 30],
      [ash, 12],
    ];
    const start = await waiting(await plateOf('New kittens', both, mouse, [0, 1]));
    expect(start.loadedTools[0]).toEqual({ tool: 0, spool: null, untracked: 'Rose kitten' });
    expect(await save()).toEqual([[1, '3']]);
    expect(await links(rose)).toEqual([]);
  });

  it('a plate only T1 prints is linked to the filament on T1, and asks nothing of slot 0', async () => {
    const [rose, ash] = [await profile('Rose cat'), await profile('Ash cat', 'PETG')];
    const ear = (await farm.t.plates.version(ears))?.roles[0]?.partId ?? '';
    const second: Array<[string, number]> = [
      [rose, 0],
      [ash, 12],
    ];
    const start = await waiting(await plateOf('New ears', second, ear, [1]));
    expect(start.loadedSpool).toMatchObject({ spoolId: '2' });
    expect(start.loadedTools).toBeUndefined();
    expect(start.unmappedSlots).toMatchObject([{ slot: 1, tool: 1, filamentProfileId: ash }]);
    expect(await save()).toEqual([[1, '3']]);
    expect(await links(rose)).toEqual([]);
  });

  it('a plate that changes filament at a pause links the profile it begins with alone', async () => {
    const [white, orange] = [await profile('White cat'), await profile('Orange cat')];
    const both: Array<[string, number]> = [
      [white, 30],
      [orange, 12],
    ];
    await waiting(await plateOf('Striped mice', both, mouse, [0, 1], 'pause'));
    expect(await save()).toEqual([[0, '2']]);
    expect(await links(orange)).toEqual([]);
  });
});
