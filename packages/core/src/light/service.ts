import type { LightCandidates } from '../adapter.ts';
import type { Clock } from '../clock.ts';
import type { FarmHooks, PrinterView } from '../hooks.ts';
import type { SettingContext, SettingValues } from '../settings.ts';
import type { CameraLightDeps } from './camera-light.ts';
import { createLightEngine, type LeaseHolder, type LightEngine } from './engine.ts';
import {
  type LightDescriptor,
  type LightLevel,
  type LightMode,
  type LightTuning,
  lightCamerasMissing,
  lightsFor,
  type ResolvedLight,
  resolveLights,
  type SharedLight,
} from './light.ts';
import {
  createLightRunner,
  type LightDriver,
  type LightHealth,
  type LightLogEvent,
  type LightReason,
  type LightRunner,
  lightDevice,
  type Scheduler,
} from './runner.ts';
import { resolveLightSettings, tuningFor } from './settings.ts';

/** What the service reads of the stored lights. */
export interface LightServiceStore {
  descriptors(): Promise<
    Array<{
      ownerKind: 'model' | 'profile' | 'printer';
      ownerId: string;
      descriptor: LightDescriptor;
    }>
  >;
  sharedLights(): Promise<SharedLight[]>;
  modes(): Promise<Array<{ lightId: string; mode: 'on' | 'off'; level: LightLevel | null }>>;
  saveMode(
    lightId: string,
    mode: LightMode,
    level: LightLevel | null,
    by: string | null,
  ): Promise<void>;
  /** The model of each profile, to reach a printer's model through its profile. */
  profileModels(): Promise<Map<string, string>>;
}

/** What the service needs of the farm, which holds the printers' adapters (ruling R6). */
export interface LightFarm {
  views(): PrinterView[];
  lightDriver(printerId: string, light: ResolvedLight): LightDriver;
  lightCandidates(printerId: string): Promise<LightCandidates | null>;
  setLightStuck(printerId: string, lightName: string, stuck: boolean): Promise<void>;
}

export interface LightServiceDeps {
  store: LightServiceStore;
  farm: LightFarm;
  hooks: FarmHooks;
  clock: Clock;
  schedule: Scheduler;
  /** Every stored setting value a context reaches, as `resolveSetting` takes them. */
  settingValues(context: SettingContext): Promise<SettingValues>;
  /** A driver for WLED over HTTP; the network limits live behind it. */
  wledDriver(address: string): LightDriver;
  /** Every command to a light, for the printer log of each printer it serves. */
  log(event: LightLogEvent): void;
  onError?: (error: unknown) => void;
}

/** A light as clients see it (camera light spec, section 10). */
export interface LightView {
  id: string;
  name: string;
  kind: ResolvedLight['kind'];
  shared: boolean;
  printerIds: string[];
  cameras: string[];
  mode: LightMode;
  /** The level a manual mode set; null in auto. */
  level: LightLevel | null;
  /**
   * The level the light burns at as far as the manager knows, or is being switched on at; null
   * when it is off, not known, or its kind has no level. A manual "on" without a level burns at
   * the settings' level, which this shows.
   */
  actualLevel: LightLevel | null;
  /** Whether it is on as far as the manager knows; null when it does not know. */
  on: boolean | null;
  health: LightHealth;
  /** Why the light is not ok; null exactly when `health` is `ok`. */
  reason: LightReason | null;
  /** `no_matching_camera`: it names cameras the printer does not have, so it lights nothing. */
  note: 'no_matching_camera' | null;
  supportsBrightness: boolean;
  supportsColour: boolean;
}

/** What a client gets back when it starts looking at a camera. */
export interface CameraLease {
  id: string;
  ttlS: number;
  idleLimitS: number | null;
  /** False when nothing will switch: auto light off for the holder, no light, or a manual mode. */
  active: boolean;
}

