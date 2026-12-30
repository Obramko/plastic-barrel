import { describe, expect, it, vi } from 'vitest';
import {
  type AdapterEvent,
  type Capability,
  emptySnapshot,
  type PrinterAdapter,
  type SpoolIdentity,
  type SpoolmanSpool,
} from './adapter.ts';
import type { BedMeasurement, BedMeshReading } from './bed-level.ts';
import type { Announcement } from './blocks/model.ts';
import type { Camera, FarmWebcam } from './camera.ts';
import { FakeClock } from './clock.ts';
import type { RepeatNote } from './eta.ts';
import {
  type EventTiming,
  FarmRuntime,
  type FarmStore,
  type HoldChanges,
  type LatestBedMeasurements,
  type ManagerStop,
  type ManualFilament,
  PlateInUseError,
  PrinterBusyError,
  type StoredPrinter,
  type StoredRuntime,
  type UntrackedFilament,
} from './farm.ts';
import type { Actor, FarmAction, NewFarmAction } from './farm-action.ts';
import {
  type OpenWarning,
  OVERHEAT_CONFIRM_S,
  type PrinterLogEvent,
  type PrinterLogStretch,
  type PrinterWarning,
  WARNING_QUIET_S,
  type WarningRevision,
} from './health.ts';
import { type ClearingHold, HoldRuleError } from './hold.ts';
import { createFarmHooks, type FarmNotification, type PrinterView } from './hooks.ts';
import { emptyHostInfo, type HostInfo, type PrinterFile, PrinterFileError } from './host.ts';
import { OUTAGE_WINDOW_MS } from './link-outage.ts';
import type { Location } from './location.ts';
import { CLOSING_KINDS, type CloseReason } from './notification-closing.ts';
import type { OnMyWay, OnMyWayEnd } from './on-my-way.ts';
import type {
  CurrentPause,
  JobState,
  PauseCause,
  PrinterSnapshot,
  PrinterTrail,
} from './printer.ts';
import type { ClearOutcome } from './printing/outcome.ts';
import type { ServiceAction } from './printing/service-files.ts';
import type {
  SpoolmanDirectory,
  SpoolmanFilament,
  SpoolmanStockSpool,
} from './production/spoolman.ts';
import { NO_OVERRIDES } from './settings.ts';
import type { LoadedSpool, SpoolChangeCause } from './spool-history.ts';
import { spoolLabelFactsOf, spoolmanWeightOf } from './spools.ts';
import type { StoredTool } from './tool-spools.ts';
import { nextVisits } from './visit.ts';

/** An action in the app by nobody known. */
const WEB: Actor = { userId: null, via: 'web' };

