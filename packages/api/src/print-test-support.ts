import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import {
  createGcodeReader,
  type PrinterView,
  rectangleBed,
  type SchedulerPlate,
  type UploadProposal,
  uploadAnalysis,
} from '@plastic-barrel/core';
import { GCODE_KIND } from '@plastic-barrel/db';
import { MoonrakerSim, type SimFiles } from '@plastic-barrel/moonraker-sim';
import { MoonrakerDispatcher } from './dispatcher.ts';
import { HeatWatch } from './heat-watch.ts';
import { PrinterFileService } from './printer-files.ts';
import { createTestApp, SERVICE_FILES_OFF, type TestApp, type TestAppOptions } from './test-app.ts';

export async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  tries = 400,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function fixture(name: string): Buffer {
  return readFileSync(new URL(`../../core/src/printing/fixtures/${name}`, import.meta.url));
}

/** A test server with one printer profile, ready for simulated printers and plates. */
export interface PrintFarm {
  t: TestApp;
  catTower: string;
  handle: string;
  pla: string;
  sims: MoonrakerSim[];
  /** Adds a printer on a simulator of its own, with `files` as its folder; resolves once Klipper is ready. */
  addPrinter(
    name: string,
    change?: Record<string, unknown>,
    files?: SimFiles,
    /** Shapes the simulator before the manager first connects to it. */
    prepare?: (sim: MoonrakerSim) => void,
    /** What the simulator starts with, such as its Spoolman. */
    simOptions?: Parameters<typeof MoonrakerSim.start>[0],
  ): Promise<{ id: string; sim: MoonrakerSim }>;
  /** A plate with one version whose marked file holds `bytes`. */
  plateOf(name: string, bytes?: Buffer, bedTempC?: number): Promise<SchedulerPlate>;
  /**
   * A one-off upload of `bytes` named `name`, with the farm's reading of the file and the profile
   * "Cat Tower 0.4" unless `proposal` says otherwise; resolves with its id.
   */
  oneOffOf(name: string, bytes?: Buffer, proposal?: Partial<UploadProposal>): Promise<string>;
  /** A next version of the plate with a marked file, told to the distributions as an upload would. */
  versionAdded(plateId: string, bytes?: Buffer): Promise<string>;
  /**
   * Resolves once the farm publishes a view of the printer that passes `check`; call it before the
   * change. The farm's view changes before it tells its hooks, so a test that moves a fake clock
   * waits for this rather than for the view: every service that taps `printerUpdated` has then
   * heard the change.
   */
  published(printerId: string, check: (view: PrinterView) => boolean): Promise<void>;
  services(writesAllowed?: (printerId: string) => Promise<boolean>): {
    files: PrinterFileService;
    dispatcher: MoonrakerDispatcher;
    /** Records and follows the dispatcher's heater commands. */
    heat: HeatWatch;
  };
  close(): Promise<void>;
}

/**
 * A test server with simulated printers. Every service file is on in a real farm until it is
 * switched off; here they are off unless `serviceFiles` says otherwise, so a printer's folder holds
 * only what a test puts there.
 */
