import type { LoggedDecision } from '@plastic-barrel/core';
import { seedCatalog } from '@plastic-barrel/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

/**
 * The shadow comparison of one printer (M3 plan Task 7.6a, item 5): each decision the scheduler
 * made in shadow mode next to the start that followed it, from the decision log and the print runs.
 */
describe('GET /api/printers/:id/shadow-comparison', () => {
  let t: TestApp;
  let admin: string;
  let viewer: string;
  let luna: string;
  let plates: { handles: string; clips: string; mice: string };
  let names: Record<string, string>;
  let tabby: string;

  const at = (time: string) => new Date(`2026-11-13T${time}Z`);
  const get = (url: string, session = viewer) =>
    t.app.inject({ method: 'GET', url, cookies: { pb_session: session } });

  function entry(changes: Partial<LoggedDecision>): LoggedDecision {
    return {
      printerId: luna,
      decidedAt: at('10:00:00'),
      mode: 'shadow',
      kind: 'start',
      reason: 'priority',
      plateId: plates.handles,
      versionId: null,
      orderId: null,
      heatAt: at('10:10:00'),
      printAt: at('10:20:00'),
      endsAt: at('14:00:00'),
      awaitsConfirmation: false,
      explanation: [],
      ...changes,
    };
  }
  const nothing = { plateId: null, heatAt: null, printAt: null, endsAt: null };

  beforeAll(async () => {
    t = await createTestApp();
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    admin = await t.login('whiskers', 'purr-purr');
    tabby = (await t.createUser('tabby', 'purr-purr', ['viewer'])).id;
    viewer = await t.login('tabby', 'purr-purr');
    const seeded = await seedCatalog(t.database.db, t.files);
    plates = seeded.plates;
    luna = (
      await t.printers.create({
        adapter: 'moonraker',
        name: 'Luna',
        baseUrl: 'http://luna.local',
        apiKey: null,
      })
    ).id;
    const version = async (plateId: string) =>
      (await t.plates.get(plateId))?.versions[0]?.id as string;
    names = Object.fromEntries(
      await Promise.all(
        Object.values(plates).map(async (id) => [id, (await t.plates.get(id))?.name as string]),
      ),
    );
    await t.decisionLog.append([
      // 08:00 the handles; Tabby starts them at 08:20.
      entry({ decidedAt: at('08:00:00'), heatAt: at('08:05:00') }),
      entry({ ...nothing, decidedAt: at('08:21:00'), kind: 'none', reason: 'busy' }),
      // 12:00 the clips; someone starts the mice at the printer at 12:10.
      entry({ decidedAt: at('12:00:00'), plateId: plates.clips }),
      entry({ ...nothing, decidedAt: at('12:11:00'), kind: 'none', reason: 'busy' }),
      // 15:00 it would wait; Tabby starts the clips at 15:30.
      entry({ ...nothing, decidedAt: at('15:00:00'), kind: 'wait', reason: 'no_demand' }),
      entry({ ...nothing, decidedAt: at('15:31:00'), kind: 'none', reason: 'busy' }),
      // 19:00 the handles; nobody starts anything before the printer goes offline.
      entry({ decidedAt: at('19:00:00'), heatAt: at('19:00:00') }),
      entry({ ...nothing, decidedAt: at('22:00:00'), kind: 'none', reason: 'offline' }),
    ]);
    await t.decisionLog.appendPick({
      printerId: luna,
      pickedAt: at('08:10:00'),
      by: { userId: tabby, username: 'tabby' },
      kind: 'confirm',
      plateId: plates.handles,
      schedulerPlateId: plates.handles,
      matched: true,
    });
    for (const [time, plateId, startedBy, source] of [
      ['08:20:00', plates.handles, tabby, 'manager'],
      ['12:10:00', plates.mice, null, 'printer'],
      ['15:30:00', plates.clips, tabby, 'manager'],
    ] as const) {
      await t.runs.create({
        printerId: luna,
        printerName: 'Luna',
        versionId: await version(plateId),
        source,
        startedBy,
        path: null,
        state: 'printing',
        yields: {},
        allocation: [],
        slots: [],
        overrides: { block: null, overBudget: false },
        at: at(time),
        ended: { outcome: 'complete', at: at(time) },
      });
    }
  });

  afterAll(async () => {
    await t?.close();
  });

  it('pairs each decision with the start that followed it, newest first', async () => {
    const response = await get(`/api/printers/${luna}/shadow-comparison`);
    expect(response.statusCode).toBe(200);
    const { rows } = response.json();
    expect(
      rows.map((row: { decidedAt: string; match: string }) => [row.decidedAt, row.match]),
    ).toEqual([
      [at('19:00:00').toISOString(), 'nothing_started'],
      [at('15:00:00').toISOString(), 'would_wait'],
      [at('12:00:00').toISOString(), 'other'],
      [at('08:00:00').toISOString(), 'same'],
    ]);
    expect(rows[3]).toEqual({
      decidedAt: at('08:00:00').toISOString(),
      scheduler: {
        kind: 'start',
        reason: 'priority',
        plateId: plates.handles,
        plateName: names[plates.handles],
        heatAt: at('08:05:00').toISOString(),
      },
      started: {
        runId: expect.any(String),
        at: at('08:20:00').toISOString(),
        plateId: plates.handles,
        plateName: names[plates.handles],
        source: 'manager',
        startedBy: { userId: tabby, username: 'tabby' },
      },
      match: 'same',
      picks: [
        {
          pickedAt: at('08:10:00').toISOString(),
          kind: 'confirm',
          by: { userId: tabby, username: 'tabby' },
          plateId: plates.handles,
          matched: true,
        },
      ],
    });
    expect(rows[2].started).toMatchObject({
      plateName: names[plates.mice],
      source: 'printer',
      startedBy: null,
    });
    expect(rows[1].scheduler).toMatchObject({ kind: 'wait', reason: 'no_demand', plateId: null });
    expect(rows[0].started).toBeNull();
  });

  it('takes a range and a limit on the decisions', async () => {
    const ranged = await get(
      `/api/printers/${luna}/shadow-comparison?from=${at('11:00:00').toISOString()}&to=${at('16:00:00').toISOString()}`,
    );
    expect(ranged.json().rows.map((row: { match: string }) => row.match)).toEqual([
      'would_wait',
      'other',
    ]);
    const limited = await get(`/api/printers/${luna}/shadow-comparison?limit=1`);
    expect(limited.json().rows.map((row: { match: string }) => row.match)).toEqual([
      'nothing_started',
    ]);
  });

  it('answers 404 for no such printer and needs printers.view', async () => {
    const missing = await get(
      '/api/printers/00000000-0000-4000-8000-000000000000/shadow-comparison',
      admin,
    );
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('printer_not_found');
    await t.createUser('stray', 'purr-purr', []);
    const stray = await t.login('stray', 'purr-purr');
    expect((await get(`/api/printers/${luna}/shadow-comparison`, stray)).statusCode).toBe(403);
  });
});
