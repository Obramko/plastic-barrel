import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '../adapter.ts';
import type { Camera } from '../camera.ts';
import { FakeClock } from '../clock.ts';
import { createFarmHooks, type LightChange, type PrinterView } from '../hooks.ts';
import type { SettingValues } from '../settings.ts';
import { withCameraLight } from './camera-light.ts';
import type { LeaseHolder } from './engine.ts';
import { FakeScheduler } from './fake-scheduler.ts';
import type { LightDescriptor, LightLevel, ResolvedLight, SharedLight } from './light.ts';
import type { LightDriver, LightLogEvent, LightState } from './runner.ts';
import { CameraLeaseError, LightService, type LightServiceStore } from './service.ts';

const start = new Date('2026-11-06T21:00:00Z');
const ANN: LeaseHolder = { kind: 'user', userId: 'ann' };
const BOB: LeaseHolder = { kind: 'user', userId: 'bob' };

class FakeLight implements LightDriver {
  state: LightState = { on: false, level: null };
  sets: LightState[] = [];
  failing = false;
  /** While set, a command stays open until this settles. */
  held: Promise<void> | null = null;
  /** What the device tells of colour; null when it does not tell. */
  colour: boolean | null = null;

  takesColour(): boolean | null {
    return this.colour;
  }

  async read(): Promise<LightState | null> {
    if (this.failing) throw new Error('Mittens is not responding');
    return { ...this.state };
  }

  async set(state: LightState): Promise<void> {
    this.sets.push(state);
    if (this.held !== null) await this.held;
    if (this.failing) throw new Error('Mittens is not responding');
    this.state = { ...state };
  }
}

function camera(name: string): Camera {
  return {
    name,
    enabled: true,
    service: null,
    streamFormat: 'mjpeg',
    streamUrl: null,
    snapshotUrl: null,
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
  };
}

function view(
  id: string,
  options: {
    ready?: boolean;
    cameras?: string[];
    profile?: string | null;
    warnings?: Array<{ condition: string; subject: string | null }>;
  } = {},
) {
  const snapshot = emptySnapshot(options.ready === false ? 'unreachable' : 'online');
  if (options.ready !== false) snapshot.klippy = 'ready';
  return {
    id,
    profileId: options.profile === undefined ? 'tabby-04' : options.profile,
    cameras: (options.cameras ?? ['Whisker cam']).map(camera),
    warnings: options.warnings ?? [],
    snapshot,
  } as unknown as PrinterView;
}

const head: LightDescriptor = {
  name: 'Head',
  kind: 'klipper_pin',
  params: { pin: 'case_light' },
  cameras: [],
  disabled: false,
  tuning: {},
};

class Store implements LightServiceStore {
  model: LightDescriptor[] = [head];
  printer = new Map<string, LightDescriptor[]>();
  shared: SharedLight[] = [];
  stored: Array<{ lightId: string; mode: 'on' | 'off'; level: LightLevel | null }> = [];

  async descriptors() {
    return [
      ...this.model.map((descriptor) => ({
        ownerKind: 'model' as const,
        ownerId: 'tabby',
        descriptor,
      })),
      ...[...this.printer].flatMap(([printerId, list]) =>
        list.map((descriptor) => ({
          ownerKind: 'printer' as const,
          ownerId: printerId,
          descriptor,
        })),
      ),
    ];
  }
  async sharedLights() {
    return this.shared;
  }
  async modes() {
    return this.stored;
  }
  async saveMode(lightId: string, mode: 'auto' | 'on' | 'off', level: LightLevel | null) {
    this.stored = this.stored.filter((entry) => entry.lightId !== lightId);
    if (mode !== 'auto') this.stored.push({ lightId, mode, level });
  }
  async profileModels() {
    return new Map([['tabby-04', 'tabby']]);
  }
}