export async function printFarm(
  options: TestAppOptions = {},
  extra: { serviceFiles?: 'default' } = {},
): Promise<PrintFarm> {
  const t = await createTestApp(options);
  const sims: MoonrakerSim[] = [];
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const tower = await t.models.createModel({ vendor: 'Whisker Works', name: 'Cat Tower', bed });
  const { id: catTower } = await t.models.createProfile({
    modelId: tower.id,
    name: 'Cat Tower 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  const { id: handle } = await t.parts.create('Wand handle');
  const { id: pla } = await t.colours.createProfile({
    name: 'Cat PLA Black',
    printerProfileId: catTower,
    material: 'PLA',
  });
  await t.settings.setFarm(
    {
      printerPathTemplate: '{plate}',
      ...(extra.serviceFiles === 'default' ? {} : SERVICE_FILES_OFF),
    },
    t.clock.now(),
  );
  const waiters = new Set<{
    printerId: string;
    check: (view: PrinterView) => boolean;
    done: () => void;
  }>();
  t.hooks.printerUpdated.tapPromise('print-test-published', async (view) => {
    for (const waiter of waiters) {
      if (waiter.printerId !== view.id || !waiter.check(view)) continue;
      waiters.delete(waiter);
      waiter.done();
    }
  });
  return {
    t,
    catTower,
    handle,
    pla,
    sims,
    published(printerId, check) {
      return new Promise((done) => waiters.add({ printerId, check, done }));
    },
    async addPrinter(name, change = {}, files = undefined, prepare = () => {}, simOptions = {}) {
      const sim = await MoonrakerSim.start({
        apiKey: 'cat-key',
        ...simOptions,
        ...(files === undefined ? {} : { files }),
      });
      sims.push(sim);
      prepare(sim);
      const { id } = await t.printers.create({
        name,
        adapter: 'moonraker',
        baseUrl: sim.url,
        apiKey: 'cat-key',
        profileId: catTower,
        ...change,
      });
      await t.farm.reload(id);
      await until(`${name} ready`, () => t.farm.view(id)?.snapshot.klippy === 'ready');
      await t.farm.clearNeedsCheck([id], { userId: null, via: 'web' });
      return { id, sim };
    },
    async plateOf(name, bytes = fixture('orca-wand-handles-one-slot.gcode'), bedTempC = 60) {
      const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
      const plate = await t.plates.create({
        name,
        printerProfileId: catTower,
        requiredTags: [],
      });
      const version = await t.plates.addVersion(plate.id, {
        yields: { [handle]: 4 },
        slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
        bedTempC,
        durationS: 3600,
      });
      await t.bookStore.database.transaction().execute(async (trx) => {
        await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
      });
      return {
        id: plate.id,
        versionId: version.id,
        name,
        profileId: catTower,
        requiredTags: [],
        durationS: 3600,
        historyS: null,
        hassle: 'normal',
        filamentG: 41.3,
        bedTempC,
        yields: { [handle]: 4 },
        slots: [
          { slot: 0, compatibleFilamentIds: null, material: 'PLA', filamentG: 41.3, feed: 'tool' },
        ],
        roles: [],
      };
    },
    async oneOffOf(name, bytes = fixture('orca-wand-handles-one-slot.gcode'), proposal = {}) {
      const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
      const reader = createGcodeReader();
      for (const line of bytes.toString('utf8').split('\n')) reader.line(line);
      const created = await t.uploads.create({
        originalName: name,
        source: 'browser',
        sentBy: null,
        slicerEndpointId: null,
        sha256: stored.sha256,
        thumbnailSha256: null,
        printRequested: false,
        analysis: uploadAnalysis(reader.finish()),
        proposal: {
          profileId: catTower,
          plateId: null,
          newPlateName: name,
          objectMap: [],
          mismatch: null,
          ...proposal,
        },
        reasons: [],
      });
      await t.uploads.makeOneOff(created.id, null);
      return created.id;
    },
    async versionAdded(plateId, bytes = Buffer.from('G1 X3\n')) {
      const stored = await t.files.put(Readable.from([bytes]), GCODE_KIND);
      const version = await t.plates.addVersion(plateId, {
        yields: { [handle]: 4 },
        slots: [{ slot: 0, filamentProfileId: pla, grams: 41.3 }],
        bedTempC: 60,
        durationS: 3600,
      });
      await t.bookStore.database.transaction().execute(async (trx) => {
        await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
      });
      await t.distributionService.versionAdded(version.id);
      return version.id;
    },
    services(writesAllowed = async () => true) {
      const files = new PrinterFileService({
        ...t,
        adapters: (id) => t.farm.adapter(id),
        writesAllowed,
      });
      const onHookError = (error: unknown) => {
        throw error;
      };
      const heat = new HeatWatch({ ...t, onHookError });
      void heat.start();
      const dispatcher = new MoonrakerDispatcher({
        ...t,
        files,
        writesAllowed,
        schedule: t.lightSchedule,
        heat,
        onHookError,
      });
      return { files, dispatcher, heat };
    },
    async close() {
      await t.close();
      await Promise.all(sims.map((sim) => sim.stop()));
    },
  };
}
