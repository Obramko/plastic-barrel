import { describe, expect, it } from 'vitest';
import { FakeClock } from '../clock.ts';
import { createLightEngine, type LeaseRequest } from './engine.ts';

const start = new Date('2026-11-06T21:00:00Z');
const HEAD = 'mittens:Head';
const FRAME = 'mittens:Frame';
const grace = { offGraceS: 10 };

function setup() {
  const clock = new FakeClock(start);
  let next = 0;
  const engine = createLightEngine({ clock, newId: () => `lease-${++next}` });
  const changes: string[][] = [];
  engine.onChange((ids) => changes.push(ids));
  const ann = (overrides: Partial<LeaseRequest> = {}): LeaseRequest => ({
    holder: { kind: 'user', userId: 'ann' },
    lightIds: [HEAD],
    auto: true,
    idleLimitS: 300,
    ...overrides,
  });
  return { clock, engine, changes, ann };
}

describe('the camera light lease engine', () => {
  it('one lease turns the light on', () => {
    const { engine, changes, ann } = setup();
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle', until: null });
    const lease = engine.openLease(ann());
    expect(lease).toMatchObject({ id: 'lease-1', lightIds: [HEAD], active: true });
    expect(lease.expiresAt).toEqual(new Date(start.getTime() + 45_000));
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: true, reason: 'lease', level: null });
    expect(changes).toEqual([[HEAD]]);
  });

  it('two leases: releasing one keeps it on', () => {
    const { engine, ann } = setup();
    const first = engine.openLease(ann());
    engine.openLease(ann({ holder: { kind: 'user', userId: 'bob' } }));
    engine.release(first.id);
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: true, reason: 'lease' });
  });

  it('the last release keeps it on for the off grace, then off', () => {
    const { clock, engine, ann } = setup();
    const lease = engine.openLease(ann());
    clock.advance(5_000);
    engine.release(lease.id);
    expect(engine.wanted(HEAD, grace)).toEqual({
      on: true,
      level: null,
      reason: 'grace',
      until: new Date(start.getTime() + 15_000),
    });
    clock.advance(9_999);
    expect(engine.wanted(HEAD, grace).on).toBe(true);
    clock.advance(1);
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle' });
  });

  it('45 seconds without renew ends the lease', () => {
    const { clock, engine, ann } = setup();
    const lease = engine.openLease(ann());
    clock.advance(30_000);
    expect(engine.renew(lease.id, 0).alive).toBe(true);
    clock.advance(44_999);
    expect(engine.wanted(HEAD, grace).reason).toBe('lease');
    clock.advance(1);
    // It ended when it ran out, so the grace counts from then.
    expect(engine.wanted(HEAD, grace)).toMatchObject({
      reason: 'grace',
      until: new Date(start.getTime() + 30_000 + 45_000 + 10_000),
    });
  });

  it('a lease that ran out long ago is off at once, the grace already over', () => {
    const { clock, engine, ann } = setup();
    engine.openLease(ann());
    clock.advance(120_000);
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle' });
  });

  it('renew with idleS past the idle limit ends the lease', () => {
    const { engine, changes, ann } = setup();
    const lease = engine.openLease(ann({ idleLimitS: 300 }));
    expect(engine.renew(lease.id, 299)).toMatchObject({ alive: true });
    expect(engine.renew(lease.id, 300)).toEqual({ alive: false, lease: null });
    expect(engine.wanted(HEAD, grace).reason).toBe('grace');
    expect(changes).toEqual([[HEAD], [HEAD]]);
  });

  it('idleLimitS null never ends by idleness', () => {
    const { engine, ann } = setup();
    const lease = engine.openLease(ann({ idleLimitS: null }));
    expect(engine.renew(lease.id, 86_400).alive).toBe(true);
  });

  it('mode off ignores a live lease', () => {
    const { engine, ann } = setup();
    engine.openLease(ann());
    engine.setMode(HEAD, 'off');
    expect(engine.wanted(HEAD, grace)).toEqual({
      on: false,
      level: null,
      reason: 'mode_off',
      until: null,
    });
  });

  it('mode on ignores the absence of leases and carries its level', () => {
    const { engine } = setup();
    const level = { brightnessPct: 40, colour: '#ffcc00' };
    engine.setMode(HEAD, 'on', level);
    expect(engine.wanted(HEAD, grace)).toEqual({ on: true, level, reason: 'mode_on', until: null });
    expect(engine.mode(HEAD)).toEqual({ mode: 'on', level });
  });

  it('a lease with auto false never turns anything on', () => {
    const { engine, changes, ann } = setup();
    const lease = engine.openLease(ann({ auto: false }));
    expect(lease.active).toBe(false);
    expect(engine.wanted(HEAD, grace).on).toBe(false);
    engine.release(lease.id);
    expect(engine.wanted(HEAD, grace).reason).toBe('idle');
    expect(changes).toEqual([]);
  });

  it('setMode back to auto restores lease behaviour', () => {
    const { engine, ann } = setup();
    engine.openLease(ann());
    engine.setMode(HEAD, 'off');
    engine.setMode(HEAD, 'auto');
    expect(engine.mode(HEAD)).toEqual({ mode: 'auto', level: null });
    expect(engine.wanted(HEAD, grace).reason).toBe('lease');
  });

  it('leaving a manual mode with nobody looking is off without a grace', () => {
    const { engine } = setup();
    engine.setMode(HEAD, 'on');
    engine.setMode(HEAD, 'auto');
    expect(engine.wanted(HEAD, grace).reason).toBe('idle');
  });

  it('a lease on a light that is not asked for does not change it', () => {
    const { engine, ann } = setup();
    engine.openLease(ann({ lightIds: [FRAME] }));
    expect(engine.wanted(HEAD, grace).on).toBe(false);
    expect(engine.wanted(FRAME, grace).on).toBe(true);
  });

  it('tick reports the light whose lease expired', () => {
    const { clock, engine, changes, ann } = setup();
    engine.openLease(ann({ lightIds: [HEAD, FRAME] }));
    clock.advance(10_000);
    expect(engine.tick()).toEqual([]);
    clock.advance(35_000);
    expect(engine.tick()).toEqual([HEAD, FRAME]);
    expect(changes.at(-1)).toEqual([HEAD, FRAME]);
  });

  it('a lease ended by expiry cannot be renewed (alive false)', () => {
    const { clock, engine, ann } = setup();
    const lease = engine.openLease(ann());
    clock.advance(45_000);
    expect(engine.renew(lease.id, 0)).toEqual({ alive: false, lease: null });
    expect(engine.holderOf(lease.id)).toBeNull();
  });

  it('a released lease cannot be renewed', () => {
    const { engine, ann } = setup();
    const lease = engine.openLease(ann());
    engine.release(lease.id);
    expect(engine.renew(lease.id, 0).alive).toBe(false);
  });

  it('holderOf names who holds a live lease', () => {
    const { engine, ann } = setup();
    const lease = engine.openLease(ann());
    expect(engine.holderOf(lease.id)).toEqual({ kind: 'user', userId: 'ann' });
    expect(engine.holderOf('nobody')).toBeNull();
  });

  it('holders lists who keeps a light on', () => {
    const { engine, ann } = setup();
    engine.openLease(ann());
    engine.openLease(ann({ holder: { kind: 'system', purpose: 'print_end_picture' } }));
    engine.openLease(ann({ holder: { kind: 'user', userId: 'bob' }, auto: false }));
    expect(engine.holders(HEAD)).toEqual([
      { kind: 'user', userId: 'ann' },
      { kind: 'system', purpose: 'print_end_picture' },
    ]);
    expect(engine.holders(FRAME)).toEqual([]);
  });

  it('a renewal applies the settings as they are now', () => {
    const { engine, ann } = setup();
    const lease = engine.openLease(ann());
    expect(engine.renew(lease.id, 0, { auto: false })).toMatchObject({
      alive: true,
      lease: { active: false },
    });
    expect(engine.wanted(HEAD, grace).reason).toBe('grace');
    expect(engine.renew(lease.id, 100, { idleLimitS: 60 }).alive).toBe(false);
  });

  it('a renewal with the camera lights changed moves the lease to them', () => {
    const { engine, changes, ann } = setup();
    const lease = engine.openLease(ann());
    engine.renew(lease.id, 0, { lightIds: [FRAME] });
    expect(engine.wanted(HEAD, grace).reason).toBe('grace');
    expect(engine.wanted(FRAME, grace).reason).toBe('lease');
    expect(changes.at(-1)).toEqual([HEAD, FRAME]);
  });

  it('a light stays on while any one of several leases lives, until the last one runs out', () => {
    const { clock, engine, ann } = setup();
    const first = engine.openLease(ann());
    clock.advance(20_000);
    engine.openLease(ann({ holder: { kind: 'token', tokenId: 'cat-script' } }));
    clock.advance(25_000);
    expect(engine.renew(first.id, 0).alive).toBe(false);
    expect(engine.wanted(HEAD, grace)).toMatchObject({
      reason: 'lease',
      until: new Date(start.getTime() + 65_000),
    });
    clock.advance(20_000);
    expect(engine.wanted(HEAD, grace).reason).toBe('grace');
  });

  it('forgetting a light drops its manual mode and its off grace', () => {
    const { engine, ann } = setup();
    engine.setMode(FRAME, 'on', { brightnessPct: 40, colour: null });
    const lease = engine.openLease(ann());
    engine.release(lease.id);
    expect(engine.lightsWithMode()).toEqual([FRAME]);
    expect(engine.wanted(HEAD, grace).reason).toBe('grace');
    engine.forget([HEAD, FRAME]);
    expect(engine.lightsWithMode()).toEqual([]);
    expect(engine.mode(FRAME)).toEqual({ mode: 'auto', level: null });
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle' });
  });

  it('a forgotten light gets no off grace from a lease that held it and runs out later', () => {
    const { clock, engine, ann } = setup();
    engine.openLease(ann({ lightIds: [HEAD, FRAME] }));
    engine.forget([HEAD]);
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle' });
    clock.advance(46_000);
    engine.tick();
    expect(engine.wanted(HEAD, grace)).toMatchObject({ on: false, reason: 'idle' });
    expect(engine.wanted(FRAME, grace).reason).toBe('grace');
  });
});
