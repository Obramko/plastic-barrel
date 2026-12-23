import {
  createFarmHooks,
  type DensityCorrection,
  FakeClock,
  type PrinterDensityOf,
  type PrinterView,
  type SpoolmanFilament,
  type SpoolmanStockSpool,
  type SpoolWeightRecord,
} from '@plastic-barrel/core';
import { SpoolWeights } from './spool-weights.ts';
import type { SpoolmanClient } from './spoolman-client.ts';
import { createSpoolmanDirectory } from './spoolman-directory.ts';
import { weighedDirectory } from './weighed-directory.ts';

export interface FakeSpool {
  filamentId: string;
  wholeG: number;
  usedG: number;
  registeredAt: Date;
  archived: boolean;
  firstUsedAt: Date | null;
  lastUsedAt: Date | null;
}

const NAMES: Record<string, string> = { whiskers: 'Whiskers', tom: 'Tom', luna: 'Luna' };

/**
 * A farm of Whiskers, Tom and Luna with a Spoolman of its own, for tests of what the farm knows about
 * the weight of spools. Green catnip PETG (filament 7) has 1.213 in Spoolman, 1.256 on Whiskers and
 * 1.219 on Tom; Luna has no density of its own.
 */
export function spoolFarm() {
  const clock = new FakeClock(new Date('2026-12-20T08:00:00Z'));
  const hooks = createFarmHooks();
  const spools = new Map<string, FakeSpool>();
  const filaments: SpoolmanFilament[] = [
    {
      id: '7',
      name: 'Catnip PETG Green',
      vendor: 'Whisker Works',
      material: 'PETG',
      colourHex: '#33aa55',
      multiColourHexes: null,
      multiColourKind: null,
      density: 1.213,
      diameterMm: 1.75,
    },
  ];
  const state = {
    down: false,
    /** Spoolman takes the next write, and the answer is lost. */
    loseAnswer: false,
    writes: [] as Array<[string, number]>,
    archivedNow: [] as string[],
    densities: { whiskers: 1.256, tom: 1.219 } as Record<string, number> | null,
    corrections: [] as DensityCorrection[],
    errors: [] as unknown[],
  };
  const jobs = new Map<string, 'standby' | 'printing' | 'paused' | 'complete'>();
  const pauseCauses = new Map<string, string | null>();
  /** The spool on each printer, and every printer each spool stood on. */
  const loaded = new Map<string, string>();
  const stood = new Map<string, Set<string>>();
  const left: Array<{ id: string; printer: string; at: Date }> = [];
  const offline = new Set<string>();
  const records = new Map<string, SpoolWeightRecord>();

  const stockSpool = (id: string, spool: FakeSpool): SpoolmanStockSpool => ({
    id,
    filamentId: spool.filamentId,
    remainingG: Math.max(0, spool.wholeG - spool.usedG),
    usedG: spool.usedG,
    wholeG: spool.wholeG,
    firstUsedAt: spool.firstUsedAt,
    lastUsedAt: spool.lastUsedAt,
    registeredAt: spool.registeredAt,
    comment: null,
  });
  const answer = () => {
    if (state.down) throw new Error('Spoolman did not answer in time');
  };
  const one = (id: string): FakeSpool => {
    const spool = spools.get(id);
    if (spool === undefined) throw new Error('Spoolman answered 404');
    return spool;
  };
  const client: SpoolmanClient = {
    info: async () => ({ version: '0.22.1' }),
    async filaments() {
      answer();
      return structuredClone(filaments);
    },
    async spools() {
      answer();
      return [...spools]
        .filter(([, spool]) => !spool.archived)
        .map(([id, spool]) => stockSpool(id, spool));
    },
    async archivedSpools() {
      answer();
      return [];
    },
    async spool(id) {
      answer();
      return { ...stockSpool(id, one(id)), archived: one(id).archived };
    },
    async setFilamentDensity(id, density) {
      answer();
      for (const filament of filaments) if (filament.id === id) filament.density = density;
    },
    async setSpoolUsed(id, usedG) {
      answer();
      one(id).usedG = usedG;
      state.writes.push([id, usedG]);
      if (state.loseAnswer) {
        state.loseAnswer = false;
        throw new Error('Spoolman did not answer in time');
      }
      return stockSpool(id, one(id));
    },
    async archiveSpool(id) {
      answer();
      one(id).archived = true;
      state.archivedNow.push(id);
    },
  };
  const raw = createSpoolmanDirectory({
    spoolman: async () => ({ url: 'http://spoolman.local', username: null, password: null }),
    connect: () => client,
    clock,
  });
  const store = {
    all: async () => structuredClone(records),
    put: async (changed: readonly SpoolWeightRecord[]) => {
      for (const record of changed) records.set(record.spoolId, structuredClone(record));
    },
  };
  const history = {
    printersBySpool: async () => new Map([...stood].map(([id, on]) => [id, [...on]])),
    async holders(leftSince?: Date) {
      const holders = new Map<string, string[]>();
      const add = (id: string, printer: string) => {
        const on = holders.get(id) ?? [];
        if (!on.includes(printer)) holders.set(id, [...on, printer]);
      };
      for (const [printer, id] of loaded) add(id, printer);
      for (const { id, printer, at } of left) {
        if (leftSince !== undefined && at.getTime() > leftSince.getTime()) add(id, printer);
      }
      return holders;
    },
    isLoaded: async (id: string) => [...loaded.values()].includes(id),
  };
  const view = (id: string): PrinterView | null => {
    if (NAMES[id] === undefined) return null;
    const job = jobs.get(id) ?? 'standby';
    const spoolId = loaded.get(id);
    return {
      id,
      name: NAMES[id],
      state: offline.has(id) ? 'offline' : job === 'printing' || job === 'paused' ? job : 'idle',
      tools: [],
      spool:
        spoolId === undefined
          ? null
          : {
              id: spoolId,
              filamentId: one(spoolId).filamentId,
              material: 'PETG',
              source: 'spoolman',
            },
      pauseCause: pauseCauses.get(id) ?? null,
      snapshot: { job: { state: job, pauseCause: null }, activeTool: null },
    } as unknown as PrinterView;
  };
  const densities = {
    async densityOf(): Promise<PrinterDensityOf | null> {
      const own = state.densities;
      if (own === null) return null;
      return (printerId, filamentId) => (filamentId === '7' ? (own[printerId] ?? null) : null);
    },
  };
  const newWeights = () =>
    new SpoolWeights({
      farm: { view },
      hooks,
      store,
      history,
      corrections: { list: async () => state.corrections },
      densities,
      spoolman: raw,
      clock,
      onError: (error) => state.errors.push(error),
    });

  const farm = {
    clock,
    hooks,
    state,
    spools,
    filaments,
    records,
    densities,
    /** The Spoolman client under the directory; a test may replace its methods. */
    client,
    raw,
    history,
    view,
    store,
    weights: newWeights(),
    /** A new spool on the shelf. */
    add(id: string, spool: Partial<FakeSpool> = {}) {
      spools.set(id, {
        filamentId: '7',
        wholeG: 3000,
        usedG: 0,
        registeredAt: new Date('2026-12-01T08:00:00Z'),
        archived: false,
        firstUsedAt: null,
        lastUsedAt: null,
        ...spool,
      });
    },
    /** Says that a spool stands on a printer since before the test. */
    stands(id: string, printer: string) {
      loaded.set(printer, id);
      stood.set(id, new Set([...(stood.get(id) ?? []), printer]));
    },
    /** Says that a spool stood on a printer once. */
    stoodOn(id: string, printer: string) {
      stood.set(id, new Set([...(stood.get(id) ?? []), printer]));
    },
    async job(
      printer: string,
      job: 'standby' | 'printing' | 'paused' | 'complete',
      cause?: string,
    ) {
      jobs.set(printer, job);
      pauseCauses.set(printer, cause ?? null);
      const now = view(printer);
      if (now !== null) await hooks.printerUpdated.promise(now);
      await farm.weights.whenIdle();
    },
    /** Publishes the printer without a connection, as when the farm starts. */
    async disconnected(printer: string) {
      offline.add(printer);
      await farm.job(printer, 'standby');
      offline.delete(printer);
    },
    /** Ends a spool's stretch in the history alone: what hears of it has not run yet. */
    leavesHistory(printer: string) {
      const id = loaded.get(printer);
      if (id !== undefined) left.push({ id, printer, at: clock.now() });
      loaded.delete(printer);
    },
    /** Puts a spool on a printer in place of what it held; null takes it off. */
    async load(printer: string, id: string | null) {
      const before = loaded.get(printer);
      farm.leavesHistory(printer);
      if (id === null) loaded.delete(printer);
      else farm.stands(id, printer);
      const change = { printerId: printer, cause: 'picked' as const, at: clock.now() };
      if (before !== undefined) {
        await hooks.spoolsUnloaded.promise({ ...change, spoolIds: [before] });
      }
      if (id !== null) await hooks.spoolsLoaded.promise({ ...change, spoolIds: [id] });
      await farm.weights.whenIdle();
    },
    /** Uses grams of a spool as Spoolman counts them. */
    use(id: string, grams: number) {
      one(id).usedG += grams;
    },
    /** A print of `grams` on a printer, seen by the farm. */
    async print(printer: string, grams: number) {
      const id = loaded.get(printer);
      if (id === undefined) throw new Error(`${printer} has no spool`);
      await farm.job(printer, 'printing');
      clock.advance(3600_000);
      farm.use(id, grams);
      await farm.look();
      await farm.job(printer, 'complete');
    },
    /** The farm reads the list again, as it does every minute. */
    async look() {
      clock.advance(61_000);
      return farm.directory.spools();
    },
    /** What the farm says is left on a spool. */
    async left(id: string) {
      const spool = (await farm.directory.spools())?.find((candidate) => candidate.id === id);
      if (spool === undefined) throw new Error(`Spool ${id} is not listed`);
      return spool;
    },
    /** The manager starts again: everything it kept in memory is gone. */
    restart() {
      for (const hook of [
        hooks.printerUpdated,
        hooks.spoolsLoaded,
        hooks.spoolsUnloaded,
        hooks.notificationClosed,
      ]) {
        hook.taps.length = 0;
      }
      farm.weights = newWeights();
      farm.weights.start();
      farm.directory = weighedDirectory(raw, farm.weights, store);
    },
    directory: raw,
  };
  farm.restart();
  return farm;
}
