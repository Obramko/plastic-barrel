import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test-app.ts';

let t: TestApp;
let mittens: string;
let socks: string;
let whiskers: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('mittens', 'meow-meow', ['operator']);
  await t.createUser('socks', 'purr-purr', ['viewer']);
  mittens = await t.login('mittens', 'meow-meow');
  socks = await t.login('socks', 'purr-purr');
  await t.createUser('whiskers', 'boss-boss', ['admin']);
  whiskers = await t.login('whiskers', 'boss-boss');
});

afterAll(async () => {
  await t?.close();
});

beforeEach(async () => {
  await t.notifications.deleteAll();
});

const at = (minute: number) => new Date(Date.UTC(2026, 9, 26, 1, minute));

async function add(printerName: string, minute: number) {
  return t.notifications.add({
    kind: 'print_finished',
    printerId: null,
    printerName,
    reason: null,
    createdAt: at(minute),
  });
}

const list = (session: string, query = '') =>
  t.app.inject({
    method: 'GET',
    url: `/api/notifications${query}`,
    cookies: { pb_session: session },
  });
const unreadCount = async (session: string) =>
  (
    await t.app.inject({
      method: 'GET',
      url: '/api/notifications/unread-count',
      cookies: { pb_session: session },
    })
  ).json().count;
const markRead = (session: string, ids: string[]) =>
  t.app.inject({
    method: 'POST',
    url: '/api/notifications/read',
    cookies: { pb_session: session },
    payload: { ids },
  });

const names = (response: { json(): Array<{ printerName: string }> }) =>
  response.json().map((n) => n.printerName);

