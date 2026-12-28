import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import { catSpoolStock, type MoonrakerSim, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let spoolman: SimSpoolmanServer;
let admin: string;
let operator: string;
let twins: { id: string; sim: MoonrakerSim };
let basicId: string;
let otherId: string;
/** A plate of one slot, which T0 prints, one of both slots that only T1 prints, one of both. */
let onT0: string;
let onT1: string;
let onBoth: string;
/** As `onT0` and `onT1`, with the bed temperature the player needs of a plate. */
let queuedT0: string;
let queuedT1: string;

function send(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: operator },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

const load = (payload: object) => send('PUT', `/api/printers/${twins.id}/loaded`, payload);
const choose = (payload: object) => send('PUT', `/api/printers/${twins.id}/filament`, payload);
const list = () => [{ filamentProfileId: basicId, namedColourIds: [] }];
const preview = async (versionId: string, spools?: string) =>
  (
    await send(
      'GET',
      `/api/printers/${twins.id}/start-preview?versionId=${versionId}${spools === undefined ? '' : `&spools=${spools}`}`,
    )
  ).json();
const print = (versionId: string, change: object = {}) =>
  send('POST', `/api/printers/${twins.id}/print`, {
    versionId,
    spool: null,
    overrideBlock: false,
    power: 'wait',
    ...change,
  });
const tool = (number: number) =>
  farm.t.farm.view(twins.id)?.tools?.find((one) => one.tool === number);

async function finish(): Promise<void> {
  if ((await farm.t.runs.open(twins.id)) !== null) {
    await until('printing', () => farm.t.farm.view(twins.id)?.state === 'printing');
    twins.sim.finishPrint('complete');
    await until('the run to end', async () => (await farm.t.runs.open(twins.id)) === null);
  }
  await farm.t.farm.clearPlates([twins.id], { userId: null, via: 'web' });
}

beforeAll(async () => {
  spoolman = await new SimSpoolmanServer(catSpoolStock(5)).start();
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('mittens', 'mew-mew-mew', ['operator']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('mittens', 'mew-mew-mew');
  await t.app.inject({
    method: 'POST',
    url: '/api/external-services',
    cookies: { pb_session: admin },
    payload: { type: 'spoolman', name: 'Shelf Spoolman', url: spoolman.url },
  });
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
  const filament = (name: string) =>
    t.colours.createProfile({ name, printerProfileId: profile.id, material: 'PLA' });
  basicId = (await filament('Cat PLA Basic')).id;
  otherId = (await filament('Cat PLA Silk')).id;
  twins = await farm.addPrinter(
    'Twins',
    { profileId: profile.id },
    undefined,
    (sim) => {
      sim.giveTools([
        { spoolId: 1, savedId: 1 },
        { spoolId: 2, savedId: 2 },
      ]);
      sim.setStatus({ toolhead: { extruder: 'extruder' } });
    },
    { spoolman: spoolman.asPrinterSpoolman(1) },
  );
  const stored = await t.files.put(Readable.from([Buffer.from('G1 X1\n')]), GCODE_KIND);
  const handle = await t.parts.get(farm.handle);
  const plate = async (name: string, grams: number[], bedTempC?: number) => {
    const { id } = await t.plates.create({
      name,
      printerProfileId: profile.id,
      requiredTags: [],
    });
    const version = await t.plates.addVersion(id, {
      yields: { [farm.handle]: 4 },
      slots: grams.map((each, slot) => ({ slot, filamentProfileId: basicId, grams: each })),
      roles: [
        {
          partId: farm.handle,
          roleId: handle?.roles[0]?.id ?? '',
          slot: grams.findIndex((each) => each > 0),
        },
      ],
      ...(bedTempC === undefined ? {} : { bedTempC }),
      durationS: 600,
    });
    await t.database.db.transaction().execute(async (trx) => {
      await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    return version.id;
  };
  onT0 = await plate('Handles x4', [30]);
  onT1 = await plate('Mice x4', [0, 12]);
  onBoth = await plate('Two-colour mice x4', [30, 12]);
  queuedT0 = await plate('Queued handles x4', [30], 60);
  queuedT1 = await plate('Queued mice x4', [0, 12], 60);
  await until('both tools', () => tool(0)?.spool?.id === '1' && tool(1)?.spool?.id === '2');
});

beforeEach(async () => {
  await finish();
  for (const [number, spoolId] of [
    [0, '1'],
    [1, '2'],
  ] as const) {
    if (tool(number)?.spool?.id !== spoolId) {
      expect((await choose({ spoolId, tool: number })).statusCode).toBe(200);
    }
  }
});

afterAll(async () => {
  await farm?.close();
  await spoolman?.close();
});

describe('filament without tracking on one tool of a printer', () => {
  it('needs the tool, and one the printer has', async () => {
    const without = await load({ kind: 'empty' });
    expect([without.statusCode, without.json().code]).toEqual([409, 'several_tools']);
    const unknown = await load({ kind: 'empty', tool: 7 });
    expect([unknown.statusCode, unknown.json().code]).toEqual([409, 'no_such_tool']);
    const spool = await choose({ spoolId: '3', tool: 7 });
    expect([spool.statusCode, spool.json().code]).toEqual([409, 'no_such_tool']);
  });

  it('takes the spool off that tool alone and answers both', async () => {
    const answer = await load({ kind: 'untracked', entries: list(), tool: 1 });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({
      spool: { id: '1' },
      untracked: null,
      tools: [
        { tool: 0, spool: { id: '1' }, untracked: null, empty: null },
        { tool: 1, spool: null, untracked: { entries: list() }, untrackedLast: list() },
      ],
    });
    expect(twins.sim.toolSpool(1)).toEqual({ macro: null, saved: null });
    expect(twins.sim.toolSpool(0)).toEqual({ macro: 1, saved: 1 });
  });

  it('a spool chosen for the tool brings tracking back', async () => {
    await load({ kind: 'untracked', entries: list(), tool: 1 });
    const answer = await choose({ spoolId: '3', tool: 1 });
    expect(answer.json().tools[1]).toMatchObject({ spool: { id: '3' }, untracked: null });
    expect(twins.sim.toolSpool(1)).toEqual({ macro: 3, saved: 3 });
    expect(twins.sim.activeSpoolId()).toBe(1);
  });

  it('the spool list says a spool on any tool is on the printer', async () => {
    const { linked, other } = (await send('GET', '/api/spools')).json();
    const spools: Array<{ id: string; printer: { name: string } | null }> = [
      ...linked.spools,
      ...other.spools,
    ];
    const holder = (id: string) => spools.find((spool) => spool.id === id)?.printer?.name ?? null;
    expect([holder('1'), holder('2'), holder('4')]).toEqual(['Twins', 'Twins', null]);
  });
});

describe('a start on a printer that keeps a spool per tool', () => {
  it('the preview shows the tool the plate uses, and its list', async () => {
    await load({ kind: 'untracked', entries: list(), tool: 0 });
    const first = await preview(onT0);
    expect(first.spool).toBeNull();
    expect(first.hurdles).toEqual([]);
    expect(first.tools).toEqual([
      expect.objectContaining({ slot: 0, spool: null, untracked: list(), empty: false }),
    ]);
    const second = await preview(onT1);
    expect(second.tools).toEqual([
      expect.objectContaining({
        slot: 1,
        spool: expect.objectContaining({ id: '2' }),
        untracked: null,
      }),
    ]);
  });

  it('an empty tool stops the plates that use it, and no other', async () => {
    await load({ kind: 'empty', tool: 1 });
    expect((await preview(onT0)).hurdles).toEqual([]);
    expect((await preview(onT1)).hurdles).toEqual(['no_filament']);
    expect((await preview(onT1)).tools[0]).toMatchObject({ slot: 1, empty: true });
    expect((await preview(onBoth)).hurdles).toEqual(['no_filament']);
    const refused = await print(onT1);
    expect([refused.statusCode, refused.json().code]).toEqual([409, 'no_filament']);
    expect((await print(onT0)).statusCode).toBe(202);
  });

  it('a spool picked for the empty tool goes on it when the print starts', async () => {
    await load({ kind: 'empty', tool: 1 });
    expect((await preview(onT1, '1:3')).hurdles).toEqual([]);
    const started = await print(onT1, { spools: [{ slot: 1, spoolId: '3' }] });
    expect(started.statusCode).toBe(202);
    expect(tool(1)).toMatchObject({ spool: { id: '3' }, empty: null });
    const run = await farm.t.runs.get(started.json().runId);
    expect(run?.slots.find((slot) => slot.slot === 1)?.spoolId).toBe('3');
  });

  it('a run records no spool for a tool without tracking', async () => {
    await load({ kind: 'untracked', entries: list(), tool: 0 });
    const started = await print(onT0);
    const run = await farm.t.runs.get(started.json().runId);
    expect(run?.slots.map((slot) => slot.spoolId)).toEqual([null]);
  });

  it('"Repeat" goes by the list of the tool that prints the plate', async () => {
    expect((await print(onT0)).statusCode).toBe(202);
    await finish();
    const other = [{ filamentProfileId: otherId, namedColourIds: [] }];
    await load({ kind: 'untracked', entries: other, tool: 0 });
    const repeat = () => send('POST', `/api/printers/${twins.id}/repeat`);
    expect((await repeat()).json()).toMatchObject({ started: false, reasons: ['not_on_list'] });
    await load({ kind: 'untracked', entries: list(), tool: 0 });
    expect((await repeat()).json()).toMatchObject({ started: true });
  });
});

describe('a spool made active at the printer without naming a tool', () => {
  const history = async () => {
    const stretches = await farm.t.spoolHistory.list({ printerId: twins.id });
    const open = stretches.filter((one) => one.tool === 0 && one.unloadedAt === null);
    return open.map(({ spoolId }) => spoolId);
  };
  const spoolIds = async (runId: string) => {
    const run = await farm.t.runs.get(runId);
    return {
      slots: run?.slots.map((slot) => slot.spoolId),
      changes: run?.spoolChanges.map((change) => change.spoolId),
    };
  };
  /** Makes spool 3 active, as Fluidd does at a print start: T0's macro and saved value stay at 1. */
  const switchSpool = async () => {
    twins.sim.setActiveSpool(3);
    await until('the spool on T0', () => tool(0)?.spool?.id === '3');
    expect(twins.sim.toolSpool(0)).toEqual({ macro: 1, saved: 1 });
  };

  it('is on the tool everywhere, also after Klipper and the connection come back', async () => {
    await switchSpool();
    expect(tool(1)?.spool?.id).toBe('2');
    await until('the history', async () => (await history()).join() === '3');
    expect((await preview(onT0)).tools[0]).toMatchObject({ slot: 0, spool: { id: '3' } });
    const seen = () => farm.t.farm.view(twins.id)?.snapshot;
    twins.sim.dropConnections();
    await until('the lost link', () => seen()?.connection !== 'online');
    await until('the link', () => seen()?.connection === 'online' && seen()?.klippy === 'ready');
    twins.sim.restartKlipper();
    await until('Klipper to go', () => seen()?.klippy !== 'ready');
    twins.sim.tick(20);
    await until('Klipper', () => seen()?.klippy === 'ready');
    twins.sim.setStatus({ save_variables: { variables: { t0__spool_id: 1, t1__spool_id: 4 } } });
    twins.sim.setStatus({ 'gcode_macro T1': { spool_id: 4 } });
    await until('the new spool on T1', () => tool(1)?.spool?.id === '4');
    expect(tool(0)?.spool?.id).toBe('3');
    expect(await history()).toEqual(['3']);
  });

  it('is what a print records, from its start and when it changes during the print', async () => {
    await switchSpool();
    const started = await print(onT0);
    expect(started.statusCode).toBe(202);
    const { runId } = started.json();
    await until('printing', () => farm.t.farm.view(twins.id)?.state === 'printing');
    expect(await spoolIds(runId)).toEqual({ slots: ['3'], changes: [] });
    twins.sim.setActiveSpool(4);
    await until('the change', async () => (await spoolIds(runId)).changes?.length === 1);
    expect(await spoolIds(runId)).toEqual({ slots: ['3'], changes: ['4'] });
    expect(tool(0)?.spool?.id).toBe('4');
  });
});

describe('the player on a printer that keeps a spool per tool', () => {
  it('goes by the effects of the filaments on the list of the tool that prints', async () => {
    const { t } = farm;
    // Cat PLA Basic is filament 1, which is matte; Cat PLA Silk is filament 4, which nobody marked.
    await t.colours.linkProfile(basicId, ['1']);
    await t.colours.linkProfile(otherId, ['4']);
    const effects = await t.effects.list();
    const effect = (builtin: string) => effects.find((one) => one.builtin === builtin)?.id ?? '';
    const asAdmin = async (method: 'PATCH' | 'PUT', url: string, payload: object) => {
      const cookies = { pb_session: admin };
      const answer = await t.app.inject({ method, url, cookies, payload });
      expect(answer.statusCode, answer.body).toBeLessThan(300);
    };
    await asAdmin('PUT', '/api/filaments/1/effect', { effectId: effect('matte') });
    await load({ kind: 'untracked', entries: list(), tool: 0 });
    const silk = [{ filamentProfileId: otherId, namedColourIds: [] }];
    await load({ kind: 'untracked', entries: silk, tool: 1 });

    const plateId = async (versionId: string) => (await t.plates.version(versionId))?.plateId ?? '';
    const queue = (await t.queues.forPrinter(twins.id)).location.find(
      (one) => one.preset === 'manual',
    );
    const roleId = (await t.parts.get(farm.handle))?.roles[0]?.id ?? '';
    const row = await t.queues.addRow(
      queue?.id ?? '',
      {
        plateIds: [await plateId(queuedT0), await plateId(queuedT1)],
        targets: { [farm.handle]: 4 },
        rules: {},
      },
      { newAt: 1 },
    );
    await t.farm.setMode(twins.id, 'auto');
    const startFor = async (accepted: string) => {
      const rule = { roleId, materials: null, mode: 'any', values: [], effects: [accepted] };
      await asAdmin('PATCH', `/api/queue-rows/${row.id}`, { rules: { [farm.handle]: [rule] } });
      const next = await send('GET', `/api/printers/${twins.id}/next-row?asIfOn=true`);
      return next.json().decision?.start?.versionId ?? null;
    };
    expect(await startFor(effect('matte'))).toBe(queuedT0);
    expect(await startFor('ordinary')).toBe(queuedT1);
    expect(await startFor(effect('glow'))).toBeNull();
  });
});