function setup(
  options: {
    views?: PrinterView[];
    settings?: SettingValues;
    store?: Store;
    wled?: FakeLight;
  } = {},
) {
  const clock = new FakeClock(start);
  const scheduler = new FakeScheduler(clock);
  const hooks = createFarmHooks();
  const store = options.store ?? new Store();
  const views = options.views ?? [view('mittens'), view('whiskers')];
  const drivers = new Map<string, FakeLight>();
  const driverFor = (key: string) => {
    let driver = drivers.get(key);
    if (driver === undefined) {
      driver = new FakeLight();
      drivers.set(key, driver);
    }
    return driver;
  };
  const stuck: Array<[string, string, boolean]> = [];
  const logs: LightLogEvent[] = [];
  const changes: LightChange[] = [];
  hooks.lightChanged.tapPromise('test', async (change) => {
    changes.push(change);
  });
  let settings: SettingValues = options.settings ?? { farm: { farm: { lightAuto: 'on' } } };
  const service = new LightService({
    store,
    farm: {
      views: () => views,
      lightDriver: (printerId, light: ResolvedLight) =>
        driverFor(`${printerId}/${JSON.stringify(light.params)}`),
      lightCandidates: async () => null,
      setLightStuck: async (printerId, name, value) => {
        stuck.push([printerId, name, value]);
      },
    },
    hooks,
    clock,
    schedule: scheduler,
    settingValues: async () => settings,
    wledDriver: () => options.wled ?? driverFor('wled'),
    log: (event) => logs.push(event),
  });
  const pin = (printerId: string, name = 'case_light') =>
    driverFor(`${printerId}/${JSON.stringify({ pin: name })}`);
  return {
    clock,
    scheduler,
    hooks,
    store,
    views,
    service,
    pin,
    drivers: (printerId: string, params: Record<string, string>) =>
      driverFor(`${printerId}/${JSON.stringify(params)}`),
    stuck,
    logs,
    changes,
    setSettings: (next: SettingValues) => {
      settings = next;
    },
  };
}

const lease = (service: LightService, holder = ANN, printerId = 'mittens', userId = 'ann') =>
  service.openLease({ holder, printerId, camera: 'Whisker cam', userId });

