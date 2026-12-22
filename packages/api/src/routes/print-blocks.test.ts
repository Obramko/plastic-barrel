import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
const sims: MoonrakerSim[] = [];
const ids: Record<string, string> = {};
const users: Record<string, string> = {};
let admin: string;
let operator: string;
let viewer: string;
let settingsOnly: string;
let farmId: string;
let rackId: string;

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Adds a printer behind its own simulator and waits until it is online. */
async function addPrinter(
  name: string,
  placement: { placeId: string; row: number; column: number } | null = null,
): Promise<MoonrakerSim> {
  const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  sims.push(sim);
  const created = await t.printers.create({
    adapter: 'moonraker',
    name,
    baseUrl: sim.url,
    apiKey: 'cat-key',
    placement,
  });
  ids[name] = created.id;
  await t.farm.reload(created.id);
  await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, `${name} online`);
  return sim;
}

/** Starts a print that ends `remainingS` from the fake clock's now. */
async function startPrint(sim: MoonrakerSim, name: string, remainingS: number): Promise<void> {
  await t.farm.clearNeedsCheck([ids[name] as string], { userId: null, via: 'web' });
  sim.setFileMetadata('laser-mouse.gcode', { estimated_time: remainingS + 60 });
  sim.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
    virtual_sdcard: { progress: 0.01 },
  });
  await waitFor(() => t.farm.view(ids[name] as string)?.remainingS === remainingS, `${name} ETA`);
}

const policy = {
  overrunMin: 0,
  preheatBeforeEndMin: 10,
  autoStartAfter: true,
  measurementsAllowed: false,
};
const nightly = {
  kind: 'weekly',
  stretches: [{ day: 1, from: '22:00', to: '07:00' }],
};

beforeAll(async () => {
  t = await createTestApp();
  users.whiskers = (await t.createUser('whiskers', 'purr-purr', ['admin'])).id;
  users.tiger = (await t.createUser('tiger', 'roar-roar', ['operator'])).id;
  users.socks = (await t.createUser('socks', 'meow-meow', ['viewer'])).id;
  users.nala = (await t.createUser('nala', 'purr-purr-purr', ['operator'])).id;
  await t.accounts.createRole('settings_only', {
    labels: { en: 'Settings only' },
    permissions: ['settings.manage', 'printers.view'],
  });
  await t.createUser('ginger', 'prrr-prrr', ['settings_only']);
  admin = await t.login('whiskers', 'purr-purr');
  operator = await t.login('tiger', 'roar-roar');
  viewer = await t.login('socks', 'meow-meow');
  settingsOnly = await t.login('ginger', 'prrr-prrr');
  farmId = (await t.locations.default()).id;
  rackId = (await t.places.create({ name: 'Cat tower', kind: 'rack', rows: 1, columns: 2 })).id;
  await addPrinter('Luna', { placeId: rackId, row: 0, column: 0 });
  await addPrinter('Mittens', { placeId: rackId, row: 0, column: 1 });
  await addPrinter('Tiger');
});

afterAll(async () => {
  await t?.close();
  await Promise.all(sims.map((sim) => sim.stop()));
});

const send = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  session: string,
  payload?: Record<string, unknown>,
) =>
  t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
const read = (session: string) => send('GET', '/api/print-blocks', session);
const create = (session: string, payload: Record<string, unknown>) =>
  send('POST', '/api/print-blocks', session, payload);
const change = (session: string, id: string, payload: Record<string, unknown>) =>
  send('PUT', `/api/print-blocks/${id}`, session, payload);
const lift = (session: string, id: string, payload?: Record<string, unknown>) =>
  send('DELETE', `/api/print-blocks/${id}`, session, payload);

/** Every open block is lifted so a test starts from a clear farm. */
async function liftAll(): Promise<void> {
  for (const block of (await read(admin)).json().blocks) await lift(admin, block.id);
}

const notificationsOf = async (user: string) =>
  (await t.notifications.list({ userId: users[user] as string, limit: 50, unreadOnly: false }))
    .map((n) => n.kind)
    .filter((kind) => kind.startsWith('print_block_'));