class FakeAdapter implements PrinterAdapter {
  started = false;
  stopped = false;
  host: HostInfo = { ...emptyHostInfo(), hostname: 'mittens' };
  files = new Map<string, string>([['printer.cfg', '[printer]\n']]);
  /** Left out until a test gives an answer, as for a printer that keeps no trail. */
  declare trail?: () => Promise<PrinterTrail>;
  trailAsked = 0;
  set trailAnswer(answer: PrinterTrail) {
    this.trail = async () => {
      this.trailAsked++;
      return answer;
    };
  }
  hostInfo(): HostInfo {
    return this.host;
  }
  async configFiles(): Promise<PrinterFile[]> {
    return [...this.files].map(([path, content]) => ({
      path,
      sizeBytes: content.length,
      modifiedAt: new Date('2026-10-25T12:00:00Z'),
    }));
  }
  async readConfigFile(path: string, maxBytes: number): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new PrinterFileError('not_found', path);
    if (content.length > maxBytes) throw new PrinterFileError('too_large', path);
    return content;
  }
  async logEnd(maxBytes: number): Promise<string> {
    return 'mew\n'.slice(-maxBytes);
  }
  async bedMesh(): Promise<BedMeshReading | null> {
    return null;
  }
  /** The spools of the active spool's filament in the printer's Spoolman, as it lists them. */
  spoolmanSpools: SpoolmanSpool[] = [];
  /** The spools made active through `setSpool`, in order. */
  boundSpools: string[] = [];
  spoolmanDown = false;
  async sameFilamentSpools(): Promise<SpoolmanSpool[]> {
    if (this.spoolmanDown) throw new Error('Spoolman is not reachable');
    return this.spoolmanSpools;
  }
  async setSpool(spoolId: string): Promise<void> {
    if (this.spoolmanDown) throw new Error('Spoolman is not reachable');
    this.boundSpools.push(spoolId);
  }
  /** The spools of the printer's Spoolman by id, as it identifies them. */
  spoolIdentities = new Map<string, SpoolIdentity>();
  /** How many times the printer's active spool was cleared. */
  clearedSpools = 0;
  async clearSpool(): Promise<void> {
    if (this.spoolmanDown) throw new Error('Spoolman is not reachable');
    this.clearedSpools += 1;
  }
  /** The spool of each tool its macros keep; empty for a printer without tool macros. */
  toolSpoolMap: Record<number, string | null> = {};
  /** Whether reading the tool macros fails, as with a printer that does not answer. */
  toolSpoolsDown = false;
  async toolSpools(): Promise<Record<number, string | null>> {
    if (this.toolSpoolsDown) throw new Error('The printer did not answer');
    return { ...this.toolSpoolMap };
  }
  /** The tools whose macros have no place for a spool, and those that keep the one they have. */
  toolsWithoutSpool = new Set<number>();
  toolsKeepingSpool = new Set<number>();
  /** What `setToolSpool` was asked, in order. */
  setTools: Array<[number, string | null]> = [];
  async setToolSpool(tool: number, spoolId: string | null): Promise<Record<number, string | null>> {
    if (this.toolSpoolsDown) throw new Error('The printer did not answer');
    this.setTools.push([tool, spoolId]);
    const holds = !this.toolsWithoutSpool.has(tool) && !this.toolsKeepingSpool.has(tool);
    if (holds) this.toolSpoolMap[tool] = spoolId;
    return { ...this.toolSpoolMap };
  }
  /** The spool ids asked through `spoolmanSpool`, in order. */
  askedSpools: string[] = [];
  async spoolmanSpool(spoolId: string): Promise<SpoolIdentity | null> {
    if (this.spoolmanDown) throw new Error('Spoolman is not reachable');
    this.askedSpools.push(spoolId);
    return this.spoolIdentities.get(spoolId) ?? null;
  }
  #listeners = new Set<(event: AdapterEvent) => void>();
  start(): void {
    this.started = true;
  }
  async stop(): Promise<void> {
    this.stopped = true;
  }
  subscribe(listener: (event: AdapterEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  push(snapshot: PrinterSnapshot): void {
    this.emit({ type: 'snapshot', snapshot });
  }
  emit(event: AdapterEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}

class MemoryStore implements FarmStore {
  printers: StoredPrinter[] = [];
  saved = new Map<string, StoredRuntime>();
  notifications: FarmNotification[] = [];
  previousRunUnclean = false;
  stoppedCleanly = false;
  /** What the last clean stop kept; taken, and so forgotten, by the next start. */
  lastStop: ManagerStop | null = null;
  /** The last visit of each location, by location id. */
  visits = new Map<string, Date>();
  holds: Array<ClearingHold & { endedAt: Date | null; endedBy: string | null }> = [];

  async listPrinters(): Promise<StoredPrinter[]> {
    return this.printers.map((printer) => ({ ...printer, ...(this.saved.get(printer.id) ?? {}) }));
  }
  async getSecret(): Promise<string | null> {
    return null;
  }
  async saveRuntime(id: string, runtime: StoredRuntime): Promise<void> {
    this.saved.set(id, runtime);
  }
  async markRunning(): Promise<boolean> {
    return this.previousRunUnclean;
  }
  async markStopped(stop: ManagerStop): Promise<void> {
    this.stoppedCleanly = true;
    this.lastStop = stop;
  }
  async takeLastStop(): Promise<ManagerStop | null> {
    const stop = this.lastStop;
    this.lastStop = null;
    return stop;
  }
  /** The latest visit over all locations. */
  get lastVisit(): Date | null {
    const times = [...this.visits.values()].map((at) => at.getTime());
    return times.length === 0 ? null : new Date(Math.max(...times));
  }
  /** Sets the visit of the farm location. */
  set lastVisit(at: Date | null) {
    if (at === null) this.visits.delete(FARM.id);
    else this.visits.set(FARM.id, at);
  }
  async lastVisits(): Promise<Map<string, Date>> {
    return new Map(this.visits);
  }
  async saveLastVisitAt(locationId: string, at: Date): Promise<void> {
    this.visits.set(locationId, at);
  }
  /** The last print start of each location, by location id. */
  starts = new Map<string, Date>();
  async lastPrintStarts(): Promise<Map<string, Date>> {
    return new Map(this.starts);
  }
  async saveLastPrintStartAt(locationId: string, at: Date): Promise<void> {
    this.starts.set(locationId, at);
  }
  filaments = new Map<string, ManualFilament | null>();
  async saveManualFilament(printerId: string, filament: ManualFilament | null): Promise<void> {
    this.filaments.set(printerId, filament);
  }
  spoolmanSpools = new Map<string, string | null>();
  async saveSpoolmanSpool(printerId: string, spoolId: string | null): Promise<void> {
    this.spoolmanSpools.set(printerId, spoolId);
  }
  untracked = new Map<string, UntrackedFilament | null>();
  async saveUntracked(printerId: string, untracked: UntrackedFilament | null): Promise<void> {
    this.untracked.set(printerId, untracked);
  }
  tools = new Map<string, StoredTool[]>();
  async saveTools(printerId: string, tools: StoredTool[]): Promise<void> {
    this.tools.set(printerId, tools);
  }
  /** What `recordSpools` was told, in order. */
  spoolRecords: Array<{
    printerId: string;
    loaded: LoadedSpool[];
    at: Date;
    cause: SpoolChangeCause;
  }> = [];
  async recordSpools(
    printerId: string,
    loaded: LoadedSpool[],
    at: Date,
    cause: SpoolChangeCause,
  ): Promise<{ unloaded: string[]; loaded: string[] }> {
    this.spoolRecords.push({ printerId, loaded, at, cause });
    const unloaded: string[] = [];
    const put: string[] = [];
    for (const { tool, spool } of loaded) {
      const key = `${printerId}/${tool}`;
      const current = this.loadedSpools.get(key);
      const id = spool !== null && 'id' in spool ? spool.id : null;
      if (current !== undefined && current !== id) unloaded.push(current);
      if (id !== null && current !== id) put.push(id);
      if (id === null) this.loadedSpools.delete(key);
      else this.loadedSpools.set(key, id);
    }
    return { unloaded, loaded: put };
  }
  /** The spool on each `printerId/tool`, as `recordSpools` keeps it. */
  loadedSpools = new Map<string, string>();
  async openHold(): Promise<ClearingHold | null> {
    const open = this.holds.find((hold) => hold.endedAt === null);
    return open === undefined ? null : holdOf(open);
  }
  async startHold(hold: Omit<ClearingHold, 'id'>): Promise<ClearingHold> {
    const stored = { ...hold, id: `h${this.holds.length + 1}`, endedAt: null, endedBy: null };
    this.holds.push(stored);
    return holdOf(stored);
  }
  async changeHold(id: string, changes: HoldChanges): Promise<ClearingHold> {
    const stored = this.holds.find((hold) => hold.id === id);
    if (stored === undefined) throw new Error(`Unknown hold ${id}`);
    Object.assign(stored, changes);
    return holdOf(stored);
  }
  async endHold(id: string, ended: { endedAt: Date; endedBy: string | null }): Promise<void> {
    const stored = this.holds.find((hold) => hold.id === id);
    if (stored !== undefined) Object.assign(stored, ended);
  }
  ways: Array<
    OnMyWay & { endedAt: Date | null; endReason: OnMyWayEnd | null; remindsAgain: boolean }
  > = [];
  locations: Location[] = [
    { ...FARM, timeZone: null, isDefault: true, sort: 0, lastVisitAt: null },
    { ...ANNEX, timeZone: null, isDefault: false, sort: 1, lastVisitAt: null },
  ];
  async listLocations(): Promise<Location[]> {
    return this.locations;
  }
  async openOnMyWay(): Promise<OnMyWay[]> {
    return this.ways.filter((way) => way.endedAt === null).map(wayOf);
  }
  async lastMissedOnMyWayAt(): Promise<Map<string, Date>> {
    const missed = new Map<string, Date>();
    for (const way of this.ways) {
      if (way.endedAt === null || !way.remindsAgain) continue;
      const last = missed.get(way.locationId);
      if (last === undefined || way.endedAt > last) missed.set(way.locationId, way.endedAt);
    }
    return missed;
  }
  async startOnMyWay(way: Omit<OnMyWay, 'id'>): Promise<OnMyWay> {
    const stored = {
      ...way,
      id: `w${this.ways.length + 1}`,
      endedAt: null,
      endReason: null,
      remindsAgain: false,
    };
    this.ways.push(stored);
    return wayOf(stored);
  }
  async endOnMyWay(
    id: string,
    ended: { endedAt: Date; reason: OnMyWayEnd; remindsAgain: boolean },
  ): Promise<void> {
    const stored = this.ways.find((way) => way.id === id && way.endedAt === null);
    if (stored !== undefined) {
      Object.assign(stored, {
        endedAt: ended.endedAt,
        endReason: ended.reason,
        remindsAgain: ended.remindsAgain,
      });
    }
  }
  /** What `recordAction` recorded, in order. */
  actions: FarmAction[] = [];
  async recordAction(action: NewFarmAction): Promise<FarmAction> {
    const stored = { ...action, id: `act${this.actions.length + 1}`, runId: action.runId ?? null };
    this.actions.push(stored);
    return { ...stored };
  }
  async addNotification(notification: Omit<FarmNotification, 'id'>): Promise<FarmNotification> {
    const stored = { ...notification, id: `n${this.notifications.length + 1}` };
    this.notifications.push(stored);
    return { ...stored };
  }
  /** How many of the next `closeNotifications` calls fail. */
  failCloses = 0;
  async openNotifications(): Promise<FarmNotification[]> {
    return this.notifications
      .filter((n) => n.closedAt === null && CLOSING_KINDS.includes(n.kind))
      .map((n) => ({ ...n }));
  }
  async closeNotifications(ids: string[], reason: CloseReason, at: Date): Promise<string[]> {
    if (this.failCloses > 0) {
      this.failCloses -= 1;
      throw new Error('storage is down');
    }
    const closed = this.notifications.filter((n) => ids.includes(n.id) && n.closedAt === null);
    for (const n of closed) Object.assign(n, { closedAt: at, closedReason: reason });
    return closed.map((n) => n.id);
  }
  async correctClosing(id: string, reason: CloseReason): Promise<boolean> {
    const closed = this.notifications.find((n) => n.id === id && n.closedAt !== null);
    if (closed !== undefined) closed.closedReason = reason;
    return closed !== undefined;
  }
  log: Array<OpenWarning & { printerId: string; clearedAt: Date | null }> = [];
  events: Array<{
    printerId: string;
    condition: PrinterLogEvent;
    subject: string | null;
    raisedAt: Date;
    clearedAt: Date;
  }> = [];
  async addLogEvent(
    printerId: string,
    event: { condition: PrinterLogEvent; subject: string | null },
    raisedAt: Date,
    clearedAt: Date,
  ): Promise<void> {
    this.events.push({ printerId, ...event, raisedAt, clearedAt });
  }
  /** What the log was told of its stretches, in order: the subject it opened with, or `closed`. */
  stretches: Array<{ printerId: string; condition: PrinterLogStretch; now: string; at: Date }> = [];
  async setLogStretch(
    printerId: string,
    condition: PrinterLogStretch,
    open: { subject: string | null } | null,
    at: Date,
  ): Promise<void> {
    this.stretches.push({
      printerId,
      condition,
      now: open === null ? 'closed' : (open.subject ?? 'open'),
      at,
    });
  }
  async openWarnings(): Promise<Array<OpenWarning & { printerId: string }>> {
    return this.log.filter((entry) => entry.clearedAt === null);
  }
  async addWarning(printerId: string, warning: PrinterWarning, raisedAt: Date): Promise<string> {
    const id = `w${this.log.length + 1}`;
    this.log.push({ ...warning, id, printerId, raisedAt, clearedAt: null });
    return id;
  }
  async clearWarning(id: string, clearedAt: Date): Promise<void> {
    const entry = this.log.find((candidate) => candidate.id === id);
    if (entry !== undefined) entry.clearedAt = clearedAt;
  }
  async reviseWarning(id: string, change: WarningRevision): Promise<void> {
    const entry = this.log.find((candidate) => candidate.id === id);
    if (entry !== undefined && entry.clearedAt === null) Object.assign(entry, change);
  }
  bedMeasurements: BedMeasurement[] = [];
  async addBedMeasurement(measurement: Omit<BedMeasurement, 'id'>): Promise<string> {
    const id = `m${this.bedMeasurements.length + 1}`;
    this.bedMeasurements.push({ ...measurement, id });
    return id;
  }
  async latestBedMeasurements(printerId: string): Promise<LatestBedMeasurements> {
    const mine = this.bedMeasurements.filter((m) => m.printerId === printerId).reverse();
    return {
      quick: mine.find((m) => m.kind === 'quick') ?? null,
      controlled: mine.find((m) => m.kind === 'controlled') ?? null,
      done: {
        quick: mine.find((m) => m.kind === 'quick' && m.outcome === 'done') ?? null,
        controlled: mine.find((m) => m.kind === 'controlled' && m.outcome === 'done') ?? null,
      },
    };
  }
}

function holdOf(stored: ClearingHold): ClearingHold {
  return {
    id: stored.id,
    note: stored.note,
    setById: stored.setById,
    setBy: stored.setBy,
    startedAt: stored.startedAt,
    endsAt: stored.endsAt,
    announce: stored.announce,
  };
}

function wayOf(stored: OnMyWay): OnMyWay {
  return {
    id: stored.id,
    locationId: stored.locationId,
    userId: stored.userId,
    username: stored.username,
    since: stored.since,
    until: stored.until,
    via: stored.via,
  };
}

/** The location a printer is in unless a test says otherwise. */
const FARM = { id: 'farm', name: 'Farm' };
const ANNEX = { id: 'annex', name: 'Annex' };

function printer(id: string, overrides: Partial<StoredPrinter> = {}): StoredPrinter {
  return {
    id,
    name: `cat-${id}`,
    adapter: 'moonraker',
    baseUrl: `http://${id}.local`,
    tags: [],
    manualFilament: null,
    spoolmanSpoolId: null,
    place: null,
    location: FARM,
    power: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    everConnected: false,
    plateCleared: true,
    lastJobState: null,
    lastJobFile: null,
    lastKlippy: null,
    finishedAt: null,
    pause: null,
    manualBy: null,
    lastControlAt: null,
    restartAfterPrint: null,
    filamentOut: false,
    overrides: NO_OVERRIDES,
    ...overrides,
  };
}

function online(job: JobState = 'standby'): PrinterSnapshot {
  const snapshot = emptySnapshot('online');
  return { ...snapshot, klippy: 'ready', job: { ...snapshot.job, state: job } };
}

/**
 * A printer the manager latched at an earlier restart and nobody has checked yet: a later restart
 * or reconnect changes nothing, so tests about other things are not drowned in latches. A print
 * start clears it (spec 4.1.4).
 */
const awaitingCheck: Partial<StoredPrinter> = {
  everConnected: true,
  needsCheck: { reason: 'restart' },
};

/** The fake adapter the farm started for a printer. */
function fakeAdapter(adapters: Map<string, FakeAdapter>, id: string): FakeAdapter {
  const adapter = adapters.get(id);
  if (adapter === undefined) throw new Error(`No adapter for ${id}`);
  return adapter;
}

async function setup(
  printers: StoredPrinter[],
  configure?: (store: MemoryStore) => void,
  /** What the server sets up before the farm starts, such as its Spoolman. */
  beforeStart?: (farm: FarmRuntime) => void,
) {
  const store = new MemoryStore();
  store.printers = printers;
  configure?.(store);
  const adapters = new Map<string, FakeAdapter>();
  const hooks = createFarmHooks();
  const clock = new FakeClock(new Date('2026-10-26T01:00:00Z'));
  const farm = new FarmRuntime({
    store,
    hooks,
    clock,
    adapters: (stored) => {
      const adapter = new FakeAdapter();
      adapters.set(stored.id, adapter);
      return adapter;
    },
  });
  beforeStart?.(farm);
  await farm.start();
  return { store, adapters, hooks, farm, clock };
}

describe('FarmRuntime', () => {
  it('starts an adapter per printer and persists the first-connection latch', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    expect(adapters.get('a')?.started).toBe(true);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(store.saved.get('a')).toMatchObject({
      needsCheck: { reason: 'first_connection' },
      everConnected: true,
    });
    expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check']);
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'first_connection' });
  });

  it('says where each printer stands', async () => {
    const place = { id: 'left-rack', name: 'Left rack', row: 1, column: 2 };
    const { farm } = await setup([printer('a', { place }), printer('b')]);
    expect(farm.chains()).toEqual([
      { printerId: 'a', placeId: 'left-rack', locationId: FARM.id },
      { printerId: 'b', placeId: null, locationId: FARM.id },
    ]);
  });

  describe('resolved settings', () => {
    /** Overrides that count how often a resolution reads them. */
    function countedOverrides() {
      const read = { times: 0 };
      const overrides = {
        ...NO_OVERRIDES,
        get printer() {
          read.times += 1;
          return { coolingMin: 5 };
        },
      };
      return { read, overrides };
    }

    it('are worked out once for as many views and snapshots as come', async () => {
      const { read, overrides } = countedOverrides();
      const { adapters, farm } = await setup([printer('a', { overrides })]);
      read.times = 0;
      for (let i = 0; i < 3; i++) {
        adapters.get('a')?.push(online());
        await farm.whenIdle();
        expect(farm.views()[0]?.coolingS).toBe(300);
      }
      expect(farm.printerSettings('a')?.coolingMin.value).toBe(5);
      expect(read.times).toBe(0);
    });

    it('follow a change of the farm settings at once', async () => {
      const { farm } = await setup([printer('a')]);
      await farm.setFarmSettings({ coolingMin: 7, startCost: 2, bedLimitMm: 0.3 });
      await farm.setFarmSettings({ coolingMin: 9, startCost: 3, bedLimitMm: 0.4 });
      expect(farm.view('a')?.coolingS).toBe(540);
      expect(farm.view('a')?.bedLevel.limitMm).toBe(0.4);
      expect(farm.printerSettings('a')?.startCost.value).toBe(3);
    });

    it("follow a change of the printer's own values at once", async () => {
      const { store, farm } = await setup([printer('a')]);
      await farm.setFarmSettings({ coolingMin: 7 });
      expect(farm.view('a')?.coolingS).toBe(420);
      store.printers = [
        printer('a', {
          overrides: { model: {}, profile: {}, printer: { coolingMin: 1, bedLimitMm: 0.2 } },
        }),
      ];
      await farm.refresh('a');
      expect(farm.view('a')?.coolingS).toBe(60);
      expect(farm.view('a')?.bedLevel.limitMm).toBe(0.2);
      store.printers = [printer('a')];
      await farm.refresh('a');
      expect(farm.view('a')?.coolingS).toBe(420);
    });
  });

  it('announces a notification about the farm without a printer', async () => {
    const { store, hooks, farm } = await setup([]);
    const heard: FarmNotification[] = [];
    hooks.notification.tapPromise('test', async (notification) => {
      heard.push(notification);
    });
    const announced = await farm.announce('catalog_rate_limited', 'anonymous');
    expect(announced).toMatchObject({
      kind: 'catalog_rate_limited',
      printerId: null,
      printerName: '',
      reason: 'anonymous',
      toPrivateChats: false,
      toGroupChats: false,
      shelf: 'log',
      createdAt: new Date('2026-10-26T01:00:00Z'),
    });
    expect(store.notifications).toEqual([announced]);
    expect(heard).toEqual([announced]);
  });

  it('keeps an AI key notification that names its connection until it is closed', async () => {
    const { store, farm } = await setup([]);
    const announced = await farm.announce(
      'ai_key_rejected',
      'c1',
      { recipientIds: ['admin'], toGroupChats: false, toPrivateChats: false },
      { name: 'Haiku (Anthropic)', detail: '2027-03-14 colour_suggestions' },
    );
    expect(announced).toMatchObject({
      printerId: null,
      printerName: 'Haiku (Anthropic)',
      reason: 'c1',
      recipientIds: ['admin'],
      toGroupChats: false,
      toPrivateChats: false,
      shelf: 'log',
    });
    expect(farm.openFarmNotifications('ai_key_rejected').map(({ id }) => id)).toEqual([
      announced.id,
    ]);
    await farm.settleRemoved();
    expect(store.notifications[0]?.closedReason).toBeNull();
    await farm.closeAbout('ai_key_rejected', null, 'key_works', (n) => n.reason === 'c1');
    expect(store.notifications[0]?.closedReason).toBe('key_works');
    expect(farm.openFarmNotifications('ai_key_rejected')).toEqual([]);
  });

  it('raises a notification about a printer once and closes it on request', async () => {
    const { store, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    const closed: Array<[string, string | null]> = [];
    hooks.notificationClosed.tapPromise('test', async (notification) => {
      closed.push([notification.kind, notification.closedReason]);
    });
    const cat = { id: 'a', name: 'cat-a' };
    expect(await farm.announceOnce('run_needs_details', cat)).toBe(true);
    expect(await farm.announceOnce('run_needs_details', cat)).toBe(false);
    expect(store.notifications.filter((n) => n.kind === 'run_needs_details')).toHaveLength(1);
    // Printer state never closes it.
    await farm.clearPlates(['a'], WEB);
    expect(store.notifications.at(-1)?.closedAt).toBeNull();
    await farm.closeAbout('run_needs_details', 'a', 'details_entered');
    expect(store.notifications.at(-1)).toMatchObject({ closedReason: 'details_entered' });
    expect(closed).toEqual([['run_needs_details', 'details_entered']]);
    // Closed, it can be raised again.
    expect(await farm.announceOnce('run_needs_details', cat)).toBe(true);
  });

  it('keeps the notification that runs wait for numbers open on a printer out of service', async () => {
    const { store, farm } = await setup([printer('a', awaitingCheck)]);
    await farm.announceOnce('run_needs_details', { id: 'a', name: 'cat-a' });
    await farm.setMode('a', 'out_of_service');
    expect(store.notifications.find((n) => n.kind === 'run_needs_details')?.closedAt).toBeNull();
    await farm.setMode('a', 'auto');
    expect(store.notifications.find((n) => n.kind === 'run_needs_details')?.closedAt).toBeNull();
  });

  it('a switch out of service records who made it, with no reasons', async () => {
    const { farm, store, clock } = await setup([printer('a', { everConnected: true })]);
    const view = await farm.setMode('a', 'out_of_service', {
      userId: 'murka',
      name: 'Murka',
      via: 'web',
    });
    const murka = {
      since: clock.now(),
      userId: 'murka',
      name: 'Murka',
      via: 'web',
      reasons: [],
      note: null,
    };
    expect(view.repair).toEqual(murka);
    expect(store.saved.get('a')).toMatchObject({ mode: 'out_of_service', repair: murka });
    expect((await farm.setMode('a', 'auto')).repair).toEqual(murka);
  });

  it('Barsik, who manages printers, hears that Whiskers is in repair: clogged nozzle · Murka', async () => {
    const { adapters, farm, store, clock } = await setup([
      printer('a', {
        everConnected: true,
        plateCleared: false,
        lastJobState: 'complete',
        lastKlippy: 'ready',
      }),
    ]);
    farm.setAudiences({
      dispatchers: async () => ['u-boss'],
      wakeOnFailure: async () => [],
      managers: async () => ['barsik'],
      controllers: async () => [],
    });
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.clearPlates(
      ['a'],
      { userId: 'murka', via: 'web' },
      new Map([
        [
          'a',
          {
            outcome: 'repair_all_rejected',
            repair: { name: 'Murka', reasons: ['clogged_nozzle', 'other'], note: 'fan duct' },
          },
        ],
      ]),
    );
    const sent = store.notifications.filter((n) => n.kind === 'sent_to_repair');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      printerId: 'a',
      reason: 'clogged_nozzle,other',
      detail: 'fan duct',
      hold: { by: 'Murka', note: '', endsAt: null },
      recipientIds: ['barsik'],
      toGroupChats: false,
      toPrivateChats: true,
      createdAt: clock.now(),
      closedAt: null,
    });

    await farm.setMode('a', 'auto');
    expect(store.notifications.find((n) => n.kind === 'sent_to_repair')).toMatchObject({
      closedReason: 'mode_changed',
    });
  });

  it('the mode button raises sent to repair too, without reasons, and only on the switch', async () => {
    const { farm, store } = await setup([printer('a', { everConnected: true })]);
    farm.setAudiences({
      dispatchers: async () => [],
      wakeOnFailure: async () => [],
      managers: async () => ['barsik'],
      controllers: async () => [],
    });
    await farm.setMode('a', 'out_of_service', { userId: 'murka', name: 'Murka', via: 'web' });
    await farm.setMode('a', 'out_of_service', { userId: 'murka', name: 'Murka', via: 'web' });
    const sent = store.notifications.filter((n) => n.kind === 'sent_to_repair');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      reason: null,
      hold: { by: 'Murka', note: '', endsAt: null },
      recipientIds: ['barsik'],
    });
  });

  it('announces to the people named, and to the group chats only when asked', async () => {
    const { store, farm } = await setup([]);
    const named = await farm.announce('print_block_set', 'neighbours sleep', {
      recipientIds: ['u1', 'u2'],
      toGroupChats: false,
    });
    const chats = await farm.announce('print_block_lifted', null, {
      recipientIds: [],
      toGroupChats: true,
    });
    expect(named).toMatchObject({ recipientIds: ['u1', 'u2'], toGroupChats: false });
    expect(chats).toMatchObject({ recipientIds: [], toGroupChats: true });
    expect(store.notifications).toEqual([named, chats]);
  });

  it('announces to the app and the group chats only', async () => {
    const { store, hooks, farm } = await setup([]);
    const heard: FarmNotification[] = [];
    hooks.notification.tapPromise('test', async (notification) => {
      heard.push(notification);
    });
    const announced = await farm.announce('print_block_set', 'nap time', {
      recipientIds: null,
      toGroupChats: true,
      toPrivateChats: false,
    });
    expect(announced).toMatchObject({
      recipientIds: null,
      toGroupChats: true,
      toPrivateChats: false,
    });
    expect(store.notifications).toEqual([announced]);
    expect(heard).toEqual([announced]);
  });

  it('takes an idle auto printer for control and keeps who did it across a restart', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    const at = new Date('2026-11-15T14:10:00Z');
    const bob = { userId: 'u-bob', name: 'Bob', via: 'web' as const };
    const view = await farm.takeForControl('a', bob, 'home', at);
    expect(view.mode).toBe('manual');
    expect(store.saved.get('a')).toMatchObject({
      mode: 'manual',
      manualBy: { userId: 'u-bob', action: 'home', since: at, reminded: false },
      lastControlAt: at,
    });
    await farm.setMode('a', 'auto');
    expect(store.saved.get('a')).toMatchObject({ mode: 'auto', manualBy: null });
  });

  it('keeps a restart armed after the print across a restart of the manager, until it is taken back', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    const at = new Date('2026-11-27T22:10:00Z');
    const view = await farm.armRestart('a', {
      kind: 'firmware',
      userId: 'u-bob',
      name: 'Bob',
      since: at,
    });
    expect(view.restartAfterPrint).toEqual({ kind: 'firmware', name: 'Bob', since: at });
    expect(store.saved.get('a')?.restartAfterPrint).toEqual({
      kind: 'firmware',
      userId: 'u-bob',
      name: 'Bob',
      since: at,
    });
    const taken = await farm.disarmRestart('a');
    expect(taken).toMatchObject({ kind: 'firmware', userId: 'u-bob' });
    expect(farm.view('a')?.restartAfterPrint).toBeNull();
    expect(store.saved.get('a')?.restartAfterPrint).toBeNull();
    expect(await farm.disarmRestart('a')).toBeNull();
  });

  it('reads a restart armed before the manager restarted', async () => {
    const since = new Date('2026-11-27T22:10:00Z');
    const { farm } = await setup([
      printer('a', {
        everConnected: true,
        restartAfterPrint: { kind: 'klipper', userId: null, name: 'Bob', since },
      }),
    ]);
    expect(farm.view('a')?.restartAfterPrint).toEqual({ kind: 'klipper', name: 'Bob', since });
  });

  it('reminds the person who switched a printer to manual once, and closes it on auto', async () => {
    const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    const bob = { userId: 'u-bob', name: 'Bob', via: 'web' as const };
    await farm.takeForControl('a', bob, 'home', clock.now());
    clock.advance(29 * 60_000);
    await farm.checkManualLeft();
    expect(store.notifications.filter((n) => n.kind === 'manual_left')).toHaveLength(0);
    clock.advance(60_000);
    await farm.checkManualLeft();
    await farm.checkManualLeft();
    const reminders = store.notifications.filter((n) => n.kind === 'manual_left');
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ recipientIds: ['u-bob'], toGroupChats: false });
    expect(store.saved.get('a')?.manualBy?.reminded).toBe(true);
    await farm.setMode('a', 'auto');
    expect(store.notifications.find((n) => n.kind === 'manual_left')).toMatchObject({
      closedReason: 'mode_changed',
    });
  });

  it('tells everyone when a kiosk switched the printer', async () => {
    const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.takeForControl(
      'a',
      { userId: 'k-rack', name: 'By the rack', via: 'kiosk' },
      'move',
      clock.now(),
    );
    clock.advance(30 * 60_000);
    await farm.checkManualLeft();
    expect(store.notifications.find((n) => n.kind === 'manual_left')).toMatchObject({
      recipientIds: null,
      toGroupChats: true,
    });
  });

  it('leaves a printing printer in auto when a person babysteps it', async () => {
    const { adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    const view = await farm.takeForControl(
      'a',
      { userId: 'u-bob', name: 'Bob', via: 'kiosk' },
      'babystep',
      new Date('2026-11-15T14:10:00Z'),
    );
    expect(view.mode).toBe('auto');
  });

  it('says in a check notification why the printer needs a check', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('error'));
    await farm.whenIdle();
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'print_failed'],
      ['print_failed', null],
    ]);
  });

  it('latches every idle printer after an unclean shutdown', async () => {
    const { store, adapters, farm } = await setup(
      [printer('a', { everConnected: true }), printer('b', { everConnected: true })],
      (s) => {
        s.previousRunUnclean = true;
      },
    );
    adapters.get('a')?.push(online());
    adapters.get('b')?.push(online());
    await farm.whenIdle();
    expect(store.saved.get('a')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
    expect(farm.view('b')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
  });

  it('adopts a printer still on its job after an unclean shutdown, and latches a changed one', async () => {
    const wand = (lastJobState: JobState) => ({
      everConnected: true,
      lastKlippy: 'ready' as const,
      lastJobState,
      lastJobFile: 'cat-wand-handle.gcode',
    });
    const { store, adapters, farm } = await setup(
      [
        printer('a', wand('printing')),
        printer('b', wand('paused')),
        printer('c', wand('printing')),
        printer('d', wand('complete')),
      ],
      (s) => {
        s.previousRunUnclean = true;
      },
    );
    const running = (state: JobState, filename: string): PrinterSnapshot => {
      const snapshot = online(state);
      return { ...snapshot, job: { ...snapshot.job, filename } };
    };
    adapters.get('a')?.push(running('printing', 'cat-wand-handle.gcode'));
    adapters.get('b')?.push(running('paused', 'cat-wand-handle.gcode'));
    adapters.get('c')?.push(running('printing', 'laser-mouse-shell.gcode'));
    adapters.get('d')?.push(running('printing', 'cat-wand-handle.gcode'));
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    expect(farm.view('b')?.needsCheck).toBeNull();
    expect(farm.view('c')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
    expect(farm.view('d')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
    expect(store.saved.get('c')).toMatchObject({
      needsCheck: { reason: 'unclean_shutdown' },
      lastJobFile: 'laser-mouse-shell.gcode',
    });
    expect(store.notifications.map((n) => [n.kind, n.printerId])).toEqual([
      ['needs_check', 'c'],
      ['needs_check', 'd'],
    ]);
  });

  it('names an unclean shutdown over a check kept from a lost sight', async () => {
    const { adapters, farm } = await setup([printer('a', awaitingCheck)], (s) => {
      s.previousRunUnclean = true;
    });
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
  });

  it('notifies again when an event takes over a check from a lost sight', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push({ ...online(), klippy: 'shutdown' });
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'emergency_stop' });
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'emergency_stop'],
    ]);
  });

  it('latches an idle printer after a clean restart and adopts one printing or paused', async () => {
    const known = {
      everConnected: true,
      lastJobState: 'standby' as const,
      lastKlippy: 'ready' as const,
    };
    const { store, adapters, farm } = await setup([
      printer('a', known),
      printer('b', known),
      printer('c', known),
    ]);
    adapters.get('a')?.push(emptySnapshot('connecting'));
    adapters.get('a')?.push(online());
    adapters.get('b')?.push(online('printing'));
    adapters.get('c')?.push(online('paused'));
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'restart' });
    expect(store.saved.get('a')?.needsCheck).toEqual({ reason: 'restart' });
    expect(farm.view('b')?.needsCheck).toBeNull();
    expect(farm.view('c')?.needsCheck).toBeNull();
  });

  describe('a clean restart', () => {
    const bootedAtS = 1_790_000_000;
    const host = {
      cpuTemperature: 45,
      throttled: [],
      throttledSinceBoot: [],
      bootedAtS: null,
    };
    /** A cat wand handle finished on the plate, waiting for someone to take it off. */
    const finished = (): PrinterSnapshot => {
      const snapshot = online('complete');
      return {
        ...snapshot,
        job: { ...snapshot.job, filename: 'cat-wand-handle.gcode' },
        health: { ...snapshot.health, host: { ...host, bootedAtS } },
      };
    };
    const seen = {
      connection: 'online' as const,
      klippy: 'ready' as const,
      job: { state: 'complete' as const, filename: 'cat-wand-handle.gcode' },
      health: { host: { bootedAtS } },
    };
    const waiting: Partial<StoredPrinter> = {
      everConnected: true,
      plateCleared: false,
      lastJobState: 'complete',
      lastJobFile: 'cat-wand-handle.gcode',
      lastKlippy: 'ready',
    };
    /** The stop kept these printers, this many seconds before the test clock's start. */
    const stoppedBefore = (seconds: number, ids: string[]) => (store: MemoryStore) => {
      store.lastStop = {
        at: new Date(new Date('2026-10-26T01:00:00Z').getTime() - seconds * 1000),
        printers: Object.fromEntries(ids.map((id) => [id, seen])),
      };
    };

    it('keeps what it last saw of each printer online at the stop', async () => {
      const { store, adapters, farm, clock } = await setup([
        printer('whiskers', waiting),
        printer('mittens', waiting),
        printer('socks', waiting),
      ]);
      adapters.get('whiskers')?.push(finished());
      adapters.get('mittens')?.push(emptySnapshot('unreachable'));
      adapters.get('socks')?.push({ ...finished(), klippy: 'startup' });
      await farm.whenIdle();
      clock.advance(5_000);
      await farm.stop();
      expect(store.lastStop).toEqual({
        at: new Date('2026-10-26T01:00:05Z'),
        printers: { whiskers: seen },
      });
    });

    it('lets be a printer waiting to be cleared that nothing changed on', async () => {
      const { store, adapters, farm } = await setup(
        [printer('whiskers', waiting)],
        stoppedBefore(20, ['whiskers']),
      );
      expect(store.lastStop).toBeNull();
      adapters.get('whiskers')?.push(finished());
      await farm.whenIdle();
      expect(farm.view('whiskers')?.needsCheck).toBeNull();
      expect(farm.view('whiskers')?.state).toBe('awaiting_clear');
      expect(store.notifications.filter((n) => n.kind === 'needs_check')).toEqual([]);
    });

    it('keeps each printer trail at the stop and asks again after the start', async () => {
      const trail: PrinterTrail = { lastJobId: '0002A1', klipperSent: 5_000, config: 'c1' };
      const first = await setup([printer('whiskers', waiting), printer('mittens', waiting)]);
      const whiskers = first.adapters.get('whiskers');
      const mittens = first.adapters.get('mittens');
      if (whiskers === undefined || mittens === undefined) throw new Error('no adapter');
      whiskers.trailAnswer = trail;
      mittens.trailAnswer = trail;
      whiskers.push(finished());
      mittens.push(finished());
      await first.farm.whenIdle();
      await first.farm.stop();
      const kept = first.store.lastStop;
      expect(kept?.printers.whiskers?.trail).toEqual(trail);

      const { adapters, farm, store } = await setup(
        [printer('whiskers', waiting), printer('mittens', waiting)],
        (next) => {
          next.lastStop = kept === null ? null : { ...kept, at: new Date('2026-10-26T00:59:50Z') };
        },
      );
      const again = adapters.get('whiskers');
      const changed = adapters.get('mittens');
      if (again === undefined || changed === undefined) throw new Error('no adapter');
      again.trailAnswer = { ...trail, klipperSent: 5_300 };
      // Klipper restarted on Mittens while the manager was off: its count started over.
      changed.trailAnswer = { ...trail, klipperSent: 120 };
      again.push(finished());
      changed.push(finished());
      await farm.whenIdle();
      expect(farm.view('whiskers')?.needsCheck).toBeNull();
      expect(again.trailAsked).toBe(1);
      expect(farm.view('mittens')?.needsCheck).toEqual({ reason: 'restart' });
      const notified = store.notifications.filter((n) => n.kind === 'needs_check');
      expect(notified.map((n) => [n.printerId, n.detail])).toEqual([['mittens', 'klipper']]);
    });

    it('keeps the trail of a printer that takes a few seconds to list its config files', async () => {
      const trail: PrinterTrail = { lastJobId: '0002A1', klipperSent: 5_000, config: 'c1' };
      const { adapters, farm, store } = await setup([printer('whiskers', waiting)]);
      const whiskers = adapters.get('whiskers');
      if (whiskers === undefined) throw new Error('no adapter');
      whiskers.push(finished());
      await farm.whenIdle();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        // A host with hundreds of config files lists them in about two seconds, more while the
        // stop asks every printer at once.
        whiskers.trail = () => new Promise((resolve) => setTimeout(() => resolve(trail), 3_000));
        const stopped = farm.stop();
        await vi.advanceTimersByTimeAsync(3_000);
        await stopped;
      } finally {
        vi.useRealTimers();
      }
      const kept = store.lastStop;
      expect(kept?.printers.whiskers?.trail).toEqual(trail);

      // Nothing happened on it while the manager was off, so the start lets it be.
      const next = await setup([printer('whiskers', waiting)], (again) => {
        again.lastStop = kept === null ? null : { ...kept, at: new Date('2026-10-26T00:59:50Z') };
      });
      const same = next.adapters.get('whiskers');
      if (same === undefined) throw new Error('no adapter');
      same.trailAnswer = trail;
      same.push(finished());
      await next.farm.whenIdle();
      expect(next.farm.view('whiskers')?.needsCheck).toBeNull();
      expect(next.store.notifications.filter((n) => n.kind === 'needs_check')).toEqual([]);
    });

    it('keeps no trail of a printer that does not answer, and the stop does not wait for it', async () => {
      const { adapters, farm, store } = await setup([printer('whiskers', waiting)]);
      const whiskers = adapters.get('whiskers');
      if (whiskers === undefined) throw new Error('no adapter');
      whiskers.push(finished());
      await farm.whenIdle();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        whiskers.trail = () => new Promise(() => {});
        const stopped = farm.stop();
        await vi.advanceTimersByTimeAsync(10_000);
        await stopped;
      } finally {
        vi.useRealTimers();
      }
      expect(store.lastStop?.printers.whiskers?.trail).toBeNull();
    });

    it('keeps the print a printer prepared at its screen, until its heat goes off', async () => {
      const heated = (bedC: number, nozzleC: number): PrinterSnapshot => {
        const heater = { temperature: 40, power: 1, maxPower: 1 };
        return {
          ...finished(),
          heaters: [
            { ...heater, id: 'heater_bed', kind: 'bed', target: bedC },
            { ...heater, id: 'extruder', kind: 'extruder', target: nozzleC },
          ],
        };
      };
      const first = await setup([printer('whiskers', waiting)]);
      const whiskers = first.adapters.get('whiskers');
      if (whiskers === undefined) throw new Error('no adapter');
      whiskers.push(heated(50, 150));
      whiskers.emit({ type: 'console', line: '// print prepared' });
      await first.farm.whenIdle();
      const prepared = {
        at: new Date('2026-10-26T01:00:00Z'),
        targets: { heater_bed: 50, extruder: 150 },
      };
      expect(first.farm.preparation('whiskers')).toEqual(prepared);
      await first.farm.stop();
      const kept = first.store.lastStop;

      const { adapters, farm, clock } = await setup([printer('whiskers', waiting)], (next) => {
        next.lastStop = kept === null ? null : { ...kept, at: new Date('2026-10-26T00:59:50Z') };
      });
      adapters.get('whiskers')?.push(heated(50, 150));
      await farm.whenIdle();
      expect(farm.preparation('whiskers')).toEqual(prepared);
      // Its heat went off, so nothing of the preparation is left to start over.
      clock.advance(60_000);
      adapters.get('whiskers')?.push(heated(0, 0));
      await farm.whenIdle();
      expect(farm.preparation('whiskers')).toBeNull();
    });

    it('latches a printer that changed, went unseen or waited too long', async () => {
      const { adapters, farm } = await setup(
        [
          printer('whiskers', waiting),
          printer('mittens', waiting),
          printer('socks', waiting),
          printer('tom', waiting),
        ],
        stoppedBefore(20, ['whiskers', 'mittens', 'socks']),
      );
      // Klipper restarted while the manager was off: its job went back to standby.
      adapters.get('whiskers')?.push({ ...finished(), job: online().job });
      // Another file: someone printed a laser mouse meanwhile.
      adapters.get('mittens')?.push({
        ...finished(),
        job: { ...finished().job, filename: 'laser-mouse.gcode' },
      });
      // The host booted again.
      adapters.get('socks')?.push({
        ...finished(),
        health: { ...finished().health, host: { ...host, bootedAtS: bootedAtS + 3_600 } },
      });
      // Offline at the stop, so the stop kept nothing of it.
      adapters.get('tom')?.push(finished());
      await farm.whenIdle();
      for (const id of ['whiskers', 'mittens', 'socks', 'tom']) {
        expect(farm.view(id)?.needsCheck).toEqual({ reason: 'restart' });
      }
    });

    it('latches a printer when the manager was off longer than the idle limit', async () => {
      const { adapters, farm } = await setup(
        [printer('whiskers', waiting)],
        stoppedBefore(61, ['whiskers']),
      );
      adapters.get('whiskers')?.push(finished());
      await farm.whenIdle();
      expect(farm.view('whiskers')?.needsCheck).toEqual({ reason: 'restart' });
    });

    it('ignores a kept stop after an unclean shutdown', async () => {
      const { adapters, farm } = await setup([printer('whiskers', waiting)], (store) => {
        stoppedBefore(20, ['whiskers'])(store);
        store.previousRunUnclean = true;
      });
      adapters.get('whiskers')?.push(finished());
      await farm.whenIdle();
      expect(farm.view('whiskers')?.needsCheck).toEqual({ reason: 'unclean_shutdown' });
    });
  });

  it('latches a printer that comes back after a lost connection, unless it prints', async () => {
    const known = {
      everConnected: true,
      lastJobState: 'standby' as const,
      lastKlippy: 'ready' as const,
    };
    const { adapters, farm } = await setup([printer('a', known), printer('b', known)]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('b')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    // Both drop off the network; a finishes meanwhile and comes back idle, b is still printing.
    adapters.get('a')?.push(emptySnapshot('unreachable'));
    adapters.get('b')?.push(emptySnapshot('unreachable'));
    adapters.get('a')?.push(online('complete'));
    adapters.get('b')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'reconnected' });
    expect(farm.view('b')?.needsCheck).toBeNull();
  });

  describe('when sight comes back', () => {
    const printingBefore = {
      everConnected: true,
      lastJobState: 'printing' as const,
      lastKlippy: 'ready' as const,
    };
    /** Online, but Klipper has not answered yet: the adapter has just identified itself. */
    const notReadyYet: PrinterSnapshot = { ...emptySnapshot('online'), klippy: null };

    /** A ready snapshot of a host that started at a fixed time. */
    function seen(job: JobState, filename: string | null = null): PrinterSnapshot {
      const snapshot = online(job);
      return {
        ...snapshot,
        job: { ...snapshot.job, filename },
        health: {
          ...snapshot.health,
          host: {
            cpuTemperature: 45,
            throttled: [],
            throttledSinceBoot: [],
            bootedAtS: 1_790_000_000,
          },
        },
      };
    }

    it('adopts a printing printer after a restart once Klipper answers', async () => {
      const { adapters, farm } = await setup([printer('a', printingBefore)]);
      adapters.get('a')?.push(emptySnapshot('connecting'));
      adapters.get('a')?.push(notReadyYet);
      adapters.get('a')?.push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    });

    it('adopts a printing printer after a short drop once Klipper answers', async () => {
      const { adapters, farm, clock } = await setup([printer('a', printingBefore)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      await farm.whenIdle();
      adapter.push(emptySnapshot('unreachable'));
      clock.advance(5_000);
      adapter.push(notReadyYet);
      adapter.push({ ...notReadyYet, klippy: 'startup' });
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    });

    it('times the loss up to the snapshot that decides, by the clock', async () => {
      const { adapters, farm, clock } = await setup([
        printer('a', printingBefore),
        printer('b', printingBefore),
      ]);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(online('printing'));
      await farm.whenIdle();
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(9 * 60_000);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(notReadyYet);
      await farm.whenIdle();
      clock.advance(60_000);
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      clock.advance(1_000);
      fakeAdapter(adapters, 'b').push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
      expect(farm.view('b')?.needsCheck).toEqual({ reason: 'reconnected' });
    });

    it('times a loss across a reload of the printer from when it began', async () => {
      const { adapters, farm, clock } = await setup([printer('a', printingBefore)]);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(9 * 60_000);
      await farm.reload('a');
      clock.advance(2 * 60_000);
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.needsCheck).toEqual({ reason: 'reconnected' });
    });

    it('does not latch an idle printer after a drop of up to a minute with nothing changed', async () => {
      const known = {
        everConnected: true,
        lastJobState: 'complete' as const,
        lastKlippy: 'ready' as const,
      };
      const { adapters, farm, clock } = await setup([printer('a', known), printer('b', known)]);
      // Both are seen once after the restart, which latches them; the check is then confirmed.
      for (const id of ['a', 'b'])
        fakeAdapter(adapters, id).push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a', 'b'], WEB);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(60_000);
      fakeAdapter(adapters, 'a').push(notReadyYet);
      fakeAdapter(adapters, 'a').push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      clock.advance(1_000);
      fakeAdapter(adapters, 'b').push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
      expect(farm.view('b')?.needsCheck).toEqual({ reason: 'reconnected' });
    });

    it('latches an idle printer after a short drop when its file or its host changed', async () => {
      const known = {
        everConnected: true,
        lastJobState: 'complete' as const,
        lastKlippy: 'ready' as const,
      };
      const { adapters, farm, clock } = await setup([printer('a', known), printer('b', known)]);
      for (const id of ['a', 'b'])
        fakeAdapter(adapters, id).push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a', 'b'], WEB);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      clock.advance(5_000);
      fakeAdapter(adapters, 'a').push(seen('complete', 'laser-mouse.gcode'));
      const rebooted = seen('complete', 'cat-wand.gcode');
      fakeAdapter(adapters, 'b').push({
        ...rebooted,
        health: {
          ...rebooted.health,
          host: {
            cpuTemperature: 45,
            throttled: [],
            throttledSinceBoot: [],
            bootedAtS: 1_790_003_600,
          },
        },
      });
      await farm.whenIdle();
      expect(farm.view('a')?.needsCheck).toEqual({ reason: 'reconnected' });
      expect(farm.view('b')?.needsCheck).toEqual({ reason: 'reconnected' });
    });

    it('lets an idle printer be after a drop within its own limit, over the farm’s', async () => {
      const known = {
        everConnected: true,
        lastJobState: 'complete' as const,
        lastKlippy: 'ready' as const,
      };
      const { adapters, farm, clock } = await setup([
        printer('a', {
          ...known,
          overrides: { model: {}, profile: {}, printer: { linkLossIdleS: 300 } },
        }),
        printer('b', known),
      ]);
      for (const id of ['a', 'b'])
        fakeAdapter(adapters, id).push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a', 'b'], WEB);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(2 * 60_000);
      for (const id of ['a', 'b'])
        fakeAdapter(adapters, id).push(seen('complete', 'cat-wand.gcode'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
      expect(farm.view('b')?.needsCheck).toEqual({ reason: 'reconnected' });
    });

    it('adopts a printing printer by the farm’s limit unless the printer has its own', async () => {
      const { adapters, farm, clock } = await setup([
        printer('a', printingBefore),
        printer('b', {
          ...printingBefore,
          overrides: { model: {}, profile: {}, printer: { linkLossPrintingMin: 5 } },
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 0, linkLossPrintingMin: 30 });
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(online('printing'));
      await farm.whenIdle();
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(20 * 60_000);
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
      expect(farm.view('b')?.needsCheck).toEqual({ reason: 'reconnected' });
    });
  });

  it('does not latch a Klipper restart over a live connection', async () => {
    const known = {
      everConnected: true,
      lastJobState: 'printing' as const,
      lastKlippy: 'ready' as const,
    };
    const { adapters, farm } = await setup([printer('a', known)]);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    adapters.get('a')?.push({ ...online('printing'), klippy: 'startup' });
    adapters.get('a')?.push(online('standby'));
    await farm.whenIdle();
    // The print disappearing is a failed print, not a reconnect.
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'print_failed' });
  });

  it('marks a clean stop and stops adapters', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    await farm.stop();
    expect(store.stoppedCleanly).toBe(true);
    expect(adapters.get('a')?.stopped).toBe(true);
  });

  it('marks a clean stop when a printer will not close, and reports it', async () => {
    const { store, adapters, farm } = await setup([printer('a'), printer('b')]);
    const stuck = new Error('the laser mouse will not let go');
    fakeAdapter(adapters, 'a').stop = async () => {
      throw stuck;
    };
    const reported: Array<[unknown, string]> = [];
    farm.setHookErrorHandler((error, tap) => reported.push([error, tap]));
    await farm.stop();
    expect(store.stoppedCleanly).toBe(true);
    expect(adapters.get('b')?.stopped).toBe(true);
    expect(reported).toEqual([[stuck, 'farm-runtime']]);
  });

  it('changes modes and clears checks in bulk', async () => {
    const { store, farm } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true, needsCheck: { reason: 'emergency_stop' } }),
    ]);
    await farm.setMode('a', 'out_of_service');
    await farm.clearNeedsCheck(['a', 'b'], WEB);
    expect(store.saved.get('b')?.needsCheck).toBeNull();
    const back = await farm.setMode('a', 'auto');
    expect(back.needsCheck).toEqual({ reason: 'left_out_of_service' });
    expect(store.saved.get('a')?.mode).toBe('auto');
  });

  it('names the way back after a repair that ended in a Klipper shutdown', async () => {
    const { store, adapters, farm } = await setup([
      printer('a', { everConnected: true, mode: 'out_of_service' }),
    ]);
    const adapter = adapters.get('a');
    adapter?.push({ ...online(), klippy: 'shutdown' });
    adapter?.push(online());
    adapter?.push(online('printing'));
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    const back = await farm.setMode('a', 'auto');
    expect(back.needsCheck).toEqual({ reason: 'left_out_of_service' });
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['print_finished', null],
      ['needs_check', 'left_out_of_service'],
    ]);
  });

  it('notifies once when a print finishes', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    adapter?.push(online('printing'));
    adapter?.push(online('complete'));
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.kind)).toEqual(['print_finished']);
    expect(farm.view('a')?.state).toBe('awaiting_clear');
  });

  describe('private chats on shift', () => {
    /** A farm whose people on shift are `people` at each location, with the questions it got. */
    async function shifts(people: Record<string, string[]>) {
      const setup_ = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true, location: ANNEX }),
      ]);
      const asked: Array<[string, Date]> = [];
      setup_.farm.setShiftResolver(async (locationId, at) => {
        asked.push([locationId, at]);
        return people[locationId] ?? [];
      });
      return { ...setup_, asked };
    }

    it('names the people on shift at the printer’s location when it is created', async () => {
      const { store, adapters, farm, asked } = await shifts({ farm: ['u-tiger'], annex: [] });
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('complete'));
      fakeAdapter(adapters, 'b').push(online('printing'));
      fakeAdapter(adapters, 'b').push(online('complete'));
      await farm.whenIdle();
      expect(
        store.notifications.map((n) => [n.printerId, n.recipientIds, n.privateChatIds]),
      ).toEqual([
        ['a', null, ['u-tiger']],
        ['b', null, []],
      ]);
      expect(asked).toEqual([
        [FARM.id, new Date('2026-10-26T01:00:00Z')],
        [ANNEX.id, new Date('2026-10-26T01:00:00Z')],
      ]);
    });

    it('asks nothing for a notification that goes to the log', async () => {
      const { farm, asked } = await shifts({ farm: ['u-tiger'] });
      const logged = await farm.announce('catalog_rate_limited', 'token');
      expect(logged).toMatchObject({ shelf: 'log', privateChatIds: [], toPrivateChats: false });
      expect(asked).toEqual([]);
    });

    it('names them for an announcement about a printer on the Now shelf', async () => {
      const { farm } = await shifts({ annex: ['u-nala'] });
      const cat = { id: 'b', name: 'cat-b' };
      const question = await farm.announce('spool_replaced_question', null, undefined, {
        printer: cat,
      });
      expect(question).toMatchObject({ shelf: 'now', privateChatIds: ['u-nala'], held: false });
    });

    it('keeps the people a hold names', async () => {
      const { farm } = await shifts({ annex: ['u-nala'] });
      const named = await farm.announce(
        'print_block_set',
        'nap time',
        { recipientIds: ['u-socks'], toGroupChats: false },
        { printer: { id: 'b', name: 'cat-b' } },
      );
      expect(named).toMatchObject({ recipientIds: ['u-socks'], privateChatIds: null });
    });

    it('leaves private chats to everyone without a way to tell who is on shift', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('complete'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([{ kind: 'print_finished', privateChatIds: null }]);
    });

    it('leaves private chats to everyone when the shifts cannot be read', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      const errors: string[] = [];
      farm.setHookErrorHandler((_error, tap) => errors.push(tap));
      farm.setShiftResolver(async () => {
        throw new Error('schedules are down');
      });
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('complete'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([{ kind: 'print_finished', privateChatIds: null }]);
      expect(errors).toEqual(['on-shift']);
    });
  });

  describe('routes of notifications (notifications plan R5 to R7)', () => {
    /**
     * A farm with `onSite` on shift at its one location, dispatchers, people who wake and the people
     * who may control printers.
     */
    async function routed(
      onSite: string[],
      wake: string[] = [],
      control: string[] = ['u-ann', 'u-bob', 'u-boss'],
    ) {
      const setup_ = await setup([printer('a', { everConnected: true })]);
      setup_.farm.setShiftResolver(async () => onSite);
      setup_.farm.setAudiences({
        dispatchers: async () => ['u-boss'],
        wakeOnFailure: async () => wake,
        managers: async () => [],
        controllers: async () => control,
      });
      return setup_;
    }
    const cat = { id: 'a', name: 'cat-a' };

    it('a pause by day reaches the people on site and the dispatcher', async () => {
      const { store, adapters, farm } = await routed(['u-ann']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        {
          kind: 'print_paused',
          shelf: 'now',
          held: false,
          toPrivateChats: true,
          toGroupChats: true,
          privateChatIds: ['u-ann', 'u-boss'],
        },
      ]);
    });

    it('a pause is only for the people who may control printers ({12.4bg})', async () => {
      // Ann may control printers; Cat, on shift with her, only clears plates; the dispatcher may not.
      const { store, adapters, farm } = await routed(['u-ann', 'u-cat'], [], ['u-ann', 'u-bob']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        {
          kind: 'print_paused',
          recipientIds: ['u-ann', 'u-bob'],
          privateChatIds: ['u-ann'],
          toGroupChats: true,
        },
      ]);
    });

    it('heat left on is only for the people who may control printers', async () => {
      const { store, farm } = await routed([], [], ['u-boss', 'u-bob']);
      await farm.announce('printer_warning', 'left_on', undefined, { printer: cat });
      expect(store.notifications).toMatchObject([
        { recipientIds: ['u-boss', 'u-bob'], privateChatIds: ['u-boss'], toGroupChats: true },
      ]);
    });

    it('a pause held at night wakes only a person who may control printers', async () => {
      const { store, adapters, farm } = await routed([], ['u-bob', 'u-cat'], ['u-bob']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        { kind: 'print_paused', held: true, recipientIds: ['u-bob'], privateChatIds: ['u-bob'] },
      ]);
    });

    it('a failed print keeps everyone it was for', async () => {
      const { store, adapters, farm } = await routed(['u-ann', 'u-cat'], [], ['u-ann']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('cancelled'));
      await farm.whenIdle();
      expect(store.notifications.find((n) => n.kind === 'print_cancelled')).toMatchObject({
        recipientIds: null,
        privateChatIds: ['u-ann', 'u-cat', 'u-boss'],
      });
    });

    it('a pause goes to everyone it was for when the people who control cannot be read', async () => {
      const { store, adapters, farm } = await routed(['u-ann', 'u-cat']);
      const errors: string[] = [];
      farm.setHookErrorHandler((_error, tap) => errors.push(tap));
      farm.setAudiences({
        dispatchers: async () => ['u-boss'],
        wakeOnFailure: async () => [],
        managers: async () => [],
        controllers: async () => {
          throw new Error('accounts are down');
        },
      });
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        { kind: 'print_paused', recipientIds: null, privateChatIds: ['u-ann', 'u-cat', 'u-boss'] },
      ]);
      expect(errors).toEqual(['controllers']);
    });

    it('print_finished is for everyone on site; each chat’s Visit row decides', async () => {
      const { store, adapters, farm } = await routed(['u-ann', 'u-bob']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('complete'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        {
          kind: 'print_finished',
          shelf: 'visit',
          privateChatIds: ['u-ann', 'u-bob'],
          toGroupChats: true,
        },
      ]);
    });

    it('a pause at night reaches nobody and is held', async () => {
      const { store, adapters, farm } = await routed([]);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        { kind: 'print_paused', shelf: 'now', held: true, privateChatIds: [] },
      ]);
    });

    it('a pause at night reaches a person with wakeOnFailure', async () => {
      const { store, adapters, farm } = await routed([], ['u-bob']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        { kind: 'print_paused', held: true, privateChatIds: ['u-bob'] },
      ]);
    });

    it('left_on at night reaches the dispatcher', async () => {
      const { store, farm } = await routed([]);
      await farm.announce('printer_warning', 'left_on', undefined, { printer: cat });
      expect(store.notifications).toMatchObject([
        { shelf: 'now', held: false, privateChatIds: ['u-boss'] },
      ]);
    });

    it('a print_failed carries Klipper’s message', async () => {
      const { store, adapters, farm } = await routed(['u-ann']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push({
        ...online('printing'),
        klippy: 'shutdown',
        stateMessage: "Lost communication with MCU 'mcu'\n",
      });
      // Moonraker tells the job's end only once Klipper runs again.
      fakeAdapter(adapters, 'a').push(online('error'));
      await farm.whenIdle();
      const words = "Lost communication with MCU 'mcu'";
      expect(store.notifications.map((n) => [n.kind, n.reason, n.detail])).toEqual([
        ['needs_check', 'emergency_stop', words],
        ['print_failed', null, words],
      ]);
      expect(store.notifications[1]).toMatchObject({ shelf: 'now' });
    });

    it('a check after a restart of the manager reaches no chat', async () => {
      const { store, adapters, farm } = await routed(['u-ann']);
      fakeAdapter(adapters, 'a').push(online());
      await farm.whenIdle();
      expect(store.notifications).toMatchObject([
        {
          kind: 'needs_check',
          reason: 'restart',
          shelf: 'log',
          privateChatIds: [],
          toGroupChats: false,
        },
      ]);
    });

    it('a printer that comes back after its offline notice says so to the same people', async () => {
      const { store, adapters, farm } = await routed(['u-ann']);
      fakeAdapter(adapters, 'a').push(online());
      fakeAdapter(adapters, 'a').push(emptySnapshot('unreachable'));
      fakeAdapter(adapters, 'a').push(online());
      await farm.whenIdle();
      expect(store.notifications.map((n) => [n.kind, n.shelf, n.closedReason])).toEqual([
        ['needs_check', 'log', null],
        ['printer_offline', 'dispatcher', 'online'],
        ['printer_online', 'dispatcher', null],
      ]);
      expect(store.notifications[2]).toMatchObject({
        printerId: 'a',
        privateChatIds: store.notifications[1]?.privateChatIds,
        toGroupChats: false,
      });
    });

    it('a printer back from an offline notice told on site is told back on site', async () => {
      const { store, adapters, farm } = await routed(['u-ann']);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(emptySnapshot('unreachable'));
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      const told = store.notifications.filter((n) => n.kind.startsWith('printer_o'));
      expect(told).toMatchObject([
        { kind: 'printer_offline', shelf: 'now', privateChatIds: ['u-ann', 'u-boss'] },
        { kind: 'printer_online', shelf: 'dispatcher', privateChatIds: ['u-ann', 'u-boss'] },
      ]);
    });

    it('print_start_failed reaches the person who started and the dispatcher', async () => {
      const { farm } = await routed(['u-ann']);
      const failed = await farm.announce(
        'print_start_failed',
        'refused',
        { recipientIds: ['u-bob'], toGroupChats: false },
        { printer: cat, actorId: 'u-bob' },
      );
      expect(failed).toMatchObject({
        shelf: 'dispatcher',
        recipientIds: ['u-bob', 'u-boss'],
        privateChatIds: ['u-boss', 'u-bob'],
        toGroupChats: false,
      });
    });

    it('run_needs_details reaches the person who cleared, else everyone it is for', async () => {
      const { store, farm } = await routed(['u-ann']);
      const audience = { recipientIds: ['u-ann', 'u-bob'], toGroupChats: true };
      await farm.announceOnce('run_needs_details', cat, null, audience, 'u-bob');
      await farm.closeAbout('run_needs_details', 'a', 'details_entered');
      await farm.announceOnce('run_needs_details', cat, null, audience);
      expect(store.notifications).toMatchObject([
        // A group chat takes it only when its own Dispatcher row asks for it.
        { shelf: 'dispatcher', privateChatIds: ['u-bob'], toGroupChats: true },
        { shelf: 'dispatcher', privateChatIds: null },
      ]);
    });

    it('a slow warning waits five minutes before a channel sends it', async () => {
      const { farm } = await routed(['u-ann']);
      const level = await farm.announce('printer_warning', 'bed_out_of_level', undefined, {
        printer: cat,
      });
      expect(level).toMatchObject({
        shelf: 'dispatcher',
        deliverAt: new Date('2026-10-26T01:05:00Z'),
      });
    });
  });

  describe('pauses', () => {
    function paused(cause: PauseCause | null = 'runout'): PrinterSnapshot {
      const snapshot = online('paused');
      return { ...snapshot, job: { ...snapshot.job, pauseCause: cause } };
    }
    const pausedKinds = (store: MemoryStore) =>
      store.notifications.filter((notification) => notification.kind === 'print_paused');

    it('notifies once when a print pauses, with the runout cause', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused());
      adapter.push(paused());
      await farm.whenIdle();
      expect(pausedKinds(store)).toEqual([
        expect.objectContaining({
          reason: 'runout',
          recipientIds: null,
          toGroupChats: true,
          toPrivateChats: true,
          closedAt: null,
        }),
      ]);
    });

    it('notifies a pause without a cause with no reason', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused(null));
      await farm.whenIdle();
      expect(pausedKinds(store).map((notification) => notification.reason)).toEqual([null]);
    });

    it('closes the pause notification when the print resumes and logs the pause', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      await farm.whenIdle();
      const pausedAt = new Date('2026-10-26T14:20:00Z');
      const resumedAt = new Date('2026-10-26T14:35:00Z');
      clock.set(pausedAt);
      adapter.push(paused());
      await farm.whenIdle();
      expect(store.events).toEqual([]);
      clock.set(resumedAt);
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(pausedKinds(store)[0]?.closedReason).toBe('resumed');
      expect(store.events).toEqual([
        {
          printerId: 'a',
          condition: 'paused',
          subject: 'runout',
          raisedAt: pausedAt,
          clearedAt: resumedAt,
        },
      ]);
    });

    describe('with a spool replaced', () => {
      const petg = { material: 'PETG', colour: 'black', remainingG: 0, initialG: 1000 };
      async function pausedByRunout() {
        const world = await setup([{ ...printer('a', awaitingCheck), manualFilament: petg }]);
        const reasons: Array<[string | null, string | undefined]> = [];
        world.hooks.notificationClosed.tap('test', ({ closedReason, closedAt }) => {
          reasons.push([closedReason, closedAt?.toISOString()]);
        });
        const adapter = fakeAdapter(world.adapters, 'a');
        adapter.push(online('printing'));
        adapter.push(paused());
        await world.farm.whenIdle();
        return { ...world, adapter, reasons };
      }

      it('closes “Change the spool now” as soon as the spool is replaced, while it prints', async () => {
        const world = await setup([{ ...printer('a', awaitingCheck), manualFilament: petg }]);
        fakeAdapter(world.adapters, 'a').push(online('printing'));
        await world.farm.whenIdle();
        const cat = { id: 'a', name: 'cat-a' };
        await world.farm.announceOnce('spool_change_now', cat, null, undefined, null, 'when');
        expect(world.store.notifications.at(-1)).toMatchObject({ detail: 'when', closedAt: null });
        await world.farm.replaceSpool('a', 1000, WEB);
        expect(
          world.store.notifications.find(({ kind }) => kind === 'spool_change_now'),
        ).toMatchObject({ closedReason: 'spool_replaced' });
      });

      it('closes the pause with the spool when it was replaced during the pause', async () => {
        const { farm, adapter, reasons } = await pausedByRunout();
        await farm.replaceSpool('a', 1000, WEB);
        adapter.push(online('printing'));
        await farm.whenIdle();
        expect(reasons.map(([reason]) => reason)).toEqual(['spool_replaced_resumed']);
      });

      it('corrects the closing when the replacement is recorded just after the resume', async () => {
        const { store, farm, clock, adapter, reasons } = await pausedByRunout();
        const resumedAt = new Date('2026-10-26T14:35:00.000Z');
        clock.set(resumedAt);
        adapter.push(online('printing'));
        await farm.whenIdle();
        clock.set(new Date(resumedAt.getTime() + 1000));
        await farm.replaceSpool('a', 1000, WEB);
        expect(reasons).toEqual([
          ['resumed', resumedAt.toISOString()],
          ['spool_replaced_resumed', resumedAt.toISOString()],
        ]);
        expect(pausedKinds(store)[0]?.closedReason).toBe('spool_replaced_resumed');
      });

      it('leaves the closing alone when a spool is replaced long after the resume', async () => {
        const { farm, clock, adapter, reasons } = await pausedByRunout();
        const resumedAt = new Date('2026-10-26T14:35:00.000Z');
        clock.set(resumedAt);
        adapter.push(online('printing'));
        await farm.whenIdle();
        clock.set(new Date(resumedAt.getTime() + 10 * 60_000));
        await farm.replaceSpool('a', 1000, WEB);
        expect(reasons.map(([reason]) => reason)).toEqual(['resumed']);
      });
    });

    it('keeps why a job paused across a restart', async () => {
      const since = new Date('2026-10-26T03:00:00Z');
      const { farm } = await setup([
        printer('a', {
          ...awaitingCheck,
          pause: { since, cause: 'runout', filename: null, printDurationS: null },
        }),
      ]);
      expect(farm.pauseCause('a')).toBe('runout');
      expect(farm.pauseCause('nobody')).toBeNull();
    });

    it('says a filament change instead of a pause when the run waits for one', async () => {
      const { store, adapters, farm, hooks } = await setup([printer('a', awaitingCheck)]);
      hooks.pauseChange.tapPromise('test', async () => ({ load: 'Cat PLA Pink (ears)' }));
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused());
      await farm.whenIdle();
      expect(pausedKinds(store)).toEqual([]);
      const change = store.notifications.find(({ kind }) => kind === 'filament_change_needed');
      expect(change).toMatchObject({ reason: 'Cat PLA Pink (ears)', toPrivateChats: true });
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(change?.closedReason ?? store.notifications[0]?.closedReason).toBe('resumed');
    });

    it('shows why a print is paused: the cause it kept, a filament change, or nothing known', async () => {
      const { adapters, farm, hooks } = await setup([
        printer('a', awaitingCheck),
        printer('b', awaitingCheck),
        printer('c', awaitingCheck),
      ]);
      hooks.pauseChange.tapPromise('test', async ({ printer: view }) =>
        view.id === 'b' ? { load: 'Cat PLA Pink (ears)' } : undefined,
      );
      fakeAdapter(adapters, 'a').push(online('printing'));
      // A PAUSE macro that switched its sensor off: the readings stop showing the runout.
      fakeAdapter(adapters, 'a').push(paused('runout'));
      fakeAdapter(adapters, 'a').push(paused(null));
      fakeAdapter(adapters, 'b').push(online('printing'));
      fakeAdapter(adapters, 'b').push(paused(null));
      fakeAdapter(adapters, 'c').push(online('printing'));
      fakeAdapter(adapters, 'c').push(paused(null));
      await farm.whenIdle();
      expect(farm.view('a')?.pauseCause).toBe('runout');
      expect(farm.view('b')?.pauseCause).toBe('filament_change');
      expect(farm.view('c')?.pauseCause).toBeNull();
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.pauseCause).toBeNull();
    });

    it('closes it as ended when the print is cancelled while paused', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused());
      adapter.push(online('cancelled'));
      await farm.whenIdle();
      expect(pausedKinds(store)[0]?.closedReason).toBe('print_ended');
      expect(store.notifications.map((notification) => notification.kind)).toEqual(
        expect.arrayContaining(['print_paused', 'print_cancelled']),
      );
    });

    it('keeps the notification open while a paused printer is offline', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused());
      adapter.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      expect(pausedKinds(store)[0]?.closedAt).toBeNull();
      expect(store.events).toEqual([]);
    });

    it('keeps the pause across a restart and waits since it began', async () => {
      const since = new Date('2026-10-26T00:40:00Z');
      const { store, adapters, farm } = await setup([
        printer('a', {
          everConnected: true,
          lastJobState: 'paused',
          lastKlippy: 'ready',
          pause: { since, cause: 'runout', filename: null, printDurationS: null },
        }),
      ]);
      fakeAdapter(adapters, 'a').push(paused());
      await farm.whenIdle();
      expect(store.notifications).toEqual([]);
      expect(farm.view('a')?.waitingSince).toEqual(since);
      expect(farm.view('a')?.pausedSince).toEqual(since);
    });

    describe('across a restart', () => {
      const since = new Date('2026-10-26T00:40:00Z');
      /** Mittens paused on the wand handle at a given print time; her PAUSE macro hides the cause. */
      function pausedAt(printDurationS: number, cause: PauseCause | null = null): PrinterSnapshot {
        const snapshot = paused(cause);
        return {
          ...snapshot,
          job: { ...snapshot.job, filename: 'cat-wand-handle.gcode', printDurationS },
        };
      }
      const storedPause = (pause: Partial<CurrentPause> = {}): Partial<StoredPrinter> => ({
        everConnected: true,
        lastJobState: 'paused',
        lastJobFile: 'cat-wand-handle.gcode',
        lastKlippy: 'ready',
        pause: {
          since,
          cause: 'runout',
          filename: 'cat-wand-handle.gcode',
          printDurationS: 5400,
          ...pause,
        },
      });

      it('keeps a runout pause across a restart while the same pause lasts', async () => {
        const { adapters, farm } = await setup([printer('a', storedPause())]);
        fakeAdapter(adapters, 'a').push(pausedAt(5400));
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBe('runout');
        expect(farm.view('a')?.pauseCause).toBe('runout');
      });

      it('shows a plain pause after a restart when the print ran on meanwhile', async () => {
        const { store, adapters, farm } = await setup([printer('a', storedPause())]);
        fakeAdapter(adapters, 'a').push(pausedAt(5460));
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBeNull();
        expect(farm.view('a')?.pauseCause).toBeNull();
        // Still one pause for the wait and the log (spec 4.8.7), only its cause is gone.
        expect(store.saved.get('a')?.pause).toEqual({
          since,
          cause: null,
          filename: 'cat-wand-handle.gcode',
          printDurationS: 5460,
        });
        expect(farm.view('a')?.waitingSince).toEqual(since);
        expect(store.notifications).toEqual([]);
        expect(store.events).toEqual([]);
      });

      it("shows the printer's own cause over the kept one", async () => {
        const { adapters, farm } = await setup([printer('a', storedPause())]);
        fakeAdapter(adapters, 'a').push(pausedAt(5400, 'jam'));
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBe('jam');
      });

      it('keeps the cause while Klipper starts and forgets it when the print resumes', async () => {
        const { store, adapters, farm } = await setup([printer('a', storedPause())]);
        const adapter = fakeAdapter(adapters, 'a');
        adapter.push({ ...pausedAt(5400), klippy: 'startup' });
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBe('runout');
        adapter.push(pausedAt(5400));
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBe('runout');
        adapter.push(online('printing'));
        await farm.whenIdle();
        expect(farm.view('a')?.snapshot.job.pauseCause).toBeNull();
        expect(store.saved.get('a')?.pause).toBeNull();
      });
    });

    it('waits since the pause after a restart also on a printer that needs a check', async () => {
      const since = new Date('2026-10-26T00:40:00Z');
      const { adapters, farm } = await setup([
        printer('a', {
          ...awaitingCheck,
          lastJobState: 'paused',
          lastKlippy: 'ready',
          pause: { since, cause: 'runout', filename: null, printDurationS: null },
        }),
      ]);
      expect(farm.view('a')?.waitingSince).toEqual(since);
      fakeAdapter(adapters, 'a').push(paused());
      await farm.whenIdle();
      expect(farm.view('a')?.waitingSince).toEqual(since);
    });

    it('saves the pause once', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      await farm.whenIdle();
      const save = store.saveRuntime.bind(store);
      let saves = 0;
      store.saveRuntime = async (id, runtime) => {
        saves += 1;
        await save(id, runtime);
      };
      adapter.push(paused());
      adapter.push(paused());
      await farm.whenIdle();
      expect(saves).toBe(1);
      expect(store.saved.get('a')?.pause).toMatchObject({ cause: 'runout' });
    });

    it('logs nothing when the log cannot be written, and still closes the notification', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
      const errors: string[] = [];
      farm.setHookErrorHandler((_error, tap) => errors.push(tap));
      store.addLogEvent = async () => {
        throw new Error('disk full');
      };
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(paused());
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(errors).toEqual(['printer-log']);
      expect(pausedKinds(store)[0]?.closedReason).toBe('resumed');
    });
  });

  it('reports printers going offline and back, but not the first connection', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online());
    adapter?.push(emptySnapshot('unreachable'));
    adapter?.push(online());
    await farm.whenIdle();
    // The restart latches the idle printer once; coming back finds it still latched.
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'restart'],
      ['printer_offline', null],
      ['printer_online', null],
    ]);
  });

  describe('when every printer of a location drops together', () => {
    async function farmOf(ids: string[], extra: StoredPrinter[] = []) {
      const setup_ = await setup([
        ...ids.map((id) => printer(id, { everConnected: true })),
        ...extra,
      ]);
      setup_.farm.setShiftResolver(async () => []);
      setup_.farm.setAudiences({
        dispatchers: async () => ['u-boss'],
        wakeOnFailure: async () => [],
        managers: async () => [],
        controllers: async () => [],
      });
      await setup_.farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      for (const id of [...ids, ...extra.map((p) => p.id)])
        fakeAdapter(setup_.adapters, id).push(online());
      await setup_.farm.whenIdle();
      return setup_;
    }
    const kinds = (store: MemoryStore) =>
      store.notifications.filter((n) => n.kind !== 'needs_check').map((n) => n.kind);

    it('tells of the location once instead of once per printer', async () => {
      const { store, adapters, farm, clock } = await farmOf(['a', 'b', 'c']);
      for (const id of ['a', 'b', 'c']) {
        fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
        await farm.whenIdle();
        clock.advance(20_000);
      }
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      await farm.notifyOffline();
      expect(kinds(store)).toEqual(['printers_unreachable']);
      expect(store.notifications.at(-1)).toMatchObject({
        printerId: null,
        printerName: 'Farm',
        reason: 'farm',
        detail: 'cat-a, cat-b, cat-c',
        shelf: 'dispatcher',
        privateChatIds: ['u-boss'],
        locationIds: ['farm'],
      });
      // The checks of the first connection are each about one printer, and carry its location too.
      expect(store.notifications.every((n) => n.locationIds?.[0] === 'farm')).toBe(true);
    });

    it('says the printers are back once, and closes the outage notice', async () => {
      const { store, adapters, farm, clock } = await farmOf(['a', 'b', 'c']);
      for (const id of ['a', 'b', 'c'])
        fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      for (const id of ['a', 'b', 'c']) fakeAdapter(adapters, id).push(online());
      await farm.whenIdle();
      await farm.notifyOffline();
      expect(store.notifications.filter((n) => n.kind !== 'needs_check')).toMatchObject([
        { kind: 'printers_unreachable', closedReason: 'online' },
        {
          kind: 'printers_reachable',
          printerId: null,
          reason: 'farm',
          detail: 'cat-a, cat-b, cat-c',
          privateChatIds: ['u-boss'],
          toGroupChats: false,
          locationIds: ['farm'],
        },
      ]);
    });

    it('a printer still down after the others came back gets its own notice', async () => {
      const { store, adapters, farm, clock } = await farmOf(['a', 'b', 'c']);
      for (const id of ['a', 'b', 'c'])
        fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(online());
      await farm.whenIdle();
      await farm.notifyOffline();
      expect(kinds(store)).toEqual(['printers_unreachable']);
      clock.advance(OUTAGE_WINDOW_MS);
      await farm.notifyOffline();
      await farm.notifyOffline();
      expect(kinds(store)).toEqual([
        'printers_unreachable',
        'printers_reachable',
        'printer_offline',
      ]);
      expect(store.notifications.at(-2)).toMatchObject({ detail: 'cat-a, cat-b' });
      expect(store.notifications.at(-1)).toMatchObject({ printerId: 'c' });
      fakeAdapter(adapters, 'c').push(online());
      await farm.whenIdle();
      expect(kinds(store).at(-1)).toBe('printer_online');
    });

    it('a printer of another location that still answers does not stop it', async () => {
      const { store, adapters, farm, clock } = await farmOf(
        ['a', 'b'],
        [printer('z', { everConnected: true, location: ANNEX })],
      );
      for (const id of ['a', 'b']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      expect(kinds(store)).toEqual(['printers_unreachable']);
    });

    it('one printer dropping alone is told as before', async () => {
      const { store, adapters, farm, clock } = await farmOf(['a', 'b', 'c']);
      fakeAdapter(adapters, 'a').push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      expect(kinds(store)).toEqual(['printer_offline']);
    });

    it('closes an outage notice left by an earlier run once a printer of it answers', async () => {
      const left: Omit<FarmNotification, 'id'> = {
        kind: 'printers_unreachable',
        printerId: null,
        printerName: 'Farm',
        reason: 'farm',
        detail: 'cat-a, cat-b',
        hold: null,
        bed: null,
        blockId: null,
        recipientIds: null,
        toGroupChats: false,
        toPrivateChats: true,
        createdAt: new Date('2026-10-26T00:30:00Z'),
        closedAt: null,
        closedReason: null,
      };
      const { store, adapters, farm } = await setup(
        [printer('a', { everConnected: true }), printer('b', { everConnected: true })],
        (store) => {
          store.notifications.push({ ...left, id: 'n0' });
        },
      );
      await farm.settleRemoved();
      expect(store.notifications[0]?.closedReason).toBeNull();
      fakeAdapter(adapters, 'a').push(online());
      await farm.whenIdle();
      expect(store.notifications[0]?.closedReason).toBe('online');
      expect(kinds(store)).toEqual(['printers_unreachable']);
    });

    it('a printer that dropped long before stays out of the outage', async () => {
      const { store, adapters, farm, clock } = await farmOf(['a', 'b', 'c']);
      fakeAdapter(adapters, 'a').push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(60 * 60_000);
      await farm.notifyOffline();
      for (const id of ['b', 'c']) fakeAdapter(adapters, id).push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);
      await farm.notifyOffline();
      expect(kinds(store)).toEqual(['printer_offline', 'printers_unreachable']);
      expect(store.notifications.at(-1)).toMatchObject({ detail: 'cat-b, cat-c' });
    });
  });

  describe('the stretches in the printer log (print history spec)', () => {
    const START = new Date('2026-10-26T01:00:00Z').getTime();
    const after = (minutes: number) => new Date(START + minutes * 60_000);
    /** What the log of printer `a` was told of a condition: what, and how many minutes in. */
    const told = (store: MemoryStore, condition: PrinterLogStretch) =>
      store.stretches
        .filter((one) => one.condition === condition)
        .map((one) => [one.now, (one.at.getTime() - START) / 60_000]);

    async function running() {
      const setup_ = await setup([printer('a', { everConnected: true })]);
      const adapter = fakeAdapter(setup_.adapters, 'a');
      adapter.push(online('printing'));
      await setup_.farm.whenIdle();
      setup_.store.stretches = [];
      return { ...setup_, adapter };
    }

    it('a check lasts from the failure until a person confirms it', async () => {
      const { store, farm, clock, adapter } = await running();
      clock.advance(10 * 60_000);
      adapter.push(online('error'));
      await farm.whenIdle();
      clock.advance(60 * 60_000);
      adapter.push(online('error'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a'], WEB);
      expect(told(store, 'needs_check')).toEqual([
        ['print_failed', 10],
        ['closed', 70],
      ]);
    });

    it('says a check it finds at the start again, with its reason', async () => {
      const { store, adapters, farm } = await setup([
        printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      ]);
      fakeAdapter(adapters, 'a').push(online());
      await farm.whenIdle();
      expect(told(store, 'needs_check')).toEqual([['print_failed', 0]]);
    });

    it('writes a loss of the link longer than the farm lets pass, from its start', async () => {
      const { store, farm, clock, adapter } = await running();
      adapter.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(30_000);
      await farm.notifyOffline();
      expect(told(store, 'offline')).toEqual([]);
      clock.advance(90_000);
      await farm.notifyOffline();
      await farm.notifyOffline();
      clock.advance(3 * 60_000);
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(told(store, 'offline')).toEqual([
        ['open', 0],
        ['closed', 5],
      ]);
    });

    it('writes nothing for a blink', async () => {
      const { store, farm, clock, adapter } = await running();
      adapter.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(20_000);
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(told(store, 'offline')).toEqual([]);
    });

    it('writes a loss that ended before the next look at it', async () => {
      const { store, farm, clock, adapter } = await running();
      adapter.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(2 * 60_000);
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(told(store, 'offline')).toEqual([
        ['open', 0],
        ['closed', 2],
      ]);
    });

    it('tries again when the log could not take it', async () => {
      const { store, farm, adapter } = await running();
      const set = store.setLogStretch.bind(store);
      store.setLogStretch = async () => {
        throw new Error('disk full');
      };
      farm.setHookErrorHandler(() => {});
      adapter.push(online('error'));
      await farm.whenIdle();
      store.setLogStretch = set;
      await farm.notifyOffline();
      expect(told(store, 'needs_check')).toEqual([['print_failed', 0]]);
    });

    it('writes a Klipper restart nobody sent from the farm, and none after a lost link', async () => {
      const { store, farm, clock, adapter } = await running();
      const klippy = (state: 'startup' | 'shutdown') => ({ ...online(), klippy: state });
      const restarts = () =>
        store.events
          .filter((one) => one.condition === 'klipper_restarted')
          .map((one) => one.raisedAt);
      clock.advance(60_000);
      adapter.push(klippy('startup'));
      clock.advance(60_000);
      adapter.push(online());
      await farm.whenIdle();
      expect(restarts()).toEqual([after(2)]);
      adapter.push(emptySnapshot('unreachable'));
      adapter.push(klippy('startup'));
      adapter.push(online());
      await farm.whenIdle();
      expect(restarts()).toHaveLength(1);
    });
  });

  describe('with an offline notification delay', () => {
    it('reports a printer offline only once it stays unreachable for the delay', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(299_000);
      await farm.notifyOffline();
      expect(store.notifications).toEqual([]);
      clock.advance(1_000);
      await farm.notifyOffline();
      await farm.notifyOffline();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline']);
      adapter?.push(online());
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline', 'printer_online']);
    });

    it('says nothing about a printer that comes back within the delay', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(200_000);
      adapter?.push(online());
      await farm.whenIdle();
      clock.advance(200_000);
      await farm.notifyOffline();
      expect(store.notifications).toEqual([]);
    });

    it('waits for the printer’s own delay, or its model’s, over the farm’s', async () => {
      const { store, adapters, farm, clock } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: {}, profile: {}, printer: { offlineNotifyMin: 1 } },
        }),
        printer('b', {
          everConnected: true,
          overrides: { model: { offlineNotifyMin: 2 }, profile: {}, printer: {} },
        }),
        printer('c', { everConnected: true }),
        // One printer of the location still answers, so this is no outage of the location.
        printer('d', { everConnected: true }),
      ]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      adapters.get('d')?.push(online());
      for (const id of ['a', 'b', 'c']) {
        adapters.get(id)?.push(online());
        adapters.get(id)?.push(emptySnapshot('unreachable'));
      }
      await farm.whenIdle();
      const offline = () =>
        store.notifications.filter((n) => n.kind === 'printer_offline').map((n) => n.printerId);
      clock.advance(60_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a']);
      clock.advance(60_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a', 'b']);
      clock.advance(180_000);
      await farm.notifyOffline();
      expect(offline()).toEqual(['a', 'b', 'c']);
    });

    it('counts the delay from the first unreachable snapshot', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
      const adapter = adapters.get('a');
      adapter?.push(online());
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(300_000);
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['printer_offline']);
    });
  });

  it('keeps processing when a hook listener throws', async () => {
    const { adapters, hooks, farm } = await setup([printer('a', { everConnected: true })]);
    const seen: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('broken', async () => {
      throw new Error('boom');
    });
    hooks.printerUpdated.tapPromise('recorder', async (view) => {
      seen.push(view);
    });
    adapters.get('a')?.push(online());
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(seen.map((view) => view.snapshot.job.state)).toEqual(['standby', 'printing']);
  });

  it('starts and stops adapters on reload', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    store.printers.push(printer('b'));
    await farm.reload('b');
    expect(adapters.get('b')?.started).toBe(true);
    store.printers = store.printers.filter((p) => p.id !== 'a');
    await farm.reload('a');
    expect(adapters.get('a')?.stopped).toBe(true);
    expect(farm.view('a')).toBeNull();
  });

  it('shows the cameras the printer reports and publishes only a change', async () => {
    const { adapters, hooks, farm } = await setup([printer('a')]);
    expect(farm.view('a')?.cameras).toEqual([]);
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    const cameras: Camera[] = [
      {
        name: 'Whisker cam',
        enabled: true,
        service: 'mjpegstreamer',
        streamFormat: 'mjpeg',
        streamUrl: 'http://a.local/webcam/?action=stream',
        snapshotUrl: 'http://a.local/webcam/?action=snapshot',
        rotation: 90,
        flipHorizontal: true,
        flipVertical: false,
        aspectRatio: 16 / 9,
      },
    ];
    adapters.get('a')?.emit({ type: 'cameras', cameras, farmWebcams: [] });
    await farm.whenIdle();
    expect(farm.view('a')?.cameras).toEqual(cameras);
    adapters
      .get('a')
      ?.emit({ type: 'cameras', cameras: structuredClone(cameras), farmWebcams: [] });
    await farm.whenIdle();
    expect(published).toHaveLength(1);
  });

  it('keeps the farm webcam entries apart and announces them once per read that changes them', async () => {
    const { hooks, farm, adapters } = await setup([printer('a')]);
    const heard: FarmWebcam[][] = [];
    hooks.farmWebcamsChanged.tapPromise('test', async ({ webcams }) => {
      heard.push(webcams);
    });
    expect(farm.farmWebcams('a')).toBeNull();
    const farmWebcams: FarmWebcam[] = [{ uid: 'f1', name: 'Cam (farm)', key: 'k' }];
    adapters.get('a')?.emit({ type: 'cameras', cameras: [], farmWebcams });
    await farm.whenIdle();
    expect(farm.farmWebcams('a')).toEqual(farmWebcams);
    expect(farm.view('a')?.cameras).toEqual([]);
    adapters
      .get('a')
      ?.emit({ type: 'cameras', cameras: [], farmWebcams: structuredClone(farmWebcams) });
    await farm.whenIdle();
    expect(heard).toEqual([farmWebcams]);
    expect(farm.farmWebcams('unknown')).toBeNull();
  });

  it('gives no writer for the farm webcam entries of a printer that is not online', async () => {
    const { farm } = await setup([printer('a')]);
    expect(farm.farmWebcamWriter('a')).toBeNull();
    expect(farm.farmWebcamWriter('unknown')).toBeNull();
  });

  it('announces a printer once when it is gone from storage, not when it reconnects', async () => {
    const { store, hooks, farm } = await setup([printer('a'), printer('b')]);
    const removed: string[] = [];
    hooks.printerRemoved.tap('test', (printer) => {
      removed.push(printer.id);
    });
    await farm.reload('a');
    expect(removed).toEqual([]);
    store.printers = store.printers.filter((p) => p.id !== 'a');
    await farm.reload('a');
    await farm.reload('a');
    expect(removed).toEqual(['a']);
  });

  it('re-reads every printer without restarting adapters and publishes only changed ones', async () => {
    const rack = { id: 'rack', name: 'Cat tower', row: 0, column: 1 };
    const { store, adapters, hooks, farm } = await setup([
      printer('a', { place: rack }),
      printer('b'),
    ]);
    const before = adapters.get('a');
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    store.printers = [printer('a', { place: { ...rack, name: 'Scratching post' } }), printer('b')];
    await farm.refreshAll();
    expect(farm.view('a')?.place).toEqual({ ...rack, name: 'Scratching post' });
    expect(adapters.get('a')).toBe(before);
    expect(before?.stopped).toBe(false);
    expect(published.map((view) => view.id)).toEqual(['a']);

    // A model's new picture reaches the printers that show it, and only them.
    const picture = { id: 'f'.repeat(64), inherited: true };
    store.printers = [
      printer('a', { place: { ...rack, name: 'Scratching post' } }),
      printer('b', { profileId: 'mittens-0.4', photo: picture }),
    ];
    await farm.refreshAll();
    expect(farm.view('b')).toMatchObject({ profileId: 'mittens-0.4', photo: picture });
    expect(published.map((view) => view.id)).toEqual(['a', 'b']);
  });

  it("shows a printer's location and publishes it again when the location changes", async () => {
    const { store, hooks, farm } = await setup([printer('a'), printer('b', { location: ANNEX })]);
    expect(farm.view('a')?.location).toEqual(FARM);
    expect(farm.view('b')?.location).toEqual(ANNEX);
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    store.printers = [printer('a'), printer('b', { location: { ...ANNEX, name: 'Garage' } })];
    await farm.refreshAll();
    expect(farm.view('b')?.location).toEqual({ id: 'annex', name: 'Garage' });
    expect(published.map((view) => view.id)).toEqual(['b']);
  });

  it('re-reads a renamed, retagged or moved printer without restarting its adapter', async () => {
    const rack = { id: 'rack', name: 'Cat tower', row: 0, column: 0 };
    const { store, adapters, hooks, farm } = await setup([printer('a', { place: rack })]);
    const before = adapters.get('a');
    before?.push(online());
    await farm.whenIdle();
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    store.printers = [
      printer('a', { name: 'Mittens', tags: ['small'], place: { ...rack, column: 1 } }),
    ];
    await farm.refresh('a');
    expect(adapters.get('a')).toBe(before);
    expect(before?.stopped).toBe(false);
    expect(farm.view('a')).toMatchObject({
      name: 'Mittens',
      tags: ['small'],
      place: { ...rack, column: 1 },
      snapshot: { klippy: 'ready' },
    });
    expect(published.map((view) => view.name)).toEqual(['Mittens']);
  });

  it('publishes a printer again when its power source changes', async () => {
    const { store, hooks, farm } = await setup([printer('a')]);
    expect(farm.view('a')?.power).toBeNull();
    const published: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view);
    });
    const power = { sourceId: 's1', sourceName: 'Shelf circuit', from: 'printer' as const };
    store.printers = [printer('a', { power })];
    await farm.refresh('a');
    expect(farm.view('a')?.power).toEqual({ ...power, cost: 1 });
    store.printers = [printer('a', { power: { ...power, sourceName: 'Cat shelf' } })];
    await farm.refresh('a');
    await farm.refresh('a');
    expect(published.map((view) => view.power?.sourceName)).toEqual(['Shelf circuit', 'Cat shelf']);
  });

  it('tells the power listeners which source got a new capacity', async () => {
    const { hooks, farm } = await setup([printer('a')]);
    const seen: string[] = [];
    hooks.powerChanged.tapPromise('test', async ({ sourceId }) => {
      seen.push(sourceId);
    });
    await farm.announcePowerChanged('s1');
    expect(seen).toEqual(['s1']);
  });

  it('does not leak an adapter when one printer reloads twice at once', async () => {
    const store = new MemoryStore();
    const made: FakeAdapter[] = [];
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock: new FakeClock(new Date('2026-10-26T01:00:00Z')),
      adapters: () => {
        const adapter = new FakeAdapter();
        made.push(adapter);
        return adapter;
      },
    });
    await farm.start();
    store.printers.push(printer('b'));
    await Promise.all([farm.reload('b'), farm.reload('b')]);
    expect(made.filter((adapter) => !adapter.stopped)).toHaveLength(1);
  });

  it('keeps a mode change made while the printer reloads', async () => {
    const { farm } = await setup([printer('a', { everConnected: true })]);
    await Promise.all([farm.reload('a'), farm.setMode('a', 'manual')]);
    expect(farm.view('a')?.mode).toBe('manual');
  });

  it('does not let a slow update save overwrite a newer snapshot', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const save = store.saveRuntime.bind(store);
    let calls = 0;
    store.saveRuntime = async (id, runtime) => {
      calls += 1;
      if (calls === 1) await gate;
      await save(id, runtime);
    };
    const update = farm.setMode('a', 'manual');
    await new Promise((resolve) => setTimeout(resolve, 0));
    adapters.get('a')?.push(online());
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    await update;
    await farm.whenIdle();
    expect(store.saved.get('a')).toMatchObject({
      mode: 'manual',
      needsCheck: { reason: 'first_connection' },
    });
  });

  it('does not replay an old finished job after a restart', async () => {
    const { store, adapters, farm } = await setup([
      printer('a', {
        everConnected: true,
        lastJobState: 'complete',
        lastKlippy: 'ready',
        plateCleared: true,
      }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.state).toBe('idle');
    // The restart latches the printer, but no finished print is announced again.
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'restart'],
    ]);
  });

  it('remembers since when a printer waits and forgets it once it stops waiting', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toBeNull();

    clock.advance(10 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    const since = new Date('2026-10-26T01:10:00Z');
    expect(farm.view('a')?.state).toBe('awaiting_clear');
    expect(farm.view('a')?.waitingSince).toEqual(since);

    clock.advance(5 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);

    // A connection blip latches the printer (H11) and the wait goes on.
    adapter?.push(emptySnapshot('unreachable'));
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'reconnected' });

    // Renaming or moving the printer reloads it; that does not restart the wait either.
    await farm.reload('a');
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(since);

    await farm.clearNeedsCheck(['a'], WEB);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toBeNull();
  });

  it('remembers when the last print ended, until the next one ends', async () => {
    const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    const adapter = adapters.get('a');
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toBeNull();

    clock.advance(10 * 60_000);
    adapter?.push(online('complete'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:10:00Z'));

    clock.advance(5 * 60_000);
    adapter?.push(online('complete'));
    await farm.clearPlates(['a'], WEB);
    adapter?.push(online('printing'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:10:00Z'));

    // A print that disappears mid-way ends too: its plate holds what was printed so far.
    clock.advance(5 * 60_000);
    adapter?.push(online('standby'));
    await farm.whenIdle();
    expect(store.saved.get('a')?.finishedAt).toEqual(new Date('2026-10-26T01:20:00Z'));
  });

  describe('cooling before clearing', () => {
    const at = (time: string) => new Date(`2026-10-26T${time}Z`);

    it('cools a finished plate, and still records it cleared while it cools', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      expect(farm.view('a')?.coolingS).toBe(0);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      const adapter = adapters.get('a');
      adapter?.push(online('printing'));
      await farm.whenIdle();
      expect(farm.view('a')?.coolingUntil).toBeNull();

      clock.advance(10 * 60_000);
      adapter?.push(online('complete'));
      await farm.whenIdle();
      expect(farm.view('a')).toMatchObject({
        state: 'awaiting_clear',
        waitingSince: at('01:10:00'),
        coolingUntil: at('01:25:00'),
      });

      clock.advance(5 * 60_000);
      const [cleared] = await farm.clearPlates(['a'], WEB);
      expect(cleared).toMatchObject({ state: 'idle', coolingUntil: null });
      expect(farm.lastVisitAt()).toEqual(at('01:15:00'));
    });

    it('does not make a check wait, and cools for what is left once it is confirmed', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      adapters.get('a')?.push(online('printing'));
      adapters.get('a')?.push(online('cancelled'));
      await farm.whenIdle();
      expect(farm.view('a')?.needsCheck).toEqual({ reason: 'print_cancelled' });
      expect(farm.view('a')?.coolingUntil).toBeNull();

      clock.advance(5 * 60_000);
      const [checked] = await farm.clearNeedsCheck(['a'], WEB);
      expect(checked?.coolingUntil).toEqual(at('01:15:00'));
    });

    it('keeps cooling from the stored end of the print after a restart', async () => {
      const { adapters, farm } = await setup([
        printer('a', {
          everConnected: true,
          plateCleared: false,
          lastJobState: 'complete',
          lastKlippy: 'ready',
          finishedAt: at('00:50:00'),
        }),
        printer('b', {
          everConnected: true,
          plateCleared: false,
          lastJobState: 'complete',
          lastKlippy: 'ready',
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      // The restart latches both; once checked, cooling counts from the stored end.
      await farm.clearNeedsCheck(['a', 'b'], WEB);
      expect(farm.view('a')?.coolingUntil).toEqual(at('01:05:00'));
      // Nobody knows when this one ended, so it counts as cooled.
      expect(farm.view('b')?.coolingUntil).toBeNull();
    });

    it('republishes every printer when the cooling time changes', async () => {
      const { adapters, hooks, farm } = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true }),
      ]);
      adapters.get('a')?.push(online());
      adapters.get('b')?.push(online());
      await farm.whenIdle();
      const published: string[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.id);
      });
      await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 0 });
      expect(published).toEqual([]);
      await farm.setFarmSettings({ coolingMin: 10, offlineNotifyMin: 0 });
      expect(published.sort()).toEqual(['a', 'b']);
      expect(farm.view('a')?.coolingS).toBe(600);
    });

    it('cools for the model’s time over the farm’s, and the printer’s own over both', async () => {
      const finished = { everConnected: true, plateCleared: false, finishedAt: at('00:50:00') };
      const { adapters, farm } = await setup([
        printer('a', {
          ...finished,
          overrides: { model: { coolingMin: 30 }, profile: {}, printer: {} },
        }),
        printer('b', {
          ...finished,
          overrides: { model: { coolingMin: 30 }, profile: {}, printer: { coolingMin: 0 } },
        }),
        printer('c', finished),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      for (const id of ['a', 'b', 'c']) adapters.get(id)?.push(online('complete'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a', 'b', 'c'], WEB);
      expect(farm.view('a')).toMatchObject({ coolingS: 1800, coolingUntil: at('01:20:00') });
      expect(farm.view('b')).toMatchObject({ coolingS: 0, coolingUntil: null });
      expect(farm.view('c')).toMatchObject({ coolingS: 900, coolingUntil: at('01:05:00') });
    });

    it('cools for the profile’s time over the model’s, and the printer’s own over both', async () => {
      const finished = { everConnected: true, plateCleared: false, finishedAt: at('00:50:00') };
      const model = { coolingMin: 30 };
      const { adapters, farm } = await setup([
        printer('a', {
          ...finished,
          overrides: { model, profile: { coolingMin: 45 }, printer: {} },
        }),
        printer('b', {
          ...finished,
          overrides: { model, profile: { coolingMin: 45 }, printer: { coolingMin: 0 } },
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      for (const id of ['a', 'b']) adapters.get(id)?.push(online('complete'));
      await farm.whenIdle();
      await farm.clearNeedsCheck(['a', 'b'], WEB);
      expect(farm.view('a')).toMatchObject({ coolingS: 2700, coolingUntil: at('01:35:00') });
      expect(farm.view('b')).toMatchObject({ coolingS: 0, coolingUntil: null });
    });

    it('plans a running print with its own cooling time', async () => {
      const { adapters, farm } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: { coolingMin: 30 }, profile: {}, printer: {} },
        }),
      ]);
      await farm.setFarmSettings({ coolingMin: 15, offlineNotifyMin: 0 });
      const snapshot = online('printing');
      adapters.get('a')?.push({
        ...snapshot,
        job: { ...snapshot.job, progress: 0.5, printDurationS: 600 },
      });
      await farm.whenIdle();
      const view = farm.view('a');
      if (view === null) throw new Error('no view');
      const endsAt = at('01:00:00').getTime() + (view.remainingS ?? Number.NaN) * 1000;
      const plan = nextVisits([view], at('01:00:00'), {
        toleranceS: 0,
        intervalS: 0,
        lastVisitAt: null,
      });
      expect(plan.next?.canGoAt).toEqual(new Date(endsAt + 30 * 60_000));
    });

    it('republishes a printer whose override changed when it is refreshed', async () => {
      const { adapters, hooks, farm, store } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(online());
      await farm.whenIdle();
      const published: number[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.coolingS);
      });
      store.printers = [
        printer('a', {
          everConnected: true,
          overrides: { model: {}, profile: {}, printer: { coolingMin: 5 } },
        }),
      ];
      await farm.refresh('a');
      await farm.refresh('a');
      expect(published).toEqual([300]);
    });

    it('republishes a printer whose profile value changed when it is refreshed', async () => {
      const { adapters, hooks, farm, store } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(online());
      await farm.whenIdle();
      const published: number[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.coolingS);
      });
      store.printers = [
        printer('a', {
          everConnected: true,
          overrides: { model: {}, profile: { coolingMin: 7 }, printer: {} },
        }),
      ];
      await farm.refresh('a');
      await farm.refresh('a');
      expect(published).toEqual([420]);
    });

    it('re-reads a printer whose override of another catalog setting changed', async () => {
      const { adapters, hooks, farm, store } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(online());
      await farm.whenIdle();
      let published = 0;
      hooks.printerUpdated.tap('test', () => {
        published += 1;
      });
      store.printers = [
        printer('a', {
          everConnected: true,
          overrides: { model: {}, profile: {}, printer: { bedLimitMm: 0.2 } },
        }),
      ];
      await farm.refresh('a');
      await farm.refresh('a');
      expect(published).toBe(1);
      store.printers = [
        printer('a', {
          everConnected: true,
          overrides: { model: { bedLimitMm: 0.2 }, profile: {}, printer: {} },
        }),
      ];
      await farm.refresh('a');
      expect(published).toBe(2);
    });
  });

  it('starts the wait of a stored check at startup and ends it when the check is cleared', async () => {
    const { adapters, farm, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    expect(farm.view('a')?.waitingSince).toEqual(new Date('2026-10-26T01:00:00Z'));
    clock.advance(60_000);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(farm.view('a')?.waitingSince).toEqual(new Date('2026-10-26T01:00:00Z'));
    const [cleared] = await farm.clearNeedsCheck(['a'], WEB);
    expect(cleared?.waitingSince).toBeNull();
  });

  it('gives the end of a print as a time by the clock, so a stale view does not look live', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    clock.advance(30 * 60_000);
    const snapshot = online('printing');
    adapters.get('a')?.push({
      ...snapshot,
      job: { ...snapshot.job, printDurationS: 600, estimatedTotalS: 1500, progress: null },
    });
    await farm.whenIdle();
    expect(farm.view('a')?.remainingS).toBe(900);
    expect(farm.view('a')?.endsAt).toEqual(new Date('2026-10-26T01:45:00Z'));

    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.endsAt).toBeNull();
  });

  it("ends a print by its plate version's time from history, when the run has one", async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    clock.advance(30 * 60_000);
    const snapshot = online('printing');
    adapters.get('a')?.push({
      ...snapshot,
      job: { ...snapshot.job, printDurationS: 600, estimatedTotalS: 1500, progress: null },
    });
    await farm.whenIdle();
    expect(farm.view('a')?.historyTotalS).toBeNull();

    await farm.notePrintTime('a', 1200);
    expect(farm.view('a')?.remainingS).toBe(600);
    expect(farm.view('a')?.endsAt).toEqual(new Date('2026-10-26T01:40:00Z'));
    expect(farm.view('a')?.historyTotalS).toBe(1200);

    await farm.notePrintTime('a', null);
    expect(farm.view('a')?.remainingS).toBe(900);
    expect(farm.view('a')?.historyTotalS).toBeNull();
  });

  describe('a plate whose code takes the parts off', () => {
    const repeat = { passes: 3, from: 0.1, to: 0.9, filamentMm: null, inner: [] };
    const path = 'wands.gcode';
    const shows = (state: JobState) => {
      const snapshot = online(state);
      return { ...snapshot, job: { ...snapshot.job, filename: path } };
    };
    const note = { repeat, path, clears: true, made: 2, planned: 3, markS: 0 };

    async function ends(state: JobState, change: Partial<RepeatNote> = {}) {
      const made = await setup([printer('a', { everConnected: true })]);
      made.adapters.get('a')?.push(shows('printing'));
      await made.farm.whenIdle();
      await made.farm.noteRepeat('a', { ...note, ...change });
      made.adapters.get('a')?.push(shows(state));
      await made.farm.whenIdle();
      return made;
    }

    it('is free as soon as the file ends complete', async () => {
      const { farm, store } = await ends('complete');
      expect(farm.view('a')).toMatchObject({ state: 'idle', coolingUntil: null });
      expect(store.notifications.map((one) => one.kind)).not.toContain('print_finished');
    });

    it.each(['cancelled', 'error'] as const)('waits for a person after %s', async (state) => {
      const { farm } = await ends(state);
      expect(farm.view('a')?.state).not.toBe('idle');
    });

    it('waits for a person without the setting, and after another file', async () => {
      expect((await ends('complete', { clears: false })).farm.view('a')?.state).toBe(
        'awaiting_clear',
      );
      expect((await ends('complete', { path: 'mouse.gcode' })).farm.view('a')?.state).toBe(
        'awaiting_clear',
      );
    });
  });

  it('ends a print that repeats its plate by the passes left, and its pass on its own', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    clock.advance(30 * 60_000);
    const snapshot = online('printing');
    adapters.get('a')?.push({
      ...snapshot,
      job: { ...snapshot.job, printDurationS: 2000, estimatedTotalS: 1500, progress: 0 },
    });
    await farm.whenIdle();
    expect(farm.view('a')?.passes).toBeNull();

    const repeat = { passes: null, from: 0.1, to: 0.9, filamentMm: null, inner: [] };
    const note = { repeat, path: 'wands.gcode', clears: false, made: 1, markS: 1500 };
    await farm.noteRepeat('a', { ...note, planned: 3 });
    expect(farm.view('a')).toMatchObject({
      remainingS: 2500,
      endsAt: new Date('2026-10-26T02:11:40Z'),
      passes: {
        number: 2,
        planned: 3,
        progress: 0,
        remainingS: 1000,
        endsAt: new Date('2026-10-26T01:46:40Z'),
        printProgress: 1 / 3,
      },
    });

    await farm.noteRepeat('a', { ...note, planned: null });
    expect(farm.view('a')).toMatchObject({
      remainingS: null,
      endsAt: null,
      passes: { number: 2, planned: null, remainingS: 1000, printProgress: null },
    });

    await farm.noteRepeat('a', null);
    expect(farm.view('a')?.passes).toBeNull();
  });

  it('places the spool runout it was told in time, sliding with a pause', async () => {
    const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
    clock.advance(30 * 60_000);
    const snapshot = online('printing');
    const at = (printDurationS: number, state: 'printing' | 'paused' = 'printing') => ({
      ...snapshot,
      job: { ...snapshot.job, state, printDurationS, estimatedTotalS: 7200, progress: null },
    });
    adapters.get('a')?.push(at(600));
    await farm.whenIdle();
    expect(farm.view('a')?.spoolRunout).toBeNull();

    await farm.noteSpoolRunout('a', {
      atPrintS: 600,
      fromS: 1200,
      toS: 1800,
      untilEnd: false,
      tool: null,
      likely: { atS: 200, tool: 1 },
    });
    expect(farm.view('a')?.spoolRunout).toEqual({
      from: new Date('2026-10-26T01:50:00Z'),
      to: new Date('2026-10-26T02:00:00Z'),
      untilEnd: false,
      tool: null,
      likely: { at: new Date('2026-10-26T01:33:20Z'), tool: 1 },
    });

    // Ten minutes later the print has printed five of them and paused: the rest moves on with now.
    clock.advance(10 * 60_000);
    adapters.get('a')?.push(at(900, 'paused'));
    await farm.whenIdle();
    expect(farm.view('a')?.spoolRunout?.from).toEqual(new Date('2026-10-26T01:55:00Z'));
    // The likely moment was 100 s of printing ago: it is not moved up to now.
    expect(farm.view('a')?.spoolRunout?.likely?.at).toEqual(new Date('2026-10-26T01:38:20Z'));

    // A period past the print's end ends with it; one that begins after it is none.
    await farm.noteSpoolRunout('a', {
      atPrintS: 900,
      fromS: 6000,
      toS: 7000,
      untilEnd: false,
      tool: null,
      likely: { atS: 6900, tool: null },
    });
    expect(farm.view('a')?.spoolRunout).toMatchObject({
      to: farm.view('a')?.endsAt,
      untilEnd: true,
      likely: null,
    });
    await farm.noteSpoolRunout('a', {
      atPrintS: 900,
      fromS: 7000,
      toS: 7200,
      untilEnd: false,
      tool: null,
      likely: null,
    });
    expect(farm.view('a')?.spoolRunout).toBeNull();

    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.spoolRunout).toBeNull();
  });

  it('says nothing comes from history while no print has an end', async () => {
    const { farm } = await setup([printer('a', { everConnected: true })]);
    await farm.notePrintTime('a', 1200);
    expect(farm.view('a')?.remainingS).toBeNull();
    expect(farm.view('a')?.historyTotalS).toBeNull();
  });

  it('records a confirmed check as the last visit to the farm', async () => {
    const { store, farm, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true }),
    ]);
    expect(farm.lastVisitAt()).toBeNull();
    clock.advance(5 * 60_000);
    await farm.clearNeedsCheck(['b'], WEB);
    expect(farm.lastVisitAt()).toBeNull();
    await farm.clearNeedsCheck(['a'], WEB);
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
    expect(store.lastVisit).toEqual(new Date('2026-10-26T01:05:00Z'));
  });

  it("records a confirmed check on the printer's location only", async () => {
    const { store, farm, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', {
        everConnected: true,
        location: ANNEX,
        needsCheck: { reason: 'print_failed' },
      }),
    ]);
    clock.advance(5 * 60_000);
    await farm.clearNeedsCheck(['b'], WEB);
    const visit = new Date('2026-10-26T01:05:00Z');
    expect(farm.lastVisitAt(ANNEX.id)).toEqual(visit);
    expect(farm.lastVisitAt(FARM.id)).toBeNull();
    expect(store.visits).toEqual(new Map([[ANNEX.id, visit]]));
  });

  it('does not count a check confirmed on an out-of-service printer as a visit', async () => {
    const { store, farm, clock } = await setup([
      printer('a', {
        everConnected: true,
        mode: 'out_of_service',
        needsCheck: { reason: 'print_failed' },
      }),
      printer('b', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    clock.advance(5 * 60_000);
    const [confirmed] = await farm.clearNeedsCheck(['a'], WEB);
    expect(confirmed?.needsCheck).toBeNull();
    expect(farm.lastVisitAt()).toBeNull();
    expect(store.lastVisit).toBeNull();

    // Together with a printer in service, it is a visit.
    await farm.clearNeedsCheck(['a', 'b'], WEB);
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
  });

  it('knows the last visit after a restart', async () => {
    const { farm } = await setup([], (s) => {
      s.lastVisit = new Date('2026-10-26T00:40:00Z');
    });
    expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T00:40:00Z'));
  });

  it('publishes the cleared printers after the last visit is known', async () => {
    const { farm, hooks } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    const seen: Array<Date | null> = [];
    hooks.printerUpdated.tap('test', () => {
      seen.push(farm.lastVisitAt());
    });
    await farm.clearNeedsCheck(['a'], WEB);
    expect(seen).toEqual([new Date('2026-10-26T01:00:00Z')]);
  });
  describe('temperature history', () => {
    function warm(bed: number): PrinterSnapshot {
      return {
        ...online(),
        heaters: [
          { id: 'heater_bed', kind: 'bed', temperature: bed, target: 60, power: 1, maxPower: 1 },
        ],
      };
    }

    it('records readings of a ready printer and leaves a gap while it is offline', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      adapter?.push(warm(30));
      await farm.whenIdle();
      clock.advance(10_000);
      adapter?.push(warm(40));
      await farm.whenIdle();
      clock.advance(5_000);
      adapter?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      clock.advance(10_000);
      const history = farm.temperatures('a', 3600);
      expect(history?.from).toEqual(new Date('2026-10-26T01:00:00Z'));
      expect(history?.series[0]?.temperatures).toEqual([30, 30, 40, null, null, null]);
      expect(farm.temperatures('unknown', 3600)).toBeNull();
    });

    it('leaves the time Klipper was down empty after a restart backfills', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      adapter?.push(warm(250));
      await farm.whenIdle();
      clock.advance(60_000);
      const down: PrinterSnapshot = {
        ...online(),
        klippy: 'shutdown',
        stateMessage: 'Heater heater_bed not heating at expected rate',
      };
      // The adapter polls while Klipper is down, about every two seconds.
      for (let i = 0; i < 90; i++) {
        adapter?.push(down);
        await farm.whenIdle();
        clock.advance(2_000);
      }
      adapter?.push(warm(40));
      const temperatures = Array.from({ length: 241 }, (_, i) => (i < 240 ? 250 : 40));
      adapter?.emit({
        type: 'temperature_history',
        intervalS: 1,
        series: [{ id: 'heater_bed', kind: 'bed', temperatures, targets: null, powers: null }],
      });
      await farm.whenIdle();
      const values = farm.temperatures('a', 3600)?.series[0]?.temperatures ?? [];
      expect(values.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => 250));
      expect(values.slice(12, 48)).toEqual(Array.from({ length: 36 }, () => null));
      expect(values.at(-1)).toBe(40);
    });

    it('fills the time before the connection from the history the printer kept', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      clock.advance(10_000);
      adapters.get('a')?.emit({
        type: 'temperature_history',
        intervalS: 5,
        series: [
          {
            id: 'heater_bed',
            kind: 'bed',
            temperatures: [20, 25, 28],
            targets: [60, 60, 60],
            powers: [1, 1, 1],
          },
        ],
      });
      adapters.get('a')?.push(warm(30));
      await farm.whenIdle();
      expect(farm.temperatures('a', 3600)?.series[0]?.temperatures).toEqual([20, 25, 30]);
    });
  });

  describe('host details and config files', () => {
    it('asks the printer for them, and knows nothing of an unknown printer', async () => {
      const { farm } = await setup([printer('a', { everConnected: true })]);
      expect(farm.hostInfo('a')?.hostname).toBe('mittens');
      expect(await farm.configFiles('a')).toEqual([
        { path: 'printer.cfg', sizeBytes: 10, modifiedAt: new Date('2026-10-25T12:00:00Z') },
      ]);
      expect(await farm.readConfigFile('a', 'printer.cfg', 1024)).toBe('[printer]\n');
      await expect(farm.readConfigFile('a', 'printer.cfg', 3)).rejects.toMatchObject({
        problem: 'too_large',
      });
      const { signal } = new AbortController();
      expect(await farm.logEnd('a', 1024, signal)).toBe('mew\n');
      expect(await farm.logEnd('unknown', 1024, signal)).toBeNull();
      expect(farm.hostInfo('unknown')).toBeNull();
      expect(await farm.configFiles('unknown')).toBeNull();
      expect(await farm.readConfigFile('unknown', 'printer.cfg', 1024)).toBeNull();
    });
  });

  describe('a printer left on', () => {
    const HOUR_MS = 60 * 60_000;

    function hot(job: JobState = 'standby'): PrinterSnapshot {
      return {
        ...online(job),
        heaters: [
          {
            id: 'heater_bed',
            kind: 'bed',
            temperature: 60,
            target: 60,
            power: 0.3,
            maxPower: null,
          },
        ],
      };
    }
    const warnings = (store: MemoryStore) =>
      store.notifications.filter((notification) => notification.kind === 'printer_warning');

    async function leftOnFarm() {
      const context = await setup([printer('a', awaitingCheck)]);
      await context.farm.setFarmSettings({ leftOnWarnMin: 60 });
      return { ...context, adapter: fakeAdapter(context.adapters, 'a') };
    }

    it('warns about a printer out of service and keeps the notification open', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      await farm.setMode('a', 'out_of_service');
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([
        expect.objectContaining({
          reason: 'left_on',
          toGroupChats: true,
          toPrivateChats: true,
          closedAt: null,
        }),
      ]);
      adapter.push(online());
      await farm.whenIdle();
      expect(warnings(store)).toEqual([
        expect.objectContaining({ reason: 'left_on', closedReason: 'warning_cleared' }),
      ]);
    });

    it('keeps an open left-on notification when the printer goes out of service', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      await farm.setMode('a', 'out_of_service');
      expect(warnings(store)).toEqual([
        expect.objectContaining({ reason: 'left_on', closedAt: null }),
      ]);
    });

    it('warns once when a printer stays left on for the threshold', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(59 * 60_000);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
      clock.advance(60_000);
      await farm.checkLeftOn();
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([
        expect.objectContaining({
          reason: 'left_on',
          recipientIds: null,
          toGroupChats: true,
          toPrivateChats: true,
        }),
      ]);
      expect(farm.view('a')?.warnings.map((warning) => warning.condition)).toEqual(['left_on']);
    });

    describe('a long pause with a hot nozzle (notifications design 7.4)', () => {
      const pausedHot = (temperature = 220, target = 220): PrinterSnapshot => ({
        ...online('paused'),
        heaters: [
          { id: 'extruder', kind: 'extruder', temperature, target, power: 0.4, maxPower: null },
        ],
      });

      it('Tiger paused with 220 °C warns the dispatcher after leftOnWarnMin with nobody on site', async () => {
        const { store, adapter, farm, clock } = await leftOnFarm();
        farm.setShiftResolver(async () => []);
        farm.setAudiences({
          dispatchers: async () => ['u-boss'],
          wakeOnFailure: async () => [],
          managers: async () => [],
          controllers: async () => ['u-boss'],
        });
        adapter.push(online('printing'));
        adapter.push(pausedHot());
        await farm.whenIdle();
        clock.advance(59 * 60_000);
        await farm.checkLeftOn();
        expect(warnings(store)).toEqual([]);
        clock.advance(60_000);
        await farm.checkLeftOn();
        await farm.checkLeftOn();
        expect(warnings(store)).toEqual([
          expect.objectContaining({
            reason: 'paused_hot_nozzle',
            detail: '220',
            shelf: 'now',
            held: false,
            recipientIds: ['u-boss'],
            privateChatIds: ['u-boss'],
          }),
        ]);
        // It never changes a temperature: the nozzle keeps its target until the print goes on.
        expect(farm.view('a')?.snapshot.heaters[0]?.target).toBe(220);
        adapter.push(online('printing'));
        await farm.whenIdle();
        expect(warnings(store)[0]?.closedReason).toBe('warning_cleared');
      });

      it('someone on site, no warning', async () => {
        const { store, adapter, farm, clock } = await leftOnFarm();
        farm.setShiftResolver(async () => ['u-ann']);
        adapter.push(online('printing'));
        adapter.push(pausedHot());
        await farm.whenIdle();
        clock.advance(HOUR_MS);
        await farm.checkLeftOn();
        expect(warnings(store)).toEqual([]);
      });

      it('off on the model, no warning', async () => {
        const { store, adapter, farm, clock } = await leftOnFarm();
        await farm.setFarmSettings({ leftOnWarnMin: 60, pausedHotNozzle: 'off' });
        adapter.push(online('printing'));
        adapter.push(pausedHot());
        await farm.whenIdle();
        clock.advance(HOUR_MS);
        await farm.checkLeftOn();
        expect(warnings(store)).toEqual([]);
      });
    });

    it('warns about powered motors without any new snapshot', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push({ ...online(), steppersEnabled: true });
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      expect(warnings(store).map((notification) => notification.reason)).toEqual(['left_on']);
    });

    it('closes the warning and its notification once everything is off', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      adapter.push(online());
      await farm.whenIdle();
      expect(store.log.map((entry) => entry.clearedAt)).toEqual([clock.now()]);
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(warnings(store)[0]?.closedReason).toBe('warning_cleared');
    });

    it('starts again from zero after the printer was switched off', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(50 * 60_000);
      adapter.push(online());
      await farm.whenIdle();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(50 * 60_000);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
    });

    it('does not warn while a print runs', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot('printing'));
      await farm.whenIdle();
      clock.advance(2 * HOUR_MS);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
    });

    it('never warns about a paused print, however long the pause and with its motors held', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot('printing'));
      adapter.push({ ...hot('paused'), steppersEnabled: true });
      await farm.whenIdle();
      clock.advance(24 * HOUR_MS);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
      expect(farm.view('a')?.warnings).toEqual([]);
    });

    it('keeps counting while the printer is offline for a moment', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(30 * 60_000);
      adapter.push(emptySnapshot('unreachable'));
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(30 * 60_000);
      await farm.checkLeftOn();
      expect(warnings(store).map((notification) => notification.reason)).toEqual(['left_on']);
    });

    it('does not warn with a threshold of 0', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      await farm.setFarmSettings({ leftOnWarnMin: 0 });
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(2 * HOUR_MS);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
    });

    it('closes an open warning when the check is turned off', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      await farm.setFarmSettings({ leftOnWarnMin: 0 });
      await farm.checkLeftOn();
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(warnings(store)[0]?.closedReason).toBe('warning_cleared');
    });

    it('tries again when the warning cannot be written', async () => {
      const { store, adapter, farm, clock } = await leftOnFarm();
      const errors: string[] = [];
      farm.setHookErrorHandler((_error, tap) => errors.push(tap));
      const add = store.addWarning.bind(store);
      store.addWarning = async () => {
        throw new Error('disk full');
      };
      adapter.push(hot());
      await farm.whenIdle();
      clock.advance(HOUR_MS);
      await farm.checkLeftOn();
      expect(errors).toEqual(['printer-log']);
      expect(warnings(store)).toEqual([]);
      store.addWarning = add;
      await farm.checkLeftOn();
      expect(warnings(store).map((notification) => notification.reason)).toEqual(['left_on']);
    });

    it('keeps an open warning across a restart without a second notification', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)], (s) => {
        s.log.push({
          id: 'w1',
          printerId: 'a',
          condition: 'left_on',
          subject: null,
          severity: 'warning',
          message: null,
          value: null,
          raisedAt: new Date('2026-10-25T22:00:00Z'),
          clearedAt: null,
        });
      });
      await farm.setFarmSettings({ leftOnWarnMin: 60 });
      fakeAdapter(adapters, 'a').push(hot());
      await farm.whenIdle();
      clock.advance(2 * HOUR_MS);
      await farm.checkLeftOn();
      expect(warnings(store)).toEqual([]);
      expect(farm.view('a')?.warnings.map((warning) => warning.id)).toEqual(['w1']);
    });
  });

  describe('printer warnings', () => {
    function hot(cpuTemperature: number): PrinterSnapshot {
      const snapshot = online();
      return {
        ...snapshot,
        health: {
          ...snapshot.health,
          host: { cpuTemperature, throttled: [], throttledSinceBoot: [], bootedAtS: null },
        },
      };
    }

    it('logs and notifies a warning once, and clears it after a quiet period', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      const adapter = adapters.get('a');
      // A board counts as overheating once it has read hot for a while (F189).
      adapter?.push(hot(85));
      await farm.whenIdle();
      expect(store.notifications).toEqual([]);
      clock.advance(OVERHEAT_CONFIRM_S * 1000);
      adapter?.push(hot(85));
      adapter?.push(hot(86));
      await farm.whenIdle();
      expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
        ['printer_warning', 'host_overheating'],
      ]);
      expect(store.log).toMatchObject([
        { printerId: 'a', condition: 'host_overheating', value: 85, clearedAt: null },
      ]);
      expect(farm.view('a')?.warnings).toEqual([
        {
          id: 'w1',
          condition: 'host_overheating',
          subject: null,
          severity: 'warning',
          message: null,
          value: 85,
          raisedAt: new Date('2026-10-26T01:00:10Z'),
        },
      ]);

      adapter?.push(hot(60));
      await farm.whenIdle();
      expect(farm.view('a')?.warnings).toHaveLength(1);
      clock.advance(WARNING_QUIET_S * 1000);
      adapter?.push(hot(60));
      await farm.whenIdle();
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(store.log[0]?.clearedAt).toEqual(clock.now());
      expect(store.notifications).toHaveLength(1);
    });

    it('logs a Klipper shutdown without a second notification next to the check', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push({
        ...online(),
        klippy: 'shutdown',
        stateMessage: "MCU 'mcu' shutdown: Timer too close",
      });
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check']);
      expect(store.log).toMatchObject([
        { condition: 'klipper_shutdown', message: "MCU 'mcu' shutdown: Timer too close" },
      ]);
    });

    it('logs each Klipper shutdown, even two within the quiet period', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = adapters.get('a');
      const shutdown = (stateMessage: string): PrinterSnapshot => ({
        ...online(),
        klippy: 'shutdown',
        stateMessage,
      });
      adapter?.push(shutdown('Heater extruder not heating at expected rate'));
      await farm.whenIdle();
      clock.advance(60_000);
      adapter?.push(online());
      await farm.whenIdle();
      expect(store.log[0]?.clearedAt).toEqual(clock.now());
      clock.advance(60_000);
      adapter?.push(shutdown("MCU 'mcu' shutdown: Timer too close"));
      await farm.whenIdle();
      clock.advance(60_000);
      // Firmware restarted from the shutdown into another one, with no ready moment between.
      adapter?.push(shutdown('Lost communication with MCU'));
      await farm.whenIdle();
      expect(store.log.map((entry) => [entry.message, entry.clearedAt !== null])).toEqual([
        ['Heater extruder not heating at expected rate', true],
        ["MCU 'mcu' shutdown: Timer too close", true],
        ['Lost communication with MCU', false],
      ]);
    });

    it('still publishes and notifies when the error log cannot be written', async () => {
      const { store, adapters, farm, hooks } = await setup([printer('a', { everConnected: true })]);
      const errors: string[] = [];
      farm.setHookErrorHandler((error, tap) => errors.push(`${tap}: ${String(error)}`));
      store.addWarning = async () => {
        throw new Error('the database is napping');
      };
      const published: string[] = [];
      hooks.printerUpdated.tap('test', (view) => {
        published.push(view.state);
      });
      adapters.get('a')?.push({ ...online(), klippy: 'shutdown', stateMessage: 'Purr' });
      await farm.whenIdle();
      adapters.get('a')?.push(emptySnapshot('unreachable'));
      await farm.whenIdle();
      expect(store.notifications.map((n) => n.kind)).toEqual(['needs_check', 'printer_offline']);
      expect(published.length).toBeGreaterThanOrEqual(2);
      expect(errors).toContain('printer-log: Error: the database is napping');
    });

    it('does not raise a warning again after a restart', async () => {
      const { store, adapters, farm } = await setup([printer('a', awaitingCheck)], (s) => {
        s.log.push({
          id: 'w1',
          printerId: 'a',
          condition: 'host_overheating',
          subject: null,
          severity: 'warning',
          message: null,
          value: 85,
          raisedAt: new Date('2026-10-25T22:00:00Z'),
          clearedAt: null,
        });
      });
      expect(farm.view('a')?.warnings.map((warning) => warning.id)).toEqual(['w1']);
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      expect(store.notifications).toEqual([]);
      expect(store.log).toHaveLength(1);
    });

    it('logs and notifies a dip since boot once, without showing it as active', async () => {
      const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
      const dipped: PrinterSnapshot = {
        ...online(),
        health: {
          ...online().health,
          host: {
            cpuTemperature: 50,
            throttled: [],
            throttledSinceBoot: ['under_voltage'],
            bootedAtS: 1_793_070_000,
          },
        },
      };
      adapters.get('a')?.push(dipped);
      clock.advance(WARNING_QUIET_S * 3000);
      adapters.get('a')?.push(dipped);
      await farm.whenIdle();
      expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
        ['printer_warning', 'host_under_voltage_since_boot'],
      ]);
      expect(store.log).toMatchObject([
        { condition: 'host_under_voltage_since_boot', value: 1_793_070_000 },
      ]);
      expect(farm.view('a')?.warnings).toEqual([]);
    });

    it('judges against the farm limits it is given', async () => {
      const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
      await farm.setFarmSettings({ hostTemperatureLimitC: 90 });
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      expect(store.log).toEqual([]);
    });

    it('uses the printer’s limit in a warning', async () => {
      const { store, adapters, farm, clock } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: {}, profile: {}, printer: { hostTemperatureLimitC: 70 } },
        }),
        printer('b', { everConnected: true }),
      ]);
      await farm.setFarmSettings({ hostTemperatureLimitC: 90 });
      for (const step of [0, OVERHEAT_CONFIRM_S * 1000]) {
        clock.advance(step);
        adapters.get('a')?.push(hot(75));
        adapters.get('b')?.push(hot(75));
        await farm.whenIdle();
      }
      expect(store.log).toMatchObject([{ printerId: 'a', condition: 'host_overheating' }]);
    });

    it('lets a printer’s own MCU limit win over the farm’s', async () => {
      const { adapters, farm, clock } = await setup([
        printer('a', {
          everConnected: true,
          overrides: { model: { mcuTemperatureLimitC: 100 }, profile: {}, printer: {} },
        }),
        printer('b', {
          everConnected: true,
          overrides: {
            model: { mcuTemperatureLimitC: 100 },
            profile: {},
            printer: { mcuTemperatureLimitC: 60 },
          },
        }),
        printer('c', { everConnected: true }),
      ]);
      await farm.setFarmSettings({ mcuTemperatureLimitC: 70 });
      const mcuAt75: PrinterSnapshot = {
        ...online(),
        sensors: [{ id: 'mcu', kind: 'mcu', temperature: 75 }],
      };
      for (const step of [0, OVERHEAT_CONFIRM_S * 1000]) {
        clock.advance(step);
        for (const id of ['a', 'b', 'c']) adapters.get(id)?.push(mcuAt75);
        await farm.whenIdle();
      }
      const overheating = (id: string) =>
        farm.view(id)?.warnings.map((warning) => warning.condition) ?? [];
      expect(overheating('a')).toEqual([]);
      expect(overheating('b')).toEqual(['mcu_overheating']);
      expect(overheating('c')).toEqual(['mcu_overheating']);
    });

    it('keeps open warnings when a printer reconnects with a new address', async () => {
      const { adapters, farm, clock } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      clock.advance(OVERHEAT_CONFIRM_S * 1000);
      adapters.get('a')?.push(hot(85));
      await farm.whenIdle();
      await farm.reload('a');
      expect(farm.view('a')?.warnings.map((warning) => warning.condition)).toEqual([
        'host_overheating',
      ]);
    });
  });

  describe('the last work at the printers', () => {
    const t0 = new Date('2026-10-26T01:00:00Z');
    const later = (min: number) => new Date(t0.getTime() + min * 60_000);

    it('remembers when a print last started at each location, and keeps it', async () => {
      const { store, adapters, farm, clock } = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true, location: ANNEX }),
      ]);
      fakeAdapter(adapters, 'a').push(online('standby'));
      await farm.whenIdle();
      expect(farm.lastPrintStartAt(FARM.id)).toBeNull();
      clock.advance(5 * 60_000);
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      expect(farm.lastPrintStartAt(FARM.id)).toEqual(later(5));
      expect(farm.lastPrintStartAt(ANNEX.id)).toBeNull();
      expect(store.starts.get(FARM.id)).toEqual(later(5));
      // Still printing, or printing again after a pause, is no new start.
      clock.advance(5 * 60_000);
      fakeAdapter(adapters, 'a').push(online('printing'));
      fakeAdapter(adapters, 'a').push(online('paused'));
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      expect(farm.lastPrintStartAt(FARM.id)).toEqual(later(5));
      await farm.stop();
      const again = await setup([], (next) => {
        next.starts = store.starts;
      });
      expect(again.farm.lastPrintStartAt(FARM.id)).toEqual(later(5));
    });

    it('does not count a print on a printer out of service', async () => {
      const { adapters, farm } = await setup([
        printer('a', { everConnected: true, mode: 'out_of_service' }),
      ]);
      fakeAdapter(adapters, 'a').push(online('printing'));
      await farm.whenIdle();
      expect(farm.lastPrintStartAt(FARM.id)).toBeNull();
    });

    it('is the later of the last visit and the last print start', async () => {
      const { adapters, farm, clock } = await setup([
        printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
        printer('b', { everConnected: true }),
      ]);
      expect(farm.lastWorkAt(FARM.id)).toBeNull();
      await farm.clearPlates(['a'], WEB);
      expect(farm.lastWorkAt(FARM.id)).toEqual(t0);
      clock.advance(3 * 60_000);
      fakeAdapter(adapters, 'b').push(online('printing'));
      await farm.whenIdle();
      expect(farm.lastWorkAt(FARM.id)).toEqual(later(3));
    });
  });

  describe('clearing plates', () => {
    /** A printer whose print has finished and whose plate waits to be cleared. */
    function finished(id: string, overrides: Partial<StoredPrinter> = {}): StoredPrinter {
      return printer(id, {
        everConnected: true,
        plateCleared: false,
        lastJobState: 'complete',
        lastKlippy: 'ready',
        ...overrides,
      });
    }

    it('clears the plate, saves it and keeps a check the printer also waits for', async () => {
      const { store, adapters, farm } = await setup([
        finished('a', { lastJobState: 'cancelled', needsCheck: { reason: 'print_cancelled' } }),
      ]);
      adapters.get('a')?.push(online('cancelled'));
      await farm.whenIdle();
      expect(farm.view('a')?.state).toBe('awaiting_clear');

      const [cleared] = await farm.clearPlates(['a'], WEB);
      expect(cleared?.state).toBe('idle');
      expect(cleared?.needsCheck).toEqual({ reason: 'print_cancelled' });
      expect(store.saved.get('a')).toMatchObject({
        plateCleared: true,
        needsCheck: { reason: 'print_cancelled' },
      });
    });

    it('refuses printers that are printing or paused and clears none of the plates', async () => {
      const { store, adapters, farm } = await setup([
        printer('a', { everConnected: true }),
        printer('b', { everConnected: true }),
        finished('c'),
      ]);
      adapters.get('a')?.push(online('printing'));
      adapters.get('b')?.push(online('printing'));
      adapters.get('b')?.push(online('paused'));
      adapters.get('c')?.push(online('complete'));
      await farm.whenIdle();
      store.saved.clear();

      const refused = farm.clearPlates(['a', 'b', 'c'], WEB);
      await expect(refused).rejects.toBeInstanceOf(PlateInUseError);
      await expect(refused).rejects.toMatchObject({
        printers: [
          { id: 'a', name: 'cat-a' },
          { id: 'b', name: 'cat-b' },
        ],
      });
      expect(farm.view('c')?.state).toBe('awaiting_clear');
      expect(store.saved.size).toBe(0);
      expect(farm.lastVisitAt()).toBeNull();
    });

    it('clearing plates raises plateCleared with the printers whose plates were not cleared yet', async () => {
      const { adapters, farm, hooks } = await setup([
        finished('a'),
        printer('b', { everConnected: true }),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online());
      await farm.whenIdle();
      const raised: Array<{
        printers: Array<{ id: string; outcome: ClearOutcome }>;
        by: string | null;
      }> = [];
      hooks.plateCleared.tap('test', (change) => {
        raised.push(change);
      });

      await farm.clearPlates(['a', 'b'], { userId: 'account-1', via: 'bot' });
      expect(raised).toEqual([
        { printers: [{ id: 'a', outcome: 'good' }], by: 'account-1', via: 'bot' },
      ]);

      // Nothing was waiting the second time, so no hook.
      await farm.clearPlates(['a', 'b'], WEB);
      expect(raised).toHaveLength(1);
    });

    it('clearing plates announces each printer with the outcome given for it', async () => {
      const { adapters, farm, hooks } = await setup([finished('a'), finished('b')]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      const raised: Array<Array<{ id: string; outcome: ClearOutcome; runId?: string }>> = [];
      hooks.plateCleared.tap('test', ({ printers }) => {
        raised.push(printers);
      });

      await farm.clearPlates(
        ['a', 'b'],
        WEB,
        new Map([['a', { outcome: 'all_rejected', runId: 'run-a' }]]),
      );
      expect(raised).toEqual([
        [
          { id: 'a', outcome: 'all_rejected', runId: 'run-a' },
          { id: 'b', outcome: 'good' },
        ],
      ]);
    });

    it('repair, all rejected clears the plate and sends the printer to repair in one step', async () => {
      const { adapters, farm, hooks, store, clock } = await setup([finished('a')]);
      adapters.get('a')?.push(online('complete'));
      await farm.whenIdle();
      const published: Array<{ mode: string; state: string }> = [];
      hooks.printerUpdated.tap('test', (view) => {
        if (view.id === 'a') published.push({ mode: view.mode, state: view.state });
      });
      const raised: Array<Array<{ id: string; outcome: ClearOutcome }>> = [];
      hooks.plateCleared.tap('test', ({ printers }) => {
        raised.push(printers);
      });

      const [view] = await farm.clearPlates(
        ['a'],
        { userId: 'murka', via: 'web' },
        new Map([
          [
            'a',
            {
              outcome: 'repair_all_rejected',
              repair: { name: 'Murka', reasons: ['clogged_nozzle', 'other'], note: 'fan duct' },
            },
          ],
        ]),
      );
      expect(view?.mode).toBe('out_of_service');
      expect(view?.repair).toEqual({
        since: clock.now(),
        userId: 'murka',
        name: 'Murka',
        via: 'web',
        reasons: ['clogged_nozzle', 'other'],
        note: 'fan duct',
      });
      expect(store.saved.get('a')).toMatchObject({ plateCleared: true, mode: 'out_of_service' });
      // No view ever showed the printer cleared and still in service.
      expect(published.filter(({ mode }) => mode !== 'out_of_service')).not.toContainEqual(
        expect.objectContaining({ state: 'idle' }),
      );
      expect(raised).toEqual([[{ id: 'a', outcome: 'repair_all_rejected' }]]);
    });

    it('a refused repair clear leaves the mode as it was', async () => {
      const { adapters, farm } = await setup([printer('a', { everConnected: true })]);
      adapters.get('a')?.push(online('printing'));
      await farm.whenIdle();
      const refused = farm.clearPlates(
        ['a'],
        WEB,
        new Map([
          [
            'a',
            { outcome: 'repair_all_rejected', repair: { name: null, reasons: [], note: null } },
          ],
        ]),
      );
      await expect(refused).rejects.toBeInstanceOf(PlateInUseError);
      expect(farm.view('a')?.mode).toBe('auto');
    });

    it('a clear records plate_cleared with the person, the channel and the run they saw', async () => {
      const { adapters, farm, hooks, store, clock } = await setup([
        finished('a'),
        finished('b', { location: ANNEX }),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      const told: FarmAction[] = [];
      hooks.actionRecorded.tap('test', (action) => {
        told.push(action);
      });

      await farm.clearPlates(
        ['a', 'b'],
        { userId: 'ann', via: 'web' },
        new Map([['a', { outcome: 'good', runId: 'run-a' }]]),
      );
      expect(store.actions).toEqual([
        {
          id: 'act1',
          kind: 'plate_cleared',
          printerId: 'a',
          printerName: 'cat-a',
          locationId: FARM.id,
          runId: 'run-a',
          userId: 'ann',
          via: 'web',
          at: clock.now(),
        },
        expect.objectContaining({ printerId: 'b', locationId: ANNEX.id, runId: null }),
      ]);
      expect(told).toEqual(store.actions);
    });

    it('a plate cleared twice records one action, the first', async () => {
      const { adapters, farm, store } = await setup([finished('a')]);
      adapters.get('a')?.push(online('complete'));
      await farm.whenIdle();

      await Promise.all([
        farm.clearPlates(['a'], { userId: 'ann', via: 'web' }),
        farm.clearPlates(['a'], { userId: 'bob', via: 'bot' }),
      ]);
      await farm.clearPlates(['a'], { userId: 'bob', via: 'bot' });
      expect(store.actions).toEqual([expect.objectContaining({ userId: 'ann', via: 'web' })]);
    });

    it('a print started on a plate that waited records plate_cleared from the printer', async () => {
      const { adapters, farm, store } = await setup([finished('a')]);
      adapters.get('a')?.push(online('complete'));
      await farm.whenIdle();

      adapters.get('a')?.push(online('printing'));
      await farm.whenIdle();
      expect(store.actions).toEqual([
        expect.objectContaining({
          kind: 'plate_cleared',
          printerId: 'a',
          userId: null,
          via: 'printer',
        }),
      ]);
    });

    it('confirming a check records check_confirmed with the person, and nothing without a check', async () => {
      const { adapters, farm, store } = await setup([printer('a', awaitingCheck)]);
      adapters.get('a')?.push(online());
      await farm.whenIdle();

      await farm.clearNeedsCheck(['a'], { userId: 'bob', via: 'bot' });
      // Nothing waits for a check the second time.
      await farm.clearNeedsCheck(['a'], { userId: 'ann', via: 'web' });
      expect(store.actions).toEqual([
        expect.objectContaining({
          kind: 'check_confirmed',
          printerId: 'a',
          userId: 'bob',
          via: 'bot',
        }),
      ]);
    });

    it('a failed record does not stop the clear', async () => {
      const { adapters, farm, store } = await setup([finished('a')]);
      adapters.get('a')?.push(online('complete'));
      await farm.whenIdle();
      store.recordAction = async () => {
        throw new Error('storage is down');
      };

      const [view] = await farm.clearPlates(['a'], WEB);
      expect(view?.state).not.toBe('awaiting_clear');
    });

    it('a print started on a plate that waited announces the plate as cleared, all good', async () => {
      const { adapters, farm, hooks } = await setup([finished('a')]);
      adapters.get('a')?.push(online('complete'));
      await farm.whenIdle();
      const raised: Array<{
        printers: Array<{ id: string; outcome: ClearOutcome }>;
        by: string | null;
      }> = [];
      hooks.plateCleared.tap('test', (change) => {
        raised.push(change);
      });

      adapters.get('a')?.push(online('printing'));
      await farm.whenIdle();
      expect(raised).toEqual([
        { printers: [{ id: 'a', outcome: 'good' }], by: null, via: 'printer' },
      ]);

      // The print ends and the next one starts on a plate nobody said is clear: once more.
      adapters.get('a')?.push(online('complete'));
      adapters.get('a')?.push(online('printing'));
      await farm.whenIdle();
      expect(raised).toHaveLength(2);
    });

    it('records a cleared plate as the last visit, before publishing the printer', async () => {
      const { store, adapters, farm, clock, hooks } = await setup([
        finished('a'),
        printer('b', { everConnected: true }),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online());
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      // A plate that was already clear is no visit.
      await farm.clearPlates(['b'], WEB);
      expect(farm.lastVisitAt()).toBeNull();

      const seen: Array<Date | null> = [];
      hooks.printerUpdated.tap('test', () => {
        seen.push(farm.lastVisitAt());
      });
      await farm.clearPlates(['a'], WEB);
      const visit = new Date('2026-10-26T01:05:00Z');
      expect(farm.lastVisitAt()).toEqual(visit);
      expect(store.lastVisit).toEqual(visit);
      expect(seen).toEqual([visit]);
    });

    it("records the visit of a cleared plate on the printer's location only", async () => {
      const { store, adapters, farm, clock } = await setup([
        finished('a'),
        finished('b', { location: ANNEX }),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      await farm.clearPlates(['b'], WEB);
      const visit = new Date('2026-10-26T01:05:00Z');
      expect(farm.lastVisitAt(ANNEX.id)).toEqual(visit);
      expect(farm.lastVisitAt(FARM.id)).toBeNull();
      expect(farm.lastVisitAt()).toEqual(visit);
      expect(store.visits).toEqual(new Map([[ANNEX.id, visit]]));
    });

    it('records a bulk clear across two locations as a visit on each', async () => {
      const { store, adapters, farm, clock } = await setup([
        finished('a'),
        finished('b', { location: ANNEX }),
        // Already clear, in a third location: nobody came for it.
        printer('c', { location: { id: 'barn', name: 'Barn' }, everConnected: true }),
      ]);
      for (const id of ['a', 'b']) adapters.get(id)?.push(online('complete'));
      adapters.get('c')?.push(online());
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      await farm.clearPlates(['a', 'b', 'c'], WEB);
      const visit = new Date('2026-10-26T01:05:00Z');
      expect(store.visits).toEqual(
        new Map([
          [FARM.id, visit],
          [ANNEX.id, visit],
        ]),
      );
      expect(farm.lastVisitAt('barn')).toBeNull();
    });

    it("keeps each location's last visit after a restart", async () => {
      const farmVisit = new Date('2026-10-26T00:40:00Z');
      const annexVisit = new Date('2026-10-26T00:50:00Z');
      const { farm } = await setup([], (s) => {
        s.visits.set(FARM.id, farmVisit);
        s.visits.set(ANNEX.id, annexVisit);
      });
      expect(farm.lastVisitAt(FARM.id)).toEqual(farmVisit);
      expect(farm.lastVisitAt(ANNEX.id)).toEqual(annexVisit);
      expect(farm.lastVisitAt()).toEqual(annexVisit);
    });

    describe('the next visit after a plate is cleared in the evening', () => {
      const evening = (time: string) => new Date(`2026-10-26T${time}Z`);
      const waiting = ['mittens', 'socks', 'tiger', 'luna', 'nala'];
      const settings = { toleranceS: 30 * 60, intervalS: 15 * 60, idleAllowance: 0 };

      async function eveningFarm(oreo: Partial<StoredPrinter>) {
        const printing = ['ginger', 'pumpkin'];
        const farm = await setup(
          [
            finished('oreo', oreo),
            ...waiting.map((id) => finished(id)),
            ...printing.map((id) => printer(id, { everConnected: true })),
          ],
          (store) => {
            store.lastVisit = evening('19:40:00');
          },
        );
        const { adapters, clock } = farm;
        clock.set(evening('20:06:00'));
        adapters.get('oreo')?.push(online('complete'));
        const since = ['20:07:05', '20:07:20', '20:07:40', '20:08:05', '20:08:30'];
        for (const [i, id] of waiting.entries()) {
          clock.set(evening(since[i] as string));
          adapters.get(id)?.push(online('complete'));
          await farm.farm.whenIdle();
        }
        clock.set(evening('20:08:56'));
        for (const id of printing) {
          const snapshot = online('printing');
          // 225 s left: both finish at 20:12:41.
          adapters.get(id)?.push({
            ...snapshot,
            job: { ...snapshot.job, printDurationS: 600, estimatedTotalS: 825, progress: null },
          });
        }
        await farm.farm.whenIdle();
        // The person who clears Oreo also checks it after the restart.
        await farm.farm.clearNeedsCheck(['oreo'], WEB);
        await farm.farm.clearPlates(['oreo'], WEB);
        return farm;
      }

      it('can go at 20:12:41 with all seven, should go at 20:23:56', async () => {
        const { farm, clock } = await eveningFarm({});
        expect(farm.lastVisitAt()).toEqual(evening('20:08:56'));
        const plan = nextVisits(farm.views(), clock.now(), {
          ...settings,
          lastVisitAt: farm.lastVisitAt(),
        });
        expect(plan.next?.printers.map((entry) => entry.printer.id).sort()).toEqual(
          [...waiting, 'ginger', 'pumpkin'].sort(),
        );
        expect(plan.next?.canGoAt).toEqual(evening('20:12:41'));
        expect(plan.next?.shouldGoAt).toEqual(evening('20:23:56'));
      });

      it('keeps the last visit when the plate was on an out-of-service printer', async () => {
        const { farm, clock } = await eveningFarm({ mode: 'out_of_service' });
        expect(farm.lastVisitAt()).toEqual(evening('19:40:00'));
        const plan = nextVisits(farm.views(), clock.now(), {
          ...settings,
          lastVisitAt: farm.lastVisitAt(),
        });
        expect(plan.next?.printers).toHaveLength(7);
        expect(plan.next?.canGoAt).toEqual(evening('20:12:41'));
        expect(plan.next?.shouldGoAt).toEqual(evening('20:12:41'));
      });
    });

    it('does not count a plate cleared on an out-of-service printer as a visit', async () => {
      const { store, adapters, farm, clock } = await setup([
        finished('a', { mode: 'out_of_service' }),
        finished('b'),
      ]);
      adapters.get('a')?.push(online('complete'));
      adapters.get('b')?.push(online('complete'));
      await farm.whenIdle();
      clock.advance(5 * 60_000);

      const [cleared] = await farm.clearPlates(['a'], WEB);
      expect(cleared?.state).toBe('idle');
      expect(farm.lastVisitAt()).toBeNull();
      expect(store.lastVisit).toBeNull();

      await farm.clearPlates(['b'], WEB);
      expect(farm.lastVisitAt()).toEqual(new Date('2026-10-26T01:05:00Z'));
    });
  });
});

describe('clearing hold', () => {
  const NOBODY: Announcement = { recipients: 'nobody', groupChats: false };
  const whiskers = { userId: 'u-whiskers', username: 'whiskers' };
  const mittens = { userId: 'u-mittens', username: 'mittens' };
  const at = (time: string) => new Date(`2026-10-26T${time}Z`);

  it('leaves no hold check running when the start fails', async () => {
    vi.useFakeTimers();
    try {
      const store = new MemoryStore();
      store.listPrinters = () => Promise.reject(new Error('database gone'));
      const farm = new FarmRuntime({
        store,
        hooks: createFarmHooks(),
        clock: new FakeClock(at('01:00:00')),
        adapters: () => new FakeAdapter(),
      });
      await expect(farm.start()).rejects.toThrow('database gone');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no hold on a new farm', async () => {
    const { farm } = await setup([]);
    expect(farm.hold()).toBeNull();
  });

  it('sets a hold, stores it and publishes it', async () => {
    const { store, farm, hooks } = await setup([]);
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    const hold = await farm.setHold({
      note: '  visitors on site ',
      endsAt: at('03:00:00'),
      by: whiskers,
    });
    expect(hold).toEqual({
      id: 'h1',
      note: 'visitors on site',
      setById: 'u-whiskers',
      setBy: 'whiskers',
      startedAt: at('01:00:00'),
      endsAt: at('03:00:00'),
      announce: NOBODY,
    });
    expect(farm.hold()).toEqual(hold);
    expect(store.holds).toHaveLength(1);
    expect(seen).toEqual([hold]);
  });

  it('changes the open hold instead of starting another, naming who changed it', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    clock.advance(10 * 60_000);
    const changed = await farm.setHold({
      note: 'film crew',
      endsAt: at('02:00:00'),
      by: mittens,
    });
    expect(changed).toMatchObject({
      id: 'h1',
      note: 'film crew',
      setBy: 'mittens',
      setById: 'u-mittens',
      startedAt: at('01:00:00'),
      endsAt: at('02:00:00'),
    });
    expect(store.holds).toHaveLength(1);
  });

  it('keeps the end of the hold in force when a change gives none, and clears it on null', async () => {
    const { farm } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('03:00:00'), by: whiskers });
    const kept = await farm.setHold({ note: 'film crew', by: mittens });
    expect(kept).toMatchObject({ note: 'film crew', endsAt: at('03:00:00') });
    const open = await farm.setHold({ note: 'film crew', endsAt: null, by: mittens });
    expect(open.endsAt).toBeNull();
    await farm.endHold(mittens);
    expect((await farm.setHold({ note: 'open day', by: whiskers })).endsAt).toBeNull();
  });

  it('refuses an empty or long note and an end time that is not in the future', async () => {
    const { farm } = await setup([]);
    await expect(farm.setHold({ note: '   ', endsAt: null, by: whiskers })).rejects.toBeInstanceOf(
      HoldRuleError,
    );
    await expect(
      farm.setHold({ note: 'x'.repeat(201), endsAt: null, by: whiskers }),
    ).rejects.toBeInstanceOf(HoldRuleError);
    await expect(
      farm.setHold({ note: 'visitors', endsAt: at('01:00:00'), by: whiskers }),
    ).rejects.toBeInstanceOf(HoldRuleError);
    expect(farm.hold()).toBeNull();
  });

  it('ends a hold by hand and records who ended it', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    clock.advance(30 * 60_000);
    const ended = await farm.endHold(mittens);
    expect(ended?.id).toBe('h1');
    expect(farm.hold()).toBeNull();
    expect(store.holds[0]).toMatchObject({ endedAt: at('01:30:00'), endedBy: 'mittens' });
    expect(seen).toEqual([null]);
    expect(await farm.endHold(mittens)).toBeNull();
  });

  it('stops holding at its end time and records the end once', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });
    const seen: Array<ClearingHold | null> = [];
    hooks.holdChanged.tap('test', (hold) => {
      seen.push(hold);
    });
    clock.set(at('01:59:59'));
    await farm.expireHold();
    expect(farm.hold()).not.toBeNull();
    expect(seen).toEqual([]);

    clock.set(at('02:00:00'));
    // The effects stop at the end time, before the end is recorded.
    expect(farm.hold()).toBeNull();
    await farm.expireHold();
    await farm.expireHold();
    expect(store.holds[0]).toMatchObject({ endedAt: at('02:00:00'), endedBy: null });
    expect(seen).toEqual([null]);
  });

  it('starts a new hold once the old one has run out', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });
    clock.set(at('02:30:00'));
    const next = await farm.setHold({ note: 'film crew', endsAt: null, by: mittens });
    expect(next.id).toBe('h2');
    expect(store.holds[0]).toMatchObject({ endedAt: at('02:00:00'), endedBy: null });
  });

  it('keeps a hold across a restart and ends one that ran out while the manager was down', async () => {
    const kept = await setup([], (store) => {
      store.holds.push({
        id: 'h1',
        note: 'visitors on site',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('00:00:00'),
        endsAt: null,
        announce: NOBODY,
        endedAt: null,
        endedBy: null,
      });
    });
    expect(kept.farm.hold()?.setBy).toBe('whiskers');

    const ran = await setup([], (store) => {
      store.holds.push({
        id: 'h1',
        note: 'visitors on site',
        setById: null,
        setBy: 'whiskers',
        startedAt: at('00:00:00'),
        endsAt: at('00:30:00'),
        announce: NOBODY,
        endedAt: null,
        endedBy: null,
      });
    });
    expect(ran.farm.hold()).toBeNull();
    expect(ran.store.holds[0]).toMatchObject({ endedAt: at('00:30:00'), endedBy: null });
  });

  describe('announcement', () => {
    const picked: Announcement = { recipients: { userIds: ['u-tiger'] }, groupChats: false };

    it('the default is nobody: the hold is stored and published, no notification is', async () => {
      const { store, farm, hooks } = await setup([]);
      const seen: Array<ClearingHold | null> = [];
      hooks.holdChanged.tap('test', (hold) => {
        seen.push(hold);
      });
      const hold = await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
      expect(hold.announce).toEqual(NOBODY);
      expect(store.holds[0]?.announce).toEqual(NOBODY);
      await farm.setHold({ note: 'film crew', by: mittens });
      await farm.endHold(mittens);
      expect(seen).toHaveLength(3);
      expect(store.notifications).toEqual([]);
    });

    it('tells the chosen people and chats, and stores the choice', async () => {
      const { store, farm } = await setup([]);
      const hold = await farm.setHold({
        note: 'visitors on site',
        endsAt: null,
        announce: picked,
        by: whiskers,
      });
      expect(hold.announce).toEqual(picked);
      expect(store.holds[0]?.announce).toEqual(picked);
      expect(store.notifications).toMatchObject([
        { kind: 'clearing_hold_set', recipientIds: ['u-tiger'], toGroupChats: false },
      ]);
    });

    it('asks for the people of a group once for the whole hold', async () => {
      const { store, farm, clock } = await setup([]);
      const asked: Array<{ announcement: Announcement; from: Date; to: Date | null }> = [];
      farm.setAudienceResolver(async (announcement, window) => {
        asked.push({ announcement, ...window });
        return { onShift: ['u-tiger'], atLocation: ['u-tiger', 'u-nala'], admins: [] };
      });
      const shift: Announcement = { recipients: 'on_shift', groupChats: true };
      await farm.setHold({
        note: 'visitors',
        endsAt: at('03:00:00'),
        announce: shift,
        by: whiskers,
      });
      expect(asked).toEqual([{ announcement: shift, from: at('01:00:00'), to: at('03:00:00') }]);
      expect(store.notifications).toMatchObject([
        { recipientIds: ['u-tiger'], toGroupChats: true },
      ]);
      clock.advance(60_000);
      await farm.setHold({
        note: 'visitors',
        announce: { recipients: 'location', groupChats: false },
        by: mittens,
      });
      expect(store.notifications[1]).toMatchObject({
        kind: 'clearing_hold_changed',
        recipientIds: ['u-tiger', 'u-nala'],
        toGroupChats: false,
      });
    });

    it('keeps the stored choice on a change that gives none, and ends by hand with one given', async () => {
      const { store, farm } = await setup([]);
      await farm.setHold({ note: 'visitors', endsAt: null, announce: picked, by: whiskers });
      await farm.setHold({ note: 'film crew', by: mittens });
      expect(store.holds[0]?.announce).toEqual(picked);
      expect(store.notifications.map((n) => n.recipientIds)).toEqual([['u-tiger'], ['u-tiger']]);
      await farm.endHold(mittens, { recipients: { userIds: ['u-nala'] }, groupChats: true });
      expect(store.notifications[2]).toMatchObject({
        kind: 'clearing_hold_ended',
        recipientIds: ['u-nala'],
        toGroupChats: true,
      });
      await farm.setHold({ note: 'open day', endsAt: null, announce: picked, by: whiskers });
      await farm.endHold(mittens);
      expect(store.notifications[4]).toMatchObject({
        kind: 'clearing_hold_ended',
        recipientIds: ['u-tiger'],
        toGroupChats: false,
      });
    });

    it('a hold that runs out announces with its stored choice', async () => {
      const { store, farm, clock } = await setup([]);
      await farm.setHold({
        note: 'visitors',
        endsAt: at('02:00:00'),
        announce: picked,
        by: whiskers,
      });
      store.notifications.length = 0;
      clock.set(at('02:00:00'));
      await farm.expireHold();
      expect(store.notifications).toMatchObject([
        {
          kind: 'clearing_hold_ended',
          recipientIds: ['u-tiger'],
          toGroupChats: false,
          hold: { by: null },
        },
      ]);

      await farm.setHold({ note: 'film crew', endsAt: at('03:00:00'), by: whiskers });
      store.notifications.length = 0;
      clock.set(at('03:00:00'));
      await farm.expireHold();
      expect(store.notifications).toEqual([]);
    });
  });

  it('records a plate cleared during a hold, as a visit: the hold warns, it does not refuse', async () => {
    const { adapters, farm } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.setHold({ note: 'visitors on site', endsAt: at('02:00:00'), by: whiskers });

    const [cleared] = await farm.clearPlates(['a'], WEB);
    expect(cleared?.state).toBe('idle');
    expect(farm.lastVisitAt()).toEqual(at('01:00:00'));
    expect(farm.hold()?.note).toBe('visitors on site');
  });

  it('still lets a person confirm checks during a hold, as a visit', async () => {
    const { farm } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    await farm.setHold({ note: 'visitors on site', endsAt: null, by: whiskers });
    const [checked] = await farm.clearNeedsCheck(['a'], WEB);
    expect(checked?.needsCheck).toBeNull();
    expect(farm.lastVisitAt()).toEqual(at('01:00:00'));
  });

  it('announces setting, changing and ending a hold as farm notifications to the chosen audience', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    const published: string[] = [];
    hooks.notification.tap('test', (notification) => {
      published.push(notification.kind);
    });
    const announce: Announcement = { recipients: { userIds: ['u-tiger'] }, groupChats: true };
    await farm.setHold({
      note: 'visitors on site',
      endsAt: at('03:00:00'),
      announce,
      by: whiskers,
    });
    await farm.setHold({ note: 'film crew', endsAt: at('04:00:00'), by: mittens });
    clock.advance(60_000);
    await farm.endHold(whiskers);
    await farm.setHold({ note: 'open day', endsAt: at('02:00:00'), announce, by: mittens });
    clock.set(at('02:00:00'));
    await farm.expireHold();

    const hold = (by: string | null, note: string, endsAt: Date | null) => ({ by, note, endsAt });
    expect(store.notifications.map((n) => [n.kind, n.printerId, n.printerName, n.hold])).toEqual([
      ['clearing_hold_set', null, '', hold('whiskers', 'visitors on site', at('03:00:00'))],
      ['clearing_hold_changed', null, '', hold('mittens', 'film crew', at('04:00:00'))],
      ['clearing_hold_ended', null, '', hold('whiskers', 'film crew', at('04:00:00'))],
      ['clearing_hold_set', null, '', hold('mittens', 'open day', at('02:00:00'))],
      ['clearing_hold_ended', null, '', hold(null, 'open day', at('02:00:00'))],
    ]);
    expect(published).toHaveLength(5);
    expect(store.notifications.every((n) => n.reason === null)).toBe(true);
    expect(store.notifications.map((n) => [n.recipientIds, n.toGroupChats])).toEqual(
      Array(5).fill([['u-tiger'], true]),
    );
  });

  it('gives printer notifications no hold', async () => {
    const { store, adapters, farm } = await setup([printer('a')]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.hold)).toEqual([null]);
  });

  it('checks for a hold that ran out on its own', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock(at('01:00:00'));
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock,
      adapters: () => new FakeAdapter(),
      holdCheckMs: 5,
    });
    await farm.start();
    await farm.setHold({ note: 'visitors on site', endsAt: at('01:10:00'), by: whiskers });
    clock.set(at('01:10:00'));
    await expect.poll(() => store.holds[0]?.endedAt).toEqual(at('01:10:00'));
    await farm.stop();
  });
});

