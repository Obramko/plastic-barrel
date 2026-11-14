import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let sim: MoonrakerSim;
let lunaId: string;
let extensionToken: string;
let farmId: string;
const sessions: Record<string, string> = {};
const userIds: Record<string, string> = {};

// The clock stands at Monday 2026-10-26T03:00:00Z and the farm's zone is UTC.
const START = new Date('2026-10-26T03:00:00Z');
const at = (min: number) => new Date(START.getTime() + min * 60_000);
const monday = (from: string, to: string) => [{ day: 1, from, to }];

interface Notice {
  address: string;
  workAt: string;
  visit: { at: string; printers: Array<{ name: string; action: string }> } | null;
  waiting: Array<{ name: string }>;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function link(username: string, address: string, chatKind: 'private' | 'group') {
  const created = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: sessions[username] as string },
    payload: { channel: 'telegram' },
  });
  const redeemed = await t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extensionToken}` },
    payload: { channel: 'telegram', address, code: created.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

/** Sets the schedule through the API, so presence is announced and the stored inputs are dropped. */
async function schedule(username: string, weekly: object[]) {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/schedules/me/${farmId}`,
    cookies: { pb_session: sessions[username] as string },
    payload: { weekly },
  });
  expect(response.statusCode).toBe(200);
}

async function settings(username: string, scope: 'mine' | 'farm', payload: object) {
  const response = await t.app.inject({
    method: 'PUT',
    url: `/api/settings/${scope}`,
    cookies: { pb_session: sessions[username] as string },
    payload,
  });
  expect(response.statusCode).toBe(200);
}

async function notices(): Promise<Notice[]> {
  const response = await t.app.inject({
    method: 'GET',
    url: '/api/channel-links/visit-notices?channel=telegram',
    headers: { authorization: `Bearer ${extensionToken}` },
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as Notice[]).sort((a, b) => a.address.localeCompare(b.address));
}

async function addresses(): Promise<string[]> {
  return (await notices()).map((notice) => notice.address);
}

beforeAll(async () => {
  t = await createTestApp();
  for (const [username, password, role] of [
    ['whiskers', 'purr-purr', 'admin'],
    ['tiger', 'roar-roar', 'operator'],
    ['nala', 'purr-purr-purr', 'operator'],
  ] as const) {
    userIds[username] = (await t.createUser(username, password, [role])).id;
    sessions[username] = await t.login(username, password);
  }
  farmId = (await t.locations.list())[0]?.id ?? '';
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: sessions.whiskers as string },
    payload: { name: 'telegram', permissions: ['channels.link'] },
  });
  extensionToken = token.json().token;
  await link('tiger', '7001', 'private');
  await link('nala', '7002', 'private');
  await link('whiskers', '-7003', 'group');
  // Tiger works the night until 03:30; Nala comes at 08:00.
  await schedule('tiger', monday('01:00', '03:30'));
  await schedule('nala', monday('08:00', '16:00'));
  sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
  const luna = await t.printers.create({
    adapter: 'moonraker',
    name: 'Luna',
    baseUrl: sim.url,
    apiKey: 'cat-key',
  });
  lunaId = luna.id;
  await t.farm.reload(lunaId);
  await waitFor(() => t.farm.view(lunaId)?.needsCheck !== null, 'Luna online');
});

afterAll(async () => {
  await t?.close();
  await sim?.stop();
});

describe('the next visit after work at the printers (spec 4.8.10)', () => {
  it('lists nothing when nothing prints or waits after the last visit', async () => {
    await t.farm.clearNeedsCheck([lunaId], { userId: null, via: 'web' });
    t.clock.set(at(15));
    expect(await notices()).toEqual([]);
  });

  it('tells the group chats and the people on shift of the next shift’s visit after a print starts', async () => {
    t.clock.set(at(20));
    // Luna starts at 03:20 and ends at 04:20, after Tiger left: Nala's shift clears it at 08:00.
    sim.setFileMetadata('laser-mouse.gcode', { estimated_time: 3660 });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(lunaId)?.remainingS === 3600, 'Luna ETA');
    expect(t.farm.lastWorkAt(farmId)).toEqual(at(20));
    t.clock.set(at(34));
    expect(await notices()).toEqual([]);
    t.clock.set(at(35));
    const due = await notices();
    expect(due.map((notice) => notice.address)).toEqual(['-7003', '7001']);
    expect(due[1]).toMatchObject({
      workAt: at(20).toISOString(),
      visit: {
        at: '2026-10-26T08:00:00.000Z',
        printers: [{ name: 'Luna', action: 'clear' }],
      },
      waiting: [{ name: 'Luna' }],
    });
  });

  it('times a private chat with its user’s own delay', async () => {
    await settings('tiger', 'mine', { visitNoticeDelayMin: 5 });
    t.clock.set(at(25));
    expect(await addresses()).toEqual(['7001']);
  });

  it('lists nothing for a delay of 0', async () => {
    await settings('tiger', 'mine', { visitNoticeDelayMin: 0 });
    t.clock.set(at(40));
    expect(await addresses()).toEqual(['-7003']);
    await settings('whiskers', 'farm', { visitNoticeDelayMin: 0 });
    expect(await addresses()).toEqual([]);
    await settings('whiskers', 'farm', { visitNoticeDelayMin: 15 });
    await settings('tiger', 'mine', { visitNoticeDelayMin: null });
  });

  it('names the printers that will wait when no visit is planned', async () => {
    await schedule('nala', []);
    expect(await notices()).toEqual([
      expect.objectContaining({
        address: '-7003',
        visit: null,
        waiting: [{ id: lunaId, name: 'Luna' }],
      }),
      expect.objectContaining({ address: '7001', visit: null }),
    ]);
  });

  it('lists nothing during a clearing hold', async () => {
    const by = { userId: userIds.whiskers as string, username: 'whiskers' };
    await t.farm.setHold({ note: 'visitors on site', endsAt: at(120), by });
    expect(await notices()).toEqual([]);
    await t.farm.endHold(by);
    expect(await addresses()).toEqual(['-7003', '7001']);
  });
});