describe('print block routes', () => {
  it('creates a weekly block and reads the stretches for Tiger', async () => {
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'neighbours sleep',
      timing: nightly,
      policy,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().block).toEqual({
      id: expect.any(String),
      scope: { kind: 'farm' },
      note: 'neighbours sleep',
      timing: nightly,
      policy,
      announce: { recipients: 'nobody', groupChats: false },
      setById: users.whiskers,
      setBy: 'whiskers',
      createdAt: '2026-10-26T03:00:00.000Z',
    });
    expect(created.json().warnings).toEqual([]);
    const listed = await read(viewer);
    expect(listed.statusCode).toBe(200);
    expect(listed.json().blocks.map((b: { id: string }) => b.id)).toEqual([
      created.json().block.id,
    ]);
    const tiger = listed.json().printers.find((p: { id: string }) => p.id === ids.Tiger);
    // Monday 22:00 UTC to Tuesday 07:00, this week and next (the eight days end on Tuesday 03:00).
    expect(tiger).toEqual({
      id: ids.Tiger,
      name: 'Tiger',
      stretches: [
        {
          from: '2026-10-26T22:00:00.000Z',
          to: '2026-10-27T07:00:00.000Z',
          blockIds: [created.json().block.id],
          notes: ['neighbours sleep'],
          policy,
        },
        {
          from: '2026-11-02T22:00:00.000Z',
          to: '2026-11-03T07:00:00.000Z',
          blockIds: [created.json().block.id],
          notes: ['neighbours sleep'],
          policy,
        },
      ],
    });
    await liftAll();
  });

  it('a block on a place covers its printers only', async () => {
    const created = await create(admin, {
      scope: { kind: 'place', id: rackId },
      note: 'cabinet door is open',
      timing: { kind: 'once', until: null },
    });
    expect(created.statusCode).toBe(201);
    const covered = (await read(viewer)).json().printers.map((p: { name: string }) => p.name);
    expect(covered.sort()).toEqual(['Luna', 'Mittens']);
    // The start is resolved to now, and a policy left out means no overrun, pre-heat or start.
    expect(created.json().block.timing).toEqual({
      kind: 'once',
      from: '2026-10-26T03:00:00.000Z',
      until: null,
    });
    expect(created.json().block.policy).toEqual({
      overrunMin: 0,
      preheatBeforeEndMin: 0,
      autoStartAfter: false,
      measurementsAllowed: false,
    });
    await liftAll();
  });

  it('the creation answer names a running print that ends after the overrun', async () => {
    // 11 h 31 min from the fake 03:00 is 14:31: a minute past a 14:00 cut plus 30 minutes.
    await startPrint(sims[2] as MoonrakerSim, 'Tiger', 11 * 3600 + 31 * 60);
    const cutPolicy = { ...policy, overrunMin: 30, preheatBeforeEndMin: 0, autoStartAfter: false };
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'planned power cut',
      timing: { kind: 'once', from: '2026-10-26T14:00:00Z', until: '2026-10-26T16:00:00Z' },
      policy: cutPolicy,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().warnings).toEqual([
      {
        printerId: ids.Tiger,
        printerName: 'Tiger',
        blockId: created.json().block.id,
        note: 'planned power cut',
        endsAt: '2026-10-26T14:31:00.000Z',
        limit: '2026-10-26T14:30:00.000Z',
      },
    ]);
    // A cut that starts a minute later leaves room: the same print ends in time.
    const roomy = await change(admin, created.json().block.id, {
      timing: { kind: 'once', from: '2026-10-26T14:01:00Z', until: '2026-10-26T16:00:00Z' },
    });
    expect(roomy.json().warnings).toEqual([]);
    await liftAll();
  });

  it("a manual printer's print is named too", async () => {
    await t.farm.setMode(ids.Tiger as string, 'manual');
    const created = await create(admin, {
      scope: { kind: 'printer', id: ids.Tiger },
      note: 'moving Tiger',
      timing: { kind: 'once', from: '2026-10-26T14:00:00Z', until: null },
    });
    expect(created.json().warnings.map((w: { printerName: string }) => w.printerName)).toEqual([
      'Tiger',
    ]);
    await t.farm.setMode(ids.Tiger as string, 'auto');
    await liftAll();
  });

  it('lifting announces to the chosen recipients and to nobody else', async () => {
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'neighbours sleep',
      timing: nightly,
    });
    const id = created.json().block.id;
    expect(await notificationsOf('tiger')).toEqual([]);
    const lifted = await lift(admin, id, {
      announce: { recipients: { userIds: [users.tiger as string] }, groupChats: false },
    });
    expect(lifted.statusCode).toBe(204);
    expect(await notificationsOf('tiger')).toEqual(['print_block_lifted']);
    expect(await notificationsOf('whiskers')).toEqual([]);
    const heard = (
      await t.notifications.list({ userId: users.tiger as string, limit: 50, unreadOnly: false })
    ).find((n) => n.kind === 'print_block_lifted');
    expect(heard).toMatchObject({ reason: 'neighbours sleep', toGroupChats: false });
    expect((await read(admin)).json().blocks).toEqual([]);
  });

  it("a block's notification says set by whiskers: cleaning day", async () => {
    const tell = { recipients: { userIds: [users.tiger as string] }, groupChats: false };
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'cleaning day',
      timing: nightly,
      announce: tell,
    });
    await lift(admin, created.json().block.id, { announce: tell });
    // Both are raised at the same instant of the test clock, and the list breaks that tie by a
    // random id, so they are put in order of kind here.
    const heard = (
      await t.notifications.list({ userId: users.tiger as string, limit: 50, unreadOnly: false })
    )
      .filter((n) => n.reason === 'cleaning day')
      .sort((a, b) => a.kind.localeCompare(b.kind));
    expect(heard.map(({ kind, reason, hold }) => ({ kind, reason, hold }))).toEqual([
      {
        kind: 'print_block_lifted',
        reason: 'cleaning day',
        hold: { by: 'whiskers', note: 'cleaning day', endsAt: null },
      },
      {
        kind: 'print_block_set',
        reason: 'cleaning day',
        hold: { by: 'whiskers', note: 'cleaning day', endsAt: null },
      },
    ]);
  });

  it('announces a new block to the admins, and a change to the people at the location', async () => {
    await t.schedules.setPersonSchedule(
      users.nala as string,
      farmId,
      [{ day: 2, from: '08:00', to: '16:00' }],
      t.clock.now(),
    );
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'planned power cut',
      timing: nightly,
      announce: { recipients: 'admins', groupChats: true },
    });
    expect(await notificationsOf('whiskers')).toEqual(['print_block_set']);
    expect(await notificationsOf('nala')).toEqual([]);
    const changed = await change(admin, created.json().block.id, {
      note: 'planned power cut, batteries ready',
      announce: { recipients: 'location', groupChats: false },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().block).toMatchObject({
      note: 'planned power cut, batteries ready',
      announce: { recipients: 'location', groupChats: false },
    });
    expect(await notificationsOf('nala')).toEqual(['print_block_changed']);
    expect(await notificationsOf('tiger')).not.toContain('print_block_changed');
    await liftAll();
  });

  it('says which location a block covers, for the group chats, and none for the whole farm', async () => {
    const announce = { recipients: 'nobody', groupChats: true };
    const timing = { kind: 'once', until: null };
    await create(admin, {
      scope: { kind: 'place', id: rackId },
      note: 'cat asleep on the rack',
      timing,
      announce,
    });
    await create(admin, { scope: { kind: 'farm' }, note: 'vet visit', timing, announce });
    // Nobody but the group chats is told, so the list is read as an extension reads it.
    const raised = await t.notifications.list({
      userId: users.whiskers as string,
      limit: 50,
      unreadOnly: false,
      everyone: true,
    });
    const about = (reason: string) => raised.find((n) => n.reason === reason)?.locationIds;
    expect(about('cat asleep on the rack')).toEqual([farmId]);
    expect(about('vet visit')).toBeNull();
    await liftAll();
  });

  it('announces to the people on shift while the window lasts, not to those who are off', async () => {
    // Nala is in on Tuesday from 08:00, after the night block ends at 07:00; Tiger works Tuesday 06:00 to 10:00.
    await t.schedules.setPersonSchedule(
      users.tiger as string,
      farmId,
      [{ day: 2, from: '06:00', to: '10:00' }],
      t.clock.now(),
    );
    await create(admin, {
      scope: { kind: 'farm' },
      note: 'neighbours sleep',
      timing: nightly,
      announce: { recipients: 'on_shift', groupChats: false },
    });
    expect(await notificationsOf('tiger')).toContain('print_block_set');
    expect((await notificationsOf('nala')).filter((k) => k === 'print_block_set')).toEqual([]);
    await liftAll();
  });

  it('sends no notification when nobody is to hear of it', async () => {
    const before = (
      await t.notifications.list({
        userId: users.whiskers as string,
        limit: 50,
        unreadOnly: false,
      })
    ).length;
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'quiet change',
      timing: nightly,
    });
    await lift(admin, created.json().block.id);
    const after = (
      await t.notifications.list({
        userId: users.whiskers as string,
        limit: 50,
        unreadOnly: false,
      })
    ).length;
    expect(after).toBe(before);
  });

  it('a weekly block needs blocks.manage, not settings.manage', async () => {
    const body = { scope: { kind: 'farm' }, note: 'neighbours sleep', timing: nightly };
    expect((await create(settingsOnly, body)).statusCode).toBe(403);
    expect((await create(operator, body)).statusCode).toBe(403);
    const created = await create(admin, body);
    const id = created.json().block.id;
    expect((await change(settingsOnly, id, { note: 'x' })).statusCode).toBe(403);
    expect((await lift(settingsOnly, id)).statusCode).toBe(403);
    await liftAll();
  });

  it('leaves a blocked printer out of the next visit until the block is lifted', async () => {
    const visit = async () =>
      (await send('GET', '/api/visit', viewer)).json().locations[0].plan as {
        blocked: Array<{ name: string }>;
        next: { printers: Array<{ name: string }> } | null;
      };
    expect((await visit()).blocked).toEqual([]);
    const created = await create(admin, {
      scope: { kind: 'printer', id: ids.Mittens },
      note: 'moving Mittens',
      timing: { kind: 'once', until: null },
    });
    const blocked = await visit();
    expect(blocked.blocked.map((p) => p.name)).toEqual(['Mittens']);
    expect(blocked.next?.printers.map((p) => p.name)).not.toContain('Mittens');
    await lift(admin, created.json().block.id);
    expect((await visit()).blocked).toEqual([]);
  });

  it('with the print blocks feature off a block holds nothing back and is kept', async () => {
    await liftAll();
    const visit = async () =>
      (await send('GET', '/api/visit', viewer)).json().locations[0].plan as {
        blocked: Array<{ name: string }>;
      };
    const created = await create(admin, {
      scope: { kind: 'printer', id: ids.Mittens },
      note: 'moving Mittens',
      timing: { kind: 'once', until: null },
    });
    const put = (value: 'on' | 'off') =>
      send('PUT', '/api/settings/farm', admin, { printBlocksFeature: value });
    const settle = async (count: number) => {
      for (let i = 0; i < 300 && (await visit()).blocked.length !== count; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    expect((await put('off')).statusCode).toBe(200);
    await settle(0);
    expect((await visit()).blocked).toEqual([]);
    const off = (await read(admin)).json();
    expect(off.blocks.map((b: { id: string }) => b.id)).toEqual([created.json().block.id]);
    expect(off.printers).toEqual([]);
    expect((await put('on')).statusCode).toBe(200);
    await settle(1);
    expect((await visit()).blocked.map((p) => p.name)).toEqual(['Mittens']);
    await liftAll();
  });

  it('with the feature off a place with a block is deleted and its block lifted', async () => {
    await liftAll();
    const shed = (await t.places.create({ name: 'Cat shed', kind: 'table', rows: 1, columns: 1 }))
      .id;
    const created = await create(admin, {
      scope: { kind: 'place', id: shed },
      note: 'cleaning the shed',
      timing: { kind: 'once', until: null },
    });
    expect(created.statusCode).toBe(201);
    expect((await send('DELETE', `/api/places/${shed}`, admin)).statusCode).toBe(409);
    await send('PUT', '/api/settings/farm', admin, { printBlocksFeature: 'off' });
    expect((await send('DELETE', `/api/places/${shed}`, admin)).statusCode).toBe(204);
    expect((await read(admin)).json().blocks).toEqual([]);
    await send('PUT', '/api/settings/farm', admin, { printBlocksFeature: 'on' });
  });

  it('shows blocks to anyone who sees printers and to nobody else', async () => {
    expect((await read(operator)).statusCode).toBe(200);
    await t.createUser('stray', 'hiss-hiss', []);
    expect((await read(await t.login('stray', 'hiss-hiss'))).statusCode).toBe(403);
  });

  it('refuses a scope target that does not exist', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    for (const scope of [
      { kind: 'location', id: unknown },
      { kind: 'place', id: unknown },
      { kind: 'printer', id: unknown },
    ]) {
      const refused = await create(admin, {
        scope,
        note: 'moving Tiger',
        timing: { kind: 'once', until: null },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().code).toBe('unknown_block_target');
    }
    const moved = await create(admin, {
      scope: { kind: 'farm' },
      note: 'x',
      timing: { kind: 'once', until: null },
    });
    const refused = await change(admin, moved.json().block.id, {
      scope: { kind: 'printer', id: unknown },
    });
    expect(refused.json().code).toBe('unknown_block_target');
    await liftAll();
  });

  it.each([
    ['a weekday of 8', { kind: 'weekly', stretches: [{ day: 8, from: '22:00', to: '07:00' }] }],
    ['a weekday of 0', { kind: 'weekly', stretches: [{ day: 0, from: '22:00', to: '07:00' }] }],
    ['a time of 25:00', { kind: 'weekly', stretches: [{ day: 1, from: '25:00', to: '07:00' }] }],
    [
      'a time without minutes',
      { kind: 'weekly', stretches: [{ day: 1, from: '22', to: '07:00' }] },
    ],
    ['no stretches', { kind: 'weekly', stretches: [] }],
    [
      'an end before the start',
      { kind: 'once', from: '2026-10-26T16:00:00Z', until: '2026-10-26T14:00:00Z' },
    ],
    ['an end in the past', { kind: 'once', until: '2026-10-26T02:00:00Z' }],
  ])('refuses %s with 400', async (_what, timing) => {
    const refused = await create(admin, { scope: { kind: 'farm' }, note: 'x', timing });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().code).toBe('invalid_request');
  });

  it('refuses an empty note and a farm scope with a target', async () => {
    const timing = { kind: 'once', until: null };
    expect((await create(admin, { scope: { kind: 'farm' }, note: '  ', timing })).statusCode).toBe(
      400,
    );
    expect(
      (await create(admin, { scope: { kind: 'location', id: undefined }, note: 'x', timing }))
        .statusCode,
    ).toBe(400);
  });

  /**
   * How the print block notifications about a block closed, by kind; the fake clock gives them one
   * time, so their order is not theirs to keep.
   */
  async function blockNotices(blockId: string) {
    const listed: Array<{ kind: string; blockId: string | null; closedReason: string | null }> = (
      await send('GET', '/api/notifications?limit=100', admin)
    ).json();
    return Object.fromEntries(
      listed.filter((n) => n.blockId === blockId).map((n) => [n.kind, n.closedReason]),
    );
  }

  it("closes the set and changed notifications of a lifted block, and keeps another block's open", async () => {
    const toAdmins = { recipients: 'admins', groupChats: false };
    const night = (
      await create(admin, {
        scope: { kind: 'farm' },
        note: 'neighbours sleep',
        timing: nightly,
        policy,
        announce: toAdmins,
      })
    ).json().block.id;
    const cut = (
      await create(admin, {
        scope: { kind: 'farm' },
        note: 'planned power cut',
        timing: { kind: 'once', until: null },
        policy,
        announce: toAdmins,
      })
    ).json().block.id;
    await change(admin, night, { note: 'neighbours sleep', announce: toAdmins });
    await lift(admin, night, { announce: toAdmins });
    expect(await blockNotices(night)).toEqual({
      print_block_set: 'block_ended',
      print_block_changed: 'block_ended',
      print_block_lifted: null,
    });
    expect(await blockNotices(cut)).toEqual({ print_block_set: null });
    await liftAll();
  });

  it('closes the notifications of a one-off block once it runs out', async () => {
    const before = t.clock.now();
    const cut = (
      await create(admin, {
        scope: { kind: 'farm' },
        note: 'planned power cut',
        timing: { kind: 'once', until: new Date(before.getTime() + 3_600_000).toISOString() },
        policy,
        announce: { recipients: 'admins', groupChats: false },
      })
    ).json().block.id;
    expect(await blockNotices(cut)).toEqual({ print_block_set: null });
    t.clock.advance(2 * 3_600_000);
    await t.farm.settleBlocks();
    expect(await blockNotices(cut)).toEqual({ print_block_set: 'block_ended' });
    t.clock.set(before);
    await liftAll();
  });

  it('answers 404 for a block that is gone, lifted blocks included', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await change(admin, unknown, { note: 'x' })).json().code).toBe('block_not_found');
    const gone = await lift(admin, unknown);
    expect(gone.statusCode).toBe(404);
    const created = await create(admin, {
      scope: { kind: 'farm' },
      note: 'x',
      timing: { kind: 'once', until: null },
    });
    const id = created.json().block.id;
    expect((await lift(admin, id)).statusCode).toBe(204);
    expect((await lift(admin, id)).statusCode).toBe(404);
    expect((await change(admin, id, { note: 'y' })).statusCode).toBe(404);
  });
});