describe('on my way', () => {
  const whiskers = { userId: 'u-whiskers', username: 'whiskers' };
  const mittens = { userId: 'u-mittens', username: 'mittens' };
  const at = (time: string) => new Date(`2026-10-26T${time}Z`);
  const HALF_HOUR_S = 30 * 60;

  function watch(hooks: ReturnType<typeof createFarmHooks>): Array<OnMyWay | null> {
    const seen: Array<OnMyWay | null> = [];
    hooks.onMyWayChanged.tap('test', ({ onMyWay }) => {
      seen.push(onMyWay);
    });
    return seen;
  }

  it('has nobody on the way on a new farm', async () => {
    const { farm } = await setup([]);
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toBeNull();
  });

  it('records who is on the way, since when and until when, and publishes it', async () => {
    const { store, farm, hooks } = await setup([]);
    const seen = watch(hooks);
    const way = await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    expect(way).toEqual({
      id: 'w1',
      locationId: FARM.id,
      userId: 'u-whiskers',
      username: 'whiskers',
      since: at('01:00:00'),
      until: at('01:30:00'),
      via: 'web',
    });
    expect(farm.onMyWay()).toEqual(way);
    expect(store.ways).toHaveLength(1);
    expect(seen).toEqual([way]);
  });

  it('lets someone else take over, which is no miss', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    const seen = watch(hooks);
    clock.advance(5 * 60_000);
    const way = await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S, via: 'web' });
    expect(way).toMatchObject({ id: 'w2', username: 'mittens', since: at('01:05:00') });
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:05:00'), endReason: 'replaced' });
    expect(farm.lastMissedAt()).toBeNull();
    expect(seen).toEqual([way]);
  });

  it('lets only the person on the way cancel, and a cancel is a miss', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    const seen = watch(hooks);
    expect(await farm.cancelOnMyWay(mittens.userId)).toEqual([]);
    expect(farm.onMyWay()?.username).toBe('whiskers');

    clock.advance(10 * 60_000);
    const ended = await farm.cancelOnMyWay(whiskers.userId);
    expect(ended.map((way) => way.id)).toEqual(['w1']);
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toEqual(at('01:10:00'));
    expect(store.ways[0]).toMatchObject({
      endedAt: at('01:10:00'),
      endReason: 'cancelled',
      remindsAgain: true,
    });
    expect(seen).toEqual([null]);
    expect(await farm.cancelOnMyWay(whiskers.userId)).toEqual([]);
  });

  it('tells listeners why an answer ended and whose it was (plan R27)', async () => {
    const { farm, hooks, clock } = await setup([]);
    const changes: Array<{ onMyWay: string | null; ended: unknown }> = [];
    hooks.onMyWayChanged.tap('test', ({ onMyWay, ended }) => {
      changes.push({ onMyWay: onMyWay?.username ?? null, ended });
    });
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S, via: 'bot' });
    clock.advance(60_000);
    await farm.cancelOnMyWay(mittens.userId);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    clock.advance(HALF_HOUR_S * 1000);
    await farm.expireOnMyWay();
    expect(changes).toEqual([
      { onMyWay: 'whiskers', ended: null },
      { onMyWay: 'mittens', ended: { reason: 'replaced', userId: 'u-whiskers' } },
      { onMyWay: null, ended: { reason: 'cancelled', userId: 'u-mittens' } },
      { onMyWay: 'whiskers', ended: null },
      { onMyWay: null, ended: { reason: 'timed_out', userId: 'u-whiskers' } },
    ]);
  });

  it('does not count a cancel within two minutes of answering as a miss', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    clock.advance(119_000);
    await farm.cancelOnMyWay(whiskers.userId);
    expect(farm.lastMissedAt()).toBeNull();
    expect(store.ways[0]).toMatchObject({ endReason: 'cancelled', remindsAgain: false });

    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    clock.advance(120_000);
    await farm.cancelOnMyWay(whiskers.userId);
    expect(farm.lastMissedAt()).toEqual(at('01:03:59'));
  });

  it('reminds everyone again at most once in five minutes', async () => {
    const { store, farm, clock } = await setup([]);
    const missAfter = async (minutes: number) => {
      await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
      clock.advance(minutes * 60_000);
      await farm.cancelOnMyWay(whiskers.userId);
    };
    await missAfter(3);
    expect(farm.lastMissedAt()).toEqual(at('01:03:00'));
    await missAfter(3);
    expect(farm.lastMissedAt()).toEqual(at('01:03:00'));
    expect(store.ways[1]).toMatchObject({ endReason: 'cancelled', remindsAgain: false });
    await missAfter(2);
    expect(farm.lastMissedAt()).toEqual(at('01:08:00'));
  });

  it('ends when anyone records a visit on a printer in service', async () => {
    const { store, farm, hooks, clock } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', {
        everConnected: true,
        mode: 'out_of_service',
        needsCheck: { reason: 'print_failed' },
      }),
    ]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    const seen = watch(hooks);
    // Work on a printer out of service is no visit.
    await farm.clearNeedsCheck(['b'], WEB);
    expect(farm.onMyWay()).not.toBeNull();

    clock.advance(20 * 60_000);
    await farm.clearNeedsCheck(['a'], WEB);
    expect(farm.onMyWay()).toBeNull();
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:20:00'), endReason: 'visit' });
    expect(farm.lastMissedAt()).toBeNull();
    expect(seen).toEqual([null]);
  });

  it('ends when a new print starts on a plate that waited, as that plate was cleared', async () => {
    // Spec 4.2.12: a print started without the manager counts as a cleared plate, so it is a visit.
    const { adapters, store, farm, clock } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
      printer('b', { everConnected: true }),
      printer('c', {
        everConnected: true,
        mode: 'out_of_service',
        plateCleared: false,
        lastJobState: 'complete',
      }),
    ]);
    adapters.get('a')?.push(online('complete'));
    adapters.get('b')?.push(online());
    adapters.get('c')?.push(online('complete'));
    await farm.whenIdle();
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });

    // A print on a plate that was already clear, or on a printer out of service, is no visit.
    adapters.get('b')?.push(online('printing'));
    adapters.get('c')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.onMyWay()).not.toBeNull();
    expect(farm.lastVisitAt()).toBeNull();

    clock.advance(12 * 60_000);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastVisitAt()).toEqual(at('01:12:00'));
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:12:00'), endReason: 'visit' });
  });

  it('ends only once the printers of the visit are updated', async () => {
    const { adapters, farm, hooks } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
      printer('b', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('b')?.push(online('complete'));
    await farm.whenIdle();
    const seen: unknown[] = [];
    hooks.onMyWayChanged.tap('test', ({ onMyWay: way }) => {
      if (way === null) seen.push([farm.view('a')?.needsCheck, farm.view('b')?.state]);
    });
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    await farm.clearNeedsCheck(['a'], WEB);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    await farm.clearPlates(['b'], WEB);
    expect(seen).toEqual([
      [null, 'awaiting_clear'],
      [null, 'idle'],
    ]);
  });

  describe('ends once the person did what a paused print waited for', () => {
    const runout = (): PrinterSnapshot => {
      const snapshot = online('paused');
      return { ...snapshot, job: { ...snapshot.job, pauseCause: 'runout' } };
    };
    const filament = { material: 'PLA', colour: 'tabby', remainingG: 0, initialG: 1000 };

    it('a runout pause: the spool replaced on the printer and the print resumed', async () => {
      const { adapters, store, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(runout());
      await farm.whenIdle();
      await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'bot' });

      clock.advance(6 * 60_000);
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(farm.onMyWay()).toBeNull();
      expect(farm.lastVisitAt()).toEqual(at('01:06:00'));
      expect(store.ways[0]).toMatchObject({ endedAt: at('01:06:00'), endReason: 'visit' });
    });

    it('a spool replaced in the bot or the app while the print still waits', async () => {
      const { adapters, store, farm, clock } = await setup([printer('a', { everConnected: true })]);
      const adapter = fakeAdapter(adapters, 'a');
      await farm.changeFilament('a', filament);
      adapter.push(online('printing'));
      adapter.push(runout());
      await farm.whenIdle();
      await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'bot' });

      clock.advance(5 * 60_000);
      await farm.replaceSpool('a', 1000, { userId: 'u-whiskers', via: 'bot' });
      expect(farm.onMyWay()).toBeNull();
      expect(farm.lastVisitAt()).toEqual(at('01:05:00'));
      expect(store.ways[0]).toMatchObject({ endedAt: at('01:05:00'), endReason: 'visit' });
    });

    it('a print resumed on a printer out of service is no visit', async () => {
      const { adapters, farm } = await setup([
        printer('a', { everConnected: true, mode: 'out_of_service' }),
      ]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push(online('printing'));
      adapter.push(runout());
      await farm.whenIdle();
      await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'bot' });
      adapter.push(online('printing'));
      await farm.whenIdle();
      expect(farm.onMyWay()).not.toBeNull();
      expect(farm.lastVisitAt()).toBeNull();
    });
  });

  it('ends as a visit when the visit has nothing left, and records the visit', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'bot' });
    clock.advance(7 * 60_000);
    await farm.visitDone(FARM.id);
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastVisitAt()).toEqual(at('01:07:00'));
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:07:00'), endReason: 'visit' });
    // Nobody on the way: a visit with nothing left records nothing more.
    clock.advance(60_000);
    await farm.visitDone(FARM.id);
    expect(farm.lastVisitAt()).toEqual(at('01:07:00'));
  });

  it('ends with a cleared plate too', async () => {
    const { adapters, store, farm } = await setup([
      printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' }),
    ]);
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    await farm.clearPlates(['a'], WEB);
    expect(store.ways[0]?.endReason).toBe('visit');
  });

  it('stops at its end time and records the miss once', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, via: 'web' });
    const seen = watch(hooks);
    clock.set(at('01:29:59'));
    await farm.expireOnMyWay();
    expect(farm.onMyWay()).not.toBeNull();

    clock.set(at('01:30:00'));
    // Nobody is on the way from the end time on, before the end is recorded.
    expect(farm.onMyWay()).toBeNull();
    expect(farm.lastMissedAt()).toEqual(at('01:30:00'));
    await farm.expireOnMyWay();
    await farm.expireOnMyWay();
    expect(store.ways[0]).toMatchObject({ endedAt: at('01:30:00'), endReason: 'timed_out' });
    expect(seen).toEqual([null]);
  });

  it('keeps one person on the way per location, two across locations', async () => {
    const { store, farm, hooks, clock } = await setup([]);
    const seen: unknown[] = [];
    hooks.onMyWayChanged.tap('test', ({ locationId, onMyWay }) => {
      seen.push([locationId, onMyWay?.username ?? null]);
    });
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, locationId: FARM.id, via: 'web' });
    await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S, locationId: ANNEX.id, via: 'web' });
    expect(farm.onMyWay(FARM.id)?.username).toBe('whiskers');
    expect(farm.onMyWay(ANNEX.id)?.username).toBe('mittens');
    expect(store.ways.filter((way) => way.endedAt === null)).toHaveLength(2);

    await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S, locationId: FARM.id, via: 'web' });
    expect(farm.onMyWay(FARM.id)?.username).toBe('mittens');
    expect(farm.onMyWay(ANNEX.id)?.username).toBe('mittens');
    expect(seen).toEqual([
      [FARM.id, 'whiskers'],
      [ANNEX.id, 'mittens'],
      [FARM.id, 'mittens'],
    ]);
    clock.advance(5 * 60_000);
    expect(await farm.cancelOnMyWay(mittens.userId, ANNEX.id)).toHaveLength(1);
    expect(farm.onMyWay(FARM.id)?.username).toBe('mittens');
    expect(farm.lastMissedAt(ANNEX.id)).toEqual(at('01:05:00'));
    expect(farm.lastMissedAt(FARM.id)).toBeNull();
  });

  it('a visit at the farm does not end an "on my way" at the annex', async () => {
    const { adapters, farm } = await setup([
      printer('a', { everConnected: true, needsCheck: { reason: 'print_failed' } }),
    ]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.goOnMyWay({ by: whiskers, forS: HALF_HOUR_S, locationId: FARM.id, via: 'web' });
    await farm.goOnMyWay({ by: mittens, forS: HALF_HOUR_S, locationId: ANNEX.id, via: 'web' });
    await farm.clearNeedsCheck(['a'], WEB);
    expect(farm.onMyWay(FARM.id)).toBeNull();
    expect(farm.onMyWay(ANNEX.id)?.username).toBe('mittens');
  });

  it('keeps the state across a restart and ends one that ran out while the manager was down', async () => {
    const stored = (until: string) => ({
      id: 'w1',
      locationId: FARM.id,
      userId: null,
      username: 'whiskers',
      since: at('00:00:00'),
      until: at(until),
      via: null,
      endedAt: null,
      endReason: null,
      remindsAgain: false,
    });
    const kept = await setup([], (store) => {
      store.ways.push(stored('01:20:00'));
    });
    expect(kept.farm.onMyWay()?.username).toBe('whiskers');

    const ran = await setup([], (store) => {
      store.ways.push({
        ...stored('00:10:00'),
        id: 'w0',
        endedAt: at('00:05:00'),
        endReason: 'cancelled',
        remindsAgain: true,
      });
      store.ways.push(stored('00:30:00'));
    });
    expect(ran.farm.onMyWay()).toBeNull();
    expect(ran.store.ways[1]).toMatchObject({ endedAt: at('00:30:00'), endReason: 'timed_out' });
    expect(ran.farm.lastMissedAt()).toEqual(at('00:30:00'));
  });

  it('checks for one that ran out on its own', async () => {
    const store = new MemoryStore();
    const clock = new FakeClock(at('01:00:00'));
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock,
      adapters: () => new FakeAdapter(),
      holdCheckMs: 5,
    });
    await farm.start();
    await farm.goOnMyWay({ by: whiskers, forS: 60, via: 'web' });
    clock.set(at('01:01:00'));
    await expect.poll(() => store.ways[0]?.endReason).toBe('timed_out');
    await farm.stop();
  });
});

