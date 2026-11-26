import { describe, expect, it } from 'vitest';
import { FakeClock } from '../clock.ts';
import { createLightEngine, type LeaseRequest } from './engine.ts';
import { FakeScheduler } from './fake-scheduler.ts';
import type { LightControl, LightTuning, ResolvedLight } from './light.ts';
import {
  createLightRunner,
  type LightDriver,
  type LightLogEvent,
  LightMissingError,
  type LightState,
} from './runner.ts';

const start = new Date('2026-11-06T21:00:00Z');
const WHITE = { brightnessPct: 100, colour: null };

/** A light that does what it is told, unless told to fail. */
class FakeLight implements LightDriver {
  state: LightState = { on: false, level: null };
  readable = true;
  failing = false;
  /** What the device says when it fails. */
  failMessage = 'Mittens is not responding';
  /** The device does not have this light at all. */
  missing = false;
  /** While set, a command stays open until this settles. */
  held: Promise<void> | null = null;
  sets: LightState[] = [];
  reads = 0;

  async read(): Promise<LightState | null> {
    this.reads += 1;
    if (this.failing) throw new Error(this.failMessage);
    return this.readable ? { ...this.state } : null;
  }

  async set(state: LightState): Promise<void> {
    this.sets.push(state);
    if (this.held !== null) await this.held;
    if (this.missing) {
      throw new LightMissingError('case_light not found on this printer', 'case_light');
    }
    if (this.failing) throw new Error(this.failMessage);
    this.state = { ...state };
  }
}

const head: ResolvedLight = {
  id: 'mittens:Head',
  printerIds: ['mittens'],
  shared: false,
  name: 'Head',
  kind: 'klipper_pin',
  params: { pin: 'case_light' },
  cameras: [],
  tuning: {},
  drivingPrinterId: 'mittens',
};

function tuning(control: LightControl = 'manager'): LightTuning {
  return { onDelayS: 2, offGraceS: 10, control, level: WHITE };
}

function setup(control: LightControl = 'manager', options: { reachable?: boolean } = {}) {
  const clock = new FakeClock(start);
  const scheduler = new FakeScheduler(clock);
  const engine = createLightEngine({ clock });
  const logs: LightLogEvent[] = [];
  const runner = createLightRunner({
    engine,
    clock,
    schedule: scheduler,
    log: (e) => logs.push(e),
  });
  const light = new FakeLight();
  const health: string[] = [];
  runner.onHealth((_id, value) => health.push(value));
  const lease = (overrides: Partial<LeaseRequest> = {}) =>
    engine.openLease({
      holder: { kind: 'user', userId: 'ann' },
      lightIds: [head.id],
      auto: true,
      idleLimitS: 300,
      ...overrides,
    });
  const attach = () =>
    runner.attach(head, light, tuning(control), {
      via: 'mittens',
      reachable: options.reachable ?? false,
    });
  attach();
  return { clock, scheduler, engine, runner, light, logs, health, lease, attach };
}

const ON = { on: true, level: WHITE };
const OFF = { on: false, level: null };