describe('the light service', () => {
  it('resolves the model light for every printer of the model', async () => {
    const { service } = setup();
    await service.start();
    expect(service.lightsOf('mittens')).toEqual([
      expect.objectContaining({
        id: 'mittens:Head',
        name: 'Head',
        mode: 'auto',
        health: 'ok',
        note: null,
        supportsBrightness: true,
        supportsColour: false,
      }),
    ]);
    expect(service.lightsOf('whiskers').map((light) => light.id)).toEqual(['whiskers:Head']);
    service.stop();
  });

  it('an LED takes a colour unless its driver says it has a white channel alone', async () => {
    const store = new Store();
    store.model = [
      { ...head, name: 'Chamber', kind: 'klipper_led', params: { led: 'chamber' } },
      { ...head, name: 'Rack', kind: 'klipper_led', params: { led: 'rack' } },
    ];
    const { service, drivers } = setup({ store, views: [view('mittens')] });
    await service.start();
    const colours = () =>
      Object.fromEntries(
        service.lightsOf('mittens').map((light) => [light.name, light.supportsColour]),
      );
    expect(colours()).toEqual({ Chamber: true, Rack: true });
    drivers('mittens', { led: 'chamber' }).colour = false;
    drivers('mittens', { led: 'rack' }).colour = true;
    expect(colours()).toEqual({ Chamber: false, Rack: true });
    service.stop();
  });

  it('a light is off after start-up when the manager owns it and nobody holds a lease', async () => {
    const { service, pin, scheduler } = setup();
    pin('mittens').state = { on: true, level: null };
    await service.start();
    await scheduler.advance(0);
    expect(pin('mittens').sets).toEqual([{ on: false, level: null }]);
    service.stop();
  });

  it('a together light is left on after start-up', async () => {
    const { service, pin, scheduler } = setup({
      settings: { farm: { farm: { lightAuto: 'on', lightControl: 'together' } } },
    });
    pin('mittens').state = { on: true, level: null };
    await service.start();
    await scheduler.advance(60_000);
    expect(pin('mittens').sets).toEqual([]);
    service.stop();
  });

  it('a lease turns the light on, and two clients keep it on until the last one goes', async () => {
    const { service, pin, scheduler } = setup();
    await service.start();
    const ann = await lease(service);
    const bob = await lease(service, BOB, 'mittens', 'bob');
    expect(ann).toEqual({ id: expect.any(String), ttlS: 45, idleLimitS: 300, active: true });
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(true);
    service.releaseLease(ann.id, ANN);
    await scheduler.advance(30_000);
    expect(pin('mittens').state.on).toBe(true);
    service.releaseLease(bob.id, BOB);
    await scheduler.advance(10_000);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a holder that disappears lets the light go off after 45 s and the grace', async () => {
    const { service, pin, scheduler } = setup();
    await service.start();
    await lease(service);
    await scheduler.advance(54_999);
    expect(pin('mittens').state.on).toBe(true);
    await scheduler.advance(1);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('active is false when the user turned auto light off for themselves', async () => {
    const { service, scheduler, pin } = setup({
      settings: { farm: { farm: { lightAuto: 'on' } }, user: { ann: { lightAuto: 'off' } } },
    });
    await service.start();
    expect((await lease(service)).active).toBe(false);
    await scheduler.advance(0);
    expect(pin('mittens').sets).toEqual([]);
    service.stop();
  });

  it('a user value beats the printer value: auto off at the printer, on for the user', async () => {
    const { service } = setup({
      settings: {
        farm: { farm: {} },
        printer: { mittens: { lightAuto: 'off' } },
        user: { ann: { lightAuto: 'on' } },
      },
    });
    await service.start();
    expect((await lease(service)).active).toBe(true);
    service.stop();
  });

  it('a renewal uses the settings as they are now', async () => {
    const { service, setSettings, pin, scheduler } = setup();
    await service.start();
    const held = await lease(service);
    await scheduler.advance(0);
    setSettings({ farm: { farm: { lightAuto: 'off' } } });
    expect(await service.renewLease(held.id, ANN, 0)).toEqual({ alive: true, active: false });
    await scheduler.advance(10_000);
    expect(pin('mittens').state.on).toBe(false);
    setSettings({ farm: { farm: { lightAuto: 'on', lightIdleMin: 1 } } });
    expect(await service.renewLease(held.id, ANN, 60)).toEqual({ alive: false, active: false });
    service.stop();
  });

  it('a lease of a screen nobody uses by hand never ends for idleness', async () => {
    const { service, pin, scheduler } = setup({
      settings: { farm: { farm: { lightAuto: 'on', lightIdleMin: 1 } } },
    });
    await service.start();
    const held = await service.openLease({
      holder: ANN,
      printerId: 'mittens',
      camera: 'Whisker cam',
      userId: 'ann',
      unattended: true,
    });
    expect(held.idleLimitS).toBeNull();
    await scheduler.advance(0);
    expect(await service.renewLease(held.id, ANN, 3 * 3600)).toEqual({
      alive: true,
      active: true,
    });
    await scheduler.advance(10_000);
    expect(pin('mittens').state.on).toBe(true);
    service.stop();
  });

  it("another holder's lease answers lease_not_found", async () => {
    const { service } = setup();
    await service.start();
    const held = await lease(service);
    await expect(service.renewLease(held.id, BOB, 0)).rejects.toThrow(CameraLeaseError);
    expect(() => service.releaseLease(held.id, { kind: 'token', tokenId: 'ann' })).toThrow(
      'No such lease',
    );
    service.stop();
  });

  it('a camera the printer lacks answers camera_not_found', async () => {
    const { service } = setup();
    await service.start();
    await expect(
      service.openLease({ holder: ANN, printerId: 'mittens', camera: 'Ghost cam', userId: 'ann' }),
    ).rejects.toMatchObject({ code: 'camera_not_found' });
    await expect(
      service.openLease({ holder: ANN, printerId: 'tiger', camera: 'Whisker cam', userId: 'ann' }),
    ).rejects.toMatchObject({ code: 'printer_not_found' });
    service.stop();
  });

  it('a descriptor that names a missing camera shows "no matching camera" and lights nothing', async () => {
    const store = new Store();
    store.model = [{ ...head, cameras: ['Toolhead cam'] }];
    const { service, scheduler, pin } = setup({ store });
    await service.start();
    expect(service.lightsOf('mittens')[0]?.note).toBe('no_matching_camera');
    expect((await lease(service)).active).toBe(false);
    await scheduler.advance(0);
    expect(pin('mittens').sets).toEqual([]);
    service.stop();
  });

  it('a manual mode makes leases inactive, survives a restart, and auto brings leases back', async () => {
    const store = new Store();
    const first = setup({ store });
    await first.service.start();
    await first.service.setMode('mittens:Head', 'on', { brightnessPct: 40, colour: null }, 'ann');
    expect((await lease(first.service)).active).toBe(false);
    first.service.stop();

    const second = setup({ store });
    await second.service.start();
    await second.scheduler.advance(0);
    expect(second.service.light('mittens:Head')).toMatchObject({
      mode: 'on',
      level: { brightnessPct: 40, colour: null },
    });
    expect(second.pin('mittens').state.on).toBe(true);
    await second.service.setMode('mittens:Head', 'auto', null, 'ann');
    expect((await lease(second.service)).active).toBe(true);
    expect(await second.service.setMode('tiger:Head', 'on', null, null)).toBeNull();
    second.service.stop();
  });

  it('a light turned on without a level shows the level the settings switch it on at', async () => {
    const { service, scheduler, pin } = setup({
      settings: { farm: { farm: { lightAuto: 'on', lightBrightnessPct: 10 } } },
    });
    await service.start();
    const dim = { brightnessPct: 10, colour: null };
    expect(service.light('mittens:Head')).toMatchObject({ level: null, actualLevel: null });
    // The answer to "turn on" comes before the printer has answered the command.
    expect(await service.setMode('mittens:Head', 'on', null, 'ann')).toMatchObject({
      mode: 'on',
      level: null,
      actualLevel: dim,
    });
    await scheduler.advance(0);
    expect(pin('mittens').state).toEqual({ on: true, level: dim });
    expect(service.light('mittens:Head')).toMatchObject({ level: null, actualLevel: dim });
    service.stop();
  });

  it("changing the model's pin switches the old pin off and uses the new", async () => {
    const { service, store, pin, scheduler } = setup();
    await service.start();
    await lease(service);
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(true);
    store.model = [{ ...head, params: { pin: 'new_light' } }];
    await service.reload();
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a printer that is offline keeps a pending off and sends it on connect', async () => {
    const views = [view('mittens')];
    const { service, pin, scheduler, hooks } = setup({ views });
    await service.start();
    const held = await lease(service);
    await scheduler.advance(0);
    pin('mittens').failing = true;
    service.releaseLease(held.id, ANN);
    await scheduler.advance(10_000);
    await hooks.printerUpdated.promise(view('mittens', { ready: false }));
    pin('mittens').failing = false;
    await hooks.printerUpdated.promise(view('mittens'));
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a light that will not go off raises the stuck warning and clears it', async () => {
    const { service, pin, scheduler, stuck } = setup({ views: [view('mittens')] });
    await service.start();
    const held = await lease(service);
    await scheduler.advance(0);
    pin('mittens').failing = true;
    service.releaseLease(held.id, ANN);
    await scheduler.advance(10_000 + 180_000);
    expect(stuck).toContainEqual(['mittens', 'Head', true]);
    pin('mittens').failing = false;
    await scheduler.advance(60_000);
    expect(stuck.at(-1)).toEqual(['mittens', 'Head', false]);
    service.stop();
  });

  it('a light that does not respond shows why in its view', async () => {
    const { service, pin, scheduler } = setup();
    await service.start();
    pin('mittens').failing = true;
    await lease(service);
    await scheduler.advance(5_000);
    expect(service.light('mittens:Head')).toMatchObject({
      health: 'not_responding',
      reason: { code: 'failed', detail: 'Mittens is not responding' },
    });
    expect(service.light('whiskers:Head')).toMatchObject({ health: 'ok', reason: null });
    service.stop();
  });

  describe('a light changed while it may be on', () => {
    const lampTwo: LightDescriptor = { ...head, params: { pin: 'lamp_two' } };
    const headWarning = { condition: 'light_stuck_on', subject: 'Head' };

    /** Mittens's `Head` was lit by a lease and its pin does not answer. */
    async function lit(views = [view('mittens')]) {
      const context = setup({ views });
      await context.service.start();
      const held = await lease(context.service);
      await context.scheduler.advance(0);
      context.pin('mittens').failing = true;
      return { ...context, held };
    }

    it('changing the pin of a light while its printer is offline switches the old pin off when the printer connects', async () => {
      const { service, pin, scheduler, hooks, store } = await lit();
      store.printer.set('mittens', [lampTwo]);
      await service.reload();
      await hooks.printerUpdated.promise(view('mittens', { ready: false }));
      expect(pin('mittens').state.on).toBe(true);
      pin('mittens').failing = false;
      await hooks.printerUpdated.promise(view('mittens'));
      await scheduler.advance(0);
      expect(pin('mittens').state.on).toBe(false);
      service.stop();
    });

    it('removing a printer ends the retries of its lights', async () => {
      const views = [view('mittens')];
      const { service, pin, scheduler, hooks } = await lit(views);
      views.length = 0;
      await hooks.printerRemoved.promise({ id: 'mittens' });
      const sent = pin('mittens').sets.length;
      await scheduler.advance(600_000);
      expect(pin('mittens').sets).toHaveLength(sent);
      service.stop();
    });

    it('removing a printer ends the retries of a light changed before', async () => {
      const views = [view('mittens')];
      const { service, pin, scheduler, hooks, store } = await lit(views);
      store.printer.set('mittens', [lampTwo]);
      await service.reload();
      views.length = 0;
      await hooks.printerRemoved.promise({ id: 'mittens' });
      const sent = pin('mittens').sets.length;
      await scheduler.advance(600_000);
      expect(pin('mittens').sets).toHaveLength(sent);
      service.stop();
    });

    it('a light that cannot be switched off for 3 minutes after a change raises the stuck warning under its old name, and closes it when the switch off works', async () => {
      const { service, pin, scheduler, store, stuck } = await lit();
      store.model = [{ ...head, name: 'Top', params: { pin: 'lamp_two' } }];
      await service.reload();
      await scheduler.advance(179_999);
      expect(stuck).toEqual([]);
      await scheduler.advance(1);
      expect(stuck).toEqual([['mittens', 'Head', true]]);
      pin('mittens').failing = false;
      await scheduler.advance(60_000);
      expect(stuck).toEqual([
        ['mittens', 'Head', true],
        ['mittens', 'Head', false],
      ]);
      service.stop();
    });

    it('a warning held by a retire job survives a reload', async () => {
      const views = [view('mittens')];
      const { service, scheduler, store, stuck } = await lit(views);
      store.printer.set('mittens', [lampTwo]);
      await service.reload();
      await scheduler.advance(180_000);
      expect(stuck).toEqual([['mittens', 'Head', true]]);
      views[0] = view('mittens', { warnings: [headWarning] });
      await service.reload();
      expect(stuck).toEqual([['mittens', 'Head', true]]);
      service.stop();
    });

    it('a new light of the same name recovering leaves the warning of the old one open', async () => {
      const { service, pin, scheduler, store, stuck, held } = await lit();
      store.printer.set('mittens', [lampTwo]);
      await service.reload();
      await scheduler.advance(0);
      const fresh = pin('mittens', 'lamp_two');
      fresh.failing = true;
      service.releaseLease(held.id, ANN);
      await scheduler.advance(10_000 + 180_000);
      expect(stuck.at(-1)).toEqual(['mittens', 'Head', true]);
      fresh.failing = false;
      await scheduler.advance(60_000);
      expect(fresh.state.on).toBe(false);
      expect(stuck.at(-1)).toEqual(['mittens', 'Head', true]);
      pin('mittens').failing = false;
      await scheduler.advance(60_000);
      expect(stuck.at(-1)).toEqual(['mittens', 'Head', false]);
      service.stop();
    });

    it('a stuck light that is changed keeps its warning open without a gap', async () => {
      const views = [view('mittens')];
      const { service, pin, scheduler, store, stuck, held } = await lit(views);
      service.releaseLease(held.id, ANN);
      await scheduler.advance(10_000 + 180_000);
      expect(stuck).toEqual([['mittens', 'Head', true]]);
      views[0] = view('mittens', { warnings: [headWarning] });
      store.printer.set('mittens', [lampTwo]);
      await service.reload();
      expect(stuck).toEqual([['mittens', 'Head', true]]);
      pin('mittens').failing = false;
      await scheduler.advance(60_000);
      expect(stuck.at(-1)).toEqual(['mittens', 'Head', false]);
      service.stop();
    });
  });

  it('a picture stops waiting for a command stuck behind G-code, which still finishes', async () => {
    const store = new Store();
    store.model = [{ ...head, cameras: [], tuning: { onDelayS: 5 } }];
    const { service, pin, scheduler } = setup({ store, views: [view('mittens')] });
    await service.start();
    let answer = () => {};
    pin('mittens').held = new Promise((resolve) => {
      answer = resolve;
    });
    let ran = false;
    const picture = withCameraLight(
      service.cameraLightDeps(),
      { printerId: 'mittens', camera: 'Whisker cam', purpose: 'print_end_picture' },
      async () => {
        ran = true;
        return 'dark picture';
      },
    );
    await scheduler.advance(34_999);
    expect(ran).toBe(false);
    await scheduler.advance(1);
    expect(await picture).toEqual({ result: 'dark picture', lightFailed: true });
    expect(pin('mittens').sets).toHaveLength(1);
    pin('mittens').held = null;
    answer();
    await scheduler.advance(600_000);
    expect(pin('mittens').sets.map((state) => state.on)).toEqual([true, false]);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a stuck warning left from before a restart is closed when the light is not stuck', async () => {
    const views = [
      view('mittens', { warnings: [{ condition: 'light_stuck_on', subject: 'Head' }] }),
    ];
    const { service, stuck } = setup({ views });
    await service.start();
    expect(stuck).toContainEqual(['mittens', 'Head', false]);
    service.stop();
  });

  it('removing a light closes its stuck warning', async () => {
    const views = [
      view('mittens', { warnings: [{ condition: 'light_stuck_on', subject: 'Frame' }] }),
    ];
    const { service, stuck } = setup({ views });
    await service.start();
    expect(stuck).toContainEqual(['mittens', 'Frame', false]);
    service.stop();
  });

  it('the manual mode of a removed light is forgotten, so adding it again starts in auto', async () => {
    const store = new Store();
    const { service } = setup({ store, views: [view('mittens')] });
    await service.start();
    await service.setMode('mittens:Head', 'on', null, 'ann');
    store.model = [];
    await service.reload();
    expect(store.stored).toEqual([]);
    store.model = [head];
    await service.reload();
    expect(service.light('mittens:Head')?.mode).toBe('auto');
    service.stop();
  });

  it('the manual mode of a disabled light is forgotten, so enabling it again starts in auto', async () => {
    const store = new Store();
    const { service } = setup({ store, views: [view('whiskers')] });
    await service.start();
    await service.setMode('whiskers:Head', 'on', null, 'ann');
    store.printer.set('whiskers', [{ ...head, disabled: true }]);
    await service.reload();
    expect(service.light('whiskers:Head')).toBeNull();
    expect(store.stored).toEqual([]);
    store.printer.delete('whiskers');
    await service.reload();
    expect(service.light('whiskers:Head')?.mode).toBe('auto');
    service.stop();
  });

  it('the engine keeps no mode for a printer that was removed', async () => {
    const store = new Store();
    const views = [view('mittens'), view('whiskers')];
    const { service, hooks } = setup({ store, views });
    await service.start();
    await service.setMode('mittens:Head', 'on', null, 'ann');
    await service.setMode('whiskers:Head', 'off', null, 'ann');
    // The database drops the printer's modes with it.
    store.stored = store.stored.filter((entry) => !entry.lightId.startsWith('mittens:'));
    views.splice(0, 1);
    await hooks.printerRemoved.promise({ id: 'mittens' });
    expect(service.engine.lightsWithMode()).toEqual(['whiskers:Head']);
    service.stop();
  });

  it('a start before the printers load keeps every stored mode', async () => {
    const store = new Store();
    store.stored = [{ lightId: 'tiger:Head', mode: 'on', level: null }];
    const { service } = setup({ store, views: [] });
    await service.start();
    expect(service.engine.lightsWithMode()).toEqual(['tiger:Head']);
    expect(store.stored).toEqual([{ lightId: 'tiger:Head', mode: 'on', level: null }]);
    service.stop();
  });

  it('the mode of a light of a printer that is not loaded yet is kept', async () => {
    const store = new Store();
    store.stored = [{ lightId: 'tiger:Head', mode: 'on', level: null }];
    const { service } = setup({ store, views: [view('mittens')] });
    await service.start();
    expect(store.stored).toEqual([{ lightId: 'tiger:Head', mode: 'on', level: null }]);
    service.stop();
  });

  it('a lease that ran out is forgotten with its holder', async () => {
    const { service, scheduler } = setup({ views: [view('mittens')] });
    await service.start();
    const held = await lease(service);
    await scheduler.advance(50_000);
    expect(() => service.releaseLease(held.id, ANN)).toThrow(CameraLeaseError);
    service.stop();
  });

  it('a shared light serves every printer it lists and goes off only after both are unwatched', async () => {
    const store = new Store();
    store.model = [];
    store.shared = [
      {
        id: 'rack',
        name: 'Rack strip',
        kind: 'wled_http',
        params: { address: '192.168.1.20' },
        cameras: [],
        tuning: {},
        printerIds: ['mittens', 'whiskers'],
        drivingPrinterId: null,
      },
    ];
    const wled = new FakeLight();
    const { service, scheduler } = setup({ store, wled });
    await service.start();
    await scheduler.advance(0);
    expect(service.lightsOf('whiskers').map((light) => light.id)).toEqual(['rack']);
    const ann = await lease(service);
    const bob = await lease(service, BOB, 'whiskers', 'bob');
    await scheduler.advance(0);
    expect(wled.state.on).toBe(true);
    service.releaseLease(ann.id, ANN);
    await scheduler.advance(20_000);
    expect(wled.state.on).toBe(true);
    service.releaseLease(bob.id, BOB);
    await scheduler.advance(10_000);
    expect(wled.state.on).toBe(false);
    service.stop();
  });

  it('every change goes out on the lightChanged hook', async () => {
    const { service, changes, scheduler } = setup({ views: [view('mittens')] });
    await service.start();
    await lease(service);
    await scheduler.advance(0);
    expect(changes).toContainEqual({ lightId: 'mittens:Head', printerIds: ['mittens'] });
    service.stop();
  });

  it('a server picture waits for the delay, runs, and uses the printer settings, not a user', async () => {
    const { service, pin, scheduler } = setup({
      views: [view('mittens')],
      settings: { farm: { farm: { lightAuto: 'on' } }, user: { ann: { lightAuto: 'off' } } },
    });
    await service.start();
    let ran = false;
    const done = withCameraLight(
      service.cameraLightDeps(),
      { printerId: 'mittens', camera: 'Whisker cam', purpose: 'print_end_picture' },
      async () => {
        ran = true;
        return pin('mittens').state.on;
      },
    );
    await scheduler.advance(1_999);
    expect(ran).toBe(false);
    await scheduler.advance(1);
    await expect(done).resolves.toEqual({ result: true, lightFailed: false });
    await scheduler.advance(10_000);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a server picture of a camera nothing lights runs at once', async () => {
    const store = new Store();
    store.model = [];
    const { service } = setup({ store, views: [view('mittens')] });
    await service.start();
    await expect(
      withCameraLight(
        service.cameraLightDeps(),
        { printerId: 'mittens', camera: 'Whisker cam', purpose: 'print_end_picture' },
        async () => 'dark',
      ),
    ).resolves.toEqual({ result: 'dark', lightFailed: false });
    service.stop();
  });
});

describe('a lease on every light of a printer', () => {
  const rack: SharedLight = {
    id: 'rack',
    name: 'Rack strip',
    kind: 'wled_http',
    params: { address: '192.168.1.20' },
    cameras: [],
    tuning: {},
    printerIds: ['mittens', 'whiskers'],
    drivingPrinterId: null,
  };
  const visit = (service: LightService, auto = true) =>
    service.openPrinterLease({ printerId: 'mittens', purpose: 'visit', auto });

  it("lights the printer's own light and its shared light, with no camera named", async () => {
    const store = new Store();
    store.shared = [rack];
    const wled = new FakeLight();
    const { service, scheduler, pin } = setup({
      store,
      wled,
      views: [view('mittens', { cameras: [] })],
    });
    await service.start();
    visit(service);
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(true);
    expect(wled.state.on).toBe(true);
    service.stop();
  });

  it('releasing it leaves a light someone watches from a camera on', async () => {
    const { service, scheduler, pin } = setup();
    await service.start();
    const held = visit(service);
    const ann = await lease(service);
    await scheduler.advance(0);
    held.release();
    await scheduler.advance(30_000);
    expect(pin('mittens').state.on).toBe(true);
    service.releaseLease(ann.id, ANN);
    await scheduler.advance(10_000);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('a light in manual off stays off', async () => {
    const { service, scheduler, pin } = setup();
    await service.start();
    await service.setMode('mittens:Head', 'off', null, 'ann');
    visit(service);
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });

  it('auto false lights nothing, whatever lightAuto says', async () => {
    const { service, scheduler, pin } = setup();
    await service.start();
    visit(service, false);
    await scheduler.advance(0);
    expect(pin('mittens').sets).toEqual([]);
    service.stop();
  });

  it('lights even where lightAuto is off: the caller decides', async () => {
    const { service, scheduler, pin } = setup({
      settings: { farm: { farm: { lightAuto: 'off' } } },
    });
    await service.start();
    visit(service);
    await scheduler.advance(0);
    expect(pin('mittens').state.on).toBe(true);
    service.stop();
  });

  it('a renewal picks up a light added to the printer and the auto given', async () => {
    const store = new Store();
    const { service, scheduler, pin } = setup({ store });
    await service.start();
    const held = visit(service);
    store.printer.set('mittens', [{ ...head, name: 'Shelf', params: { pin: 'shelf' } }]);
    await service.reload();
    held.renew(true);
    await scheduler.advance(0);
    expect(pin('mittens', 'shelf').state.on).toBe(true);
    held.renew(false);
    await scheduler.advance(10_000);
    expect(pin('mittens', 'shelf').state.on).toBe(false);
    service.stop();
  });

  it('ends like any lease when nobody renews it', async () => {
    const { service, scheduler, pin } = setup();
    await service.start();
    visit(service);
    await scheduler.advance(54_999);
    expect(pin('mittens').state.on).toBe(true);
    await scheduler.advance(1);
    expect(pin('mittens').state.on).toBe(false);
    service.stop();
  });
});

/** A store whose reads take a few ticks, and that counts how often the descriptors are read. */
class SlowStore extends Store {
  reads = 0;
  /** While set, a read of the descriptors waits for it. */
  held: Promise<void> | null = null;

  override async descriptors() {
    this.reads += 1;
    if (this.held !== null) await this.held;
    for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    return super.descriptors();
  }
}

describe('reloads that printers ask for', () => {
  const cats = ['mittens', 'whiskers', 'socks', 'tiger', 'luna', 'ginger'];

  it('printers announced one after another inside the quiet window cause one reload', async () => {
    const store = new SlowStore();
    const views: PrinterView[] = [];
    const { service, hooks, scheduler } = setup({ store, views });
    await service.start();
    expect(store.reads).toBe(1);
    for (const id of cats) {
      views.push(view(id));
      await hooks.printerUpdated.promise(view(id));
      await scheduler.advance(100);
    }
    await scheduler.advance(1_000);
    expect(store.reads).toBe(2);
    expect(cats.map((id) => service.lightsOf(id).length)).toEqual([1, 1, 1, 1, 1, 1]);
    service.stop();
  });

  it('a printer announced while a reload runs is covered by the next reload', async () => {
    const store = new SlowStore();
    const views: PrinterView[] = [];
    const { service, hooks, scheduler } = setup({ store, views });
    await service.start();
    views.push(view('mittens'));
    await hooks.printerUpdated.promise(view('mittens'));
    let release = () => {};
    store.held = new Promise((resolve) => {
      release = resolve;
    });
    await scheduler.advance(250);
    expect(store.reads).toBe(2);
    views.push(view('whiskers'));
    await hooks.printerUpdated.promise(view('whiskers'));
    store.held = null;
    release();
    await scheduler.advance(1_000);
    expect(store.reads).toBe(3);
    expect(service.lightsOf('mittens')).toHaveLength(1);
    expect(service.lightsOf('whiskers')).toHaveLength(1);
    service.stop();
  });

  it('a reload the API asks for does not wait for the quiet window', async () => {
    const store = new SlowStore();
    const views: PrinterView[] = [];
    const { service, hooks } = setup({ store, views });
    await service.start();
    views.push(view('mittens'));
    await hooks.printerUpdated.promise(view('mittens'));
    await service.reload();
    expect(store.reads).toBe(2);
    expect(service.lightsOf('mittens')).toHaveLength(1);
    service.stop();
  });

  it('printerConnected runs once per connected printer, after the reload that covers it', async () => {
    const store = new SlowStore();
    const views: PrinterView[] = [];
    const { service, hooks, scheduler } = setup({ store, views });
    await service.start();
    const connected: Array<[string, number]> = [];
    const printerConnected = service.runner.printerConnected.bind(service.runner);
    service.runner.printerConnected = (printerId) => {
      connected.push([printerId, service.lightsOf(printerId).length]);
      printerConnected(printerId);
    };
    for (const [id, ready] of [
      ['mittens', true],
      ['whiskers', false],
      ['socks', true],
    ] as const) {
      views.push(view(id, { ready }));
      await hooks.printerUpdated.promise(view(id, { ready }));
      await scheduler.advance(50);
    }
    await scheduler.advance(1_000);
    expect(connected).toEqual([
      ['mittens', 1],
      ['socks', 1],
    ]);
    service.stop();
  });
});
