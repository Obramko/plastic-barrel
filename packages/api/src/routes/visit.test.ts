import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
let viewer: string;
let admin: string;
const ids: Record<string, string> = {};

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator and waits until it is online and needs its first check. */
async function addPrinter(name: string): Promise<MoonrakerSim> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  return sim;
}

async function startPrint(sim: MoonrakerSim, name: string, remainingS: number): Promise<void> {
  await t.farm.clearNeedsCheck([ids[name] as string], { userId: null, via: 'web' });
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: remainingS + 60 });
  sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(ids[name] as string)?.remainingS === remainingS, `${name} ETA`);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('stray', 'hiss-hiss', []);
  await t.createUser('pumpkin', 'mrrp-mrrp', ['viewer']);
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  viewer = await t.login('socks', 'meow-meow');
  admin = await t.login('whiskers', 'purr-purr');
  await addPrinter('Mittens');
  await startPrint(await addPrinter('Socks'), 'Socks', 10 * 60);
  await startPrint(await addPrinter('Tiger'), 'Tiger', 60 * 60);
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

describe('GET /api/visit', () => {
  it('groups printers that finish within the tolerance into one visit', async () => {
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    const [farm] = response.json().locations;
    expect(farm.location).toEqual({ id: expect.any(String), name: 'Farm' });
    expect(farm.plan).toEqual({
      toleranceMin: 20,
      intervalMin: 0,
      idleAllowance: 0,
      clearMinS: 15,
      inForce: { toleranceMin: 20, intervalMin: 0, idleAllowance: 0, clearMinS: 15 },
      yours: null,
      nearMisses: [],
      coolingMin: 0,
      idleWithinAllowance: [],
      blocked: [],
      onHold: false,
      onMyWay: null,
      // Starting the prints confirmed their first checks.
      lastVisitAt: '2026-10-26T03:00:00.000Z',
      // 15 seconds before Socks ends, the default shortest time to clear Mittens.
      next: {
        canGoAt: '2026-10-26T03:09:45.000Z',
        shouldGoAt: '2026-10-26T03:09:45.000Z',
        printers: [
          {
            id: ids.Mittens,
            name: 'Mittens',
            readyAt: '2026-10-26T03:00:00.000Z',
            action: 'check',
          },
          { id: ids.Socks, name: 'Socks', readyAt: '2026-10-26T03:10:00.000Z', action: 'clear' },
        ],
      },
      after: {
        canGoAt: '2026-10-26T04:00:00.000Z',
        shouldGoAt: '2026-10-26T04:00:00.000Z',
        printers: [
          { id: ids.Tiger, name: 'Tiger', readyAt: '2026-10-26T04:00:00.000Z', action: 'clear' },
        ],
      },
    });
  });

  it('keeps a waiting printer at the time it began to wait as the clock moves on', async () => {
    t.clock.advance(5 * 60_000);
    const visit = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: viewer },
    });
    expect(visit.json().locations[0].plan.next.printers[0]).toEqual({
      id: ids.Mittens,
      name: 'Mittens',
      readyAt: '2026-10-26T03:00:00.000Z',
      action: 'check',
    });
    const printer = await t.app.inject({
      method: 'GET',
      url: `/api/printers/${ids.Mittens}`,
      cookies: { pb_session: viewer },
    });
    expect(printer.json().waitingSince).toBe('2026-10-26T03:00:00.000Z');
  });

  it('refuses a user without printers.view', async () => {
    const stray = await t.login('stray', 'hiss-hiss');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: stray },
    });
    expect(response.statusCode).toBe(403);
  });

  it('notes what the caller’s tolerance would change and keeps the plan', async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: viewer },
      payload: { visitToleranceMin: 0 },
    });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: viewer },
    });
    const { plan } = response.json().locations[0];
    expect(plan.toleranceMin).toBe(0);
    expect(plan.inForce.toleranceMin).toBe(20);
    expect(plan.next.printers.map((p: { name: string }) => p.name)).toEqual(['Mittens', 'Socks']);
    expect(plan.yours).toEqual({
      canGoAt: '2026-10-26T03:05:00.000Z',
      shouldGoAt: '2026-10-26T03:00:00.000Z',
    });
  });

  it('notes what the caller’s minimum interval would change', async () => {
    const pumpkin = await t.login('pumpkin', 'mrrp-mrrp');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: pumpkin },
      payload: { visitIntervalMin: 60 },
    });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/visit',
      cookies: { pb_session: pumpkin },
    });
    const { plan } = response.json().locations[0];

    // 03:05 now; the last visit was at 03:00. Socks is ready at 03:15, Tiger at 04:05.
    expect(plan.intervalMin).toBe(60);
    expect(plan.next.shouldGoAt).toBe('2026-10-26T03:14:45.000Z');
    expect(plan.yours).toEqual({
      canGoAt: '2026-10-26T03:14:45.000Z',
      shouldGoAt: '2026-10-26T04:00:00.000Z',
    });
  });

  it('lets the farm allow a few printers to stand idle before a visit', async () => {
    const allow = (visitIdleAllowance: number) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/farm',
        cookies: { pb_session: admin },
        payload: { visitIdleAllowance },
      });
    const visit = async () =>
      (
        await t.app.inject({ method: 'GET', url: '/api/visit', cookies: { pb_session: admin } })
      ).json().locations[0].plan;

    // 03:05 now: Mittens waits since 03:00, Socks is ready at 03:15 and Tiger at 04:05.
    // Mittens and Socks alone are within an allowance of 2: a person can go just before 03:15, and
    // is called just before Tiger is ready too, with 15 seconds to clear each of the other two.
    await allow(2);
    const merged = await visit();
    expect(merged.inForce.idleAllowance).toBe(2);
    expect(merged.next.canGoAt).toBe('2026-10-26T03:14:45.000Z');
    expect(merged.next.shouldGoAt).toBe('2026-10-26T04:04:30.000Z');
    expect(merged.next.printers.map((p: { name: string }) => p.name)).toEqual(['Mittens', 'Socks']);
    expect(merged.after).toBeNull();
    expect(merged.idleWithinAllowance).toEqual([]);

    await allow(3);
    const calm = await visit();
    expect(calm.next.canGoAt).toBe('2026-10-26T03:14:45.000Z');
    expect(calm.next.shouldGoAt).toBeNull();
    expect(calm.after).toEqual({
      canGoAt: '2026-10-26T04:05:00.000Z',
      shouldGoAt: null,
      printers: [
        { id: ids.Tiger, name: 'Tiger', readyAt: '2026-10-26T04:05:00.000Z', action: 'clear' },
      ],
    });
    expect(calm.idleWithinAllowance).toEqual([
      { id: ids.Mittens, name: 'Mittens', readyAt: '2026-10-26T03:00:00.000Z', action: 'check' },
    ]);
    await allow(0);
  });

  it('notes what the caller’s shortest clearing time would change', async () => {
    await t.createUser('biscuit', 'mrow-purr', ['viewer']);
    const biscuit = await t.login('biscuit', 'mrow-purr');
    const plan = async (clearMinS: number) => {
      await t.app.inject({
        method: 'PUT',
        url: '/api/settings/mine',
        cookies: { pb_session: biscuit },
        payload: { clearMinS, clearMaxS: 600 },
      });
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/visit',
        cookies: { pb_session: biscuit },
      });
      return response.json().locations[0].plan;
    };
    // 03:05 now: Mittens waits since 03:00 and Socks is ready at 03:15.
    const slow = await plan(300);
    expect(slow.clearMinS).toBe(300);
    expect(slow.next.canGoAt).toBe('2026-10-26T03:14:45.000Z');
    expect(slow.yours.canGoAt).toBe('2026-10-26T03:10:00.000Z');
    expect((await plan(0)).yours.canGoAt).toBe('2026-10-26T03:15:00.000Z');
  });

  it('calls nobody during a clearing hold, but still says when a person can go', async () => {
    const user = await t.accounts.findUserByUsername('socks');
    const by = { userId: user?.id ?? '', username: 'socks' };
    const visit = async () =>
      (
        await t.app.inject({ method: 'GET', url: '/api/visit', cookies: { pb_session: viewer } })
      ).json().locations[0].plan;
    const before = await visit();
    expect(before.next.shouldGoAt).not.toBeNull();
    await t.farm.setHold({ note: 'visitors on site', endsAt: null, by });
    const plan = await visit();
    expect(plan.onHold).toBe(true);
    expect(plan.next.canGoAt).toBe(before.next.canGoAt);
    expect(plan.next.shouldGoAt).toBeNull();
    expect(plan.after.shouldGoAt).toBeNull();
    await t.farm.endHold(by);
  });

  it('counts a print as ready once it has cooled, by the farm’s cooling time', async () => {
    const cooling = (coolingMin: number) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/farm',
        cookies: { pb_session: admin },
        payload: { coolingMin },
      });
    const socks = async () => {
      const response = await t.app.inject({
        method: 'GET',
        url: '/api/visit',
        cookies: { pb_session: viewer },
      });
      const body = response.json().locations[0].plan;
      const printers = [...(body.next?.printers ?? []), ...(body.after?.printers ?? [])];
      return { coolingMin: body.coolingMin, socks: printers.find((p) => p.name === 'Socks') };
    };
    // 03:05 now: Socks ends at 03:15.
    expect(await socks()).toMatchObject({
      coolingMin: 0,
      socks: { readyAt: '2026-10-26T03:15:00.000Z' },
    });
    expect((await cooling(15)).statusCode).toBe(200);
    expect(await socks()).toMatchObject({
      coolingMin: 15,
      socks: { readyAt: '2026-10-26T03:30:00.000Z' },
    });
    // A print that still runs is not cooling yet.
    expect(t.farm.view(ids.Socks as string)?.coolingUntil).toBeNull();
    await cooling(0);
  });
});