/**
 * A lease the server holds on every light of one printer, own and shared, with no camera named
 * (notifications plan R21). The holder renews it within the engine's time, or it ends.
 */
export interface PrinterLightLease {
  id: string;
  /** Keeps it alive with the printer's lights as they are now and the `auto` given. */
  renew(auto: boolean): void;
  release(): void;
}

/** Why a lease could not be opened or renewed. */
export class CameraLeaseError extends Error {
  readonly code: 'printer_not_found' | 'camera_not_found' | 'lease_not_found';

  constructor(code: CameraLeaseError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

interface LeaseInfo {
  holder: LeaseHolder;
  printerId: string;
  camera: string;
  /** The person whose settings apply; null for the server and for tokens of no person. */
  userId: string | null;
  /** A screen nobody uses by hand, such as a kiosk: idleness never ends its lease. */
  unattended: boolean;
}

/** What a lease is opened with: the lights of the camera and the holder's settings. */
interface LeaseInputs {
  lightIds: string[];
  settings: ReturnType<typeof resolveLightSettings> | null;
}

interface Running {
  light: ResolvedLight;
  /** What the driver was built from; a change means the light is retired under the old one. */
  signature: string;
  via: string | null;
}

const LEASE_TTL_S = 45;
/**
 * How long printers that ask for a reload must stay quiet before it runs. Printers that start
 * together then cost one reload instead of one each; it is a speed measure, not a rule of the spec.
 */
const PRINTER_RELOAD_QUIET_MS = 250;

function holderKey(holder: LeaseHolder): string {
  switch (holder.kind) {
    case 'user':
      return `user:${holder.userId}:${holder.session ?? ''}`;
    case 'token':
      return `token:${holder.tokenId}`;
    case 'system':
      return `system:${holder.purpose}`;
  }
}

function supports(kind: ResolvedLight['kind']): { brightness: boolean; colour: boolean } {
  switch (kind) {
    case 'klipper_led':
    case 'wled_http':
      return { brightness: true, colour: true };
    case 'klipper_pin':
    case 'moonraker_wled':
      return { brightness: true, colour: false };
    default:
      return { brightness: false, colour: false };
  }
}

/**
 * Runs the farm's lights (camera light spec): resolves them along model, profile and printer, keeps
 * the lease engine and the runner, opens and renews leases with the holder's settings as they are
 * now, keeps manual modes and tells the hooks about every change.
 */
export class LightService {
  readonly engine: LightEngine;
  readonly runner: LightRunner;
  readonly #deps: LightServiceDeps;
  readonly #leases = new Map<string, LeaseInfo>();
  readonly #running = new Map<string, Running>();
  /** Printers that were connected and ready when last seen, to notice a connection coming up. */
  readonly #ready = new Set<string>();
  #lights: ResolvedLight[] = [];
  #stops: Array<() => void> = [];
  #cancelTick: (() => void) | null = null;
  /** Re-resolutions run one after the other. */
  #queue: Promise<void> = Promise.resolve();
  /** Ends the quiet window of the reload printers asked for, while one is open. */
  #cancelQuiet: (() => void) | null = null;
  /** Printers that connected and wait for the reload that covers them before they are checked. */
  #connectedWaiting = new Set<string>();

  constructor(deps: LightServiceDeps) {
    this.#deps = deps;
    this.engine = createLightEngine({ clock: deps.clock, ttlS: LEASE_TTL_S });
    this.runner = createLightRunner({
      engine: this.engine,
      clock: deps.clock,
      schedule: deps.schedule,
      log: deps.log,
    });
  }

  /** Loads the lights and their modes and starts following the printers. */
  async start(): Promise<void> {
    for (const { lightId, mode, level } of await this.#deps.store.modes()) {
      this.engine.setMode(lightId, mode, level);
    }
    const hooks = this.#deps.hooks;
    const tap = 'camera-light';
    hooks.printerUpdated.tapPromise(tap, async (view) => this.#seen(view));
    hooks.printerRemoved.tapPromise(tap, async ({ id }) => {
      // Its own lights, known now and with a mode, before the reload drops them from the list.
      const own = this.#lights
        .filter((light) => !light.shared && light.printerIds[0] === id)
        .map((light) => light.id);
      try {
        await this.reload();
      } finally {
        // After the reload, which retires the printer's own lights.
        this.runner.dropPrinter(id);
        this.#ready.delete(id);
        this.#connectedWaiting.delete(id);
        const prefix = `${id}:`;
        this.engine.forget([
          ...own,
          ...this.engine.lightsWithMode().filter((lightId) => lightId.startsWith(prefix)),
        ]);
      }
    });
    this.#stops.push(
      this.runner.onHealth((lightId) => this.#healthChanged(lightId)),
      this.runner.onState((lightId) => this.#changed(lightId)),
      this.runner.onRetiredStuck(({ name, printerIds }) => {
        for (const printerId of printerIds) this.#reportStuck(printerId, name);
      }),
      this.engine.onChange((lightIds) => {
        for (const lightId of lightIds) this.#changed(lightId);
      }),
    );
    for (const view of this.#deps.farm.views()) {
      if (view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready') {
        this.#ready.add(view.id);
      }
    }
    await this.reload();
    this.#tick();
  }

  stop(): void {
    this.#cancelTick?.();
    this.#cancelTick = null;
    this.#cancelQuiet?.();
    this.#cancelQuiet = null;
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.runner.stop();
  }

  /** Resolves every light again, after descriptors, shared lights or settings changed. */
  reload(): Promise<void> {
    // A reload that has not started yet will read everything anyway, so callers share it.
    if (this.#waiting !== null) return this.#waiting;
    const next = this.#queue.then(() => {
      this.#waiting = null;
      return this.#reload();
    });
    this.#waiting = next;
    this.#queue = next.catch((error: unknown) => this.#deps.onError?.(error));
    return next;
  }

  /** The queued reload that has not started yet, if any. */
  #waiting: Promise<void> | null = null;

  /** The lights of one printer, own and shared. */
  lightsOf(printerId: string): LightView[] {
    const cameras = this.#cameraNames(printerId);
    return this.#lights
      .filter((light) => light.printerIds.includes(printerId))
      .map((light) => this.#view(light, cameras));
  }

  /** Every light the farm runs. */
  lights(): LightView[] {
    return this.#lights.map((light) =>
      this.#view(light, light.shared ? null : this.#cameraNames(light.printerIds[0] ?? '')),
    );
  }

  light(lightId: string): LightView | null {
    const light = this.#lights.find((candidate) => candidate.id === lightId);
    if (light === undefined) return null;
    return this.#view(light, light.shared ? null : this.#cameraNames(light.printerIds[0] ?? ''));
  }

  /** Sets a manual mode, or auto again; `level` only for `on`. Null for an unknown light. */
  async setMode(
    lightId: string,
    mode: LightMode,
    level: LightLevel | null,
    by: string | null,
  ): Promise<LightView | null> {
    if (this.light(lightId) === null) return null;
    const kept = mode === 'on' ? level : null;
    await this.#deps.store.saveMode(lightId, mode, kept, by);
    this.engine.setMode(lightId, mode, kept);
    return this.light(lightId);
  }

  candidates(printerId: string): Promise<LightCandidates | null> {
    return this.#deps.farm.lightCandidates(printerId);
  }

  /**
   * Starts a lease on the lights of one camera (spec 4). `userId` is the person whose settings
   * apply: the user, or a token's owner; null for the server, which uses the printer's settings.
   * An `unattended` holder is a screen nobody uses by hand, such as a kiosk: the lease has no idle
   * limit, and it lasts while the screen shows the camera and renews it.
   */
  async openLease(request: {
    holder: LeaseHolder;
    printerId: string;
    camera: string;
    userId: string | null;
    unattended?: boolean;
  }): Promise<CameraLease> {
    return (await this.#open(request)).lease;
  }

  async #open(request: {
    holder: LeaseHolder;
    printerId: string;
    camera: string;
    userId: string | null;
    unattended?: boolean;
  }): Promise<{ lease: CameraLease; lightIds: string[] }> {
    const unattended = request.unattended === true;
    const { lightIds, settings } = await this.#leaseInputs(request);
    const idleLimitS = unattended ? null : settings.idleLimitS;
    const lease = this.engine.openLease({
      holder: request.holder,
      lightIds,
      auto: settings.auto,
      idleLimitS,
    });
    this.#leases.set(lease.id, {
      holder: request.holder,
      printerId: request.printerId,
      camera: request.camera,
      userId: request.userId,
      unattended,
    });
    return {
      lease: {
        id: lease.id,
        ttlS: LEASE_TTL_S,
        idleLimitS,
        active: this.#active(lease.active, lightIds),
      },
      lightIds,
    };
  }