describe('the light runner', () => {
  it('a lease starts: the driver is set on', async () => {
    const { scheduler, light, lease } = setup();
    lease();
    await scheduler.advance(0);
    expect(light.sets).toEqual([ON]);
  });

  it('the last lease and the grace end: set off', async () => {
    const { scheduler, engine, light, lease } = setup();
    const held = lease();
    await scheduler.advance(1_000);
    engine.release(held.id);
    await scheduler.advance(9_999);
    expect(light.sets).toEqual([ON]);
    await scheduler.advance(1);
    expect(light.sets).toEqual([ON, OFF]);
  });

  it('a lease that loses its heartbeat turns the light off after 45 s and the grace', async () => {
    const { scheduler, light, lease } = setup();
    lease();
    await scheduler.advance(54_999);
    expect(light.state.on).toBe(true);
    await scheduler.advance(1);
    expect(light.sets).toEqual([ON, OFF]);
  });

  it('nothing is sent at attach for an idle light whose printer is not reachable', async () => {
    const { scheduler, light } = setup();
    await scheduler.advance(60_000);
    expect(light.sets).toEqual([]);
    expect(light.reads).toBe(0);
  });

  it('together: a light already on at the start of a lease is not set and not turned off afterwards', async () => {
    const { scheduler, engine, light, lease } = setup('together');
    light.state = { on: true, level: WHITE };
    const held = lease();
    await scheduler.advance(0);
    engine.release(held.id);
    await scheduler.advance(60_000);
    expect(light.sets).toEqual([]);
    expect(light.state.on).toBe(true);
  });

  it('together: a light off at the start is turned on and off again', async () => {
    const { scheduler, engine, light, lease } = setup('together');
    const held = lease();
    await scheduler.advance(0);
    engine.release(held.id);
    await scheduler.advance(10_000);
    expect(light.sets).toEqual([ON, OFF]);
  });

  it('together: an unreadable light counts as off', async () => {
    const { scheduler, engine, light, lease } = setup('together');
    light.readable = false;
    light.state = { on: true, level: WHITE };
    const held = lease();
    await scheduler.advance(0);
    engine.release(held.id);
    await scheduler.advance(10_000);
    expect(light.sets).toEqual([ON, OFF]);
  });

  it('together: a change by the printer during a lease is left alone', async () => {
    const { scheduler, engine, light, lease } = setup('together');
    const held = lease();
    await scheduler.advance(0);
    light.state = { on: false, level: null };
    await scheduler.advance(30_000);
    engine.renew(held.id, 0);
    await scheduler.advance(30_000);
    expect(light.sets).toEqual([ON]);
  });

  it('together: a light the printer had on and turns off during a lease stays off', async () => {
    const { scheduler, engine, light, lease } = setup('together');
    light.state = { on: true, level: WHITE };
    const held = lease();
    await scheduler.advance(0);
    light.state = { on: false, level: null };
    for (let i = 0; i < 4; i += 1) {
      await scheduler.advance(15_000);
      engine.renew(held.id, 0);
    }
    await scheduler.advance(45_000);
    expect(light.sets).toEqual([]);
  });

  it('together: a light the printer had on is ready for a picture at once', async () => {
    const { scheduler, runner, light, lease } = setup('together');
    light.state = { on: true, level: WHITE };
    lease();
    await scheduler.advance(0);
    let done: { failed: string[] } | null = null;
    void runner.waitReady([head.id]).then((result) => {
      done = result;
    });
    await scheduler.advance(0);
    expect(done).toEqual({ failed: [] });
  });

  it('manager: the light is off after the last lease whatever it was before', async () => {
    const { scheduler, engine, light, lease } = setup('manager');
    light.state = { on: true, level: WHITE };
    const held = lease();
    await scheduler.advance(0);
    engine.release(held.id);
    await scheduler.advance(10_000);
    expect(light.sets).toEqual([ON, OFF]);
    expect(light.state.on).toBe(false);
  });

  it('enforced: a light found on with no lease is set off at the next check', async () => {
    const { scheduler, light } = setup('enforced');
    light.state = { on: true, level: WHITE };
    await scheduler.advance(29_999);
    expect(light.sets).toEqual([]);
    await scheduler.advance(1);
    expect(light.sets).toEqual([OFF]);
  });

  it('enforced checks every 30 seconds', async () => {
    const { scheduler, light, lease } = setup('enforced');
    await scheduler.advance(90_000);
    expect(light.reads).toBe(3);
    lease();
    await scheduler.advance(0);
    light.state = { on: false, level: null };
    await scheduler.advance(30_000);
    expect(light.sets).toEqual([ON, ON]);
  });

  it('on fails: one retry after 5 s, then health not_responding', async () => {
    const { scheduler, light, lease, health, runner } = setup();
    light.failing = true;
    lease();
    await scheduler.advance(4_999);
    expect(light.sets).toHaveLength(1);
    await scheduler.advance(1);
    expect(light.sets).toHaveLength(2);
    expect(health).toEqual(['not_responding']);
    expect(runner.health(head.id)).toBe('not_responding');
    await scheduler.advance(40_000);
    expect(light.sets).toHaveLength(2);
  });

  it('off fails: retries at 10 s, 30 s, 1 min, then every minute', async () => {
    const { clock, scheduler, engine, light, lease } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    const times: number[] = [];
    const set = light.set.bind(light);
    light.set = (state) => {
      times.push((clock.now().getTime() - start.getTime()) / 1000 - 10);
      return set(state);
    };
    await scheduler.advance(400_000);
    expect(times.slice(0, 6)).toEqual([10, 40, 100, 160, 220, 280]);
  });

  it('off failing for 3 minutes sets stuck_on and clears when it works', async () => {
    const { scheduler, engine, light, lease, health } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    await scheduler.advance(179_999);
    expect(health).toEqual([]);
    await scheduler.advance(1);
    expect(health).toEqual(['stuck_on']);
    light.failing = false;
    await scheduler.advance(60_000);
    expect(health).toEqual(['stuck_on', 'ok']);
    expect(light.state.on).toBe(false);
  });

  it('a new lease during failing off retries sends on at once', async () => {
    const { scheduler, engine, light, lease } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    light.failing = false;
    lease();
    await scheduler.advance(0);
    expect(light.sets).toEqual([ON, OFF, ON]);
  });

  it('taking the light into a manual mode stops the off retries', async () => {
    const { scheduler, engine, light, lease } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    engine.setMode(head.id, 'off');
    await scheduler.advance(600_000);
    // The retry that was due runs once more as a manual command, then gives up.
    expect(light.sets).toEqual([ON, OFF, OFF]);
  });

  it('manual mode on: no retry storm and no change from leases', async () => {
    const { scheduler, engine, light, lease } = setup();
    engine.setMode(head.id, 'on', { brightnessPct: 40, colour: null });
    await scheduler.advance(0);
    expect(light.sets).toEqual([{ on: true, level: { brightnessPct: 40, colour: null } }]);
    const held = lease();
    engine.release(held.id);
    await scheduler.advance(60_000);
    expect(light.sets).toHaveLength(1);
    light.failing = true;
    engine.setMode(head.id, 'off');
    await scheduler.advance(600_000);
    expect(light.sets).toHaveLength(3);
  });

  it('a pending off is sent when printerConnected is called', async () => {
    const { scheduler, engine, light, lease, runner } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    expect(light.sets).toHaveLength(2);
    light.failing = false;
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([ON, OFF, OFF]);
    expect(light.state.on).toBe(false);
  });

  it('a lease while the printer is offline is applied when it connects', async () => {
    const { scheduler, light, lease, runner } = setup();
    light.failing = true;
    lease();
    await scheduler.advance(6_000);
    light.failing = false;
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.state.on).toBe(true);
    expect(runner.health(head.id)).toBe('ok');
  });

  it('printerConnected switches off a manager-owned light with no lease', async () => {
    const { scheduler, light, runner } = setup('manager');
    light.state = { on: true, level: WHITE };
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([OFF]);
  });

  it('printerConnected leaves a manager-owned light that is off alone', async () => {
    const { scheduler, light, runner } = setup('manager');
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.reads).toBe(1);
    expect(light.sets).toEqual([]);
  });

  it('printerConnected switches off a manager-owned light that cannot be read', async () => {
    const { scheduler, light, runner } = setup('manager');
    light.readable = false;
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([OFF]);
  });

  it('a read that fails at the connection check marks the light not responding and sends nothing', async () => {
    const { scheduler, light, runner, health } = setup('manager');
    light.failing = true;
    runner.printerConnected('mittens');
    await scheduler.advance(600_000);
    expect(light.sets).toEqual([]);
    expect(health).toEqual(['not_responding']);
    light.failing = false;
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(runner.health(head.id)).toBe('ok');
  });

  it('a light the device does not have is not retried and never counts as stuck on', async () => {
    const { scheduler, engine, light, lease, health } = setup('manager');
    light.missing = true;
    const held = lease();
    await scheduler.advance(60_000);
    engine.release(held.id);
    await scheduler.advance(600_000);
    expect(light.sets).toEqual([ON]);
    expect(health).toEqual(['not_responding']);
  });

  describe('why a light is not ok', () => {
    it('a light the device does not have says not_found with the name it lacks', async () => {
      const { scheduler, light, lease, runner } = setup();
      light.missing = true;
      lease();
      await scheduler.advance(0);
      expect(runner.health(head.id)).toBe('not_responding');
      expect(runner.reason(head.id)).toEqual({ code: 'not_found', detail: 'case_light' });
    });

    it("an on that fails twice says failed with the device's message", async () => {
      const { scheduler, light, lease, runner } = setup();
      light.failing = true;
      lease();
      await scheduler.advance(5_000);
      expect(runner.health(head.id)).toBe('not_responding');
      expect(runner.reason(head.id)).toEqual({
        code: 'failed',
        detail: 'Mittens is not responding',
      });
    });

    it('a read that fails at the connection check says failed with its message', async () => {
      const { scheduler, light, runner } = setup();
      light.failing = true;
      light.failMessage = 'Not connected';
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(runner.health(head.id)).toBe('not_responding');
      expect(runner.reason(head.id)).toEqual({ code: 'failed', detail: 'Not connected' });
    });

    it('a stuck light keeps the message of its last failed off', async () => {
      const { scheduler, engine, light, lease, runner } = setup();
      const held = lease();
      await scheduler.advance(0);
      light.failing = true;
      engine.release(held.id);
      await scheduler.advance(10_000 + 100_000);
      light.failMessage = 'The pin case_light is busy';
      await scheduler.advance(80_000);
      expect(runner.health(head.id)).toBe('stuck_on');
      expect(runner.reason(head.id)).toEqual({
        code: 'failed',
        detail: 'The pin case_light is busy',
      });
    });

    it('the reason goes away when the light answers again', async () => {
      const { scheduler, light, lease, runner } = setup();
      light.failing = true;
      lease();
      await scheduler.advance(5_000);
      expect(runner.reason(head.id)).not.toBeNull();
      light.failing = false;
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(runner.health(head.id)).toBe('ok');
      expect(runner.reason(head.id)).toBeNull();
    });

    it('a healthy light has no reason, even after one failed attempt', async () => {
      const { scheduler, light, lease, runner } = setup();
      light.failing = true;
      lease();
      await scheduler.advance(0);
      expect(light.sets).toHaveLength(1);
      expect(runner.health(head.id)).toBe('ok');
      expect(runner.reason(head.id)).toBeNull();
    });

    it('a long device message is cut to 200 characters', async () => {
      const { scheduler, light, lease, runner } = setup();
      light.failing = true;
      light.failMessage = `  ${'m'.repeat(300)}  `;
      lease();
      await scheduler.advance(5_000);
      const detail = runner.reason(head.id)?.detail ?? '';
      expect(detail).toHaveLength(200);
      expect(detail).toBe(`${'m'.repeat(199)}…`);
    });

    it('a new reason while the light stays not responding is announced', async () => {
      const { scheduler, light, runner } = setup();
      light.failing = true;
      light.failMessage = 'Not connected';
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(runner.health(head.id)).toBe('not_responding');
      const announced: string[] = [];
      runner.onState((id) => announced.push(id));
      light.failMessage = 'Klipper is shutting down';
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(announced).toEqual([head.id]);
      expect(runner.reason(head.id)).toEqual({
        code: 'failed',
        detail: 'Klipper is shutting down',
      });
    });
  });

  it('after a reconnection a manual off is sent again, since the printer may have restarted', async () => {
    const { scheduler, engine, light, runner } = setup('manager');
    engine.setMode(head.id, 'off');
    await scheduler.advance(0);
    expect(light.sets).toEqual([OFF]);
    light.state = { on: true, level: WHITE };
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([OFF, OFF]);
    expect(light.state.on).toBe(false);
  });

  it('after a reconnection a lease turns the light on again and waits the delay again', async () => {
    const { scheduler, light, lease, runner } = setup('manager');
    lease();
    await scheduler.advance(5_000);
    light.state = { on: false, level: null };
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([ON, ON]);
    let ready = false;
    void runner.waitReady([head.id]).then(() => {
      ready = true;
    });
    await scheduler.advance(1_999);
    expect(ready).toBe(false);
    await scheduler.advance(1);
    expect(ready).toBe(true);
  });

  it('a connection check that comes while a command is in flight runs after it', async () => {
    const { scheduler, light, runner, engine } = setup('manager');
    let finish: () => void = () => {};
    const set = light.set.bind(light);
    light.set = (state) => {
      light.sets.push(state);
      return new Promise<void>((resolve) => {
        finish = () => {
          light.state = { ...state };
          resolve();
        };
      });
    };
    engine.setMode(head.id, 'on');
    await scheduler.advance(0);
    runner.printerConnected('mittens');
    light.set = set;
    finish();
    await scheduler.advance(0);
    expect(light.sets).toEqual([ON, ON]);
  });

  it('together: after a reconnection a light the printer keeps on is read again and is ready', async () => {
    const { scheduler, light, lease, runner } = setup('together');
    light.state = { on: true, level: WHITE };
    lease();
    await scheduler.advance(0);
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    let done: { failed: string[] } | null = null;
    void runner.waitReady([head.id]).then((result) => {
      done = result;
    });
    await scheduler.advance(0);
    expect(done).toEqual({ failed: [] });
    expect(light.sets).toEqual([]);
  });

  it('printerConnected leaves a together light', async () => {
    const { scheduler, light, runner } = setup('together');
    light.state = { on: true, level: WHITE };
    runner.printerConnected('mittens');
    await scheduler.advance(0);
    expect(light.sets).toEqual([]);
    expect(light.state.on).toBe(true);
  });

  it('a reachable light is checked at attach', async () => {
    const { scheduler, light } = setup('manager', { reachable: true });
    await scheduler.advance(0);
    expect(light.reads).toBe(1);
  });

  it('a printer the light is not reached through is ignored', async () => {
    const { scheduler, light, runner } = setup('manager');
    light.state = { on: true, level: WHITE };
    runner.printerConnected('whiskers');
    await scheduler.advance(0);
    expect(light.reads).toBe(0);
  });

  it('waitReady resolves only after onDelayS', async () => {
    const { scheduler, runner, lease } = setup();
    lease();
    let done: { failed: string[] } | null = null;
    void runner.waitReady([head.id]).then((result) => {
      done = result;
    });
    await scheduler.advance(1_999);
    expect(done).toBeNull();
    await scheduler.advance(1);
    expect(done).toEqual({ failed: [] });
  });

  it('waitReady reports a light that would not come on', async () => {
    const { scheduler, runner, lease, light } = setup();
    light.failing = true;
    lease();
    let done: { failed: string[] } | null = null;
    void runner.waitReady([head.id]).then((result) => {
      done = result;
    });
    await scheduler.advance(5_000);
    expect(done).toEqual({ failed: [head.id] });
  });

  it('waitReady does not wait for a light that is not wanted on', async () => {
    const { runner } = setup();
    await expect(runner.waitReady([head.id])).resolves.toEqual({ failed: [] });
  });

  it('a level change while on is sent', async () => {
    const { scheduler, light, lease, runner } = setup();
    lease();
    await scheduler.advance(0);
    runner.attach(
      head,
      light,
      { ...tuning(), level: { brightnessPct: 50, colour: null } },
      {
        via: 'mittens',
        reachable: false,
      },
    );
    await scheduler.advance(0);
    expect(light.sets.at(-1)).toEqual({ on: true, level: { brightnessPct: 50, colour: null } });
  });

  describe('the level a light burns at', () => {
    const DIM = { brightnessPct: 10, colour: null };
    const dim = (control: LightControl = 'manager') => ({ ...tuning(control), level: DIM });

    it('a light turned on by hand without a level burns at the settings level, and says so', async () => {
      const { scheduler, engine, light, runner } = setup();
      runner.attach(head, light, dim(), { via: 'mittens', reachable: false });
      engine.setMode(head.id, 'on');
      await scheduler.advance(0);
      expect(light.sets).toEqual([{ on: true, level: DIM }]);
      expect(runner.level(head.id)).toEqual(DIM);
    });

    it('while the "on" is on its way, the level is the one it is switched on at', async () => {
      const { scheduler, engine, light, runner } = setup();
      runner.attach(head, light, dim(), { via: 'mittens', reachable: false });
      let open = () => {};
      light.held = new Promise<void>((resolve) => {
        open = resolve;
      });
      engine.setMode(head.id, 'on');
      await scheduler.advance(0);
      expect(runner.isOn(head.id)).not.toBe(true);
      expect(runner.level(head.id)).toEqual(DIM);
      open();
      await scheduler.advance(0);
      expect(runner.level(head.id)).toEqual(DIM);
    });

    it('together: a light the printer had on at 10 % reads as 10 %, whatever the settings say', async () => {
      const { scheduler, light, lease, runner } = setup('together');
      light.state = { on: true, level: DIM };
      lease();
      await scheduler.advance(0);
      expect(light.sets).toEqual([]);
      expect(runner.level(head.id)).toEqual(DIM);
    });

    it('a light that is off, or not known, has no level', async () => {
      const { scheduler, engine, runner } = setup();
      expect(runner.level(head.id)).toBeNull();
      engine.setMode(head.id, 'off');
      await scheduler.advance(0);
      expect(runner.level(head.id)).toBeNull();
      expect(runner.level('nobody:Nothing')).toBeNull();
    });
  });

  it('detach switches off a light the manager turned on, through its old driver', async () => {
    const { scheduler, light, lease, runner } = setup();
    lease();
    await scheduler.advance(0);
    await runner.detach(head.id);
    expect(light.sets).toEqual([ON, OFF]);
  });

  it('a retired light that the manager never turned on is left alone', async () => {
    const { light, runner } = setup();
    await runner.detach(head.id);
    expect(light.sets).toEqual([]);
  });

  describe('a retired light', () => {
    /** A light the manager turned on, detached while its printer does not answer. */
    async function retired() {
      const context = setup();
      context.lease();
      await context.scheduler.advance(0);
      context.light.failing = true;
      await context.runner.detach(head.id);
      return context;
    }

    const lampTwo: ResolvedLight = { ...head, params: { pin: 'lamp_two' } };

    it('a retired light whose off fails is tried again after 10 s, 30 s, 1 min and then every minute', async () => {
      const { scheduler, light } = await retired();
      const offs = () => light.sets.filter((state) => !state.on).length;
      expect(offs()).toBe(1);
      await scheduler.advance(9_999);
      expect(offs()).toBe(1);
      await scheduler.advance(1);
      expect(offs()).toBe(2);
      await scheduler.advance(29_999);
      expect(offs()).toBe(2);
      await scheduler.advance(1);
      expect(offs()).toBe(3);
      await scheduler.advance(60_000);
      expect(offs()).toBe(4);
      await scheduler.advance(60_000);
      expect(offs()).toBe(5);
      light.failing = false;
      await scheduler.advance(60_000);
      expect(offs()).toBe(6);
      expect(light.state.on).toBe(false);
      await scheduler.advance(600_000);
      expect(offs()).toBe(6);
      expect(scheduler.pending).toBe(0);
    });

    it('a retired light is tried again at once when its printer connects', async () => {
      const { scheduler, light, runner } = await retired();
      light.failing = false;
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(light.state.on).toBe(false);
      expect(scheduler.pending).toBe(0);
    });

    it('a printer of another light does not hurry a retired light', async () => {
      const { scheduler, light, runner } = await retired();
      light.failing = false;
      runner.printerConnected('whiskers');
      await scheduler.advance(0);
      expect(light.state.on).toBe(true);
    });

    it('a printer that connects during an attempt is tried again right after it ends', async () => {
      const { scheduler, light, runner } = await retired();
      let answer = () => {};
      light.held = new Promise((resolve) => {
        answer = resolve;
      });
      await scheduler.advance(10_000);
      expect(light.sets.filter((state) => !state.on)).toHaveLength(2);
      runner.printerConnected('mittens');
      await scheduler.advance(0);
      expect(light.sets.filter((state) => !state.on)).toHaveLength(2);
      light.held = null;
      answer();
      await scheduler.advance(0);
      expect(light.sets.filter((state) => !state.on)).toHaveLength(3);
    });

    it('a retired light stops being retried when the device says it has no such light', async () => {
      const { scheduler, light } = await retired();
      light.missing = true;
      await scheduler.advance(10_000);
      const sent = light.sets.length;
      await scheduler.advance(600_000);
      expect(light.sets).toHaveLength(sent);
      expect(scheduler.pending).toBe(0);
    });

    it('a retired light is switched off even when a new light with the same id was attached meanwhile', async () => {
      const { scheduler, light, runner, lease } = await retired();
      const other = new FakeLight();
      runner.attach(lampTwo, other, tuning(), { via: 'mittens', reachable: false });
      lease();
      await scheduler.advance(0);
      expect(other.state.on).toBe(true);
      light.failing = false;
      await scheduler.advance(10_000);
      expect(light.state.on).toBe(false);
      expect(other.state.on).toBe(true);
    });

    it('every attempt to switch off a retired light is logged with the reason retire', async () => {
      const { scheduler, light, logs } = await retired();
      await scheduler.advance(10_000);
      light.failing = false;
      await scheduler.advance(30_000);
      expect(
        logs
          .filter((entry) => entry.action === 'off')
          .map(({ reason, ok, error }) => ({ reason, ok, error })),
      ).toEqual([
        { reason: 'retire', ok: false, error: 'Mittens is not responding' },
        { reason: 'retire', ok: false, error: 'Mittens is not responding' },
        { reason: 'retire', ok: true, error: null },
      ]);
    });

    it('stop() cancels the retries of a retired light', async () => {
      const { scheduler, light, runner } = await retired();
      const sent = light.sets.length;
      runner.stop();
      expect(scheduler.pending).toBe(0);
      await scheduler.advance(600_000);
      expect(light.sets).toHaveLength(sent);
    });

    it('an on that is still in flight when the light is detached ends with the light off', async () => {
      const { scheduler, light, lease, runner } = setup();
      let answer = () => {};
      light.held = new Promise((resolve) => {
        answer = resolve;
      });
      lease();
      await scheduler.advance(0);
      light.held = null;
      const detached = runner.detach(head.id);
      await scheduler.advance(0);
      expect(light.sets).toEqual([ON]);
      answer();
      await detached;
      expect(light.sets).toEqual([ON, OFF]);
      expect(light.state.on).toBe(false);
    });

    it('detach stops waiting for an off that stands in the queue of a printer busy with its own G-code', async () => {
      const { scheduler, light, lease, runner } = setup();
      lease();
      await scheduler.advance(0);
      let answer = () => {};
      light.held = new Promise((resolve) => {
        answer = resolve;
      });
      let returned = false;
      const detached = runner.detach(head.id).then(() => {
        returned = true;
      });
      await scheduler.advance(9_999);
      expect(returned).toBe(false);
      await scheduler.advance(1);
      await detached;
      expect(light.state.on).toBe(true);
      light.held = null;
      answer();
      await scheduler.advance(0);
      expect(light.state.on).toBe(false);
      expect(scheduler.pending).toBe(0);
    });

    it('a new light on the same pin ends the retries, so its on is not switched off', async () => {
      const { scheduler, light, runner, engine } = await retired();
      const top: ResolvedLight = { ...head, id: 'mittens:Top', name: 'Top' };
      runner.attach(top, light, tuning(), { via: 'mittens', reachable: false });
      light.failing = false;
      engine.openLease({
        holder: { kind: 'user', userId: 'ann' },
        lightIds: [top.id],
        auto: true,
        idleLimitS: 300,
      });
      await scheduler.advance(30_000);
      expect(light.state.on).toBe(true);
    });

    it('a new light on the same pin takes over switching it off', async () => {
      const { scheduler, light, runner } = await retired();
      const top: ResolvedLight = { ...head, id: 'mittens:Top', name: 'Top' };
      light.failing = false;
      runner.attach(top, light, tuning(), { via: 'mittens', reachable: false });
      await scheduler.advance(0);
      expect(light.state.on).toBe(false);
      expect(scheduler.pending).toBe(0);
    });

    it('dropPrinter ends the retries of the lights it drives', async () => {
      const { scheduler, light, runner } = await retired();
      const sent = light.sets.length;
      runner.dropPrinter('mittens');
      expect(scheduler.pending).toBe(0);
      await scheduler.advance(600_000);
      expect(light.sets).toHaveLength(sent);
    });

    it('a light reached directly is retried until the last of its printers is gone', async () => {
      const { scheduler, engine, runner } = setup();
      const lamp: ResolvedLight = {
        ...head,
        id: 'desk-lamp',
        shared: true,
        kind: 'wled_http',
        params: { address: 'lamp.cats.test' },
        printerIds: ['mittens', 'whiskers'],
        drivingPrinterId: null,
      };
      const direct = new FakeLight();
      runner.attach(lamp, direct, tuning(), { via: null, reachable: false });
      engine.openLease({
        holder: { kind: 'user', userId: 'ann' },
        lightIds: [lamp.id],
        auto: true,
        idleLimitS: 300,
      });
      await scheduler.advance(0);
      direct.failing = true;
      await runner.detach(lamp.id);
      runner.dropPrinter('mittens');
      await scheduler.advance(10_000);
      expect(direct.sets.filter((state) => !state.on)).toHaveLength(2);
      runner.dropPrinter('whiskers');
      await scheduler.advance(600_000);
      expect(direct.sets.filter((state) => !state.on)).toHaveLength(2);
    });
  });

  it('every command is logged with its holder', async () => {
    const { scheduler, engine, light, lease, logs } = setup();
    const held = lease();
    await scheduler.advance(0);
    light.failing = true;
    engine.release(held.id);
    await scheduler.advance(10_000);
    expect(logs).toEqual([
      {
        lightId: head.id,
        printerIds: ['mittens'],
        action: 'on',
        level: WHITE,
        reason: 'lease',
        holders: [{ kind: 'user', userId: 'ann' }],
        ok: true,
        error: null,
      },
      {
        lightId: head.id,
        printerIds: ['mittens'],
        action: 'off',
        level: null,
        reason: 'idle',
        holders: [],
        ok: false,
        error: 'Mittens is not responding',
      },
    ]);
  });
});