describe('bed level check', () => {
  const FLAT = [
    [0, 0.2],
    [0.42, 0.1],
  ];
  const BAD = [
    [0, 0.6],
    [-0.6, 0.1],
  ];
  const BAD_AGAIN = [
    [0.1, 0.7],
    [-0.5, 0.2],
  ];

  function reading(matrix: number[][], savedProfiles: Record<string, number[][]> = {}) {
    return {
      matrix,
      min: [10, 10] as [number, number],
      max: [200, 200] as [number, number],
      profileName: 'default',
      savedProfiles,
    } satisfies BedMeshReading;
  }

  function capable(adapter: FakeAdapter | undefined, ...capabilities: Capability[]): void {
    adapter?.emit({ type: 'capabilities', capabilities: new Set(capabilities) });
  }

  function controlled(
    printerId: string,
    deviationMm: number,
    at = '2026-10-25T09:00:00Z',
  ): BedMeasurement {
    return {
      id: 'c1',
      printerId,
      kind: 'controlled',
      outcome: 'done',
      trigger: 'manual',
      startedAt: new Date(at),
      durationS: 1500,
      bedTemperatureC: 60,
      nozzleTemperatureC: null,
      matrix: [
        [0, deviationMm],
        [0, 0],
      ],
      min: null,
      max: null,
      deviationMm,
      limitMm: 0.5,
      error: null,
    };
  }

  function bedWarnings(store: MemoryStore) {
    return store.log.filter((entry) => entry.condition === 'bed_out_of_level');
  }

  async function ready(on = true) {
    const world = await setup([printer('a', { name: 'Mittens', everConnected: true })]);
    const adapter = world.adapters.get('a');
    capable(adapter, 'bed_mesh', 'bed_probe');
    if (on) await world.farm.setFarmSettings({ bedCheck: 'on' });
    adapter?.push(online());
    await world.farm.whenIdle();
    world.store.notifications.length = 0;
    return { ...world, adapter };
  }

  it('shows a run under way and leaves the mesh of its own probe out of the quick meshes', async () => {
    const { store, adapter, farm } = await ready();
    const startedAt = new Date('2026-10-26T01:00:00Z');
    await farm.noteBedRun('a', { trigger: 'manual', phase: 'measuring', startedAt });
    expect(farm.view('a')?.bedLevel.running).toEqual({
      trigger: 'manual',
      phase: 'measuring',
      startedAt,
    });
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toEqual([]);
    await farm.noteBedRun('a', null);
    expect(farm.view('a')?.bedLevel.running).toBeNull();
  });

  it('records a controlled measurement and opens the warning when it is over the limit', async () => {
    const { store, farm } = await ready();
    const { id: _id, printerId: _printer, ...bad } = controlled('a', 0.67);
    await farm.recordBedMeasurement('a', bad);
    expect(store.bedMeasurements).toMatchObject([{ printerId: 'a', kind: 'controlled' }]);
    expect(bedWarnings(store)).toMatchObject([{ subject: 'controlled', clearedAt: null }]);
    expect(store.notifications).toMatchObject([
      { reason: 'bed_out_of_level', bed: { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 } },
    ]);
    expect(farm.view('a')?.bedLevel.latest.controlled).toMatchObject({ deviationMm: 0.67 });

    const { id: _id2, printerId: _printer2, ...good } = controlled('a', 0.2);
    await farm.recordBedMeasurement('a', good);
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(store.notifications).toHaveLength(1);
  });

  it('notes a controlled measurement overdue past twice the interval while automatic is on', async () => {
    const { farm } = await ready();
    await farm.setFarmSettings({ bedCheck: 'on', bedAutoMeasure: 'on', bedIntervalDays: 7 });
    const { id: _id, printerId: _printer, ...old } = controlled('a', 0.2, '2026-10-10T01:00:00Z');
    await farm.recordBedMeasurement('a', old);
    // The clock reads 26 October: 16 days since, past twice the 7-day interval.
    expect(farm.view('a')?.bedLevel.overdueDays).toBe(16);
    await farm.setFarmSettings({ bedCheck: 'on', bedAutoMeasure: 'off' });
    expect(farm.view('a')?.bedLevel.overdueDays).toBeNull();
  });

  it('records a failed controlled measurement without touching the warning', async () => {
    const { store, farm } = await ready();
    const { id: _id, printerId: _printer, ...base } = controlled('a', 0.67);
    await farm.recordBedMeasurement('a', {
      ...base,
      outcome: 'failed',
      matrix: null,
      deviationMm: null,
      limitMm: null,
      error: 'Probe triggered prior to movement',
    });
    expect(store.bedMeasurements).toMatchObject([{ outcome: 'failed' }]);
    expect(bedWarnings(store)).toEqual([]);
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
  });

  it('is off by default: a mesh event records nothing', async () => {
    const { store, adapter, farm } = await ready(false);
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toEqual([]);
    expect(store.notifications).toEqual([]);
    expect(farm.view('a')?.bedLevel).toMatchObject({ enabled: false, availability: 'available' });
  });

  it('records a good quick mesh with its numbers and warns about nothing', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toEqual([
      {
        id: 'm1',
        printerId: 'a',
        kind: 'quick',
        outcome: 'done',
        trigger: null,
        startedAt: new Date('2026-10-26T01:00:00Z'),
        durationS: null,
        bedTemperatureC: null,
        nozzleTemperatureC: null,
        matrix: FLAT,
        min: [10, 10],
        max: [200, 200],
        deviationMm: 0.42,
        limitMm: 1,
        error: null,
      },
    ]);
    expect(bedWarnings(store)).toEqual([]);
    expect(store.notifications).toEqual([]);
    expect(farm.view('a')?.bedLevel).toEqual({
      enabled: true,
      availability: 'available',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: {
        quick: { at: new Date('2026-10-26T01:00:00Z'), deviationMm: 0.42, limitMm: 1 },
        controlled: null,
      },
      running: null,
      overdueDays: null,
    });
  });

  it('takes the bed and nozzle temperatures from the snapshot when it has them', async () => {
    const { store, adapter, farm } = await ready();
    const snapshot = online();
    adapter?.push({
      ...snapshot,
      heaters: [
        {
          id: 'heater_bed',
          kind: 'bed',
          temperature: 58.5,
          target: 60,
          power: null,
          maxPower: null,
        },
        {
          id: 'extruder',
          kind: 'extruder',
          temperature: 31,
          target: 0,
          power: null,
          maxPower: null,
        },
      ],
    });
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    await farm.whenIdle();
    expect(store.bedMeasurements[0]).toMatchObject({
      bedTemperatureC: 58.5,
      nozzleTemperatureC: 31,
    });
  });

  it('opens one warning and one notification for a bad quick mesh', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(bedWarnings(store)).toMatchObject([
      {
        printerId: 'a',
        subject: 'quick',
        severity: 'warning',
        message: '1.20 mm over 1 mm',
        value: 1.2,
        clearedAt: null,
      },
    ]);
    expect(store.notifications).toMatchObject([
      {
        kind: 'printer_warning',
        printerId: 'a',
        printerName: 'Mittens',
        reason: 'bed_out_of_level',
        bed: { kind: 'quick', deviationMm: 1.2, limitMm: 1 },
      },
    ]);
    expect(farm.view('a')?.warnings.map((warning) => warning.condition)).toEqual([
      'bed_out_of_level',
    ]);
  });

  it('adds a second bad quick mesh to the history and raises nothing more', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD_AGAIN) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toHaveLength(2);
    expect(bedWarnings(store)).toHaveLength(1);
    expect(store.notifications).toHaveLength(1);
  });

  it('records neither the same points twice, nor a loaded saved profile, nor an empty mesh', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    // BED_MESH_PROFILE LOAD of a profile the printer already had: its points were saved before.
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD, { default: BAD }) });
    adapter?.emit({ type: 'bed_mesh', reading: reading([]) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toHaveLength(1);
    expect(bedWarnings(store)).toEqual([]);
  });

  it('records a freshly calibrated mesh although the printer saved it into a profile', async () => {
    const { store, adapter, farm } = await ready();
    // BED_MESH_CALIBRATE: the profiles saved before hold the old mesh, the new one is in no profile yet.
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD, { default: FLAT }) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toHaveLength(1);
    expect(store.bedMeasurements[0]?.kind).toBe('quick');
    expect(bedWarnings(store)).toHaveLength(1);
  });

  it('records nothing when three printers load a copied default profile', async () => {
    const { store, adapters, farm } = await setup([
      printer('a', { name: 'Mittens' }),
      printer('b', { name: 'Luna' }),
      printer('c', { name: 'Socks' }),
    ]);
    await farm.setFarmSettings({ bedCheck: 'on' });
    for (const id of ['a', 'b', 'c']) {
      const adapter = adapters.get(id);
      capable(adapter, 'bed_mesh', 'bed_probe');
      adapter?.emit({ type: 'bed_mesh', reading: reading(BAD, { default: BAD }) });
    }
    await farm.whenIdle();
    expect(store.bedMeasurements).toEqual([]);
    expect(store.log).toEqual([]);
  });

  it('closes a quick warning silently when a good quick mesh follows', async () => {
    const { store, adapter, farm, clock } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    clock.advance(60_000);
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    await farm.whenIdle();
    expect(bedWarnings(store)[0]?.clearedAt).toEqual(clock.now());
    expect(farm.view('a')?.warnings).toEqual([]);
    expect(store.notifications).toHaveLength(1);
  });

  it('judges the latest measurement again when the limit changes', async () => {
    const { store, farm } = await setup(
      [printer('a', { name: 'Mittens', everConnected: true })],
      (s) => {
        s.bedMeasurements.push(controlled('a', 0.4));
      },
    );
    await farm.setFarmSettings({ bedCheck: 'on' });
    expect(bedWarnings(store)).toEqual([]);
    await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.3 });
    expect(bedWarnings(store)).toMatchObject([{ subject: 'controlled', value: 0.4 }]);
    expect(store.notifications).toMatchObject([
      {
        kind: 'printer_warning',
        reason: 'bed_out_of_level',
        bed: { kind: 'controlled', deviationMm: 0.4, limitMm: 0.3 },
      },
    ]);
    // An unrelated change does nothing.
    await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.3, coolingMin: 5 });
    expect(store.notifications).toHaveLength(1);
    await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5 });
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(store.notifications).toHaveLength(1);
    expect(farm.view('a')?.warnings).toEqual([]);
  });

  it('judges again when a printer override changes the quick limit', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(bedWarnings(store)).toHaveLength(1);
    store.printers = [
      printer('a', {
        name: 'Mittens',
        everConnected: true,
        overrides: { model: {}, profile: {}, printer: { bedQuickLimitMm: 1.5 } },
      }),
    ];
    await farm.refresh('a');
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(farm.view('a')?.bedLevel).toMatchObject({ limitMm: 0.5, quickLimitMm: 1.5 });
    expect(store.notifications).toHaveLength(1);
  });

  it('judges again when a profile value changes the quick limit', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(bedWarnings(store)).toHaveLength(1);
    store.printers = [
      printer('a', {
        name: 'Mittens',
        everConnected: true,
        profileId: 'mittens-0.4',
        overrides: { model: {}, profile: { bedQuickLimitMm: 1.5 }, printer: {} },
      }),
    ];
    await farm.refresh('a');
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(farm.view('a')?.bedLevel).toMatchObject({ limitMm: 0.5, quickLimitMm: 1.5 });
  });

  it('closes the warning without a notification when the check is switched off', async () => {
    const { store, adapter, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    await farm.setFarmSettings({ bedCheck: 'off' });
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(store.notifications).toHaveLength(1);
    expect(farm.view('a')).toMatchObject({ warnings: [], bedLevel: { enabled: false } });
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toHaveLength(1);
  });

  it('closes the warning without a notification when a reload turns the check off', async () => {
    const { store, adapter, hooks, farm } = await ready();
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(farm.view('a')?.warnings).toHaveLength(1);
    store.printers = [
      printer('a', {
        name: 'Mittens',
        everConnected: true,
        profileId: 'mittens-0.4',
        overrides: { model: { bedCheck: 'off' }, profile: {}, printer: {} },
      }),
    ];
    const published: PrinterView[] = [];
    hooks.printerUpdated.tap('test', (view) => {
      published.push(view);
    });
    await farm.reload('a');
    await farm.whenIdle();
    expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
    expect(store.notifications).toHaveLength(1);
    expect(farm.view('a')).toMatchObject({ warnings: [], bedLevel: { enabled: false } });
    expect(published.at(-1)?.warnings).toEqual([]);
  });

  it('judges the latest measurement again when a reload changes the limit', async () => {
    const { store, farm } = await setup(
      [printer('a', { name: 'Mittens', everConnected: true })],
      (s) => {
        s.bedMeasurements.push(controlled('a', 0.4));
      },
    );
    await farm.setFarmSettings({ bedCheck: 'on' });
    expect(bedWarnings(store)).toEqual([]);
    store.printers = [
      printer('a', {
        name: 'Mittens',
        everConnected: true,
        overrides: { model: { bedLimitMm: 0.3 }, profile: {}, printer: {} },
      }),
    ];
    await farm.reload('a');
    await farm.whenIdle();
    expect(bedWarnings(store)).toMatchObject([{ subject: 'controlled', value: 0.4 }]);
    expect(store.notifications).toMatchObject([
      { kind: 'printer_warning', bed: { kind: 'controlled', deviationMm: 0.4, limitMm: 0.3 } },
    ]);
    expect(farm.view('a')?.warnings.map((warning) => warning.condition)).toEqual([
      'bed_out_of_level',
    ]);
  });

  it('raises no second notification after a restart with the warning open', async () => {
    const { store, adapters, farm } = await setup(
      [printer('a', { name: 'Mittens', everConnected: true })],
      (s) => {
        s.log.push({
          id: 'w1',
          printerId: 'a',
          condition: 'bed_out_of_level',
          subject: 'quick',
          severity: 'warning',
          message: '1.20 mm over 1 mm',
          value: 1.2,
          raisedAt: new Date('2026-10-25T22:00:00Z'),
          clearedAt: null,
        });
        s.bedMeasurements.push({
          ...controlled('a', 1.2),
          kind: 'quick',
          trigger: null,
          limitMm: 1,
        });
      },
    );
    await farm.setFarmSettings({ bedCheck: 'on' });
    const adapter = adapters.get('a');
    capable(adapter, 'bed_mesh', 'bed_probe');
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD_AGAIN) });
    await farm.whenIdle();
    expect(farm.view('a')?.warnings.map((warning) => warning.id)).toEqual(['w1']);
    expect(bedWarnings(store)).toHaveLength(1);
    expect(store.notifications).toEqual([]);
    expect(store.bedMeasurements).toHaveLength(2);
  });

  it('does not take the first mesh after a restart for a new one when it matches the last', async () => {
    const { store, adapters, farm } = await setup(
      [printer('a', { name: 'Mittens', everConnected: true })],
      (s) => {
        s.bedMeasurements.push({
          ...controlled('a', 0.42),
          kind: 'quick',
          matrix: FLAT,
          trigger: null,
          limitMm: 1,
        });
      },
    );
    await farm.setFarmSettings({ bedCheck: 'on' });
    const adapter = adapters.get('a');
    capable(adapter, 'bed_mesh', 'bed_probe');
    adapter?.emit({ type: 'bed_mesh', reading: reading(FLAT) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toHaveLength(1);
  });

  it('reports availability from the capabilities and records nothing without a probe', async () => {
    const { store, adapters, farm } = await setup([printer('a', { name: 'Mittens' })]);
    await farm.setFarmSettings({ bedCheck: 'on' });
    const adapter = adapters.get('a');
    expect(farm.view('a')?.bedLevel.availability).toBe('unknown');
    capable(adapter, 'bed_mesh');
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.availability).toBe('no_probe');
    adapter?.emit({ type: 'bed_mesh', reading: reading(BAD) });
    await farm.whenIdle();
    expect(store.bedMeasurements).toEqual([]);
    expect(store.log).toEqual([]);
    capable(adapter, 'bed_probe');
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.availability).toBe('no_bed_mesh');
    capable(adapter, 'bed_mesh', 'bed_probe');
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.availability).toBe('available');
  });

  describe('a changed limit judges the latest controlled and quick results again', () => {
    function quick(printerId: string, deviationMm: number, at: string): BedMeasurement {
      return { ...controlled(printerId, deviationMm, at), id: 'q1', kind: 'quick', trigger: null };
    }

    function openWarning(subject: 'quick' | 'controlled', message: string, value: number) {
      return {
        id: 'w1',
        printerId: 'a',
        condition: 'bed_out_of_level' as const,
        subject,
        severity: 'warning' as const,
        message,
        value,
        raisedAt: new Date('2026-10-25T09:30:00Z'),
        clearedAt: null,
      };
    }

    it('closes a controlled warning a raised limit no longer calls for, a good quick mesh after it', async () => {
      const { store, farm } = await setup(
        [printer('a', { name: 'Mittens', everConnected: true })],
        (s) => {
          s.bedMeasurements.push(controlled('a', 0.578, '2026-10-25T09:00:00Z'));
          s.bedMeasurements.push(quick('a', 0.3, '2026-10-25T10:00:00Z'));
          s.log.push(openWarning('controlled', '0.58 mm over 0.5 mm', 0.578));
        },
      );
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5 });
      expect(bedWarnings(store)[0]?.clearedAt).toBeNull();
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.6 });
      expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(store.notifications).toEqual([]);
    });

    it('opens a warning and notifies when a lowered limit puts a controlled result over it', async () => {
      const { store, farm } = await setup(
        [printer('a', { name: 'Mittens', everConnected: true })],
        (s) => {
          s.bedMeasurements.push(controlled('a', 0.45, '2026-10-25T09:00:00Z'));
          s.bedMeasurements.push(quick('a', 0.3, '2026-10-25T10:00:00Z'));
        },
      );
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5 });
      expect(bedWarnings(store)).toEqual([]);
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.4 });
      expect(bedWarnings(store)).toMatchObject([
        { subject: 'controlled', message: '0.45 mm over 0.4 mm', value: 0.45, clearedAt: null },
      ]);
      expect(store.notifications).toMatchObject([
        {
          kind: 'printer_warning',
          reason: 'bed_out_of_level',
          bed: { kind: 'controlled', deviationMm: 0.45, limitMm: 0.4 },
        },
      ]);
    });

    it('opens a quick warning for a quick mesh over a lowered limit after a good controlled result', async () => {
      const { store, farm } = await setup(
        [printer('a', { name: 'Mittens', everConnected: true })],
        (s) => {
          s.bedMeasurements.push(controlled('a', 0.3, '2026-10-25T09:00:00Z'));
          s.bedMeasurements.push(quick('a', 0.9, '2026-10-25T10:00:00Z'));
        },
      );
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5 });
      expect(bedWarnings(store)).toEqual([]);
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5, bedQuickLimitMm: 0.8 });
      expect(bedWarnings(store)).toMatchObject([
        { subject: 'quick', message: '0.90 mm over 0.8 mm', clearedAt: null },
      ]);
      expect(store.notifications).toMatchObject([
        { reason: 'bed_out_of_level', bed: { kind: 'quick', deviationMm: 0.9, limitMm: 0.8 } },
      ]);
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5, bedQuickLimitMm: 1 });
      expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
      expect(store.notifications).toHaveLength(1);
    });

    it('rewrites a warning that stays with the new limit, and the latest results show it', async () => {
      const { store, farm } = await setup(
        [printer('a', { name: 'Mittens', everConnected: true })],
        (s) => {
          s.bedMeasurements.push(quick('a', 0.9, '2026-10-25T08:00:00Z'));
          s.bedMeasurements.push(controlled('a', 0.67, '2026-10-25T09:00:00Z'));
          s.log.push(openWarning('controlled', '0.67 mm over 0.5 mm', 0.67));
        },
      );
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.5 });
      await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.6 });
      expect(bedWarnings(store)).toMatchObject([
        { id: 'w1', subject: 'controlled', message: '0.67 mm over 0.6 mm', clearedAt: null },
      ]);
      expect(farm.view('a')?.warnings).toMatchObject([
        { id: 'w1', message: '0.67 mm over 0.6 mm' },
      ]);
      expect(farm.view('a')?.bedLevel.latest).toMatchObject({
        controlled: { deviationMm: 0.67, limitMm: 0.6 },
        quick: { deviationMm: 0.9, limitMm: 1.2 },
      });
      expect(store.notifications).toEqual([]);
    });

    it('judges by the limit in force after a restart', async () => {
      const { store, farm } = await setup(
        [
          printer('a', {
            name: 'Mittens',
            everConnected: true,
            overrides: { model: { bedCheck: 'on', bedLimitMm: 0.6 }, profile: {}, printer: {} },
          }),
        ],
        (s) => {
          s.bedMeasurements.push(controlled('a', 0.578, '2026-10-25T09:00:00Z'));
          s.bedMeasurements.push(quick('a', 0.3, '2026-10-25T10:00:00Z'));
          s.log.push(openWarning('controlled', '0.58 mm over 0.5 mm', 0.578));
        },
      );
      expect(bedWarnings(store)[0]?.clearedAt).not.toBeNull();
      expect(farm.view('a')?.warnings).toEqual([]);
      expect(farm.view('a')?.bedLevel.latest.controlled).toMatchObject({ limitMm: 0.6 });
      expect(store.notifications).toEqual([]);
    });

    it('keeps the last finished controlled result after a restart when a later run failed', async () => {
      const { store, farm } = await setup(
        [
          printer('a', {
            name: 'Mittens',
            everConnected: true,
            overrides: { model: { bedCheck: 'on' }, profile: {}, printer: {} },
          }),
        ],
        (s) => {
          s.bedMeasurements.push(controlled('a', 0.67, '2026-10-25T09:00:00Z'));
          s.bedMeasurements.push({
            ...controlled('a', 0, '2026-10-25T10:00:00Z'),
            outcome: 'failed',
            matrix: null,
            deviationMm: null,
            limitMm: null,
            error: 'Probe triggered prior to movement',
          });
          s.log.push(openWarning('controlled', '0.67 mm over 0.5 mm', 0.67));
        },
      );
      expect(bedWarnings(store)[0]?.clearedAt).toBeNull();
      expect(farm.view('a')?.bedLevel.latest.controlled).toMatchObject({ deviationMm: 0.67 });
    });
  });

  it('keeps a controlled warning when a quick mesh is good, and upgrades a quick one', async () => {
    const { store, farm } = await setup(
      [printer('a', { name: 'Mittens', everConnected: true })],
      (s) => {
        s.log.push({
          id: 'w1',
          printerId: 'a',
          condition: 'bed_out_of_level',
          subject: 'quick',
          severity: 'warning',
          message: '1.20 mm over 1 mm',
          value: 1.2,
          raisedAt: new Date('2026-10-25T22:00:00Z'),
          clearedAt: null,
        });
        s.bedMeasurements.push(controlled('a', 0.4));
      },
    );
    await farm.setFarmSettings({ bedCheck: 'on', bedLimitMm: 0.3 });
    expect(store.log).toMatchObject([{ id: 'w1', subject: 'controlled', clearedAt: null }]);
    expect(farm.view('a')?.warnings.map((warning) => warning.subject)).toEqual(['controlled']);
    expect(store.notifications).toEqual([]);
  });
});