  /**
   * Keeps a lease alive with the holder's settings and the camera's lights as they are now. A lease
   * that is not the holder's, or that ended, is `lease_not_found`; one ended by idleness answers
   * `alive: false`.
   */
  async renewLease(
    leaseId: string,
    holder: LeaseHolder,
    idleS: number,
  ): Promise<{ alive: boolean; active: boolean }> {
    const info = this.#ownLease(leaseId, holder);
    let inputs: LeaseInputs;
    try {
      inputs = await this.#leaseInputs(info);
    } catch {
      // The printer or the camera went away: the lease lights nothing from now on.
      inputs = { lightIds: [], settings: null };
    }
    const result = this.engine.renew(leaseId, idleS, {
      lightIds: inputs.lightIds,
      ...(inputs.settings === null
        ? {}
        : {
            auto: inputs.settings.auto,
            idleLimitS: info.unattended ? null : inputs.settings.idleLimitS,
          }),
    });
    if (!result.alive || result.lease === null) {
      this.#leases.delete(leaseId);
      return { alive: false, active: false };
    }
    return { alive: true, active: this.#active(result.lease.active, result.lease.lightIds) };
  }

  /** Gives a lease back; one that is not the holder's is `lease_not_found`. */
  releaseLease(leaseId: string, holder: LeaseHolder): void {
    this.#ownLease(leaseId, holder);
    this.#leases.delete(leaseId);
    this.engine.release(leaseId);
  }

  /**
   * Starts a lease of the server on every light of a printer, own and shared (notifications plan
   * R21), such as for a person on the way to it. `auto` is the caller's to decide, in place of
   * `lightAuto`; a light in a manual mode keeps it, as for any lease.
   */
  openPrinterLease(request: {
    printerId: string;
    purpose: string;
    auto: boolean;
  }): PrinterLightLease {
    const lightIds = () => this.lightsOf(request.printerId).map((light) => light.id);
    const { id } = this.engine.openLease({
      holder: { kind: 'system', purpose: request.purpose },
      lightIds: lightIds(),
      auto: request.auto,
      idleLimitS: null,
    });
    return {
      id,
      renew: (auto) => {
        this.engine.renew(id, 0, { lightIds: lightIds(), auto });
      },
      release: () => {
        this.engine.release(id);
      },
    };
  }

  /** What `withCameraLight` needs, for the server's own pictures (spec 4.5). */
  cameraLightDeps(): CameraLightDeps {
    return {
      openSystemLease: async ({ printerId, camera, purpose }) => {
        const holder: LeaseHolder = { kind: 'system', purpose };
        let opened: { lease: CameraLease; lightIds: string[] };
        try {
          opened = await this.#open({ holder, printerId, camera, userId: null });
        } catch (error) {
          if (error instanceof CameraLeaseError) return null;
          throw error;
        }
        const { lease, lightIds } = opened;
        if (lightIds.length === 0) {
          this.releaseLease(lease.id, holder);
          return null;
        }
        return { leaseId: lease.id, lightIds, active: lease.active };
      },
      renew: (leaseId) => {
        this.engine.renew(leaseId, 0);
      },
      release: (leaseId) => {
        this.#leases.delete(leaseId);
        this.engine.release(leaseId);
      },
      waitReady: (lightIds, signal) => this.runner.waitReady(lightIds, signal),
      onDelayS: (lightId) => this.runner.onDelayS(lightId),
      schedule: this.#deps.schedule,
    };
  }

  #ownLease(leaseId: string, holder: LeaseHolder): LeaseInfo {
    const info = this.#leases.get(leaseId);
    const live = this.engine.holderOf(leaseId);
    if (info === undefined || live === null || holderKey(info.holder) !== holderKey(holder)) {
      if (info !== undefined && live === null) this.#leases.delete(leaseId);
      throw new CameraLeaseError('lease_not_found', 'No such lease');
    }
    return info;
  }

