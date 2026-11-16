import { seedCatalog } from '@plastic-barrel/db/testing';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './test-app.ts';

/**
 * The scheduler loop on a running app (M3 plan Task 7.3): in the mode `shadow` it decides on the
 * farm's data and records what it would do, and nothing reaches the printer.
 */
describe('the scheduler loop in shadow mode', () => {
  let t: TestApp;
  let sim: MoonrakerSim;
  let admin: string;
  let viewer: string;
  let mittens: string;

  /** What the printer was asked to do that changes it: G-code, a print start, an upload. */
  const writes = () => ({
    scripts: [...sim.sentScripts],
    starts: [...sim.printStarts],
    calls: sim.received
      .map((call) => call.method)
      .filter((method) => /gcode|print\.start|print\.resume|upload/.test(method)),
    uploads: sim.httpRequests.filter((request) => request.includes('upload')),
  });
  const counts = async () => ({
    runs: Number(
      (await sql<{ n: string }>`select count(*) as n from print_runs`.execute(t.database.db))
        .rows[0]?.n,
    ),
    notifications: Number(
      (await sql<{ n: string }>`select count(*) as n from notifications`.execute(t.database.db))
        .rows[0]?.n,
    ),
  });

  // The waits below may take 90 s together under load, far over the default 10 s of a hook.
  beforeAll(async () => {
    t = await createTestApp();
    sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    admin = await t.login('whiskers', 'purr-purr');
    await t.createUser('tabby', 'purr-purr', ['viewer']);
    viewer = await t.login('tabby', 'purr-purr');
    const seeded = await seedCatalog(t.database.db, t.files);
    await t.orders.create(
      {
        name: 'Wand handles',
        priority: 1,
        deadline: null,
        target: { kind: 'part', partId: seeded.parts.handle, count: 8 },
        batchSize: 8,
        parts: [],
      },
      { userId: null },
    );
    mittens = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Mittens',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      })
    ).id;
    await t.farm.reload(mittens);
    await t.queues.setServing(mittens, [(await t.queues.top()).id]);
    // Her first connection latches a check; a person has looked at her since.
    const view = () => t.farm.views().find((candidate) => candidate.id === mittens);
    await vi.waitFor(() => expect(view()?.needsCheck?.reason).toBe('first_connection'), {
      timeout: 30_000,
    });
    await t.farm.clearNeedsCheck([mittens], { userId: null, via: 'web' });
    // The farm brings her service files up to date after she connects; let that settle first.
    let seen = -1;
    await vi.waitFor(
      async () => {
        const now = sim.httpRequests.length;
        const quiet = now === seen;
        seen = now;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(quiet).toBe(true);
      },
      { timeout: 60_000, interval: 100 },
    );
  }, 120_000);

  afterAll(async () => {
    await t?.close();
    await sim?.stop();
  });

  it('is off by default: it records nothing', async () => {
    await t.schedulerLoop.poke({ kind: 'tick' });
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/scheduler/decision-log',
      cookies: { pb_session: admin },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().entries).toEqual([]);
  });

  it('in shadow mode it records decisions and nothing reaches the printer', async () => {
    const switched = { writes: writes(), counts: await counts() };
    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { schedulerMode: 'shadow' },
    });
    expect(saved.statusCode).toBe(200);
    await t.schedulerLoop.poke({ kind: 'settings_changed' });
    // A person switched the mode, and that alone is announced (scheduler switch spec 7.3, 9.3);
    // what the scheduler does from here on in shadow mode is what this test watches.
    expect(await counts()).toEqual({
      ...switched.counts,
      notifications: switched.counts.notifications + 1,
    });
    const before = { writes: writes(), counts: await counts() };
    await t.schedulerLoop.poke({ kind: 'plate_cleared', printerId: mittens });
    t.clock.advance(60 * 60_000);
    await t.schedulerLoop.poke({ kind: 'tick' });

    expect(t.schedulerLoop.decisions().has(mittens)).toBe(true);
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/scheduler/decision-log?printerId=${mittens}`,
      cookies: { pb_session: viewer },
    });
    expect(response.statusCode).toBe(200);
    const [entry] = response.json().entries;
    expect(entry).toMatchObject({ printerId: mittens, mode: 'shadow' });
    expect(['start', 'wait', 'measure']).toContain(entry.kind);

    expect(writes()).toEqual(before.writes);
    expect(await counts()).toEqual(before.counts);
  });

  it('turning it off drops the reservations and records the stop', async () => {
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: admin },
      payload: { schedulerMode: 'off' },
    });
    await t.schedulerLoop.poke({ kind: 'settings_changed' });
    const reservations = await sql`select * from scheduler_reservations`.execute(t.database.db);
    expect(reservations.rows).toEqual([]);
    const response = await t.app.inject({
      method: 'GET',
      url: `/api/scheduler/decision-log?printerId=${mittens}&limit=1`,
      cookies: { pb_session: admin },
    });
    expect(response.json().entries).toEqual([
      expect.objectContaining({ mode: 'off', kind: 'none', reason: 'off' }),
    ]);
  });

  it('the log needs printers.view', async () => {
    await t.createUser('stray', 'purr-purr', []);
    const stray = await t.login('stray', 'purr-purr');
    const response = await t.app.inject({
      method: 'GET',
      url: '/api/scheduler/decision-log',
      cookies: { pb_session: stray },
    });
    expect(response.statusCode).toBe(403);
  });
});