describe('spools', () => {
  const spool = {
    id: '7',
    filamentId: '3',
    material: 'PLA',
    colour: 'FF8800',
    remainingG: 40,
    initialG: 750,
  };

  it('shows the Spoolman spool the adapter reports', async () => {
    const { adapters, farm } = await setup([printer('a')]);
    adapters.get('a')?.emit({ type: 'spool', spool });
    await farm.whenIdle();
    expect(farm.view('a')?.spool).toEqual({
      ...spool,
      ...spoolLabelFactsOf({}),
      ...spoolmanWeightOf({ ...spool, source: 'spoolman' }),
      source: 'spoolman',
    });
  });

  describe('after a restart, before the printer reports its spool', () => {
    /** The farm's Spoolman, listing spool 7 of an orange PLA. */
    const farmSpoolman: SpoolmanDirectory = {
      status: () => 'available',
      filaments: async () => [
        {
          id: '3',
          name: 'Tabby orange',
          vendor: null,
          material: 'PLA',
          colourHex: '#ff8800',
          multiColourHexes: null,
          multiColourKind: null,
        },
      ],
      spools: async () => [
        { id: '7', filamentId: '3', remainingG: 40, usedG: 710, registeredAt: null },
      ],
    };
    const restart = () =>
      setup([printer('a', { spoolmanSpoolId: '7' })], undefined, (farm) =>
        farm.setSpoolman(farmSpoolman),
      );

    it('shows the spool it had, and the printer’s report confirms it', async () => {
      const { adapters, farm, store } = await restart();
      await farm.whenIdle();
      // The printer's read of its spool timed out: it has said nothing yet.
      expect(farm.view('a')?.spool).toEqual({
        ...spool,
        ...spoolLabelFactsOf({ filamentName: 'Tabby orange' }),
        ...spoolmanWeightOf({ ...spool, source: 'spoolman' }),
        source: 'spoolman',
      });
      adapters.get('a')?.emit({ type: 'spool', spool });
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toEqual({
        ...spool,
        ...spoolLabelFactsOf({}),
        ...spoolmanWeightOf({ ...spool, source: 'spoolman' }),
        source: 'spoolman',
      });
      expect(store.spoolmanSpools.get('a')).toBeUndefined();
    });

    it('takes the other spool the printer reports', async () => {
      const { adapters, farm, store } = await restart();
      adapters.get('a')?.emit({ type: 'spool', spool: { ...spool, id: '12' } });
      await farm.whenIdle();
      expect(farm.view('a')?.spool?.id).toBe('12');
      expect(store.spoolmanSpools.get('a')).toBe('12');
    });

    it('clears it when the printer reports no spool', async () => {
      const { adapters, farm, store } = await restart();
      adapters.get('a')?.emit({ type: 'spool', spool: null });
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toBeNull();
      expect(store.spoolmanSpools.get('a')).toBeNull();
    });

    it('shows none when the farm’s Spoolman does not list it', async () => {
      const { farm } = await setup([printer('a', { spoolmanSpoolId: '99' })], undefined, (one) =>
        one.setSpoolman(farmSpoolman),
      );
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toBeNull();
    });
  });

  it('a manual filament makes the printer a candidate without Spoolman', async () => {
    const { store, farm } = await setup([printer('a')]);
    expect(farm.view('a')?.spool).toBeNull();
    const filament = { material: 'PETG', colour: 'black', remainingG: 300, initialG: null };
    await farm.changeFilament('a', filament);
    expect(farm.view('a')?.spool).toEqual({
      id: null,
      filamentId: null,
      ...filament,
      source: 'manual',
      ...spoolLabelFactsOf({}),
      spoolmanG: null,
      correction: null,
    });
    expect(store.filaments.get('a')).toEqual(filament);
    await farm.changeFilament('a', null);
    expect(farm.view('a')?.spool).toBeNull();
  });

  /** A spool of the same filament in Spoolman: `used` means someone printed from it. */
  const listed = (id: string, remainingG: number, unused: boolean): SpoolmanSpool => ({
    ...spool,
    id,
    remainingG,
    initialG: 750,
    unused,
  });

  it('spool replaced makes the oldest unused spool of the filament active in Spoolman', async () => {
    const { adapters, farm, hooks } = await setup([printer('a')]);
    const replaced: string[] = [];
    hooks.spoolReplaced.tap('test', ({ printerId }) => {
      replaced.push(printerId);
    });
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [
      listed('7', 40, false),
      listed('12', 750, true),
      listed('9', 300, false),
      listed('10', 750, true),
    ];
    await farm.whenIdle();
    const result = await farm.replaceSpool('a', 1000, WEB);
    expect(adapter.boundSpools).toEqual(['10']);
    expect(result).toMatchObject({ ok: true, view: { spool: { id: '10', remainingG: 750 } } });
    expect(replaced).toEqual(['a']);
  });

  it('spool replaced records the person and the channel', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [listed('10', 750, true)];
    await farm.whenIdle();

    await farm.replaceSpool('a', 1000, { userId: 'ann', via: 'bot' });
    expect(store.actions).toEqual([
      expect.objectContaining({
        kind: 'spool_replaced',
        printerId: 'a',
        userId: 'ann',
        via: 'bot',
      }),
    ]);

    // A refused replacement records nothing.
    adapter.spoolmanSpools = [];
    await farm.replaceSpool('a', 1000, { userId: 'ann', via: 'bot' });
    expect(store.actions).toHaveLength(1);
  });

  it('spool replaced never hands one spool to two printers', async () => {
    const { adapters, farm } = await setup([printer('a'), printer('b'), printer('c')]);
    const fresh = [listed('10', 750, true), listed('11', 750, true), listed('12', 750, true)];
    for (const id of ['a', 'b', 'c']) {
      fakeAdapter(adapters, id).emit({ type: 'spool', spool });
      fakeAdapter(adapters, id).spoolmanSpools = fresh;
    }
    // Another person already put spool 10 on printer c.
    adapters.get('c')?.emit({ type: 'spool', spool: { ...spool, id: '10' } });
    await farm.whenIdle();
    await Promise.all([farm.replaceSpool('a', 1000, WEB), farm.replaceSpool('b', 1000, WEB)]);
    expect([adapters.get('a')?.boundSpools, adapters.get('b')?.boundSpools]).toEqual([
      ['11'],
      ['12'],
    ]);
  });

  it('spool replaced remembers the bound spool, and a spool Spoolman reports replaces it', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [listed('10', 750, true)];
    await farm.whenIdle();
    expect(store.spoolmanSpools.get('a')).toBe('7');
    await farm.replaceSpool('a', 1000, WEB);
    expect(store.spoolmanSpools.get('a')).toBe('10');
    adapter.emit({ type: 'spool', spool: { ...spool, id: '12' } });
    await farm.whenIdle();
    expect(store.spoolmanSpools.get('a')).toBe('12');
  });

  it('spool replaced skips a spool bound to a printer that has not reported since a restart', async () => {
    const { adapters, farm } = await setup([printer('a'), printer('b', { spoolmanSpoolId: '10' })]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [listed('10', 750, true), listed('11', 750, true)];
    await farm.whenIdle();
    await farm.replaceSpool('a', 1000, WEB);
    expect(adapter.boundSpools).toEqual(['11']);
  });

  it('spool replaced with no unused spool of the filament changes nothing', async () => {
    const { adapters, farm, hooks } = await setup([printer('a')]);
    const replaced: string[] = [];
    hooks.spoolReplaced.tap('test', ({ printerId }) => {
      replaced.push(printerId);
    });
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [listed('7', 40, false), listed('9', 300, false)];
    await farm.whenIdle();
    expect(await farm.replaceSpool('a', 1000, WEB)).toEqual({
      ok: false,
      reason: 'no_unused_spool',
    });
    expect(adapter.boundSpools).toEqual([]);
    expect(farm.view('a')?.spool?.id).toBe('7');
    expect(replaced).toEqual([]);
  });

  it('spool replaced while Spoolman cannot be reached changes nothing', async () => {
    const { adapters, farm } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [listed('10', 750, true)];
    adapter.spoolmanDown = true;
    await farm.whenIdle();
    expect(await farm.replaceSpool('a', 1000, WEB)).toEqual({
      ok: false,
      reason: 'spoolman_unreachable',
    });
    expect(farm.view('a')?.spool?.id).toBe('7');
  });

  it('spool replaced on a manual filament counts it as full', async () => {
    const { farm } = await setup([printer('b')]);
    await farm.changeFilament('b', {
      material: 'PLA',
      colour: 'orange',
      remainingG: 5,
      initialG: null,
    });
    expect(await farm.replaceSpool('b', 1000, WEB)).toMatchObject({
      ok: true,
      view: { spool: { remainingG: 1000, source: 'manual' } },
    });
  });

  it('spool replaced on a printer with no known filament changes nothing', async () => {
    const { farm } = await setup([printer('a')]);
    expect(await farm.replaceSpool('a', 1000, WEB)).toEqual({
      ok: false,
      reason: 'no_filament_known',
    });
    expect(await farm.replaceSpool('nobody', 1000, WEB)).toBeNull();
  });
  describe('the weight left on the active spool', () => {
    /** The farm's Spoolman, listing spools whose weights a test changes as the printers print. */
    function farmSpools(
      spools: SpoolmanStockSpool[],
      status: 'available' | 'unavailable' = 'available',
    ): SpoolmanDirectory {
      return {
        status: () => status,
        filaments: async () => [],
        spools: async () => spools,
      };
    }

    it('follows Spoolman as a replaced spool is printed from', async () => {
      const { adapters, farm } = await setup([printer('a')]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.emit({ type: 'spool', spool });
      adapter.spoolmanSpools = [listed('10', 750, true)];
      await farm.whenIdle();
      await farm.replaceSpool('a', 1000, WEB);
      expect(farm.view('a')?.spool).toMatchObject({ id: '10', remainingG: 750, initialG: 750 });

      const stock = [{ id: '10', filamentId: '3', remainingG: 750, usedG: 0, registeredAt: null }];
      farm.setSpoolman(farmSpools(stock));
      // The printer reports what it used to Spoolman, and tells the farm nothing.
      stock[0] = { ...stock[0], remainingG: 716.7, usedG: 33.3 } as (typeof stock)[0];
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ id: '10', remainingG: 716.7, initialG: 750 });
    });

    it('leaves alone a spool the farm’s Spoolman does not list and a filament entered by hand', async () => {
      const { adapters, farm } = await setup([printer('a'), printer('b')]);
      fakeAdapter(adapters, 'a').emit({ type: 'spool', spool });
      await farm.whenIdle();
      const byHand = { material: 'PETG', colour: 'black', remainingG: 300, initialG: null };
      await farm.changeFilament('b', byHand);
      farm.setSpoolman(
        farmSpools([{ id: '8', filamentId: '3', remainingG: 10, usedG: 740, registeredAt: null }]),
      );
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ id: '7', remainingG: 40 });
      expect(farm.view('b')?.spool).toMatchObject({ source: 'manual', remainingG: 300 });
    });

    it('keeps the printer’s reading while the farm’s Spoolman does not answer', async () => {
      const { adapters, farm } = await setup([printer('a')]);
      fakeAdapter(adapters, 'a').emit({ type: 'spool', spool });
      await farm.whenIdle();
      // The list Spoolman gave before it stopped answering.
      farm.setSpoolman(
        farmSpools(
          [{ id: '7', filamentId: '3', remainingG: 90, usedG: 660, registeredAt: null }],
          'unavailable',
        ),
      );
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ id: '7', remainingG: 40 });
    });

    it('keeps an unknown weight while a sensor sees filament on a spool Spoolman counts empty', async () => {
      const { adapters, farm } = await setup([printer('a')]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push({
        ...online(),
        filamentSensors: [
          { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true },
        ],
      });
      adapter.emit({ type: 'spool', spool: { ...spool, remainingG: null } });
      await farm.whenIdle();
      farm.setSpoolman(
        farmSpools([{ id: '7', filamentId: '3', remainingG: 0, usedG: 750, registeredAt: null }]),
      );
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ id: '7', remainingG: null });
    });

    /** 100 g more by Spoolman than there are, as Luna takes more than Spoolman counts. */
    const corrected = (remainingG: number): SpoolmanStockSpool => ({
      id: '7',
      filamentId: '3',
      remainingG,
      spoolmanG: remainingG + 100,
      usedG: 650 - remainingG,
      wholeG: 750,
      correction: { printerId: 'a', printerName: 'Luna', share: 0.035 },
      registeredAt: null,
    });

    it('shows the corrected weight, Spoolman’s beside it and why, whatever the printer reports', async () => {
      const { adapters, farm } = await setup([printer('a')]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.emit({ type: 'spool', spool });
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ spoolmanG: 40, correction: null });
      const stock = [corrected(500)];
      farm.setSpoolman(farmSpools(stock));
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      const shown = {
        id: '7',
        remainingG: 500,
        spoolmanG: 600,
        initialG: 750,
        correction: { printerId: 'a', printerName: 'Luna', share: 0.035 },
      };
      expect(farm.view('a')?.spool).toMatchObject(shown);
      // The printer connects again and says what Spoolman told it.
      adapter.emit({ type: 'spool', spool: { ...spool, remainingG: 600 } });
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject(shown);
      // Written to Spoolman, the number stays and the reason goes.
      stock[0] = { ...corrected(500), spoolmanG: 500, correction: null };
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({
        remainingG: 500,
        spoolmanG: 500,
        correction: null,
      });
    });

    it('a corrected 0 g stands while a sensor still sees filament', async () => {
      const { adapters, farm } = await setup([printer('a')]);
      const adapter = fakeAdapter(adapters, 'a');
      adapter.push({
        ...online(),
        filamentSensors: [
          { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true },
        ],
      });
      adapter.emit({ type: 'spool', spool: { ...spool, remainingG: 100 } });
      await farm.whenIdle();
      farm.setSpoolman(farmSpools([corrected(0)]));
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(farm.view('a')?.spool).toMatchObject({ remainingG: 0, spoolmanG: 100 });
    });
  });

  describe('a spool as the farm’s Spoolman lists it', () => {
    /** Whiskers Rainbow on spools 15 and 16, whose colours lie side by side in the strand. */
    const rainbow: SpoolmanFilament = {
      id: '6',
      name: 'Whiskers Rainbow',
      vendor: 'Meow Filaments',
      material: 'PLA',
      colourHex: null,
      multiColourHexes: ['#ff0000', '#00ff00', '#0000ff'],
      multiColourKind: 'coaxial',
    };
    const labelled = {
      filamentName: 'Whiskers Rainbow',
      vendor: 'Meow Filaments',
      multiColourHexes: ['#ff0000', '#00ff00', '#0000ff'],
      multiColourKind: 'coaxial',
      comment: 'top shelf',
    };
    const stock = (id: string): SpoolmanStockSpool => ({
      id,
      filamentId: '6',
      remainingG: 300,
      usedG: 450,
      registeredAt: null,
      comment: 'top shelf',
    });

    /** Luna prints with T0; its T1 holds spool 15. The lists are the test's to change. */
    async function twoHeads() {
      const context = await setup([printer('a', { name: 'Luna' })]);
      const lists = { filaments: [rainbow], spools: [stock('15'), stock('16')] };
      context.farm.setSpoolman({
        status: () => 'available',
        filaments: async () => lists.filaments,
        spools: async () => lists.spools,
      });
      const adapter = fakeAdapter(context.adapters, 'a');
      adapter.toolSpoolMap = { 0: '7', 1: '15' };
      adapter.push(online());
      adapter.emit({ type: 'tool_spools', spools: { ...adapter.toolSpoolMap } });
      adapter.emit({ type: 'spool', spool });
      await context.farm.whenIdle();
      const idle = () => context.farm.view('a')?.tools?.[1]?.spool;
      return { ...context, lists, idle };
    }

    it('shows the colours, name, maker and comment on a head that is not the active one', async () => {
      const { idle } = await twoHeads();
      expect(idle()).toMatchObject({ id: '15', material: 'PLA', colour: '', ...labelled });
    });

    it('shows them on a spool a printer or its idle head was just given', async () => {
      const { farm, idle } = await twoHeads();
      await farm.setSpool('a', '16', undefined, 1);
      expect(idle()).toMatchObject({ id: '16', ...labelled });

      const { farm: single } = await setup([printer('b')]);
      single.setSpoolman({
        status: () => 'available',
        filaments: async () => [rainbow],
        spools: async () => [stock('15')],
      });
      expect(await single.setSpool('b', '15')).toMatchObject({
        ok: true,
        view: { spool: { id: '15', ...labelled } },
      });
    });

    it('shows the colour of a see-through filament on an idle head', async () => {
      const { farm, lists, idle } = await twoHeads();
      lists.filaments = [
        { ...rainbow, id: '8', multiColourHexes: null, translucentHex: '#ff8800' },
      ];
      lists.spools = [{ ...stock('17'), filamentId: '8' }];
      await farm.setSpool('a', '17', undefined, 1);
      expect(idle()).toMatchObject({ id: '17', colour: 'FF8800' });
    });

    it('follows a name, colours and a comment changed in Spoolman, on an idle head', async () => {
      const { farm, lists, idle } = await twoHeads();
      const hexes = ['#ffffff', '#000000'];
      lists.filaments = [{ ...rainbow, name: 'Whiskers Zebra', multiColourHexes: hexes }];
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(idle()).toMatchObject({ filamentName: 'Whiskers Zebra', multiColourHexes: hexes });
      lists.spools = [{ ...stock('15'), comment: 'bottom shelf' }];
      await farm.refreshSpoolWeights();
      await farm.whenIdle();
      expect(idle()).toMatchObject({ filamentName: 'Whiskers Zebra', comment: 'bottom shelf' });
    });
  });

  describe('putting a spool on a printer', () => {
    async function twoPrinters(bState: JobState) {
      const context = await setup([
        printer('a', { name: 'Luna' }),
        printer('b', { name: 'Mittens' }),
      ]);
      const a = context.adapters.get('a');
      const b = context.adapters.get('b');
      a?.push(online());
      b?.push(online(bState));
      b?.emit({ type: 'spool', spool: { ...spool, id: '12' } });
      await context.farm.whenIdle();
      return context;
    }

    it('puts a free spool on the printer through its Spoolman', async () => {
      const { farm, adapters } = await twoPrinters('standby');
      expect(await farm.setSpool('a', '30')).toMatchObject({ ok: true });
      expect(adapters.get('a')?.boundSpools).toEqual(['30']);
    });

    it('a spool on another printer is refused unless that printer is named', async () => {
      const { farm, adapters } = await twoPrinters('standby');
      expect(await farm.setSpool('a', '12')).toEqual({
        ok: false,
        reason: 'spool_on_other_printer',
        printer: { id: 'b', name: 'Mittens' },
      });
      expect(adapters.get('a')?.boundSpools).toEqual([]);
      expect(adapters.get('b')?.clearedSpools).toBe(0);
    });

    it('a spool on an idle printer is taken off it', async () => {
      const { farm, adapters, store } = await twoPrinters('standby');
      expect(await farm.setSpool('a', '12', 'b')).toMatchObject({ ok: true });
      expect(adapters.get('b')?.clearedSpools).toBe(1);
      expect(adapters.get('a')?.boundSpools).toEqual(['12']);
      expect(farm.view('b')?.spool).toBeNull();
      expect(store.spoolmanSpools.get('b')).toBeNull();
      expect(store.spoolmanSpools.get('a')).toBe('12');
    });

    it('a spool another printer prints from is refused spool_printing', async () => {
      for (const state of ['printing', 'paused'] as const) {
        const { farm, adapters } = await twoPrinters(state);
        expect(await farm.setSpool('a', '12', 'b')).toEqual({
          ok: false,
          reason: 'spool_printing',
          printer: { id: 'b', name: 'Mittens' },
        });
        expect(adapters.get('b')?.clearedSpools).toBe(0);
        expect(adapters.get('a')?.boundSpools).toEqual([]);
      }
    });

    it('picking a spool forgets the hand-entered filament and shows the new spool at once', async () => {
      const { farm, store } = await twoPrinters('standby');
      farm.setSpoolman({
        status: () => 'available',
        filaments: async () => [
          {
            id: '5',
            name: 'Cat PLA Pink',
            vendor: null,
            material: 'PLA',
            colourHex: '#ff88aa',
            multiColourHexes: null,
            multiColourKind: null,
          },
        ],
        spools: async () => [
          { id: '30', filamentId: '5', remainingG: 700, usedG: 300, registeredAt: null },
        ],
      });
      await farm.changeFilament('a', {
        material: 'PETG',
        colour: 'black',
        remainingG: 100,
        initialG: null,
      });
      const put = await farm.setSpool('a', '30');
      expect(put).toMatchObject({
        ok: true,
        view: {
          spool: {
            id: '30',
            filamentId: '5',
            material: 'PLA',
            colour: 'FF88AA',
            remainingG: 700,
            initialG: 1000,
            source: 'spoolman',
          },
        },
      });
      expect(store.filaments.get('a')).toBeNull();
    });

    it('says so when Spoolman cannot be asked', async () => {
      const { farm, adapters } = await twoPrinters('standby');
      const a = adapters.get('a');
      if (a !== undefined) a.spoolmanDown = true;
      expect(await farm.setSpool('a', '30')).toEqual({ ok: false, reason: 'spoolman_unreachable' });
      expect(await farm.setSpool('nobody', '30')).toBeNull();
    });
  });
});

