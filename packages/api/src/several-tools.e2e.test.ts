import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import { catSpoolStock, type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let operator: string;
let twins: { id: string; sim: MoonrakerSim };
let luna: { id: string; sim: MoonrakerSim };
let versionId: string;
/** The same plate for a bed the farm heats before the print. */
let heatedVersionId: string;
let firstId: number;
let secondId: number;
let thirdId: number;
let filamentId: string;
let twinProfileId: string;

function send(method: 'GET' | 'POST', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const preview = async () =>
  (await send('GET', `/api/printers/${twins.id}/start-preview?versionId=${versionId}`)).json();

async function start(change: Record<string, unknown> = {}): Promise<string> {
  const started = await send('POST', `/api/printers/${twins.id}/print`, {
    versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });
  expect(started.statusCode).toBe(202);
  const { runId } = started.json();
  await until('the run to print', async () => (await farm.t.runs.get(runId))?.state === 'printing');
  return runId;
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(5)).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  const admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  const set = await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
  expect(set.statusCode).toBeLessThan(300);
  [firstId, secondId, thirdId] = [1, 2, 3];

  const model = await t.models.createModel({
    vendor: 'Whisker Works',
    name: 'Twin Tower',
    bed: {
      polygon: [
        [0, 0],
        [220, 0],
        [220, 220],
        [0, 220],
      ],
      exclude: [],
      maxHeight: 250,
    },
  });
  const profile = await t.models.createProfile({
    modelId: model.id,
    name: 'Twin Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4, 0.4],
  });
  const filament = await t.colours.createProfile({
    name: 'Cat PLA Twin',
    printerProfileId: profile.id,
    material: 'PLA',
  });
  filamentId = filament.id;
  twinProfileId = profile.id;
  const spoolOptions = { spoolman: spoolman.asPrinterSpoolman(firstId) };
  twins = await farm.addPrinter(
    'Twins',
    { profileId: profile.id },
    undefined,
    (sim) => {
      sim.setObjects([
        'gcode_macro T0',
        'gcode_macro T1',
        'save_variables',
        'heater_bed',
        'toolhead',
        'print_stats',
      ]);
      sim.setStatus({
        'gcode_macro T0': { spool_id: firstId },
        'gcode_macro T1': { spool_id: secondId },
        toolhead: { extruder: 'extruder' },
      });
    },
    spoolOptions,
  );
  luna = await farm.addPrinter('Luna', {}, undefined, undefined, {
    spoolman: spoolman.asPrinterSpoolman(null),
  });
  const plate = await t.plates.create({
    name: 'Two-colour mice x4',
    printerProfileId: profile.id,
    requiredTags: [],
  });
  const stored = await t.files.put(Readable.from([Buffer.from('G1 X1\n')]), GCODE_KIND);
  const handle = await t.parts.get(farm.handle);
  const addVersion = async (bedTempC?: number) => {
    const version = await t.plates.addVersion(plate.id, {
      yields: { [farm.handle]: 4 },
      slots: [
        { slot: 0, filamentProfileId: filament.id, grams: 30 },
        { slot: 1, filamentProfileId: filament.id, grams: 12 },
      ],
      roles: [{ partId: farm.handle, roleId: handle?.roles[0]?.id ?? '', slot: 0 }],
      durationS: 600,
      ...(bedTempC === undefined ? {} : { bedTempC }),
    });
    await t.database.db.transaction().execute(async (trx) => {
      await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    return version.id;
  };
  heatedVersionId = await addVersion(60);
  versionId = await addVersion();
});

afterEach(async () => {
  const open = await farm.t.runs.open(twins.id);
  if (open !== null) {
    twins.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.open(twins.id)) === null);
  }
  await farm.t.farm.clearPlates([twins.id], { userId: null, via: 'web' });
  twins.sim.setStatus({
    'gcode_macro T1': { spool_id: secondId },
    toolhead: { extruder: 'extruder' },
  });
  twins.sim.setActiveSpool(firstId);
  const { farm: runtime } = farm.t;
  await until('T0 with the first spool', () => {
    const view = runtime.view(twins.id);
    return view?.snapshot.activeTool === 0 && view.spool?.id === String(firstId);
  });
  // The macro named the second spool all along, so a spool a test made active on T1 is still there.
  const onT1 = () => runtime.view(twins.id)?.tools?.[1]?.spool?.id;
  if (onT1() !== String(secondId)) {
    await runtime.setSpool(twins.id, String(secondId), undefined, 1);
    await until('T1 with the second spool', () => onT1() === String(secondId));
  }
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('a start on several tools', () => {
  it('a start on Twins asks a spool per tool, filled from the macros', async () => {
    const answer = await preview();
    expect(answer.refusals).toEqual([]);
    expect(
      answer.tools.map(
        (tool: { slot: number; spool: { id: string } | null; from: string | null }) => [
          tool.slot,
          tool.spool?.id,
          tool.from,
        ],
      ),
    ).toEqual([
      [0, String(firstId), 'macro'],
      [1, String(secondId), 'macro'],
    ]);
  });

  it('a missing variable falls back to the active spool for the active tool', async () => {
    twins.sim.setStatus({
      'gcode_macro T0': { spool_id: null },
      'gcode_macro T1': { spool_id: null },
    });
    const answer = await preview();
    expect(answer.tools[0]).toMatchObject({ from: 'active', spool: { id: String(firstId) } });
    expect(answer.tools[1]).toMatchObject({ from: null, spool: null });
    twins.sim.setStatus({ 'gcode_macro T0': { spool_id: firstId } });
  });

  it('a value saved with SAVE_VARIABLE stands in for a macro that lost it', async () => {
    twins.sim.setStatus({
      'gcode_macro T1': { spool_id: null },
      save_variables: { variables: { t1__spool_id: thirdId } },
    });
    const answer = await preview();
    expect(answer.tools[1]).toMatchObject({
      from: 'macro',
      spool: {
        id: String(thirdId),
        filamentName: 'Plain PLA',
        vendor: 'Whisker Works',
        comment: null,
      },
    });
  });

  it('the preview says what each tool prints and how much it needs', async () => {
    const answer = await preview();
    expect(answer.tools[0]).toMatchObject({
      profileId: filamentId,
      grams: 30,
      roles: expect.any(Array),
    });
    expect(answer.tools[0].roles.length).toBe(1);
    expect(answer.tools[1].roles).toEqual([]);
  });

  it('a one-off file names no filament profile for a tool whose filament the profile lacks', async () => {
    // The file's filaments, Cat PETG White and Cat TPU Black, are not filaments of Twin Tower 0.4.
    const uploadId = await farm.oneOffOf(
      'Two-colour cat.gcode',
      fixture('superslicer-twins-two-tools.gcode'),
      { profileId: twinProfileId },
    );
    const answer = (
      await send('GET', `/api/printers/${twins.id}/start-preview?uploadId=${uploadId}`)
    ).json();
    expect(answer.tools.map((tool: { slot: number }) => tool.slot)).toEqual([0, 1]);
    expect(answer.tools.map((tool: { profileId: string | null }) => tool.profileId)).toEqual([
      null,
      null,
    ]);
  });

  it('the preview warns about a spool a person picked for a tool, naming the tool', async () => {
    const url = `/api/printers/${twins.id}/start-preview?versionId=${versionId}&spools=1:${thirdId}`;
    const answer = (await send('GET', url)).json();
    expect(answer.tools[1]).toMatchObject({ from: null, spool: { id: String(thirdId) } });
    expect(
      answer.warnings.every((warning: { slot: number }) => [0, 1].includes(warning.slot)),
    ).toBe(true);
    const linked = answer.warnings.filter(
      (warning: { kind: string; slot: number }) => warning.kind === 'not_linked',
    );
    expect(linked.map((warning: { slot: number }) => warning.slot)).toContain(1);
  });

  it('the run records both tools, as a person confirmed them', async () => {
    const runId = await start({
      spools: [
        { slot: 0, spoolId: String(firstId) },
        { slot: 1, spoolId: String(thirdId) },
      ],
    });
    const run = await farm.t.runs.get(runId);
    expect(run?.slots.map((slot) => slot.spoolId)).toEqual([String(firstId), String(thirdId)]);
    expect(run?.slots.every((slot) => slot.filamentId !== null)).toBe(true);
  });

  it('a spool change while T1 prints counts for slot 1', async () => {
    const runId = await start();
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    await until('T1', () => farm.t.farm.view(twins.id)?.snapshot.activeTool === 1);
    twins.sim.setActiveSpool(thirdId);
    await until('the change', async () => {
      const changes = (await farm.t.runs.get(runId))?.spoolChanges ?? [];
      return changes.length > 0;
    });
    const run = await farm.t.runs.get(runId);
    expect(run?.spoolChanges).toEqual([
      expect.objectContaining({ slot: 1, spoolId: String(thirdId) }),
    ]);
    twins.sim.setActiveSpool(firstId);
  });

  it('a spool changed while the bed heats is a change once the print runs', async () => {
    const started = await send('POST', `/api/printers/${twins.id}/print`, {
      versionId: heatedVersionId,
      spool: null,
      overrideBlock: false,
      power: 'wait',
    });
    expect(started.statusCode, started.body).toBe(202);
    const { runId } = started.json();
    const run = () => farm.t.runs.get(runId);
    const view = () => farm.t.farm.view(twins.id);
    await until('the pre-heat', async () => (await run())?.state === 'preheating');
    twins.sim.setActiveSpool(thirdId);
    await until('the spool on T0', () => view()?.tools?.[0]?.spool?.id === String(thirdId));
    expect((await run())?.spoolChanges).toEqual([]);
    await until('a bed target', () => (view()?.snapshot.heaters[0]?.target ?? 0) > 0);
    twins.sim.heatUp();
    await until('the change', async () => ((await run())?.spoolChanges ?? []).length > 0);
    expect(await run()).toMatchObject({
      state: 'printing',
      slots: [{ spoolId: String(firstId) }, { spoolId: String(secondId) }],
      spoolChanges: [{ slot: 0, spoolId: String(thirdId) }],
    });
  });

  it('a spool confirmed for a tool that is not the active one records no change', async () => {
    const runId = await start({
      spools: [
        { slot: 0, spoolId: String(thirdId) },
        { slot: 1, spoolId: String(secondId) },
      ],
    });
    await until('the run to settle', () => farm.t.farm.view(twins.id)?.state === 'printing');
    await farm.t.hooks.runChanged.promise({ runId, printerId: twins.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await farm.t.runs.get(runId))?.spoolChanges).toEqual([]);
  });

  it('another printer falling idle does not forget what this print’s active spool was', async () => {
    const runId = await start();
    await until('the first spool seen', () => farm.t.farm.view(twins.id)?.state === 'printing');
    await farm.t.hooks.runChanged.promise({ runId, printerId: twins.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await farm.t.hooks.runChanged.promise({ runId: 'none', printerId: luna.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    await until('T1', () => farm.t.farm.view(twins.id)?.snapshot.activeTool === 1);
    twins.sim.setActiveSpool(thirdId);
    await until('the change', async () => {
      const changes = (await farm.t.runs.get(runId))?.spoolChanges ?? [];
      return changes.length > 0;
    });
    twins.sim.setActiveSpool(firstId);
  });

  it('a macro going back to the spool a person replaced records no change', async () => {
    const runId = await start({
      spools: [
        { slot: 0, spoolId: String(firstId) },
        { slot: 1, spoolId: String(thirdId) },
      ],
    });
    await until('printing', () => farm.t.farm.view(twins.id)?.state === 'printing');
    await farm.t.hooks.runChanged.promise({ runId, printerId: twins.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    twins.sim.setActiveSpool(secondId);
    await until(
      'the active spool',
      () => farm.t.farm.view(twins.id)?.spool?.id === String(secondId),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await farm.t.runs.get(runId))?.spoolChanges).toEqual([]);
    twins.sim.setActiveSpool(firstId);
  });

  it('a macro going back to the spool replaced at the printer records no change', async () => {
    const view = () => farm.t.farm.view(twins.id);
    // Before the print a person makes the third spool active while T1 is; its macro names the second.
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    await until('T1', () => view()?.snapshot.activeTool === 1);
    twins.sim.setActiveSpool(thirdId);
    await until('the third spool on T1', () => view()?.tools?.[1]?.spool?.id === String(thirdId));
    twins.sim.setStatus({ toolhead: { extruder: 'extruder' } });
    twins.sim.setActiveSpool(firstId);
    await until('the first spool', () => view()?.spool?.id === String(firstId));

    const runId = await start();
    const run = async () => {
      const found = await farm.t.runs.get(runId);
      return { slots: found?.slots.map((slot) => slot.spoolId), changes: found?.spoolChanges };
    };
    const confirmed = { slots: [String(firstId), String(thirdId)], changes: [] };
    await farm.t.hooks.runChanged.promise({ runId, printerId: twins.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await run()).toEqual(confirmed);
    twins.sim.setStatus({ toolhead: { extruder: 'extruder1' } });
    twins.sim.setActiveSpool(secondId);
    await until('the active spool', () => view()?.spool?.id === String(secondId));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view()?.tools?.[1]?.spool?.id).toBe(String(thirdId));
    expect(await run()).toEqual(confirmed);
  });

  it('a tool change that a macro follows with the active spool records no change', async () => {
    const runId = await start();
    twins.sim.setActiveSpool(secondId);
    await until(
      'the active spool',
      () => farm.t.farm.view(twins.id)?.spool?.id === String(secondId),
    );
    expect((await farm.t.runs.get(runId))?.spoolChanges).toEqual([]);
    twins.sim.setActiveSpool(firstId);
  });

  it('a spool on Twins’ T1 is not offered to Luna', async () => {
    await start();
    await until('the hold', () => farm.t.farm.heldSpools(twins.id).has(String(secondId)));
    const spools = (await send('GET', '/api/spools')).json();
    const row = [...spools.linked.spools, ...spools.other.spools].find(
      (spool: { id: string }) => spool.id === String(secondId),
    );
    expect(row.printer).toMatchObject({ name: 'Twins', printing: true });
    const taken = await farm.t.farm.setSpool(luna.id, String(secondId));
    expect(taken).toMatchObject({ ok: false, reason: 'spool_on_other_printer' });
  });
});