  /** A lease switches something only when auto is on, it has lights and none is in a manual mode. */
  #active(auto: boolean, lightIds: string[]): boolean {
    return (
      auto &&
      lightIds.length > 0 &&
      lightIds.every((lightId) => this.engine.mode(lightId).mode === 'auto')
    );
  }

  async #leaseInputs(request: {
    printerId: string;
    camera: string;
    userId: string | null;
  }): Promise<LeaseInputs & { settings: ReturnType<typeof resolveLightSettings> }> {
    const view = this.#deps.farm.views().find((candidate) => candidate.id === request.printerId);
    if (view === undefined) throw new CameraLeaseError('printer_not_found', 'No such printer');
    const cameras = view.cameras.map((camera) => camera.name);
    if (!cameras.includes(request.camera)) {
      throw new CameraLeaseError('camera_not_found', 'The printer has no such camera');
    }
    const lights = lightsFor(this.#lights, request.printerId, request.camera, cameras);
    const context = await this.#context(view, request.userId);
    const settings = resolveLightSettings(await this.#deps.settingValues(context), context);
    return { lightIds: lights.map((light) => light.id), settings };
  }

  async #context(view: PrinterView, userId: string | null): Promise<SettingContext> {
    const context: SettingContext = { printer: view.id };
    if (view.profileId !== null) {
      context.profile = view.profileId;
      const model = (await this.#deps.store.profileModels()).get(view.profileId);
      if (model !== undefined) context.model = model;
    }
    if (userId !== null) context.user = userId;
    return context;
  }

  #cameraNames(printerId: string): string[] {
    const view = this.#deps.farm.views().find((candidate) => candidate.id === printerId);
    return view?.cameras.map((camera) => camera.name) ?? [];
  }

  #view(light: ResolvedLight, cameras: string[] | null): LightView {
    const mode = this.engine.mode(light.id);
    const kind = supports(light.kind);
    return {
      id: light.id,
      name: light.name,
      kind: light.kind,
      shared: light.shared,
      printerIds: [...light.printerIds],
      cameras: [...light.cameras],
      mode: mode.mode,
      level: mode.level,
      actualLevel: this.runner.level(light.id),
      on: this.runner.isOn(light.id),
      health: this.runner.health(light.id),
      reason: this.runner.reason(light.id),
      note: cameras !== null && lightCamerasMissing(light, cameras) ? 'no_matching_camera' : null,
      supportsBrightness: kind.brightness,
      // A kind that takes a colour may still have a light that does not, such as a white LED.
      supportsColour: kind.colour && this.runner.takesColour(light.id) !== false,
    };
  }

  async #seen(view: PrinterView): Promise<void> {
    const ready = view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
    const was = this.#ready.has(view.id);
    if (ready) this.#ready.add(view.id);
    else this.#ready.delete(view.id);
    const connected = ready && !was;
    // A new printer, or one moved to another profile, gets its lights worked out again. The farm's
    // update does not wait for it, and later updates of the printer do not ask for another one.
    if (!this.#profiles.has(view.id) || this.#profiles.get(view.id) !== view.profileId) {
      this.#profiles.set(view.id, view.profileId);
      if (connected) this.#connectedWaiting.add(view.id);
      this.#reloadWhenQuiet();
      return;
    }
    if (connected) this.runner.printerConnected(view.id);
  }

  /**
   * Reloads once printers have stopped asking for PRINTER_RELOAD_QUIET_MS, so printers that start
   * together share one reload. Each new request restarts the window. A printer that asks while a
   * reload runs is covered by the next one, which queues behind it. A printer that connected is
   * checked after the reload that covers it.
   */
  #reloadWhenQuiet(): void {
    this.#cancelQuiet?.();
    this.#cancelQuiet = this.#deps.schedule.after(PRINTER_RELOAD_QUIET_MS, () => {
      this.#cancelQuiet = null;
      const connected = [...this.#connectedWaiting];
      this.#connectedWaiting.clear();
      this.reload().then(
        () => {
          for (const printerId of connected) {
            if (this.#ready.has(printerId)) this.runner.printerConnected(printerId);
          }
        },
        (error: unknown) => this.#deps.onError?.(error),
      );
    });
  }

  /** The profile of each printer when lights were last resolved. */
  readonly #profiles = new Map<string, string | null>();

  async #reload(): Promise<void> {
    const store = this.#deps.store;
    const [descriptors, shared, profileModels] = await Promise.all([
      store.descriptors(),
      store.sharedLights(),
      store.profileModels(),
    ]);
    const views = this.#deps.farm.views();
    const lights = new Map<string, ResolvedLight>();
    const of = (kind: 'model' | 'profile' | 'printer', id: string | undefined) =>
      id === undefined
        ? []
        : descriptors
            .filter((stored) => stored.ownerKind === kind && stored.ownerId === id)
            .map((stored) => stored.descriptor);
    this.#profiles.clear();
    for (const view of views) {
      this.#profiles.set(view.id, view.profileId);
      const profile = view.profileId ?? undefined;
      const model = profile === undefined ? undefined : profileModels.get(profile);
      for (const light of resolveLights({
        printerId: view.id,
        model: of('model', model),
        profile: of('profile', profile),
        printer: of('printer', view.id),
        shared,
      })) {
        lights.set(light.id, light);
      }
    }
    this.#lights = [...lights.values()];

    for (const [id, running] of this.#running) {
      const light = lights.get(id);
      if (light === undefined || lightDevice(light) !== running.signature) {
        this.#running.delete(id);
        await this.runner.detach(id);
      }
    }
    for (const light of this.#lights) {
      const tuning = await this.#tuning(light, views);
      const via = light.drivingPrinterId;
      let driver: LightDriver | null = null;
      try {
        driver =
          light.kind === 'wled_http'
            ? this.#deps.wledDriver(String((light.params as { address?: unknown }).address ?? ''))
            : via === null
              ? null
              : this.#deps.farm.lightDriver(via, light);
      } catch (error) {
        // An address that no longer passes the limits: the light stays unswitched.
        this.#deps.onError?.(error);
      }
      if (driver === null) continue;
      const known = this.#running.get(light.id);
      const reachable = via === null || this.#ready.has(via);
      this.#running.set(light.id, { light, signature: lightDevice(light), via });
      this.runner.attach(light, driver, tuning, {
        via,
        reachable: known === undefined && reachable,
      });
    }
    await this.#forgetModes(shared, views);
    this.#syncStuckWarnings(views);
  }

  /**
   * Drops the manual mode of a light that no longer exists (its descriptor was removed, renamed or
   * switched off), so a light added again later starts in auto rather than in a forgotten "on". An
   * own light is judged only when its printer is known, so a start before the printers load keeps
   * every mode.
   */
  async #forgetModes(shared: SharedLight[], views: PrinterView[]): Promise<void> {
    const lights = new Set(this.#lights.map((light) => light.id));
    const printers = new Set(views.map((view) => view.id));
    const records = new Set(shared.map((light) => light.id));
    for (const { lightId } of await this.#deps.store.modes()) {
      if (lights.has(lightId)) continue;
      const colon = lightId.indexOf(':');
      const gone = colon < 0 ? !records.has(lightId) : printers.has(lightId.slice(0, colon));
      if (!gone) continue;
      await this.#deps.store.saveMode(lightId, 'auto', null, null);
      this.engine.setMode(lightId, 'auto');
    }
  }

  /**
   * Closes every "could not switch the light off" warning whose light is not stuck now: after a
   * restart (the warning comes back from storage while the runner starts fresh), and after the
   * light was changed, renamed or removed. A light still stuck opens it again through its health; a
   * light being switched off after a change keeps it under the name it had.
   */
  #syncStuckWarnings(views: PrinterView[]): void {
    for (const view of views) {
      for (const warning of view.warnings) {
        if (warning.condition !== 'light_stuck_on' || warning.subject === null) continue;
        if (!this.#stuck(view.id, warning.subject)) this.#reportStuck(view.id, warning.subject);
      }
    }
  }

  /** Whether a light of this name on this printer is stuck on, running or retired. */
  #stuck(printerId: string, name: string): boolean {
    return (
      this.#lights.some(
        (light) =>
          light.printerIds.includes(printerId) &&
          light.name === name &&
          this.runner.health(light.id) === 'stuck_on',
      ) ||
      this.runner
        .stuckRetired()
        .some((light) => light.printerIds.includes(printerId) && light.name === name)
    );
  }

  /** Brings the warning of this name in line with `#stuck`; lights can share a name for a while. */
  #reportStuck(printerId: string, name: string): void {
    this.#deps.farm
      .setLightStuck(printerId, name, this.#stuck(printerId, name))
      .catch((error: unknown) => this.#deps.onError?.(error));
  }

  async #tuning(light: ResolvedLight, views: PrinterView[]): Promise<LightTuning> {
    if (light.shared) {
      // A shared light has no printer of its own, so the farm's values fill what it leaves out.
      const settings = resolveLightSettings(await this.#deps.settingValues({}), {});
      return tuningFor(settings, light.tuning);
    }
    const view = views.find((candidate) => candidate.id === light.printerIds[0]);
    const context = view === undefined ? {} : await this.#context(view, null);
    return tuningFor(
      resolveLightSettings(await this.#deps.settingValues(context), context),
      light.tuning,
    );
  }

  #healthChanged(lightId: string): void {
    const light = this.#lights.find((candidate) => candidate.id === lightId);
    if (light !== undefined) {
      for (const printerId of light.printerIds) this.#reportStuck(printerId, light.name);
    }
    this.#changed(lightId);
  }

  #changed(lightId: string): void {
    const light = this.#lights.find((candidate) => candidate.id === lightId);
    const printerIds = light?.printerIds ?? [];
    this.#deps.hooks.lightChanged
      .promise({ lightId, printerIds: [...printerIds] })
      .catch((error: unknown) => this.#deps.onError?.(error));
  }

  /** Sweeps leases that ran out, so a light whose holders all vanished is noticed. */
  #tick(): void {
    this.#cancelTick = this.#deps.schedule.after(5_000, () => {
      this.engine.tick();
      // A lease that ran out is gone from the engine; its holder's details go with it.
      for (const leaseId of this.#leases.keys()) {
        if (this.engine.holderOf(leaseId) === null) this.#leases.delete(leaseId);
      }
      this.#tick();
    });
  }
}