describe('spool history', () => {
  const spool = {
    id: '7',
    filamentId: '3',
    material: 'PLA',
    colour: 'FF8800',
    remainingG: 40,
    initialG: 750,
  };
  const spoolman: SpoolmanDirectory = {
    status: () => 'available',
    filaments: async () => [],
    spools: async () => [
      { id: '12', filamentId: '5', remainingG: 700, usedG: 50, registeredAt: null },
      { id: '15', filamentId: '6', remainingG: 300, usedG: 450, registeredAt: null },
    ],
  };
  const records = (store: MemoryStore, printerId = 'a') =>
    store.spoolRecords
      .filter((record) => record.printerId === printerId)
      .map(({ loaded, cause }) => ({ loaded, cause }));

  it('records the active spool the printer reports, and none when it reports none', async () => {
    const { adapters, farm, store, clock } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    await farm.whenIdle();
    clock.advance(60_000);
    adapter.emit({ type: 'spool', spool: null });
    await farm.whenIdle();
    expect(store.spoolRecords).toEqual([
      {
        printerId: 'a',
        loaded: [{ tool: null, spool: { id: '7', filamentId: '3' } }],
        at: new Date('2026-10-26T01:00:00Z'),
        cause: 'printer',
      },
      {
        printerId: 'a',
        loaded: [{ tool: null, spool: null }],
        at: new Date('2026-10-26T01:01:00Z'),
        cause: 'printer',
      },
    ]);
  });

  it('says which spools a change took off the printer, then which it put on', async () => {
    const { adapters, farm, hooks, clock } = await setup([printer('a')]);
    const moved: unknown[] = [];
    for (const which of ['spoolsUnloaded', 'spoolsLoaded'] as const) {
      hooks[which].tapPromise('test', async (change) => {
        moved.push([which, change]);
      });
    }
    const at = (time: string) => new Date(`2026-10-26T${time}:00Z`);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    await farm.whenIdle();
    expect(moved).toEqual([
      ['spoolsLoaded', { printerId: 'a', spoolIds: ['7'], cause: 'printer', at: at('01:00') }],
    ]);
    moved.length = 0;
    clock.advance(60_000);
    adapter.emit({ type: 'spool', spool: { ...spool, id: '12', filamentId: '5' } });
    await farm.whenIdle();
    expect(moved).toEqual([
      ['spoolsUnloaded', { printerId: 'a', spoolIds: ['7'], cause: 'printer', at: at('01:01') }],
      ['spoolsLoaded', { printerId: 'a', spoolIds: ['12'], cause: 'printer', at: at('01:01') }],
    ]);
  });

  it('records each tool of a printer with tool macros, with filaments from the farm’s Spoolman', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    farm.setSpoolman(spoolman);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.toolSpoolMap = { 0: '12', 1: '15', 2: null };
    // The active spool follows the tool printing; on such a printer it is not recorded.
    adapter.emit({ type: 'spool', spool: { ...spool, id: '15', filamentId: '6' } });
    await farm.whenIdle();
    expect(records(store)).toEqual([
      {
        loaded: [
          { tool: null, spool: null },
          { tool: 0, spool: { id: '12', filamentId: '5' } },
          { tool: 1, spool: { id: '15', filamentId: '6' } },
          { tool: 2, spool: null },
        ],
        cause: 'printer',
      },
    ]);
  });

  it('a print start reads the tools again, and records no active spool it did not hear', async () => {
    const { adapters, farm, store } = await setup([printer('a'), printer('b')]);
    const tools = fakeAdapter(adapters, 'a');
    const single = fakeAdapter(adapters, 'b');
    for (const adapter of [tools, single]) {
      adapter.emit({ type: 'capabilities', capabilities: new Set(['spoolman'] as const) });
      adapter.push(online());
    }
    tools.toolSpoolMap = { 0: '12', 1: '15' };
    await farm.whenIdle();
    expect(store.spoolRecords).toEqual([]);
    tools.toolSpoolMap = { 0: '12', 1: '16' };
    tools.push(online('printing'));
    single.push(online('printing'));
    await farm.whenIdle();
    expect(records(store, 'a')).toEqual([
      {
        loaded: [
          { tool: null, spool: null },
          { tool: 0, spool: { id: '12', filamentId: null } },
          { tool: 1, spool: { id: '16', filamentId: null } },
        ],
        cause: 'printer',
      },
    ]);
    expect(records(store, 'b')).toEqual([]);
  });

  it('records a picked spool, and the printer it was taken from', async () => {
    const { adapters, farm, store } = await setup([printer('a'), printer('b')]);
    farm.setSpoolman(spoolman);
    const b = fakeAdapter(adapters, 'b');
    b.push(online());
    b.emit({ type: 'spool', spool: { ...spool, id: '12' } });
    await farm.whenIdle();
    store.spoolRecords = [];
    expect(await farm.setSpool('a', '12', 'b')).toMatchObject({ ok: true });
    await farm.whenIdle();
    expect(records(store, 'b')).toEqual([
      { loaded: [{ tool: null, spool: null }], cause: 'taken' },
    ]);
    expect(records(store, 'a')).toEqual([
      { loaded: [{ tool: null, spool: { id: '12', filamentId: '5' } }], cause: 'picked' },
    ]);
  });

  it('records the spool "spool replaced" picked', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    adapter.spoolmanSpools = [{ ...spool, id: '10', remainingG: 750, unused: true }];
    await farm.whenIdle();
    await farm.replaceSpool('a', 1000, WEB);
    await farm.whenIdle();
    expect(records(store).at(-1)).toEqual({
      loaded: [{ tool: null, spool: { id: '10', filamentId: '3' } }],
      cause: 'replaced',
    });
  });

  it('a failed read of the tools records nothing on a printer known to have them', async () => {
    const { adapters, farm, store } = await setup([printer('a'), printer('b')]);
    const tools = fakeAdapter(adapters, 'a');
    tools.toolSpoolMap = { 0: '12' };
    tools.emit({ type: 'spool', spool });
    await farm.whenIdle();
    tools.toolSpoolsDown = true;
    tools.emit({ type: 'spool', spool: { ...spool, id: '8' } });
    // A printer never read is taken for one without tools.
    const single = fakeAdapter(adapters, 'b');
    single.toolSpoolsDown = true;
    single.emit({ type: 'spool', spool });
    await farm.whenIdle();
    expect(records(store, 'a')).toHaveLength(1);
    expect(records(store, 'b')).toEqual([
      { loaded: [{ tool: null, spool: { id: '7', filamentId: '3' } }], cause: 'printer' },
    ]);
  });

  it('records nothing while the printer uses another Spoolman', async () => {
    const { adapters, farm, store } = await setup([printer('a')], (s) => {
      s.log.push({
        id: 'w1',
        printerId: 'a',
        condition: 'spoolman_mismatch',
        subject: null,
        severity: 'warning',
        message: 'Spool 7 reads differently through the printer',
        value: null,
        raisedAt: new Date('2026-10-25T22:00:00Z'),
        clearedAt: null,
      });
    });
    fakeAdapter(adapters, 'a').emit({ type: 'spool', spool });
    await farm.whenIdle();
    expect(store.spoolRecords).toEqual([]);
  });

  const petg = { material: 'PETG', colour: 'black', remainingG: 800, initialG: 1000 };

  it('records a filament entered by hand, and the reported spool once it is forgotten', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.emit({ type: 'spool', spool });
    await farm.whenIdle();
    store.spoolRecords = [];
    await farm.changeFilament('a', petg);
    await farm.whenIdle();
    // While it stands, a spool the printer reports does not replace it.
    adapter.emit({ type: 'spool', spool: { ...spool, id: '12', filamentId: '5' } });
    await farm.whenIdle();
    await farm.changeFilament('a', null);
    await farm.whenIdle();
    expect(records(store)).toEqual([
      { loaded: [{ tool: null, spool: { material: 'PETG', colour: 'black' } }], cause: 'picked' },
      { loaded: [{ tool: null, spool: { id: '12', filamentId: '5' } }], cause: 'picked' },
    ]);
  });

  it('a filament entered by hand ends with no spool when the printer reports none', async () => {
    const { farm, store } = await setup([printer('a')]);
    await farm.changeFilament('a', petg);
    await farm.changeFilament('a', null);
    await farm.whenIdle();
    expect(records(store)).toEqual([
      { loaded: [{ tool: null, spool: { material: 'PETG', colour: 'black' } }], cause: 'picked' },
      { loaded: [{ tool: null, spool: null }], cause: 'picked' },
    ]);
  });

  it('records a filament entered by hand that stood before the manager started', async () => {
    const { farm, store } = await setup([{ ...printer('a'), manualFilament: petg }]);
    await farm.whenIdle();
    expect(records(store)).toEqual([
      { loaded: [{ tool: null, spool: { material: 'PETG', colour: 'black' } }], cause: 'picked' },
    ]);
  });

  it('records no filament entered by hand on a printer with tool macros', async () => {
    const { adapters, farm, store } = await setup([printer('a')]);
    const adapter = fakeAdapter(adapters, 'a');
    adapter.toolSpoolMap = { 0: '12' };
    adapter.emit({ type: 'spool', spool: { ...spool, id: '12' } });
    await farm.whenIdle();
    store.spoolRecords = [];
    await farm.changeFilament('a', petg);
    await farm.whenIdle();
    expect(store.spoolRecords).toEqual([]);
  });
});

