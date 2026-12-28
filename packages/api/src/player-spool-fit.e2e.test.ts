import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import { catSpoolStock, SimSpoolmanServer } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { playerCheck } from './player-check.ts';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

/** The spools of the simulator's shelf used here. */
const PINK_PLA = 1;
const GREY_PETG = 2;
const PLAIN_PLA = 3;
const BLACK = '1';
const PINK = '2';
const GREY = '3';
const PLAIN = '4';

/**
 * The scheduler on simulator printers whose spool is compared with the filament profile a plate was
 * sliced for (rethink spec 6.5a), each printer with rows of its own.
 */
describe('automatic starts look at the filament profile', () => {
  let farm: PrintFarm;
  let spoolman: SimSpoolmanServer;
  let session: string;
  let handleRole: string;

  const ask = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
    farm.t.app.inject({
      method,
      url,
      cookies: { pb_session: session },
      ...(payload === undefined ? {} : { payload }),
    });

  /** A plate with a file, sliced for a new profile of the material with these links. */
  async function plateFor(name: string, material: string, links: string[]) {
    const profile = await farm.t.colours.createProfile({
      name: `${name} ${material}`,
      printerProfileId: farm.catTower,
      material,
    });
    if (links.length > 0) await farm.t.colours.linkProfile(profile.id, links);
    const plate = await farm.plateOf(name);
    const version = await farm.t.plates.addVersion(plate.id, {
      yields: { [farm.handle]: 4 },
      slots: [{ slot: 0, filamentProfileId: profile.id, grams: 41.3 }],
      bedTempC: 60,
      durationS: 3600,
    });
    const stored = await farm.t.files.put(Readable.from([Buffer.from(`G1 ${name}\n`)]), GCODE_KIND);
    await farm.t.database.db.transaction().execute(async (trx) => {
      await farm.t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
    });
    return { plateId: plate.id, versionId: version.id, profileId: profile.id };
  }

  async function printer(name: string, spoolId: number) {
    const made = await farm.addPrinter(name, {}, undefined, undefined, {
      spoolman: spoolman.asPrinterSpoolman(spoolId),
    });
    await until('the spool', () => farm.t.farm.view(made.id)?.spool?.filamentId != null);
    return made;
  }

  async function addRow(printerId: string, plateId: string, target: number, materials?: string[]) {
    const { own } = await farm.t.queues.forPrinter(printerId);
    const rule = {
      roleId: handleRole,
      materials: materials ?? null,
      mode: 'any' as const,
      values: [],
      effects: null,
    };
    return farm.t.queues.addRow(
      own.find((queue) => queue.preset === 'manual')?.id ?? '',
      {
        plateIds: [plateId],
        targets: { [farm.handle]: target },
        rules: materials === undefined ? {} : { [farm.handle]: [rule] },
      },
      { newAt: 1 },
    );
  }

  const decisionOf = async (printerId: string) =>
    (await ask('GET', '/api/scheduler/decisions'))
      .json()
      .decisions.find((one: { printerId: string }) => one.printerId === printerId);
  const openRun = (printerId: string) => farm.t.runs.open(printerId);
  const confirm = (printerId: string, body: Record<string, unknown> = {}) =>
    ask('POST', `/api/printers/${printerId}/start-confirmation`, body);

  /** The print under way ends, and its plate is cleared. */
  async function finish(made: Awaited<ReturnType<PrintFarm['addPrinter']>>) {
    const runId = (await openRun(made.id))?.id ?? '';
    await until(
      'the heat',
      () => (farm.t.farm.view(made.id)?.snapshot.heaters[0]?.target ?? 0) > 0,
    );
    made.sim.heatUp();
    await until('the print', () => farm.t.farm.view(made.id)?.state === 'printing');
    made.sim.finishPrint('complete');
    await until('the end', async () => (await farm.t.runs.get(runId))?.state === 'ended');
    await until('the plate waits', () => farm.t.farm.view(made.id)?.state === 'awaiting_clear');
    // The clock stands still here; a plate that printed for no time at all fits nowhere.
    await farm.t.runs.setPrintedS(runId, 3600);
    await ask('POST', '/api/printers/plate-cleared', { printers: [{ id: made.id }] });
  }

  beforeAll(async () => {
    spoolman = await new SimSpoolmanServer(catSpoolStock(5)).start();
    farm = await printFarm();
    await farm.t.createUser('tabby', 'purr-purr-purr', ['admin']);
    session = await farm.t.login('tabby', 'purr-purr-purr');
    await ask('POST', '/api/external-services', {
      type: 'spoolman',
      name: 'Shelf Spoolman',
      url: spoolman.url,
    });
    handleRole = (await farm.t.parts.get(farm.handle))?.roles[0]?.id ?? '';
    await ask('PUT', '/api/scheduler/mode', { mode: 'on' });
  });

  afterAll(async () => {
    await farm?.close();
    await spoolman?.close();
  });

  it('passes over another material without a colour rule, and takes the next plate that fits', async () => {
    const whiskers = await printer('Whiskers', GREY_PETG);
    const pla = await plateFor('Wand handles for Whiskers', 'PLA', [BLACK]);
    await addRow(whiskers.id, pla.plateId, 4);
    await farm.t.farm.setMode(whiskers.id, 'auto');
    await until('a decision', async () => (await decisionOf(whiskers.id)) !== undefined);
    expect(await decisionOf(whiskers.id)).toMatchObject({
      kind: 'nothing',
      sentence: "Nothing in Whiskers's queues fits its PETG.",
    });
    expect(await openRun(whiskers.id)).toBeNull();

    const petg = await plateFor('Feather clips for Whiskers', 'PETG', [GREY]);
    await farm.t.farm.setMode(whiskers.id, 'manual');
    await addRow(whiskers.id, petg.plateId, 4);
    await farm.t.farm.setMode(whiskers.id, 'auto');
    await until('the start', async () => (await openRun(whiskers.id)) !== null);
    expect((await openRun(whiskers.id))?.versionId).toBe(petg.versionId);
  });

  it('passes over a row that asks for the other material, as before', async () => {
    const mittens = await printer('Mittens', GREY_PETG);
    const pla = await plateFor('Wand handles for Mittens', 'PLA', [BLACK]);
    const row = await addRow(mittens.id, pla.plateId, 4, ['PLA']);
    await farm.t.farm.setMode(mittens.id, 'auto');
    await until('a decision', async () => (await decisionOf(mittens.id)) !== undefined);
    expect((await decisionOf(mittens.id)).kind).toBe('nothing');
    expect(await openRun(mittens.id)).toBeNull();

    // A start decided before the grey went on, by any scheduler, is dropped at the last check.
    const check = playerCheck({
      ...farm.t,
      spoolman: { spools: async () => [], filaments: async () => [] },
      blocks: { featureOn: () => false } as never,
      holds: () => false,
    } as never);
    const decided = {
      printerId: mittens.id,
      rowId: row.id,
      plateId: pla.plateId,
      versionId: pla.versionId,
      printAt: farm.t.clock.now(),
      endsAt: farm.t.clock.now(),
    };
    expect(await check(decided as never)).toEqual({ ok: false, reason: 'other_material' });
  });

  it('waits with an unlinked filament of the material, links it on request and asks no more', async () => {
    const socks = await printer('Socks', PINK_PLA);
    const { plateId, profileId } = await plateFor('Wand handles for Socks', 'PLA', [BLACK]);
    await addRow(socks.id, plateId, 8);
    await farm.t.farm.setMode(socks.id, 'auto');
    await until('the wait', async () => (await decisionOf(socks.id))?.outcome === 'waiting');
    const { start } = await decisionOf(socks.id);
    expect(start.awaitsConfirmation).toEqual(['filament_not_linked']);
    expect(start.unmappedSlots).toEqual([]);
    expect(start.notLinkedSlots).toEqual([
      {
        slot: 0,
        tool: null,
        filamentProfileId: profileId,
        filamentProfileName: 'Wand handles for Socks PLA',
        filamentId: PINK,
        filamentName: 'Whisker Works Cat PLA Pink',
      },
    ]);
    expect(await openRun(socks.id)).toBeNull();

    const other = { filamentProfileId: farm.pla, filamentIds: [PINK] };
    expect((await confirm(socks.id, { links: [other] })).statusCode).toBe(400);
    const saved = await confirm(socks.id, { saveCompatibility: true });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().linked).toEqual([
      {
        slot: 0,
        filamentProfileId: profileId,
        filamentId: PINK,
        filamentName: 'Whisker Works Cat PLA Pink',
      },
    ]);
    expect((await farm.t.colours.getProfile(profileId))?.filamentIds.sort()).toEqual([BLACK, PINK]);
    await until('the start', async () => (await openRun(socks.id)) !== null);

    const first = (await openRun(socks.id))?.id;
    await finish(socks);
    await until('the next start', async () => {
      const run = await openRun(socks.id);
      return run !== null && run.id !== first;
    });
  });

  it('links the filament a person named for the profile', async () => {
    const luna = await printer('Luna', PINK_PLA);
    const { plateId, profileId } = await plateFor('Wand handles for Luna', 'PLA', [BLACK]);
    await addRow(luna.id, plateId, 4);
    await farm.t.farm.setMode(luna.id, 'auto');
    await until('the wait', async () => (await decisionOf(luna.id))?.outcome === 'waiting');
    const links = [{ filamentProfileId: profileId, filamentIds: [PINK] }];
    const saved = await confirm(luna.id, { links });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().linked).toMatchObject([{ slot: 0, filamentId: PINK }]);
    expect((await farm.t.colours.getProfile(profileId))?.filamentIds.sort()).toEqual([BLACK, PINK]);
    await until('the start', async () => (await openRun(luna.id)) !== null);
  });

  it('a press on what the start was before another spool went on links and starts nothing', async () => {
    const oscar = await printer('Oscar', PINK_PLA);
    const { plateId, profileId } = await plateFor('Wand handles for Oscar', 'PLA', [BLACK]);
    await addRow(oscar.id, plateId, 4);
    await farm.t.farm.setMode(oscar.id, 'auto');
    await until('the wait', async () => (await decisionOf(oscar.id))?.outcome === 'waiting');
    const pink = (await decisionOf(oscar.id)).start;
    expect(pink.notLinkedSlots[0].filamentId).toBe(PINK);

    oscar.sim.setActiveSpool(PLAIN_PLA);
    await until('the other spool', () => farm.t.farm.view(oscar.id)?.spool?.filamentId === PLAIN);
    // The first press comes before the scheduler has seen the spool, the second after.
    for (const body of [{}, { waitId: pink.waitId }]) {
      const stale = await confirm(oscar.id, { saveCompatibility: true, ...body });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().code).toBe('start_changed');
      expect((await decisionOf(oscar.id)).start.notLinkedSlots[0].filamentId).toBe(PLAIN);
    }
    expect((await farm.t.colours.getProfile(profileId))?.filamentIds).toEqual([BLACK]);
    expect(await openRun(oscar.id)).toBeNull();

    const { waitId } = (await decisionOf(oscar.id)).start;
    const fresh = await confirm(oscar.id, { saveCompatibility: true, waitId });
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(fresh.json().linked).toMatchObject([{ filamentId: PLAIN }]);
    await until('the start', async () => (await openRun(oscar.id)) !== null);
  });

  it('links every filament named for one profile, as two heads with that profile ask', async () => {
    const felix = await printer('Felix', PINK_PLA);
    const { plateId, profileId } = await plateFor('Wand handles for Felix', 'PLA', [BLACK]);
    await addRow(felix.id, plateId, 4);
    await farm.t.farm.setMode(felix.id, 'auto');
    await until('the wait', async () => (await decisionOf(felix.id))?.outcome === 'waiting');
    const links = [PINK, PLAIN].map((id) => ({ filamentProfileId: profileId, filamentIds: [id] }));
    const saved = await confirm(felix.id, { links });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().linked.map((one: { filamentId: string }) => one.filamentId)).toEqual([
      PINK,
      PLAIN,
    ]);
    expect((await farm.t.colours.getProfile(profileId))?.filamentIds.sort()).toEqual([
      BLACK,
      PINK,
      PLAIN,
    ]);
  });

  it('a start confirmed for this time only links nothing, and the next plate waits again', async () => {
    const nala = await printer('Nala', PINK_PLA);
    const { plateId, profileId } = await plateFor('Wand handles for Nala', 'PLA', [BLACK]);
    await addRow(nala.id, plateId, 8);
    await farm.t.farm.setMode(nala.id, 'auto');
    await until('the wait', async () => (await decisionOf(nala.id))?.outcome === 'waiting');
    expect((await confirm(nala.id)).json().linked).toEqual([]);
    await until('the start', async () => (await openRun(nala.id)) !== null);
    expect((await farm.t.colours.getProfile(profileId))?.filamentIds).toEqual([BLACK]);

    await finish(nala);
    await until('the next wait', async () => (await decisionOf(nala.id))?.outcome === 'waiting');
    expect((await decisionOf(nala.id)).start.awaitsConfirmation).toEqual(['filament_not_linked']);
  });

  it('prints the rest of the queue past a plate whose filament nobody linked, and lists the plate', async () => {
    const waiting = async () =>
      (await ask('GET', '/api/scheduler/waiting-plates'))
        .json()
        .plates.filter((one: { plate: { id: string } }) => one.plate.id === unknown.plateId);
    const bella = await printer('Bella', PINK_PLA);
    const unknown = await plateFor('Wand handles for Bella', 'PLA', []);
    const known = await plateFor('Feather clips for Bella', 'PLA', [PINK]);
    // A new row goes first in its group, so the plate that waits is ahead of the other.
    await addRow(bella.id, known.plateId, 8);
    const row = await addRow(bella.id, unknown.plateId, 4);
    await farm.t.farm.setMode(bella.id, 'auto');
    await until('the start', async () => (await openRun(bella.id)) !== null);
    expect((await openRun(bella.id))?.versionId).toBe(known.versionId);
    // The plate is listed while the printer prints something else.
    expect(await waiting()).toEqual([
      {
        queue: expect.objectContaining({ preset: 'manual' }),
        rowId: row.id,
        order: null,
        plate: { id: unknown.plateId, name: 'Wand handles for Bella' },
        profiles: [
          {
            id: unknown.profileId,
            name: 'Wand handles for Bella PLA',
            why: 'filament_unmapped',
            loaded: [],
          },
        ],
        printers: [{ id: bella.id, name: 'Bella' }],
      },
    ]);

    // Linked meanwhile, it takes its own place in the queue: the first one.
    await farm.t.colours.linkProfile(unknown.profileId, [PINK]);
    expect(await waiting()).toEqual([]);
    await finish(bella);
    await until('the plate that waited', async () => {
      const run = await openRun(bella.id);
      return run?.versionId === unknown.versionId;
    });
  });

  it('waits for a person only once nothing else is left, and names no plate while starts are off', async () => {
    const coco = await printer('Coco', PINK_PLA);
    const unknown = await plateFor('Wand handles for Coco', 'PLA', []);
    const known = await plateFor('Feather clips for Coco', 'PLA', [PINK]);
    await addRow(coco.id, known.plateId, 4);
    await addRow(coco.id, unknown.plateId, 4);
    await farm.t.farm.setMode(coco.id, 'auto');
    await until('the start', async () => (await openRun(coco.id)) !== null);
    expect((await openRun(coco.id))?.versionId).toBe(known.versionId);
    await finish(coco);
    await until('the wait', async () => (await decisionOf(coco.id))?.outcome === 'waiting');
    expect((await decisionOf(coco.id)).start).toMatchObject({
      plateId: unknown.plateId,
      awaitsConfirmation: ['filament_unmapped'],
    });
    expect((await confirm(coco.id)).statusCode).toBe(200);
    await until('the confirmed start', async () => (await openRun(coco.id)) !== null);
    expect((await openRun(coco.id))?.versionId).toBe(unknown.versionId);

    await ask('PUT', '/api/scheduler/mode', { mode: 'off' });
    expect((await ask('GET', '/api/scheduler/waiting-plates')).json()).toEqual({ plates: [] });
    await ask('PUT', '/api/scheduler/mode', { mode: 'on' });
  });

  it('leaves the plate it waits with for one that needs nobody', async () => {
    const pixel = await printer('Pixel', PINK_PLA);
    const unknown = await plateFor('Wand handles for Pixel', 'PLA', []);
    await addRow(pixel.id, unknown.plateId, 4);
    await farm.t.farm.setMode(pixel.id, 'auto');
    await until('the wait', async () => (await decisionOf(pixel.id))?.outcome === 'waiting');
    const known = await plateFor('Feather clips for Pixel', 'PLA', [PINK]);
    const { own } = await farm.t.queues.forPrinter(pixel.id);
    const added = await ask(
      'POST',
      `/api/queues/${own.find((queue) => queue.preset === 'manual')?.id}/rows`,
      { plateIds: [known.plateId], targets: { [farm.handle]: 4 }, rules: {}, group: { newAt: 2 } },
    );
    expect(added.statusCode, added.body).toBe(201);
    await until('the start', async () => (await openRun(pixel.id)) !== null);
    expect((await openRun(pixel.id))?.versionId).toBe(known.versionId);
  });
});