describe('notifications API', () => {
  it('returns when and why a notification closed, and leaves it out of the unread ones', async () => {
    const open = await add('Snowball', 1);
    const closed = await add('Tiger', 2);
    await t.notifications.close([closed.id], 'plate_cleared', at(30));
    const all = (await list(mittens)).json() as Array<{
      id: string;
      closedAt: string | null;
      closedReason: string | null;
    }>;
    expect(all.find((n) => n.id === open.id)).toMatchObject({ closedAt: null, closedReason: null });
    expect(all.find((n) => n.id === closed.id)).toMatchObject({
      closedAt: at(30).toISOString(),
      closedReason: 'plate_cleared',
    });
    expect(names(await list(mittens, '?unread=true'))).toEqual(['Snowball']);
    expect(await unreadCount(mittens)).toBe(1);
  });

  it('returns the bed numbers of a warning and null for other kinds', async () => {
    await add('Luna', 1);
    await t.notifications.add({
      kind: 'printer_warning',
      printerId: null,
      printerName: 'Mittens',
      reason: 'bed_out_of_level',
      bed: { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 },
      createdAt: at(2),
    });
    const body = (await list(mittens)).json();
    expect(body.map((n: { bed: unknown }) => n.bed)).toEqual([
      { kind: 'controlled', deviationMm: 0.67, limitMm: 0.5 },
      null,
    ]);
  });

  it('keeps read state per person', async () => {
    const tiger = await add('Tiger', 1);
    await add('Luna', 2);
    expect((await markRead(mittens, [tiger.id])).statusCode).toBe(204);

    expect(names(await list(mittens, '?unread=true'))).toEqual(['Luna']);
    expect(names(await list(socks, '?unread=true'))).toEqual(['Luna', 'Tiger']);
    expect(await unreadCount(mittens)).toBe(1);
    expect(await unreadCount(socks)).toBe(2);
    const mine = (await list(mittens)).json();
    expect(
      mine.map((n: { printerName: string; readAt: string | null }) => [n.printerName, n.readAt]),
    ).toEqual([
      ['Luna', null],
      ['Tiger', t.clock.now().toISOString()],
    ]);
  });

  it('pages back from a notification, so every unread one can be fetched', async () => {
    for (let minute = 0; minute < 5; minute++) await add(`Cat ${minute}`, minute);
    const first = (await list(socks, '?unread=true&limit=2')).json();
    expect(first.map((n: { printerName: string }) => n.printerName)).toEqual(['Cat 4', 'Cat 3']);
    const second = await list(socks, `?unread=true&limit=2&before=${first[1].id}`);
    expect(names(second)).toEqual(['Cat 2', 'Cat 1']);
  });

  it('GET /api/notifications?printerId= lists only that printer’s notifications', async () => {
    const mittensCat = await t.printers.create({
      adapter: 'moonraker',
      name: 'Mittens',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    });
    const biscuit = await t.printers.create({
      adapter: 'moonraker',
      name: 'Biscuit',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: null,
    });
    for (const [printer, minute] of [
      [mittensCat, 0],
      [biscuit, 1],
      [mittensCat, 2],
    ] as const) {
      await t.notifications.add({
        kind: 'print_finished',
        printerId: printer.id,
        printerName: printer.name,
        reason: null,
        createdAt: at(minute),
      });
    }
    expect(names(await list(socks, `?printerId=${mittensCat.id}`))).toEqual(['Mittens', 'Mittens']);
    expect(names(await list(socks))).toHaveLength(3);
    expect((await list(socks, '?printerId=not-a-uuid')).statusCode).toBe(400);
  });

  it('counts every unread one, beyond any page', async () => {
    for (let minute = 0; minute < 3; minute++) await add(`Cat ${minute}`, minute);
    expect(await unreadCount(socks)).toBe(3);
  });

  it('lets a token read its owner’s read state but not change it', async () => {
    const tiger = await add('Tiger', 1);
    await markRead(mittens, [tiger.id]);
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: mittens },
      payload: { name: 'cat-flap', permissions: ['notifications.view'] },
    });
    const authorization = `Bearer ${created.json().token}`;
    const read = await t.app.inject({
      method: 'GET',
      url: '/api/notifications?unread=true',
      headers: { authorization },
    });
    expect(read.json()).toEqual([]);
    const refused = await t.app.inject({
      method: 'POST',
      url: '/api/notifications/read',
      headers: { authorization },
      payload: { ids: [tiger.id] },
    });
    expect(refused.statusCode).toBe(403);
  });

  it('lists notifications for other people to an extension token, as its stream does', async () => {
    const socksId = (await t.accounts.findUserByUsername('socks'))?.id ?? '';
    const forSocks = await t.notifications.add({
      kind: 'print_block_set',
      printerId: null,
      printerName: 'Tiger',
      reason: null,
      createdAt: at(5),
      recipientIds: [socksId],
      toGroupChats: false,
    });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: whiskers },
      payload: { name: 'cat-bot', permissions: ['notifications.view', 'channels.link'] },
    });
    const bot = await t.app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { authorization: `Bearer ${created.json().token}` },
    });
    expect(bot.json().map((n: { id: string }) => n.id)).toEqual([forSocks.id]);
    expect((await list(whiskers)).json()).toEqual([]);
    expect((await list(socks)).json().map((n: { id: string }) => n.id)).toEqual([forSocks.id]);
  });

  it('deletes every notification for everyone, with notifications.manage only', async () => {
    const tiger = await add('Tiger', 1);
    await add('Luna', 2);
    await markRead(mittens, [tiger.id]);
    const deleteAll = (session: string) =>
      t.app.inject({
        method: 'DELETE',
        url: '/api/notifications',
        cookies: { pb_session: session },
      });

    expect((await deleteAll(mittens)).statusCode).toBe(403);
    expect(names(await list(socks))).toEqual(['Luna', 'Tiger']);

    expect((await deleteAll(whiskers)).statusCode).toBe(204);
    expect((await list(mittens)).json()).toEqual([]);
    expect((await list(socks)).json()).toEqual([]);
    expect(await unreadCount(socks)).toBe(0);
  });
});