describe('observing snapshots', () => {
  it('hands every snapshot to the observer, such as the power budget', async () => {
    const store = new MemoryStore();
    store.printers = [printer('a')];
    const adapters = new Map<string, FakeAdapter>();
    const seen: Array<[string, string]> = [];
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock: new FakeClock(new Date('2026-10-26T01:00:00Z')),
      adapters: (stored) => {
        const adapter = new FakeAdapter();
        adapters.set(stored.id, adapter);
        return adapter;
      },
      observeSnapshot: (printerId, snapshot) => seen.push([printerId, snapshot.connection]),
    });
    await farm.start();
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(seen).toEqual([['a', 'online']]);
    await farm.stop();
  });
});

describe('observing adapter events', () => {
  it('tells when each event arrived, started and ended, and how many wait', async () => {
    const store = new MemoryStore();
    store.printers = [printer('a')];
    const adapters = new Map<string, FakeAdapter>();
    const clock = new FakeClock(new Date('2026-10-26T01:00:00Z'));
    const heard: EventTiming[] = [];
    const farm = new FarmRuntime({
      store,
      hooks: createFarmHooks(),
      clock,
      adapters: (stored) => {
        const adapter = new FakeAdapter();
        adapters.set(stored.id, adapter);
        return adapter;
      },
    });
    farm.setEventObserver((timing) => heard.push(timing));
    await farm.start();
    adapters.get('a')?.push(online());
    expect(farm.queuedEvents('a')).toBe(1);
    await farm.whenIdle();
    expect(farm.queuedEvents('a')).toBe(0);
    expect(farm.queuedEvents('nobody')).toBe(0);
    const at = new Date('2026-10-26T01:00:00Z');
    expect(heard).toEqual([
      { printerId: 'a', type: 'snapshot', arrivedAt: at, startedAt: at, endedAt: at },
    ]);
    await farm.stop();
  });
});

describe('closing notifications', () => {
  const whiskers = { userId: 'u-whiskers', username: 'whiskers' };
  const everyone: Announcement = { recipients: 'location', groupChats: true };

  /** The kinds and closings of the stored notifications, oldest first. */
  function closings(store: MemoryStore): Array<[string, string, string | null]> {
    return store.notifications.map((n) => [n.printerName, n.kind, n.closedReason]);
  }

  function stored(kind: FarmNotification['kind'], overrides: Partial<FarmNotification> = {}) {
    return {
      kind,
      printerId: 'a',
      printerName: 'cat-a',
      reason: null,
      hold: null,
      bed: null,
      blockId: null,
      recipientIds: null,
      toGroupChats: true,
      toPrivateChats: true,
      createdAt: new Date('2026-10-26T00:00:00Z'),
      closedAt: null,
      closedReason: null,
      ...overrides,
    } satisfies Omit<FarmNotification, 'id'>;
  }

  it('closes the notifications of a print block when it is lifted or runs out', async () => {
    const { store, farm, clock } = await setup([]);
    const night = { id: 'b-night', note: 'neighbours sleep', until: null };
    const cut = { id: 'b-cut', note: 'planned power cut', until: new Date('2026-10-26T02:00:00Z') };
    const told = { recipientIds: null, toGroupChats: true };
    await farm.announce('print_block_set', night.note, told, { blockId: night.id });
    await farm.announce('print_block_set', cut.note, told, { blockId: cut.id });
    await farm.announce('print_block_changed', night.note, told, { blockId: night.id });
    const state = () => store.notifications.map((n) => [n.kind, n.blockId, n.closedReason]);
    await farm.setOpenBlocks([night, cut]);
    expect(state()).toEqual([
      ['print_block_set', 'b-night', null],
      ['print_block_set', 'b-cut', null],
      ['print_block_changed', 'b-night', null],
    ]);
    await farm.setOpenBlocks([cut]);
    await farm.announce('print_block_lifted', night.note, told, { blockId: night.id });
    expect(state()).toEqual([
      ['print_block_set', 'b-night', 'block_ended'],
      ['print_block_set', 'b-cut', null],
      ['print_block_changed', 'b-night', 'block_ended'],
      ['print_block_lifted', 'b-night', null],
    ]);
    clock.advance(2 * 3_600_000);
    await farm.settleBlocks();
    expect(state()).toEqual([
      ['print_block_set', 'b-night', 'block_ended'],
      ['print_block_set', 'b-cut', 'block_ended'],
      ['print_block_changed', 'b-night', 'block_ended'],
      ['print_block_lifted', 'b-night', null],
    ]);
  });

  it('leaves print block notifications open on start until the blocks are known', async () => {
    const farmWide = { printerId: null, printerName: '' };
    const { store, farm } = await setup([], (s) => {
      s.notifications = [
        {
          ...stored('print_block_set', {
            ...farmWide,
            reason: 'neighbours sleep',
            blockId: 'b-night',
          }),
          id: 'n1',
        },
        {
          ...stored('print_block_set', { ...farmWide, reason: 'moving Tiger', blockId: 'b-gone' }),
          id: 'n2',
        },
        { ...stored('print_block_set', { ...farmWide, reason: 'planned power cut' }), id: 'n3' },
      ];
    });
    await farm.settleBlocks();
    expect(store.notifications.map((n) => n.closedReason)).toEqual([null, null, null]);
    await farm.setOpenBlocks([{ id: 'b-night', note: 'neighbours sleep', until: null }]);
    expect(store.notifications.map((n) => [n.id, n.closedReason])).toEqual([
      ['n1', null],
      ['n2', 'block_ended'],
      ['n3', 'block_ended'],
    ]);
  });

  it('closes the finished print that was cleared, and only that one', async () => {
    const { store, adapters, hooks, farm, clock } = await setup([
      printer('a', awaitingCheck),
      printer('b', awaitingCheck),
    ]);
    const heard: FarmNotification[] = [];
    hooks.notificationClosed.tapPromise('test', async (notification) => {
      heard.push(notification);
    });
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    clock.advance(5 * 60_000);
    adapters.get('b')?.push(online('printing'));
    adapters.get('b')?.push(online('complete'));
    await farm.whenIdle();
    clock.advance(15 * 60_000);
    await farm.clearPlates(['a'], WEB);
    expect(closings(store)).toEqual([
      ['cat-a', 'print_finished', 'plate_cleared'],
      ['cat-b', 'print_finished', null],
    ]);
    expect(heard).toEqual([
      expect.objectContaining({
        id: store.notifications[0]?.id,
        closedAt: new Date('2026-10-26T01:20:00Z'),
        closedReason: 'plate_cleared',
        recipientIds: null,
      }),
    ]);
  });

  it('closes a finished print as a new print when one starts on the waiting plate', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(closings(store)).toEqual([['cat-a', 'print_finished', 'print_started']]);
  });

  it('closes a check once it is confirmed, and an offline report once the printer is back', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online());
    adapters.get('a')?.push(emptySnapshot('unreachable'));
    await farm.whenIdle();
    expect(closings(store)).toEqual([
      ['cat-a', 'needs_check', null],
      ['cat-a', 'printer_offline', null],
    ]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.clearNeedsCheck(['a'], WEB);
    expect(closings(store)).toEqual([
      ['cat-a', 'needs_check', 'checked'],
      ['cat-a', 'printer_offline', 'online'],
      ['cat-a', 'printer_online', null],
    ]);
  });

  it('closes a check after a lost sight once a print starts by hand', async () => {
    const { store, adapters, farm } = await setup([
      printer('a', { everConnected: true, lastJobState: 'standby', lastKlippy: 'ready' }),
    ]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(closings(store)).toEqual([['cat-a', 'needs_check', null]]);
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    expect(store.saved.get('a')?.needsCheck).toBeNull();
    expect(closings(store)).toEqual([['cat-a', 'needs_check', 'checked']]);
  });

  it('closes a check left from a lost sight once the printer is found printing', async () => {
    const { store, adapters, farm } = await setup(
      [
        printer('a', {
          everConnected: true,
          needsCheck: { reason: 'reconnected' },
          lastJobState: 'printing',
          lastKlippy: 'ready',
        }),
      ],
      (s) => {
        s.notifications = [{ ...stored('needs_check', { reason: 'reconnected' }), id: 'n1' }];
      },
    );
    adapters.get('a')?.push({ ...emptySnapshot('online'), klippy: null });
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'reconnected' });
    adapters.get('a')?.push(online('printing'));
    await farm.whenIdle();
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
    expect(store.saved.get('a')?.needsCheck).toBeNull();
    expect(closings(store)).toEqual([['cat-a', 'needs_check', 'checked']]);
  });

  it('closes a light warning once the light is off', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.setLightStuck('a', 'chamber', true);
    expect(closings(store)).toEqual([['cat-a', 'printer_warning', null]]);
    await farm.setLightStuck('a', 'chamber', false);
    expect(closings(store)).toEqual([['cat-a', 'printer_warning', 'warning_cleared']]);
  });

  it('closes the hold notifications when the hold ends, by hand or by its end time', async () => {
    const { store, farm, clock } = await setup([]);
    await farm.setHold({
      note: 'visitors on site',
      endsAt: null,
      by: whiskers,
      announce: everyone,
    });
    await farm.setHold({ note: 'film crew', by: whiskers });
    await farm.endHold(whiskers);
    expect(closings(store)).toEqual([
      ['', 'clearing_hold_set', 'hold_ended'],
      ['', 'clearing_hold_changed', 'hold_ended'],
      ['', 'clearing_hold_ended', null],
    ]);
    await farm.setHold({
      note: 'visitors again',
      endsAt: new Date('2026-10-26T02:00:00Z'),
      by: whiskers,
      announce: everyone,
    });
    clock.advance(2 * 3_600_000);
    await farm.expireHold();
    expect(closings(store).slice(3)).toEqual([
      ['', 'clearing_hold_set', 'hold_ended'],
      ['', 'clearing_hold_ended', null],
    ]);
  });

  it('closes everything about a printer taken out of service or deleted', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck), printer('b')]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    adapters.get('b')?.push(online());
    await farm.whenIdle();
    await farm.setMode('a', 'out_of_service');
    // Deleting the printer nulls the notification's printer before the farm hears of it.
    for (const n of store.notifications) if (n.printerId === 'b') n.printerId = null;
    store.printers = store.printers.filter((p) => p.id !== 'b');
    await farm.reload('b');
    // What tells of the repair stays open while the printer is out of service.
    expect(closings(store)).toEqual([
      ['cat-a', 'print_finished', 'out_of_service'],
      ['cat-b', 'needs_check', 'printer_removed'],
      ['cat-a', 'sent_to_repair', null],
    ]);
  });

  it('closes on start what ended while the manager was off and keeps what still holds', async () => {
    const { store, farm } = await setup(
      [
        printer('a', { everConnected: true, plateCleared: true, lastJobState: 'complete' }),
        printer('b', {
          everConnected: true,
          plateCleared: false,
          lastJobState: 'complete',
          needsCheck: { reason: 'restart' },
        }),
      ],
      (s) => {
        s.notifications = [
          { ...stored('print_finished'), id: 'n1' },
          { ...stored('print_finished', { printerId: 'b', printerName: 'cat-b' }), id: 'n2' },
          { ...stored('needs_check', { printerId: 'b', printerName: 'cat-b' }), id: 'n3' },
          { ...stored('needs_check'), id: 'n4' },
          { ...stored('print_failed', { printerId: null, printerName: 'cat-gone' }), id: 'n5' },
          { ...stored('clearing_hold_set', { printerId: null, printerName: '' }), id: 'n6' },
          { ...stored('printer_online'), id: 'n7' },
        ];
      },
    );
    expect(closings(store)).toEqual([
      ['cat-a', 'print_finished', 'plate_cleared'],
      ['cat-b', 'print_finished', null],
      ['cat-b', 'needs_check', null],
      ['cat-a', 'needs_check', 'checked'],
      ['cat-gone', 'print_failed', 'printer_removed'],
      ['', 'clearing_hold_set', 'hold_ended'],
      ['cat-a', 'printer_online', null],
    ]);
    await farm.stop();
  });

  it('closes on start the older of two print notifications of one printer', async () => {
    const { store } = await setup(
      [printer('a', { everConnected: true, plateCleared: false, lastJobState: 'complete' })],
      (s) => {
        s.notifications = [
          { ...stored('print_finished'), id: 'n1' },
          {
            ...stored('print_failed', { createdAt: new Date('2026-10-26T00:30:00Z') }),
            id: 'n2',
          },
        ];
      },
    );
    expect(closings(store)).toEqual([
      ['cat-a', 'print_finished', 'print_started'],
      ['cat-a', 'print_failed', null],
    ]);
  });

  it('tries a closing again after the store failed it', async () => {
    const errors: string[] = [];
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    farm.setHookErrorHandler((_error, tap) => errors.push(tap));
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    store.failCloses = 1;
    await farm.clearPlates(['a'], WEB);
    expect(closings(store)).toEqual([['cat-a', 'print_finished', null]]);
    expect(errors).toEqual(['notification-closing']);
    await farm.clearPlates(['a'], WEB);
    expect(closings(store)).toEqual([['cat-a', 'print_finished', 'plate_cleared']]);
  });

  it('closes at once a notification raised while the printer is out of service', async () => {
    const { store, adapters, hooks, farm, clock } = await setup([printer('a', awaitingCheck)]);
    let heard = 0;
    hooks.notificationClosed.tapPromise('test', async () => {
      heard += 1;
    });
    await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.setMode('a', 'out_of_service');
    adapters.get('a')?.push(emptySnapshot('unreachable'));
    await farm.whenIdle();
    clock.advance(5 * 60_000);
    await farm.notifyOffline();
    expect(closings(store)).toEqual([
      ['cat-a', 'sent_to_repair', null],
      ['cat-a', 'printer_offline', 'out_of_service'],
    ]);
    expect(heard).toBe(1);
  });

  it('keeps a new notification open while its state holds', async () => {
    const { store, adapters, farm } = await setup([printer('a', { everConnected: true })]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    await farm.setLightStuck('a', 'chamber', true);
    expect(closings(store)).toEqual([
      ['cat-a', 'needs_check', null],
      ['cat-a', 'printer_warning', null],
    ]);
  });

  it('tries again soon to close what a deleted printer left, after the store failed it', async () => {
    const errors: string[] = [];
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    farm.setHookErrorHandler((_error, tap) => errors.push(tap));
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    store.failCloses = 1;
    store.printers = [];
    await farm.reload('a');
    expect(closings(store)).toEqual([['cat-a', 'print_finished', null]]);
    expect(errors).toEqual(['notification-closing']);
    // The farm's periodic check, which also expires holds, tries it again.
    await farm.settleRemoved();
    expect(closings(store)).toEqual([['cat-a', 'print_finished', 'printer_removed']]);
  });
});

describe('archiving', () => {
  function heating(): PrinterSnapshot {
    const snapshot = online('printing');
    return {
      ...snapshot,
      job: { ...snapshot.job, progress: 0 },
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 25, target: 60, power: 1, maxPower: 1 },
      ],
    };
  }

  it('closes the adapter, drops the printer and fires printerRemoved', async () => {
    const { store, adapters, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    const removed: string[] = [];
    hooks.printerRemoved.tap('test', (gone) => {
      removed.push(gone.id);
    });
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    const result = await farm.archive('a', async () => {
      store.printers = [];
      return { liftedBlocks: [] };
    });
    expect(result).toEqual({ liftedBlocks: [] });
    expect(adapters.get('a')?.stopped).toBe(true);
    expect(farm.view('a')).toBeNull();
    expect(removed).toEqual(['a']);
  });

  it('closes the printer’s open notifications as archived, before it is announced removed', async () => {
    const { store, adapters, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    const heard: string[] = [];
    hooks.notificationClosed.tapPromise('test', async (closed) => {
      heard.push(`closed ${closed.kind} ${closed.closedReason}`);
    });
    hooks.printerRemoved.tap('test', () => {
      heard.push('removed');
    });
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    await farm.archive('a', async () => {
      store.printers = [];
      return true;
    });
    expect(store.notifications.map((n) => [n.kind, n.closedReason])).toEqual([
      ['print_finished', 'printer_archived'],
    ]);
    expect(heard).toEqual(['closed print_finished printer_archived', 'removed']);
  });

  it.each([
    ['printing', online('printing'), 'printing'],
    ['paused', online('paused'), 'paused'],
    ['heating', heating(), 'heating'],
  ] as const)('refuses a %s printer without calling persist', async (_, snapshot, state) => {
    const { adapters, farm } = await setup([printer('a', { ...awaitingCheck, name: 'Mittens' })]);
    adapters.get('a')?.push(snapshot);
    await farm.whenIdle();
    const persist = vi.fn(async () => true);
    const refused = await farm.archive('a', persist).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PrinterBusyError);
    expect(refused).toMatchObject({ id: 'a', printerName: 'Mittens', state });
    expect(persist).not.toHaveBeenCalled();
    expect(adapters.get('a')?.stopped).toBe(false);
    expect(farm.view('a')).not.toBeNull();
  });

  it('refuses when a print starts while the archive waits for the queue', async () => {
    const { adapters, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    // The snapshot is queued but not applied yet when the archive is asked for.
    adapters.get('a')?.push(online('printing'));
    const persist = vi.fn(async () => true);
    await expect(farm.archive('a', persist)).rejects.toMatchObject({ state: 'printing' });
    expect(persist).not.toHaveBeenCalled();
  });

  it('archives a printer whose plate waits to be cleared', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push(online('printing'));
    adapters.get('a')?.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.state).toBe('awaiting_clear');
    const archived = await farm.archive('a', async () => {
      store.printers = [];
      return true;
    });
    expect(archived).toBe(true);
    expect(farm.view('a')).toBeNull();
  });

  it('drops adapter events that arrive while the archive is written', async () => {
    const { store, adapters, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    const before = store.saved.get('a');
    const published: string[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      published.push(view.id);
    });
    await farm.archive('a', async () => {
      // Queued behind the archive: it must not touch a printer that has left the farm.
      adapters.get('a')?.push(online('printing'));
      store.printers = [];
      return true;
    });
    expect(store.saved.get('a')).toEqual(before);
    expect(published).toEqual([]);
  });

  it('answers null and keeps the printer when persist finds nothing', async () => {
    const { adapters, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    const removed: string[] = [];
    hooks.printerRemoved.tap('test', (gone) => {
      removed.push(gone.id);
    });
    expect(await farm.archive('a', async () => null)).toBeNull();
    expect(adapters.get('a')?.stopped).toBe(false);
    expect(removed).toEqual([]);
  });

  it('answers null for a printer the farm does not run', async () => {
    const { farm } = await setup([]);
    const persist = vi.fn(async () => true);
    expect(await farm.archive('ghost', persist)).toBeNull();
    expect(persist).not.toHaveBeenCalled();
  });

  it('raises no offline notification for an archived printer', async () => {
    const { store, adapters, farm, clock } = await setup([printer('a', awaitingCheck)]);
    await farm.setFarmSettings({ coolingMin: 0, offlineNotifyMin: 5 });
    adapters.get('a')?.push(online());
    adapters.get('a')?.push(emptySnapshot('unreachable'));
    await farm.whenIdle();
    await farm.archive('a', async () => {
      store.printers = [];
      return true;
    });
    clock.advance(600_000);
    await farm.notifyOffline();
    expect(store.notifications).toEqual([]);
  });

  it('latches the first-connection check when a restored printer is reloaded', async () => {
    const { store, adapters, farm } = await setup([printer('a', awaitingCheck)]);
    const stored = store.printers[0] as StoredPrinter;
    await farm.archive('a', async () => {
      store.printers = [];
      return true;
    });
    // Restoring clears ever_connected and the latch in storage, then the route reloads the printer.
    store.printers = [{ ...stored, everConnected: false, needsCheck: null }];
    store.saved.delete('a');
    await farm.reload('a');
    adapters.get('a')?.push(online());
    await farm.whenIdle();
    expect(farm.view('a')?.needsCheck).toEqual({ reason: 'first_connection' });
  });

  it('starts cleanly with an open warning of a printer it does not run', async () => {
    const { farm } = await setup([printer('a', awaitingCheck)], (store) => {
      store.log.push({
        id: 'w1',
        printerId: 'archived-cat',
        condition: 'host_overheating',
        subject: null,
        severity: 'warning',
        message: null,
        value: 85,
        raisedAt: new Date('2026-10-25T12:00:00Z'),
        clearedAt: null,
      });
    });
    expect(farm.views().map((view) => view.id)).toEqual(['a']);
  });
});

describe('the farm’s Spoolman check', () => {
  const FARM_SPOOLS: SpoolmanStockSpool[] = [
    {
      id: '11',
      filamentId: '1',
      remainingG: 800,
      usedG: 200,
      registeredAt: new Date('2026-10-01T10:00:00Z'),
    },
    {
      id: '7',
      filamentId: '3',
      remainingG: 40,
      usedG: 710,
      registeredAt: new Date('2026-09-01T10:00:00Z'),
    },
  ];
  /** How the farm's own Spoolman identifies its spools; another Spoolman registered them later. */
  const same = (spool: SpoolmanStockSpool): SpoolIdentity => ({
    id: spool.id,
    filamentId: spool.filamentId,
    registeredAt: spool.registeredAt,
  });
  const other = (spool: SpoolmanStockSpool): SpoolIdentity => ({
    ...same(spool),
    registeredAt: new Date('2026-11-01T09:00:00Z'),
  });
  const activeSpool = {
    id: '7',
    filamentId: '3',
    material: 'PLA',
    colour: 'FF8800',
    remainingG: 40,
    initialG: 750,
  };

  function farmSpoolman(spools: SpoolmanStockSpool[] | null): SpoolmanDirectory {
    return {
      status: () => (spools === null ? 'unconfigured' : 'available'),
      filaments: async () => (spools === null ? null : []),
      spools: async () => spools,
    };
  }

  async function connect(
    ids: string[],
    identify: (spool: SpoolmanStockSpool) => SpoolIdentity,
    directory = farmSpoolman(FARM_SPOOLS),
  ) {
    const context = await setup(ids.map((id) => printer(id)));
    context.farm.setSpoolman(directory);
    for (const id of ids) {
      const adapter = context.adapters.get(id);
      if (adapter === undefined) throw new Error(`no adapter ${id}`);
      for (const spool of FARM_SPOOLS) adapter.spoolIdentities.set(spool.id, identify(spool));
      adapter.push(online());
      adapter.emit({ type: 'spool', spool: activeSpool });
      adapter.emit({ type: 'capabilities', capabilities: new Set(['spoolman'] as const) });
    }
    await context.farm.whenIdle();
    return context;
  }

  const mismatch = (view: PrinterView | null) =>
    view?.warnings.filter((warning) => warning.condition === 'spoolman_mismatch') ?? [];

  it('a printer on the farm’s Spoolman passes', async () => {
    const { farm, adapters } = await connect(['a'], same);
    expect(adapters.get('a')?.askedSpools).toEqual(['7']);
    expect(await farm.checkSpoolman('a')).toBe('same');
    expect(mismatch(farm.view('a'))).toEqual([]);
    expect(farm.view('a')?.spool).toMatchObject({ id: '7', filamentId: '3' });
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'same' }]);
  });

  it('a printer on another Spoolman gets spoolman_mismatch and its spool has no filament id', async () => {
    const { farm, store } = await connect(['a'], other);
    expect(mismatch(farm.view('a'))).toEqual([
      expect.objectContaining({ condition: 'spoolman_mismatch', severity: 'warning' }),
    ]);
    expect(farm.view('a')?.spool).toMatchObject({ id: '7', filamentId: null });
    expect(
      store.notifications.filter(
        (n) => n.kind === 'printer_warning' && n.reason === 'spoolman_mismatch',
      ),
    ).toHaveLength(1);
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'other' }]);
    // Checking again with the same answer opens nothing new.
    expect(await farm.checkSpoolman('a')).toBe('other');
    expect(mismatch(farm.view('a'))).toHaveLength(1);
  });

  it('a printer without an active spool is checked with the farm’s lowest spool id', async () => {
    const { farm, adapters } = await setup([printer('a')]);
    farm.setSpoolman(farmSpoolman(FARM_SPOOLS));
    const adapter = adapters.get('a');
    for (const spool of FARM_SPOOLS) adapter?.spoolIdentities.set(spool.id, same(spool));
    adapter?.push(online());
    adapter?.emit({ type: 'capabilities', capabilities: new Set(['spoolman'] as const) });
    await farm.whenIdle();
    expect(adapter?.askedSpools).toEqual(['7']);
  });

  it('changing the farm’s Spoolman checks every printer again', async () => {
    const { farm, adapters, hooks } = await connect(['a', 'b'], same);
    const heard: unknown[] = [];
    hooks.spoolmanChanged.tapPromise('test', async (change) => {
      heard.push(change);
    });
    await farm.announceSpoolmanChanged();
    expect(adapters.get('a')?.askedSpools).toEqual(['7', '7']);
    expect(adapters.get('b')?.askedSpools).toEqual(['7', '7']);
    expect(heard).toEqual([{ configured: true }]);
  });

  it('a passing check closes the warning', async () => {
    const { farm, adapters, store } = await connect(['a'], other);
    expect(mismatch(farm.view('a'))).toHaveLength(1);
    const adapter = adapters.get('a');
    for (const spool of FARM_SPOOLS) adapter?.spoolIdentities.set(spool.id, same(spool));
    expect(await farm.checkSpoolman('a')).toBe('same');
    expect(mismatch(farm.view('a'))).toEqual([]);
    expect(farm.view('a')?.spool).toMatchObject({ filamentId: '3' });
    expect(
      store.log.filter(
        (entry) => entry.condition === 'spoolman_mismatch' && entry.clearedAt !== null,
      ),
    ).toHaveLength(1);
  });

  it('a printer whose Moonraker was pointed at the farm’s Spoolman passes when it connects again', async () => {
    const { farm, adapters } = await connect(['a'], other);
    expect(mismatch(farm.view('a'))).toHaveLength(1);
    // Someone fixed the printer's `[spoolman]` section and restarted Moonraker.
    const adapter = fakeAdapter(adapters, 'a');
    for (const spool of FARM_SPOOLS) adapter.spoolIdentities.set(spool.id, same(spool));
    adapter.push(emptySnapshot('unreachable'));
    adapter.push(online());
    adapter.emit({ type: 'spool', spool: activeSpool });
    adapter.emit({ type: 'capabilities', capabilities: new Set(['spoolman'] as const) });
    await farm.whenIdle();
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'same' }]);
    expect(mismatch(farm.view('a'))).toEqual([]);
    expect(farm.view('a')?.spool).toMatchObject({ filamentId: '3' });
  });

  it('a printer that cannot be asked changes nothing', async () => {
    const { farm, adapters } = await connect(['a'], other);
    const adapter = adapters.get('a');
    if (adapter !== undefined) adapter.spoolmanDown = true;
    expect(await farm.checkSpoolman('a')).toBe('unknown');
    expect(mismatch(farm.view('a'))).toHaveLength(1);
  });

  it('a printer is checked while the farm’s Spoolman address is still loading', async () => {
    // Like the server's directory after a restart: unconfigured until its first read.
    let loaded = false;
    const lazy: SpoolmanDirectory = {
      status: () => (loaded ? 'available' : 'unconfigured'),
      filaments: async () => [],
      spools: async () => {
        loaded = true;
        return FARM_SPOOLS;
      },
    };
    const { farm } = await connect(['a'], other, lazy);
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'other' }]);
    expect(mismatch(farm.view('a'))).toHaveLength(1);
  });

  it('an unknown check runs again when the printer reports its spool', async () => {
    let spools: SpoolmanStockSpool[] | null = null;
    const down: SpoolmanDirectory = {
      status: () => (spools === null ? 'unavailable' : 'available'),
      filaments: async () => [],
      spools: async () => spools,
    };
    const { farm, adapters } = await connect(['a'], other, down);
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'unknown' }]);
    spools = FARM_SPOOLS;
    adapters.get('a')?.emit({ type: 'spool', spool: activeSpool });
    await farm.whenIdle();
    expect(farm.spoolmanChecks()).toEqual([{ printerId: 'a', check: 'other' }]);
  });

  it('removing the farm’s Spoolman closes the warning', async () => {
    let spools: SpoolmanStockSpool[] | null = FARM_SPOOLS;
    const removable: SpoolmanDirectory = {
      status: () => (spools === null ? 'unconfigured' : 'available'),
      filaments: async () => (spools === null ? null : []),
      spools: async () => spools,
    };
    const { farm } = await connect(['a'], other, removable);
    expect(mismatch(farm.view('a'))).toHaveLength(1);
    spools = null;
    await farm.announceSpoolmanChanged();
    expect(mismatch(farm.view('a'))).toEqual([]);
    expect(farm.view('a')?.spool).toMatchObject({ filamentId: '3' });
  });

  it('a farm without a Spoolman checks nothing', async () => {
    const { farm, adapters } = await connect(['a'], other, farmSpoolman(null));
    expect(adapters.get('a')?.askedSpools).toEqual([]);
    expect(await farm.checkSpoolman('a')).toBe('unknown');
    expect(mismatch(farm.view('a'))).toEqual([]);
    expect(farm.view('a')?.spool).toMatchObject({ filamentId: '3' });
  });
});

describe('service jobs', () => {
  const PATHS = new Map<string, ServiceAction>([['Cleared.gcode', 'cleared']]);

  /** A snapshot of a ready printer whose job is this file in this state. */
  function jobOf(filename: string, state: JobState): PrinterSnapshot {
    const snapshot = online(state);
    return { ...snapshot, job: { ...snapshot.job, filename } };
  }

  async function serviceFarm(stored: Partial<StoredPrinter> = {}, paths = PATHS) {
    const made = await setup([printer('a', { everConnected: true, ...stored })]);
    made.farm.setServicePaths(() => paths);
    const raised: ServiceAction[] = [];
    made.hooks.serviceAction.tap('test', ({ action }) => {
      raised.push(action);
    });
    return { ...made, raised, adapter: fakeAdapter(made.adapters, 'a') };
  }

  it('raises the action once when the job is first seen finished after the printer stood by', async () => {
    const { adapter, farm, raised } = await serviceFarm();
    adapter.push(online('standby'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(raised).toEqual(['cleared']);
    expect(farm.view('a')?.state).toBe('idle');
  });

  it('raises nothing for a finished service job in the first snapshot after a connect', async () => {
    const { adapter, farm, raised } = await serviceFarm();
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(raised).toEqual([]);
    // A connection that drops starts the same again.
    adapter.push(emptySnapshot('unreachable'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(raised).toEqual([]);
  });

  it('raises once for a job seen printing and then finished', async () => {
    const { adapter, farm, raised } = await serviceFarm();
    adapter.push(online('standby'));
    adapter.push(jobOf('Cleared.gcode', 'printing'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(raised).toEqual(['cleared']);
  });

  it('is no print when the file is gone and the restart finds its job finished', async () => {
    const { adapter, farm, raised, store } = await serviceFarm(
      { lastJobState: 'standby', lastKlippy: 'ready' },
      new Map(),
    );
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.state).toBe('idle');
    expect(store.notifications.map((n) => [n.kind, n.reason])).toEqual([
      ['needs_check', 'restart'],
    ]);
    expect(raised).toEqual([]);
  });

  describe('finished on the printer before a clean restart', () => {
    const bootedAtS = 1_790_000_000;
    const host = { cpuTemperature: 45, throttled: [], throttledSinceBoot: [], bootedAtS };

    /** Restarts the manager ten seconds after it last saw this job, with "Cleared" run on the printer. */
    async function restartAfterCleared(last: JobState) {
      const made = await setup(
        [
          printer('a', {
            everConnected: true,
            lastJobState: last,
            lastJobFile: 'Wand.gcode',
            lastKlippy: 'ready',
          }),
        ],
        (store) => {
          store.lastStop = {
            at: new Date('2026-10-26T00:59:50Z'),
            printers: {
              a: {
                connection: 'online',
                klippy: 'ready',
                job: { state: last, filename: 'Wand.gcode' },
                health: { host: { bootedAtS } },
              },
            },
          };
        },
      );
      made.farm.setServicePaths(() => PATHS);
      const cleared = jobOf('Cleared.gcode', 'complete');
      fakeAdapter(made.adapters, 'a').push({ ...cleared, health: { ...cleared.health, host } });
      return made;
    }

    it('leaves the print before it as the last job, and asks for no check', async () => {
      const { farm, store } = await restartAfterCleared('complete');
      await farm.whenIdle();
      expect(farm.view('a')?.needsCheck).toBeNull();
      expect(store.notifications.filter((n) => n.kind === 'needs_check')).toEqual([]);
      expect(farm.view('a')?.snapshot.job).toMatchObject({
        state: 'complete',
        filename: 'Wand.gcode',
      });
    });

    it('does not bring back a print that was running at the stop', async () => {
      const { farm } = await restartAfterCleared('printing');
      await farm.whenIdle();
      expect(farm.view('a')?.snapshot.job.state).toBe('standby');
      expect(farm.view('a')?.needsCheck).toEqual({ reason: 'print_failed' });
    });
  });

  it('a file a person owns, named like a service file, is no service job', async () => {
    const { adapter, farm, raised } = await serviceFarm(
      { lastJobState: 'standby', lastKlippy: 'ready' },
      new Map(),
    );
    // A cat wand toy plate of the same name as the service file, recorded as a print's file.
    farm.setServicePaths(
      () => new Map(),
      (_printerId, path) => path === 'Cleared.gcode',
    );
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(raised).toEqual([]);
    // The job is the print that ended while the manager was away, not a service job.
    expect(farm.view('a')?.state).not.toBe('idle');
  });

  it('a service job after a print last seen printing does not fake an aborted print', async () => {
    const { adapter, farm, store } = await serviceFarm();
    adapter.push(jobOf('Wand.gcode', 'printing'));
    adapter.push(jobOf('Cleared.gcode', 'printing'));
    adapter.push(jobOf('Cleared.gcode', 'complete'));
    await farm.whenIdle();
    expect(store.notifications.map((n) => n.kind)).not.toContain('print_failed');
    expect(store.notifications.map((n) => n.kind)).not.toContain('print_cancelled');
    expect(farm.view('a')?.bedLevel.latest.controlled).toBeNull();
  });
});

describe('a spool replaced at a runout (spec 4.5.16)', () => {
  function paused(cause: PauseCause | null): PrinterSnapshot {
    const snapshot = online('paused');
    return { ...snapshot, job: { ...snapshot.job, pauseCause: cause } };
  }

  async function resumed(cause: PauseCause | null, end: JobState) {
    const { adapters, hooks, farm, clock } = await setup([printer('a', awaitingCheck)]);
    const heard: Array<{ printerId: string; pausedSince: Date }> = [];
    hooks.runoutResumed.tapPromise('test', async (change) => {
      heard.push(change);
    });
    const adapter = fakeAdapter(adapters, 'a');
    adapter.push(online('printing'));
    await farm.whenIdle();
    const pausedAt = new Date('2026-10-26T14:20:00Z');
    clock.set(pausedAt);
    adapter.push(paused(cause));
    await farm.whenIdle();
    clock.set(new Date('2026-10-26T14:35:00Z'));
    adapter.push(online(end));
    adapter.push(online(end));
    await farm.whenIdle();
    return { heard, pausedAt };
  }

  it('tells once that a print paused for a runout prints on, with when the pause began', async () => {
    const { heard, pausedAt } = await resumed('runout', 'printing');
    expect(heard).toEqual([{ printerId: 'a', pausedSince: pausedAt }]);
  });

  it('tells nothing for a pause of another cause, or a runout pause that ended the print', async () => {
    expect((await resumed('jam', 'printing')).heard).toEqual([]);
    expect((await resumed(null, 'printing')).heard).toEqual([]);
    expect((await resumed('runout', 'cancelled')).heard).toEqual([]);
  });

  it('asks once whether the spool was replaced, and the printer shows the question', async () => {
    const { store, hooks, farm, clock } = await setup([printer('a', awaitingCheck)]);
    const views: PrinterView[] = [];
    hooks.printerUpdated.tapPromise('test', async (view) => {
      views.push(view);
    });
    const at = clock.now();
    expect(await farm.askSpoolReplaced('a', '57')).toBe(true);
    expect(await farm.askSpoolReplaced('a', '57')).toBe(false);
    expect(store.notifications).toEqual([
      expect.objectContaining({
        kind: 'spool_replaced_question',
        printerId: 'a',
        reason: '57',
        recipientIds: null,
        toGroupChats: true,
        toPrivateChats: true,
        closedAt: null,
      }),
    ]);
    expect(farm.view('a')?.spoolQuestion).toEqual({ since: at, spoolId: '57' });
    expect(views.at(-1)?.spoolQuestion).toEqual({ since: at, spoolId: '57' });
    expect(await farm.askSpoolReplaced('nobody', null)).toBe(false);
  });

  it('keeps the question when the print ends, and closes it when it is settled', async () => {
    const { store, adapters, hooks, farm } = await setup([printer('a', awaitingCheck)]);
    const closed: string[] = [];
    hooks.notificationClosed.tapPromise('test', async (notification) => {
      closed.push(notification.closedReason ?? '');
    });
    const adapter = fakeAdapter(adapters, 'a');
    adapter.push(online('printing'));
    await farm.whenIdle();
    await farm.askSpoolReplaced('a', '57');
    adapter.push(online('complete'));
    await farm.whenIdle();
    expect(farm.view('a')?.spoolQuestion).not.toBeNull();
    expect(await farm.settleSpoolQuestion('a', 'spool_kept')).toBe(true);
    expect(await farm.settleSpoolQuestion('a', 'spool_kept')).toBe(false);
    expect(closed).toEqual(['spool_kept']);
    expect(farm.view('a')?.spoolQuestion).toBeNull();
    const question = store.notifications.find((n) => n.kind === 'spool_replaced_question');
    expect(question?.closedReason).toBe('spool_kept');
  });

  it('shows a question asked before a restart', async () => {
    const since = new Date('2026-10-26T00:30:00Z');
    const { farm } = await setup([printer('a', awaitingCheck)], (store) => {
      store.notifications.push({
        id: 'q1',
        kind: 'spool_replaced_question',
        printerId: 'a',
        printerName: 'a',
        reason: '57',
        hold: null,
        bed: null,
        blockId: null,
        recipientIds: null,
        toGroupChats: true,
        toPrivateChats: true,
        privateChatIds: null,
        createdAt: since,
        closedAt: null,
        closedReason: null,
      });
    });
    expect(farm.view('a')?.spoolQuestion).toEqual({ since, spoolId: '57' });
  });
});

describe('unlinking a spool (untracked filament design)', () => {
  const spool = {
    id: '11',
    filamentId: '3',
    material: 'PLA',
    colour: 'FFFFFF',
    remainingG: 640,
    initialG: 1000,
  };
  const white = [{ filamentProfileId: 'pla', namedColourIds: ['white'] }];
  const anyPla = [{ filamentProfileId: 'pla', namedColourIds: [] }];
  const records = (store: MemoryStore, printerId = 'a') =>
    store.spoolRecords
      .filter((record) => record.printerId === printerId)
      .map(({ loaded, cause }) => ({ loaded, cause }));

  async function withSpool(printers = [printer('a', { name: 'Murka' })]) {
    const context = await setup(printers);
    const adapter = fakeAdapter(context.adapters, 'a');
    adapter.push(online());
    adapter.emit({ type: 'spool', spool });
    await context.farm.whenIdle();
    return { ...context, adapter };
  }

  it('clears the Spoolman spool and leaves the printer empty', async () => {
    const { farm, adapter, store, clock } = await withSpool();
    const put = await farm.unlinkSpool('a', { kind: 'empty' });
    await farm.whenIdle();
    expect(put).toMatchObject({ ok: true, view: { spool: null } });
    expect(adapter.clearedSpools).toBe(1);
    expect(farm.view('a')?.empty).toEqual({ since: clock.now(), by: 'by_hand' });
    expect(farm.view('a')?.untracked).toBeNull();
    expect(store.spoolmanSpools.get('a')).toBeNull();
    expect(records(store).at(-1)).toEqual({
      loaded: [{ tool: null, spool: null }],
      cause: 'unlinked',
    });
  });

  it('keeps a list of what is loaded without tracking, and its last copy', async () => {
    const { farm, store, clock } = await withSpool();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    await farm.whenIdle();
    const since = clock.now();
    expect(farm.view('a')).toMatchObject({
      spool: null,
      empty: null,
      untracked: { since, changedAt: since, entries: white },
      untrackedLast: white,
    });
    expect(store.untracked.get('a')).toEqual({ since, changedAt: since, entries: white });
    expect(records(store).at(-1)).toEqual({
      loaded: [{ tool: null, spool: { untracked: white } }],
      cause: 'unlinked',
    });
  });

  it('a new list keeps when tracking went off and moves when it changed', async () => {
    const { farm, clock } = await withSpool();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    const since = clock.now();
    clock.advance(60_000);
    await farm.unlinkSpool('a', { kind: 'untracked', entries: anyPla });
    expect(farm.view('a')?.untracked).toEqual({
      since,
      changedAt: clock.now(),
      entries: anyPla,
    });
  });

  it('a printer without an active spool takes a list without clearing anything', async () => {
    const { farm, adapters } = await setup([printer('a')]);
    fakeAdapter(adapters, 'a').push(online());
    await farm.whenIdle();
    expect(await farm.unlinkSpool('a', { kind: 'untracked', entries: white })).toMatchObject({
      ok: true,
    });
    expect(fakeAdapter(adapters, 'a').clearedSpools).toBe(0);
  });

  it('changes nothing when the spool cannot be cleared', async () => {
    const { farm, adapter } = await withSpool();
    adapter.spoolmanDown = true;
    expect(await farm.unlinkSpool('a', { kind: 'empty' })).toEqual({
      ok: false,
      reason: 'spoolman_unreachable',
    });
    expect(farm.view('a')).toMatchObject({ spool: { id: '11' }, empty: null, untracked: null });
    expect(await farm.unlinkSpool('nobody', { kind: 'empty' })).toBeNull();
  });

  it('refuses a printer whose tool macros hold spools', async () => {
    const context = await setup([printer('a')]);
    const adapter = fakeAdapter(context.adapters, 'a');
    adapter.toolSpoolMap = { 0: '11', 1: '12' };
    adapter.push(online());
    adapter.emit({ type: 'spool', spool });
    await context.farm.whenIdle();
    expect(await context.farm.unlinkSpool('a', { kind: 'empty' })).toEqual({
      ok: false,
      reason: 'several_tools',
    });
  });

  it("the printer's report of no spool keeps the list and records nothing", async () => {
    const { farm, adapter, store } = await withSpool();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    await farm.whenIdle();
    const before = records(store).length;
    adapter.emit({ type: 'spool', spool: null });
    await farm.whenIdle();
    expect(farm.view('a')?.untracked?.entries).toEqual(white);
    expect(records(store)).toHaveLength(before);
  });

  it('a spool the printer reports ends the list and the empty mark', async () => {
    const { farm, adapter, store } = await withSpool();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    adapter.emit({ type: 'spool', spool: { ...spool, id: '57' } });
    await farm.whenIdle();
    expect(farm.view('a')).toMatchObject({
      spool: { id: '57' },
      untracked: null,
      untrackedLast: white,
    });
    expect(store.untracked.get('a')).toBeNull();
    await farm.unlinkSpool('a', { kind: 'empty' });
    adapter.emit({ type: 'spool', spool: { ...spool, id: '58' } });
    await farm.whenIdle();
    expect(farm.view('a')?.empty).toBeNull();
  });

  it('choosing a spool ends the list, and a spool taken away leaves its printer empty', async () => {
    const { farm, adapters, clock } = await withSpool([
      printer('a', { name: 'Murka' }),
      printer('b', { name: 'Ginger' }),
    ]);
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    const b = fakeAdapter(adapters, 'b');
    b.push(online());
    b.emit({ type: 'spool', spool: { ...spool, id: '12' } });
    await farm.whenIdle();
    expect(await farm.setSpool('a', '12', 'b')).toMatchObject({ ok: true });
    expect(farm.view('a')?.untracked).toBeNull();
    expect(farm.view('b')?.empty).toEqual({ since: clock.now(), by: 'taken' });
  });

  it('a filament entered by hand goes with the spool, and coming back ends the list', async () => {
    const { farm } = await withSpool();
    const pla = { material: 'PLA', colour: 'white', remainingG: 300, initialG: null };
    await farm.changeFilament('a', pla);
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    expect(farm.view('a')).toMatchObject({ spool: null, untracked: { entries: white } });
    await farm.changeFilament('a', pla);
    await farm.whenIdle();
    expect(farm.view('a')).toMatchObject({ spool: { material: 'PLA' }, untracked: null });
  });

  it('a list answers an open runout question', async () => {
    const { farm } = await withSpool();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white });
    expect(await farm.askSpoolReplaced('a', null, { untracked: true })).toBe(true);
    expect(farm.view('a')?.spoolQuestion).toMatchObject({ spoolId: null, untracked: true });
    await farm.unlinkSpool('a', { kind: 'untracked', entries: anyPla });
    expect(farm.view('a')?.spoolQuestion).toBeNull();
  });
});

describe('unlinking the spool of one tool (untracked filament per head design)', () => {
  const reading = (id: string, colour = 'FFFFFF') => ({
    id,
    filamentId: '3',
    material: 'PLA',
    colour,
    remainingG: 640,
    initialG: 1000,
  });
  const white = [{ filamentProfileId: 'pla', namedColourIds: ['white'] }];
  const anyPla = [{ filamentProfileId: 'pla', namedColourIds: [] }];
  const lastRecord = (store: MemoryStore) => store.spoolRecords.at(-1);

  /** Tiger, with spool 57 on T0, active, and 61 on T1; Mittens beside it with spool 12. */
  async function tiger() {
    const context = await setup([
      printer('a', { name: 'Tiger' }),
      printer('b', { name: 'Mittens' }),
    ]);
    const adapter = fakeAdapter(context.adapters, 'a');
    const other = fakeAdapter(context.adapters, 'b');
    const report = () => adapter.emit({ type: 'tool_spools', spools: { ...adapter.toolSpoolMap } });
    adapter.toolSpoolMap = { 0: '57', 1: '61' };
    adapter.push(online());
    report();
    adapter.emit({ type: 'spool', spool: reading('57') });
    other.push(online());
    other.emit({ type: 'spool', spool: reading('12') });
    await context.farm.whenIdle();
    const tools = () => context.farm.view('a')?.tools ?? [];
    return { ...context, adapter, other, report, tools };
  }

  it('shows the spool of each tool', async () => {
    const { tools, store } = await tiger();
    expect(tools()).toMatchObject([
      { tool: 0, spool: { id: '57', remainingG: 640 }, untracked: null, empty: null },
      { tool: 1, spool: { id: '61' }, untracked: null, empty: null },
    ]);
    expect(store.tools.get('a')?.map(({ spoolId }) => spoolId)).toEqual(['57', '61']);
  });

  it("a head's own sensor ends its empty mark, and the choice of heads is read again", async () => {
    const { farm, adapter, clock, store, tools } = await tiger();
    const reads = (left: boolean, right: boolean) =>
      adapter.push({
        ...online(),
        filamentSensors: [
          { name: 'left', kind: 'switch', enabled: true, filamentDetected: left },
          { name: 'right', kind: 'switch', enabled: true, filamentDetected: right },
        ],
      });
    store.printers = store.printers.map((known) => ({
      ...known,
      sensorTools: { left: 0, right: 1 },
    }));
    await farm.refresh('a');
    expect(farm.view('a')?.sensorTools).toEqual({ left: 0, right: 1 });
    await farm.unlinkSpool('a', { kind: 'empty' }, 1);
    const empty = { since: clock.now(), by: 'by_hand' };
    reads(false, true);
    reads(true, true);
    await farm.whenIdle();
    expect(tools()[1]?.empty).toEqual(empty);
    reads(true, false);
    await farm.whenIdle();
    expect(tools()[1]?.empty).toEqual(empty);
    expect(store.tools.get('a')?.[1]?.empty).toMatchObject({ sensorSeenEmpty: true });
    reads(true, true);
    await farm.whenIdle();
    expect(tools()[1]?.empty).toBeNull();
  });

  it('takes the spool off one tool with a list and leaves the other tracked', async () => {
    const { farm, adapter, clock, store, tools } = await tiger();
    const put = await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 0);
    await farm.whenIdle();
    const since = clock.now();
    expect(put?.ok).toBe(true);
    expect(adapter.setTools).toEqual([[0, null]]);
    expect(adapter.clearedSpools).toBe(1);
    expect(tools()).toMatchObject([
      {
        spool: null,
        untracked: { since, changedAt: since, entries: white },
        untrackedLast: white,
        empty: null,
      },
      { spool: { id: '61' }, untracked: null },
    ]);
    expect(farm.view('a')).toMatchObject({ spool: null, untracked: null, empty: null });
    expect(lastRecord(store)).toMatchObject({
      cause: 'unlinked',
      loaded: [
        { tool: null, spool: null },
        { tool: 0, spool: { untracked: white } },
        { tool: 1, spool: { id: '61' } },
      ],
    });
  });

  it('a tool that is not the active one keeps the active spool on', async () => {
    const { farm, adapter, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1);
    expect(adapter.clearedSpools).toBe(0);
    expect(tools()).toMatchObject([{ spool: { id: '57' } }, { untracked: { entries: white } }]);
    expect(farm.view('a')?.spool?.id).toBe('57');
  });

  it('a second list keeps when tracking went off', async () => {
    const { farm, clock, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1);
    const since = clock.now();
    clock.advance(60_000);
    await farm.unlinkSpool('a', { kind: 'untracked', entries: anyPla }, 1);
    expect(tools()[1]?.untracked).toEqual({ since, changedAt: clock.now(), entries: anyPla });
  });

  it('the printer is empty once each tool is', async () => {
    const { farm, clock, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'empty' }, 0);
    expect(tools()[0]?.empty).toEqual({ since: clock.now(), by: 'by_hand' });
    expect(farm.view('a')?.empty).toBeNull();
    clock.advance(60_000);
    await farm.unlinkSpool('a', { kind: 'empty' }, 1);
    expect(farm.view('a')?.empty).toEqual({ since: clock.now(), by: 'by_hand' });
  });

  it('refuses without a tool, and for a tool the printer does not have', async () => {
    const { farm } = await tiger();
    expect(await farm.unlinkSpool('a', { kind: 'empty' })).toEqual({
      ok: false,
      reason: 'several_tools',
    });
    expect(await farm.unlinkSpool('a', { kind: 'empty' }, 2)).toEqual({
      ok: false,
      reason: 'no_such_tool',
    });
    expect(await farm.unlinkSpool('b', { kind: 'empty' }, 0)).toEqual({
      ok: false,
      reason: 'no_such_tool',
    });
  });

  it('marks nothing when the printer keeps the spool or does not answer', async () => {
    const { farm, adapter, tools } = await tiger();
    adapter.toolsKeepingSpool.add(0);
    expect(await farm.unlinkSpool('a', { kind: 'empty' }, 0)).toEqual({
      ok: false,
      reason: 'tool_spool_kept',
    });
    adapter.toolSpoolsDown = true;
    expect(await farm.unlinkSpool('a', { kind: 'empty' }, 1)).toEqual({
      ok: false,
      reason: 'spoolman_unreachable',
    });
    expect(adapter.clearedSpools).toBe(0);
    expect(tools()).toMatchObject([
      { spool: { id: '57' }, empty: null },
      { spool: { id: '61' }, empty: null },
    ]);
  });

  it('a spool set at the printer brings tracking back to that tool alone', async () => {
    const { farm, adapter, report, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 0);
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1);
    adapter.toolSpoolMap[1] = '62';
    report();
    await farm.whenIdle();
    expect(tools()).toMatchObject([
      { spool: null, untracked: { entries: white } },
      { spool: { id: '62' }, untracked: null, untrackedLast: white },
    ]);
  });

  it('a report from before the spool went off does not bring it back', async () => {
    const { farm, adapter, tools } = await tiger();
    const stale = { ...adapter.toolSpoolMap, 1: '62' };
    const unlinked = farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 0);
    adapter.emit({ type: 'tool_spools', spools: stale });
    await unlinked;
    await farm.whenIdle();
    expect(tools()[0]).toMatchObject({ spool: null, untracked: { entries: white } });
  });

  it('an active spool set without a tool is on the active one, unless another names it', async () => {
    const { farm, adapter, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 0);
    adapter.emit({ type: 'spool', spool: reading('61') });
    await farm.whenIdle();
    expect(tools()[0]?.untracked).not.toBeNull();
    expect(farm.view('a')?.spool).toBeNull();
    adapter.emit({ type: 'spool', spool: reading('70') });
    await farm.whenIdle();
    expect(tools()[0]).toMatchObject({ spool: { id: '70' }, untracked: null });
  });

  describe('an active spool set at the printer without naming a tool (2.5)', () => {
    /** The spools the farm has on Tiger's tools, as shown and as kept. */
    const spools = (context: Awaited<ReturnType<typeof tiger>>) => {
      const shown = context.tools().map(({ spool }) => spool?.id ?? null);
      expect(context.store.tools.get('a')?.map(({ spoolId }) => spoolId)).toEqual(shown);
      return shown;
    };
    const activate = async (context: Awaited<ReturnType<typeof tiger>>, id: string | null) => {
      context.adapter.emit({ type: 'spool', spool: id === null ? null : reading(id) });
      await context.farm.whenIdle();
    };
    /** Tiger after a person made spool 70 active while T0 printed; T0's macro still names 57. */
    const switched = async () => {
      const context = await tiger();
      await activate(context, '70');
      return context;
    };
    /** The printer connects again: the adapter sends all it knows, the tools before the spool. */
    const reconnect = async (context: Awaited<ReturnType<typeof tiger>>, active: string | null) => {
      context.adapter.push({ ...online(), connection: 'unreachable' });
      context.adapter.push(online());
      context.report();
      await activate(context, active);
    };
    /** The farm starts again on what it kept, with Tiger as its adapter now reports it. */
    const restartFarm = async (
      context: Awaited<ReturnType<typeof tiger>>,
      map: Record<number, string | null>,
      active: string | null,
    ) => {
      const next = await setup([
        printer('a', {
          name: 'Tiger',
          tools: context.store.tools.get('a') ?? [],
          spoolmanSpoolId: context.store.spoolmanSpools.get('a') ?? null,
        }),
      ]);
      const adapter = fakeAdapter(next.adapters, 'a');
      adapter.toolSpoolMap = map;
      adapter.push(online());
      adapter.emit({ type: 'tool_spools', spools: map });
      adapter.emit({ type: 'spool', spool: active === null ? null : reading(active) });
      await next.farm.whenIdle();
      return next.farm.view('a')?.tools?.map(({ spool }) => spool?.id ?? null);
    };

    it('goes on the active tool, and the history changes the spool there', async () => {
      const context = await switched();
      expect(spools(context)).toEqual(['70', '61']);
      expect(context.farm.view('a')?.spool?.id).toBe('70');
      expect(context.adapter.setTools).toEqual([]);
      expect(lastRecord(context.store)).toMatchObject({
        cause: 'printer',
        loaded: [
          { tool: null },
          { tool: 0, spool: { id: '70' } },
          { tool: 1, spool: { id: '61' } },
        ],
      });
    });

    it('goes on T1 while T1 is the active one', async () => {
      const context = await tiger();
      context.adapter.push({ ...online(), activeTool: 1 });
      await activate(context, '61');
      await activate(context, '70');
      expect(spools(context)).toEqual(['57', '70']);
    });

    it('stays when the printer repeats the old value or connects again', async () => {
      const context = await switched();
      context.store.spoolRecords = [];
      context.report();
      await context.farm.whenIdle();
      expect(spools(context)).toEqual(['70', '61']);
      await reconnect(context, '70');
      expect(spools(context)).toEqual(['70', '61']);
      expect(JSON.stringify(context.store.spoolRecords)).not.toContain('"57"');
    });

    it('stays when another tool gets a new spool, and across tool changes', async () => {
      const context = await switched();
      context.adapter.toolSpoolMap[1] = '62';
      context.report();
      await activate(context, '62');
      expect(spools(context)).toEqual(['70', '62']);
      // T0's macro makes the spool it still names active; the snapshot of the change comes later.
      context.adapter.push({ ...online(), activeTool: 1 });
      await activate(context, '57');
      expect(spools(context)).toEqual(['70', '62']);
      await activate(context, '62');
      context.adapter.push(online());
      await activate(context, '57');
      expect(spools(context)).toEqual(['70', '62']);
    });

    it('gives way to a new spool the printer names for the tool', async () => {
      const context = await switched();
      context.adapter.toolSpoolMap[0] = '58';
      context.report();
      await context.farm.whenIdle();
      expect(spools(context)).toEqual(['58', '61']);
    });

    it('gives way to the old spool once a person makes that one active again', async () => {
      const context = await switched();
      await activate(context, '57');
      expect(spools(context)).toEqual(['57', '61']);
    });

    it('leaves a spool a macro just got on its tool, though the active one stayed', async () => {
      const context = await tiger();
      context.adapter.toolSpoolMap[0] = '58';
      context.report();
      await reconnect(context, '57');
      expect(spools(context)).toEqual(['58', '61']);
    });

    it('leaves its tool when the printer names it for another', async () => {
      const context = await switched();
      context.adapter.toolSpoolMap[1] = '70';
      context.report();
      await context.farm.whenIdle();
      expect(spools(context)).toEqual(['57', '70']);
    });

    it('stays after a restart of the farm, and of a Klipper that forgot its macros', async () => {
      const context = await switched();
      expect(await restartFarm(context, { 0: '57', 1: '61' }, '70')).toEqual(['70', '61']);
      expect(await restartFarm(context, { 0: '57', 1: '61' }, '61')).toEqual(['70', '61']);
      context.adapter.toolSpoolMap = { 0: null, 1: '61' };
      await reconnect(context, '70');
      expect(spools(context)).toEqual(['70', '61']);
    });

    it('is found after a change made while the farm was off', async () => {
      const context = await tiger();
      expect(await restartFarm(context, { 0: '57', 1: '61' }, '70')).toEqual(['70', '61']);
      expect(await restartFarm(context, { 0: '57', 1: '61' }, '61')).toEqual(['57', '61']);
      expect(await restartFarm(context, { 0: '58', 1: '61' }, '58')).toEqual(['58', '61']);
      expect(await restartFarm(context, { 0: '58', 1: '61' }, '70')).toEqual(['70', '61']);
    });

    it('a cleared active spool leaves what the tools have, unless no macro names it', async () => {
      const context = await switched();
      await activate(context, null);
      expect(spools(context)).toEqual(['70', '61']);
      expect(context.farm.view('a')?.spool).toBeNull();
      await activate(context, '70');
      // A person takes the spool off T0 at the printer: its macro, then the active spool.
      context.adapter.toolSpoolMap[0] = null;
      context.report();
      await activate(context, null);
      expect(spools(context)).toEqual([null, '61']);
    });

    it('a spool picked or taken off in the farm wins, also the one the macro names', async () => {
      const context = await switched();
      await context.farm.setSpool('a', '57', undefined, 0);
      await activate(context, '57');
      expect(spools(context)).toEqual(['57', '61']);
      await activate(context, '70');
      await context.farm.unlinkSpool('a', { kind: 'empty' }, 0);
      context.report();
      await activate(context, null);
      expect(context.tools()[0]).toMatchObject({ spool: null, empty: { by: 'by_hand' } });
      await activate(context, '71');
      expect(spools(context)).toEqual(['71', '61']);
      expect(context.tools()[0]?.empty).toBeNull();
    });

    it('stays on a tool whose macro has no place for one when the other tool prints', async () => {
      const context = await tiger();
      context.adapter.toolSpoolMap = { 0: null, 1: null };
      context.adapter.toolsWithoutSpool = new Set([0, 1]);
      context.report();
      await context.farm.whenIdle();
      await context.farm.setSpool('a', '62', undefined, 0);
      context.adapter.push({ ...online(), activeTool: 1 });
      await activate(context, '62');
      expect(spools(context)).toEqual(['62', null]);
      await context.farm.unlinkSpool('a', { kind: 'empty' }, 0);
      expect(context.tools()[0]).toMatchObject({ spool: null, empty: { by: 'by_hand' } });
    });

    it('goes under a filament entered by hand, which still shows', async () => {
      const context = await tiger();
      const pla = { material: 'PLA', colour: 'white', remainingG: 300, initialG: null };
      await context.farm.changeFilament('a', pla);
      await activate(context, '70');
      expect(context.tools()[0]?.spool).toMatchObject({ source: 'manual', id: null });
      await context.farm.changeFilament('a', null);
      expect(spools(context)).toEqual(['70', '61']);
    });

    it('answers what the tools hold to whoever asks, a new value of the printer first', async () => {
      const context = await switched();
      expect(await context.farm.toolSpools('a')).toEqual({ 0: '70', 1: '61' });
      context.adapter.toolSpoolMap[1] = '62';
      expect(await context.farm.toolSpools('a')).toEqual({ 0: '70', 1: '62' });
      expect(await context.farm.toolSpools('b')).toEqual({});
      expect(await context.farm.toolSpools('nobody')).toBeNull();
      context.adapter.toolSpoolsDown = true;
      expect(await context.farm.toolSpools('a')).toBeNull();
    });
  });

  it('puts a spool on the tool asked for, and makes it active only when the tool is', async () => {
    const { farm, adapter, tools } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1);
    expect(await farm.setSpool('a', '62', undefined, 1)).toMatchObject({ ok: true });
    expect(adapter.boundSpools).toEqual([]);
    expect(tools()[1]).toMatchObject({ spool: { id: '62' }, untracked: null });
    expect(await farm.setSpool('a', '63')).toMatchObject({ ok: true });
    expect(adapter.boundSpools).toEqual(['63']);
    expect(tools()[0]).toMatchObject({ spool: { id: '63' } });
    expect(await farm.setSpool('a', '64', undefined, 5)).toEqual({
      ok: false,
      reason: 'no_such_tool',
    });
  });

  it('a spool moved to the other tool leaves the first one empty', async () => {
    const { farm, adapter, tools } = await tiger();
    await farm.setSpool('a', '57', undefined, 1);
    expect(adapter.toolSpoolMap).toEqual({ 0: null, 1: '57' });
    expect(adapter.clearedSpools).toBe(1);
    expect(tools()).toMatchObject([
      { spool: null, empty: { by: 'taken' } },
      { spool: { id: '57' }, empty: null },
    ]);
  });

  it('a spool on a tool is on its printer, and leaves the tool empty when taken', async () => {
    const { farm, adapter, tools } = await tiger();
    expect(await farm.setSpool('b', '61')).toMatchObject({
      ok: false,
      reason: 'spool_on_other_printer',
      printer: { name: 'Tiger' },
    });
    expect(await farm.setSpool('b', '61', 'a')).toMatchObject({ ok: true });
    expect(adapter.toolSpoolMap).toEqual({ 0: '57', 1: null });
    expect(adapter.clearedSpools).toBe(0);
    expect(tools()).toMatchObject([
      { spool: { id: '57' }, empty: null },
      { spool: null, empty: { by: 'taken' } },
    ]);
  });

  it('a tool whose macro has no place for a spool can be marked, and is tracked while active', async () => {
    const { farm, adapter, report, tools } = await tiger();
    adapter.toolSpoolMap = { 0: null, 1: null };
    adapter.toolsWithoutSpool = new Set([0, 1]);
    report();
    await farm.whenIdle();
    expect(await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1)).toMatchObject({
      ok: true,
    });
    expect(await farm.setSpool('a', '62', undefined, 1)).toEqual({
      ok: false,
      reason: 'tool_keeps_no_spool',
    });
    expect(tools()[1]?.untracked?.entries).toEqual(white);
    expect(await farm.setSpool('a', '62', undefined, 0)).toMatchObject({ ok: true });
    expect(tools()[0]).toMatchObject({ spool: { id: '62' } });
  });

  it('"spool replaced" goes to the tool asked for', async () => {
    const { farm, adapter, tools } = await tiger();
    adapter.spoolmanSpools = [
      { ...reading('61'), unused: false },
      { ...reading('80'), remainingG: 1000, unused: true },
    ];
    const replaced = await farm.replaceSpool('a', 1000, WEB, 1);
    expect(replaced).toMatchObject({ ok: true });
    expect(tools()).toMatchObject([{ spool: { id: '57' } }, { spool: { id: '80' } }]);
    expect(adapter.boundSpools).toEqual([]);
  });

  it('a question about one tool is answered by its list alone', async () => {
    const { farm } = await tiger();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 0);
    await farm.askSpoolReplaced('a', null, { untracked: true, tool: 0 });
    expect(farm.view('a')?.spoolQuestion).toMatchObject({ untracked: true, tool: 0 });
    await farm.unlinkSpool('a', { kind: 'untracked', entries: white }, 1);
    expect(farm.view('a')?.spoolQuestion).not.toBeNull();
    await farm.unlinkSpool('a', { kind: 'untracked', entries: anyPla }, 0);
    expect(farm.view('a')?.spoolQuestion).toBeNull();
  });

  it('shows what the tools held before a restart until the printer answers', async () => {
    const since = new Date('2026-12-21T10:00:00Z');
    const { farm } = await setup([
      printer('a', {
        tools: [
          {
            tool: 0,
            spoolId: null,
            reported: null,
            untracked: { since, changedAt: since, entries: white },
            untrackedLast: white,
            empty: null,
          },
          {
            tool: 1,
            spoolId: '61',
            reported: '61',
            untracked: null,
            untrackedLast: null,
            empty: null,
          },
        ],
      }),
    ]);
    expect(farm.view('a')?.tools).toMatchObject([
      { untracked: { entries: white } },
      { spool: { id: '61' } },
    ]);
  });
});
