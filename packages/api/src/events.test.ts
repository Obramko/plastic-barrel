import { emptySnapshot, type FarmNotification, type PrinterView } from '@plastic-barrel/core';
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import WebSocket from 'ws';
import { PrintBlocks } from './print-blocks.ts';
import { createTestApp, type TestApp } from './test-app.ts';

let t: TestApp;
let base: string;

beforeAll(async () => {
  t = await createTestApp();
  await t.createUser('socks', 'meow-meow', ['viewer']);
  await t.createUser('tiger', 'roar-roar', ['operator']);
  await t.createUser('nala', 'purr-purr-purr', ['viewer']);
  await t.createUser('oreo', 'mrow-mrow', ['viewer']);
  const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
  base = address.replace('http', 'ws');
});

afterAll(async () => {
  await t?.close();
});

function view(name: string): PrinterView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name,
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state: 'idle',
    snapshot: emptySnapshot('online'),
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
    },
  };
}

const notification: FarmNotification = {
  id: '00000000-0000-4000-8000-000000000002',
  kind: 'print_finished',
  printerId: '00000000-0000-4000-8000-000000000001',
  printerName: 'Mittens',
  reason: null,
  hold: null,
  bed: null,
  blockId: null,
  recipientIds: null,
  toGroupChats: true,
  toPrivateChats: true,
  createdAt: new Date('2026-10-26T04:00:00Z'),
  closedAt: null,
  closedReason: null,
};

async function open(
  headers: Record<string, string>,
): Promise<{ socket: WebSocket; messages: unknown[] }> {
  const socket = new WebSocket(`${base}/api/events`, { headers });
  const messages: unknown[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  return { socket, messages };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

type VisitMessage = {
  type: 'visit';
  visit: {
    next: { printers: Array<{ name: string }> } | null;
    after: unknown;
    toleranceMin: number;
    intervalMin: number;
    idleAllowance: number;
    clearMinS: number;
  };
};

const visits = (messages: unknown[]) =>
  messages.filter((m) => (m as { type: string }).type === 'visit') as VisitMessage[];

describe('event stream', () => {
  it('holds back repack progress and sends the end at once', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    const pending = { files: 0, bytes: 0, neededBytes: 0 };
    const run = {
      doneFiles: 1,
      totalFiles: 3,
      doneBytes: 1,
      totalBytes: 3,
      failedFiles: 0,
      etaSeconds: 2,
      stopped: null,
    };
    for (let i = 0; i < 3; i++) {
      await t.hooks.fileRepackChanged.promise({ status: { state: 'running', pending, run } });
    }
    await t.hooks.fileRepackChanged.promise({
      status: { state: 'idle', pending, run: { ...run, stopped: 'finished' } },
    });
    const reports = () =>
      messages.filter((m) => (m as { type: string }).type === 'file_repack_changed') as Array<{
        status: { state: string };
      }>;
    await waitFor(() => reports().at(-1)?.status.state === 'idle', 'the end of the repack');
    expect(reports().filter((report) => report.status.state === 'running')).toHaveLength(1);
    socket.close();
  });

  it('tells every viewer of a print found running that nobody started', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    const printerId = '00000000-0000-4000-8000-000000000001';
    await t.hooks.externalPrintAdopted.promise({ runId: 'run-1', printerId });
    await waitFor(
      () => messages.some((m) => (m as { type: string }).type === 'external_print_adopted'),
      'the adopted print',
    );
    expect(messages).toContainEqual({ type: 'external_print_adopted', runId: 'run-1', printerId });
    socket.close();
  });

  it('refuses an unauthenticated connection', async () => {
    await expect(open({})).rejects.toThrow(/401/);
  });

  it('streams printer updates and notifications to a viewer', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await t.hooks.printerUpdated.promise(view('Mittens'));
    await t.hooks.notification.promise(notification);
    await settle();
    expect(messages).toContainEqual(
      expect.objectContaining({
        type: 'printer',
        printer: expect.objectContaining({ name: 'Mittens' }),
      }),
    );
    expect(messages).toContainEqual(expect.objectContaining({ type: 'notification' }));
    socket.close();
  });

  it('streams a notification for named people only to them and to extension tokens', async () => {
    const socks = await t.accounts.findUserByUsername('socks');
    const socksStream = await open({ cookie: `pb_session=${await t.login('socks', 'meow-meow')}` });
    const tigerStream = await open({ cookie: `pb_session=${await t.login('tiger', 'roar-roar')}` });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: {
        pb_session: await (async () => {
          await t.createUser('bell-admin', 'boss-boss', ['admin']);
          return t.login('bell-admin', 'boss-boss');
        })(),
      },
      payload: { name: 'cat-bot', permissions: ['notifications.view', 'channels.link'] },
    });
    const botStream = await open({ authorization: `Bearer ${created.json().token}` });
    await t.hooks.notification.promise({
      ...notification,
      kind: 'print_block_set',
      recipientIds: [socks?.id ?? ''],
      toGroupChats: false,
    });
    await settle();
    const got = (messages: unknown[]) =>
      messages.some((m) => (m as { type: string }).type === 'notification');
    expect(got(socksStream.messages)).toBe(true);
    expect(got(tigerStream.messages)).toBe(false);
    expect(got(botStream.messages)).toBe(true);
    for (const stream of [socksStream, tigerStream, botStream]) stream.socket.close();
  });

  it('streams the closing of a notification to the streams it reached', async () => {
    const socks = await t.accounts.findUserByUsername('socks');
    await t.createUser('closing-admin', 'boss-boss', ['admin']);
    const adminSession = await t.login('closing-admin', 'boss-boss');
    const socksStream = await open({ cookie: `pb_session=${await t.login('socks', 'meow-meow')}` });
    const tigerStream = await open({ cookie: `pb_session=${await t.login('tiger', 'roar-roar')}` });
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: adminSession },
      payload: { name: 'closing-bot', permissions: ['notifications.view', 'channels.link'] },
    });
    const botStream = await open({ authorization: `Bearer ${created.json().token}` });
    const blind = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: adminSession },
      payload: { name: 'closing-blind', permissions: ['printers.view'] },
    });
    const blindStream = await open({ authorization: `Bearer ${blind.json().token}` });
    const closedAt = new Date('2026-10-26T05:00:00Z');
    await t.hooks.notificationClosed.promise({
      ...notification,
      recipientIds: [socks?.id ?? ''],
      toGroupChats: false,
      closedAt,
      closedReason: 'plate_cleared',
    });
    await settle();
    const closings = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'notification_closed');
    const expected = {
      type: 'notification_closed',
      id: notification.id,
      closedAt: closedAt.toISOString(),
      closedReason: 'plate_cleared',
    };
    expect(closings(socksStream.messages)).toEqual([expected]);
    expect(closings(botStream.messages)).toEqual([expected]);
    expect(closings(tigerStream.messages)).toEqual([]);
    expect(closings(blindStream.messages)).toEqual([]);
    for (const stream of [socksStream, tigerStream, botStream, blindStream]) stream.socket.close();
  });

  it('tells only my own streams when I read notifications', async () => {
    const stored = await t.notifications.add({
      kind: 'print_finished',
      printerId: null,
      printerName: 'Mittens',
      reason: null,
      createdAt: new Date('2026-10-26T04:00:00Z'),
    });
    const session = await t.login('nala', 'purr-purr-purr');
    const mine = await open({ cookie: `pb_session=${await t.login('nala', 'purr-purr-purr')}` });
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    await t.app.inject({
      method: 'POST',
      url: '/api/notifications/read',
      cookies: { pb_session: session },
      payload: { ids: [stored.id] },
    });
    const changed = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'notifications_changed');
    await waitFor(() => changed(mine.messages).length === 1, 'the change on my stream');
    await settle();
    expect(changed(other.messages)).toEqual([]);
    mine.socket.close();
    other.socket.close();
  });

  it('tells every stream when all notifications are deleted', async () => {
    const admin = await t.createUser('luna-admin', 'boss-boss', ['admin']);
    const session = await t.login(admin.username, 'boss-boss');
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    const deleted = await t.app.inject({
      method: 'DELETE',
      url: '/api/notifications',
      cookies: { pb_session: session },
    });
    expect(deleted.statusCode).toBe(204);
    await waitFor(
      () => other.messages.some((m) => (m as { type: string }).type === 'notifications_changed'),
      'the change on another person’s stream',
    );
    other.socket.close();
  });

  it('sends no printer updates to a token without printers.view', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'notifier', permissions: ['notifications.view'] },
    });
    const { socket, messages } = await open({ authorization: `Bearer ${created.json().token}` });
    await t.hooks.printerUpdated.promise(view('Socks'));
    await t.hooks.notification.promise(notification);
    await settle();
    expect(messages.some((m) => (m as { type: string }).type === 'printer')).toBe(false);
    expect(messages).toContainEqual(expect.objectContaining({ type: 'notification' }));
    socket.close();
  });

  it('collapses a burst of updates for one printer into the latest state', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await settle();
    messages.length = 0;
    for (let i = 1; i <= 10; i++) await t.hooks.printerUpdated.promise(view(`Tiger ${i}`));
    await new Promise((resolve) => setTimeout(resolve, 700));
    const printers = messages.filter((m) => (m as { type: string }).type === 'printer') as Array<{
      printer: PrinterView;
    }>;
    expect(printers.length).toBeLessThanOrEqual(2);
    expect(printers.at(-1)?.printer.name).toBe('Tiger 10');
    socket.close();
  });

  it('tells viewers a printer was removed, and drops its update still held back', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await settle();
    messages.length = 0;
    // The first update goes out at once; the second waits for the end of the throttle window.
    await t.hooks.printerUpdated.promise(view('Whiskers'));
    await t.hooks.printerUpdated.promise(view('Whiskers again'));
    await t.hooks.printerRemoved.promise({ id: view('Whiskers').id });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const about = messages.filter((m) =>
      ['printer', 'printer_removed'].includes((m as { type: string }).type),
    );
    expect(about).toEqual([
      expect.objectContaining({ type: 'printer' }),
      { type: 'printer_removed', printerId: view('Whiskers').id },
    ]);
    socket.close();
  });

  it('tells viewers when a printer is archived through the API', async () => {
    const admin = await t.createUser('pounce-admin', 'boss-boss', ['admin']);
    const session = await t.login(admin.username, 'boss-boss');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/printers',
      cookies: { pb_session: session },
      payload: { name: 'Pounce', baseUrl: 'http://127.0.0.1:9', apiKey: null },
    });
    const id = created.json().id;
    const { socket, messages } = await open({
      cookie: `pb_session=${await t.login('socks', 'meow-meow')}`,
    });
    await t.app.inject({
      method: 'POST',
      url: `/api/printers/${id}/archive`,
      cookies: { pb_session: session },
    });
    await waitFor(
      () => messages.some((m) => (m as { printerId?: string }).printerId === id),
      'the removal on the stream',
    );
    socket.close();
  });

  it('closes the stream when its token is revoked', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'board', permissions: ['printers.view'] },
    });
    const { socket } = await open({ authorization: `Bearer ${created.json().token}` });
    const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)));
    await t.app.inject({
      method: 'DELETE',
      url: `/api/tokens/${created.json().id}`,
      cookies: { pb_session: cookie },
    });
    expect(await closed).toBe(4401);
  });

  it('stops sending printers once the user loses printers.view', async () => {
    const ginger = await t.createUser('ginger', 'mew-mew-mew', ['viewer']);
    const cookie = await t.login('ginger', 'mew-mew-mew');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await t.accounts.setUserRoles(ginger.id, []);
    await settle();
    await t.hooks.printerUpdated.promise(view('Ginger'));
    await settle();
    expect(messages.some((m) => (m as { type: string }).type === 'printer')).toBe(false);
    socket.close();
  });

  it('refuses a browser connection from another site', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    await expect(
      open({ cookie: `pb_session=${cookie}`, origin: 'http://cat-toys.example' }),
    ).rejects.toThrow(/403/);
  });

  it('accepts a browser connection from its own origin', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket } = await open({
      cookie: `pb_session=${cookie}`,
      origin: base.replace('ws', 'http'),
    });
    socket.close();
  });

  it('sends the next visit when a printer update changes it, and only then', async () => {
    const cookie = await t.login('socks', 'meow-meow');
    const { socket, messages } = await open({ cookie: `pb_session=${cookie}` });
    await waitFor(() => visits(messages).length === 1, 'the visit on connect');
    expect(visits(messages)[0]?.visit).toMatchObject({ next: null, after: null, toleranceMin: 20 });

    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    try {
      const created = await t.printers.create({
        adapter: 'moonraker',
        name: 'Pounce',
        baseUrl: sim.url,
        apiKey: 'cat-key',
      });
      await t.farm.reload(created.id);
      // The first connection needs a check, so Pounce joins the next visit.
      await waitFor(() => visits(messages).length === 2, 'a visit with Pounce');
      expect(visits(messages)[1]?.visit.next?.printers.map((p) => p.name)).toEqual(['Pounce']);

      // A heater change updates the printer but not the plan.
      await new Promise((resolve) => setTimeout(resolve, 600));
      messages.length = 0;
      sim.setStatus({ heater_bed: { target: 60 } });
      await waitFor(
        () =>
          messages.some(
            (m) =>
              (m as { type: string }).type === 'printer' &&
              (m as { printer: PrinterView }).printer.snapshot.heaters.some((h) => h.target === 60),
          ),
        'the heater update',
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(visits(messages)).toEqual([]);

      await t.farm.clearNeedsCheck([created.id], { userId: null, via: 'web' });
      await waitFor(() => visits(messages).length === 1, 'the emptied visit');
      expect(visits(messages)[0]?.visit.next).toBeNull();
      const at = t.clock.now();
      await t.farm.archive(created.id, () => t.printers.archive(created.id, { at }));
      await t.printers.deleteArchived(created.id, at);
    } finally {
      socket.close();
      await sim.stop();
    }
  });

  it('plans the visit of each client with its user’s settings', async () => {
    const nala = await t.login('nala', 'purr-purr-purr');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: nala },
      payload: { visitToleranceMin: 5 },
    });
    const own = await open({ cookie: `pb_session=${nala}` });
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    await waitFor(
      () => visits(own.messages).length === 1 && visits(other.messages).length === 1,
      'both visits on connect',
    );
    expect(visits(own.messages)[0]?.visit.toleranceMin).toBe(5);
    expect(visits(other.messages)[0]?.visit.toleranceMin).toBe(20);
    own.socket.close();
    other.socket.close();
  });

  it('keeps apart clients that differ only in their idle allowance', async () => {
    await t.createUser('smudge', 'mew-purr-mew', ['viewer']);
    const smudge = await t.login('smudge', 'mew-purr-mew');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: smudge },
      payload: { visitIdleAllowance: 3 },
    });
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    const own = await open({ cookie: `pb_session=${smudge}` });
    await waitFor(
      () => visits(own.messages).length === 1 && visits(other.messages).length === 1,
      'both visits on connect',
    );
    expect(visits(other.messages)[0]?.visit.idleAllowance).toBe(0);
    expect(visits(own.messages)[0]?.visit.idleAllowance).toBe(3);
    own.socket.close();
    other.socket.close();
  });

  it('keeps apart clients that differ only in their shortest clearing time', async () => {
    await t.createUser('pounce', 'mew-mew-purr', ['viewer']);
    const pounce = await t.login('pounce', 'mew-mew-purr');
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: pounce },
      payload: { clearMinS: 45 },
    });
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    const own = await open({ cookie: `pb_session=${pounce}` });
    await waitFor(
      () => visits(own.messages).length === 1 && visits(other.messages).length === 1,
      'both visits on connect',
    );
    expect(visits(other.messages)[0]?.visit.clearMinS).toBe(15);
    expect(visits(own.messages)[0]?.visit.clearMinS).toBe(45);
    own.socket.close();
    other.socket.close();
  });

  it('sends my visit again when my settings change, and only to me', async () => {
    const nala = await t.login('nala', 'purr-purr-purr');
    const own = await open({ cookie: `pb_session=${nala}` });
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    await waitFor(
      () => visits(own.messages).length === 1 && visits(other.messages).length === 1,
      'both visits on connect',
    );
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: nala },
      payload: { visitIntervalMin: 60 },
    });
    await waitFor(() => visits(own.messages).length === 2, 'the visit with the new interval');
    expect(visits(own.messages)[1]?.visit.intervalMin).toBe(60);

    // A change that does not touch the plan sends nothing.
    await t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: nala },
      payload: { language: 'uk' },
    });
    await settle();
    expect(visits(own.messages)).toHaveLength(2);
    expect(visits(other.messages)).toHaveLength(1);
    own.socket.close();
    other.socket.close();
  });

  it('sends everyone a new visit when the farm settings change', async () => {
    const admin = await t.createUser('ginger-admin', 'boss-boss', ['admin']);
    const session = await t.login(admin.username, 'boss-boss');
    const other = await open({ cookie: `pb_session=${await t.login('oreo', 'mrow-mrow')}` });
    await waitFor(() => visits(other.messages).length === 1, 'the visit on connect');
    const setTolerance = (visitToleranceMin: number) =>
      t.app.inject({
        method: 'PUT',
        url: '/api/settings/farm',
        cookies: { pb_session: session },
        payload: { visitToleranceMin },
      });
    const before = (
      await t.app.inject({ method: 'GET', url: '/api/settings', cookies: { pb_session: session } })
    ).json().farm.visitToleranceMin;
    // Later tests in this file plan visits with the farm tolerance; give it back.
    onTestFinished(async () => {
      await setTolerance(before);
    });
    await setTolerance(30);
    await waitFor(() => visits(other.messages).length === 2, 'the visit with the farm tolerance');
    expect(visits(other.messages)[1]?.visit.toleranceMin).toBe(30);
    other.socket.close();
  });

  it('sends no visit to a token without printers.view', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'visit-less', permissions: ['notifications.view'] },
    });
    const { socket, messages } = await open({ authorization: `Bearer ${created.json().token}` });
    await settle();
    expect(visits(messages)).toEqual([]);
    socket.close();
  });

  it('sends the clearing hold on connect and whenever it changes, with a visit that calls nobody', async () => {
    const tiger = await t.accounts.findUserByUsername('tiger');
    const by = { userId: tiger?.id ?? '', username: 'tiger' };
    const holds = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'hold') as Array<{
        hold: { note: string; setBy: string } | null;
      }>;
    const { socket, messages } = await open({
      cookie: `pb_session=${await t.login('socks', 'meow-meow')}`,
    });
    await waitFor(() => holds(messages).length === 1, 'the hold on connect');
    expect(holds(messages)[0]?.hold).toBeNull();

    await t.farm.setHold({ note: 'visitors on site', endsAt: null, by });
    await waitFor(() => holds(messages).length === 2, 'the hold being set');
    expect(holds(messages)[1]?.hold).toMatchObject({ note: 'visitors on site', setBy: 'tiger' });
    await waitFor(
      () => (visits(messages).at(-1)?.visit as { onHold?: boolean } | undefined)?.onHold === true,
      'a visit on hold',
    );

    await t.farm.endHold(by);
    await waitFor(() => holds(messages).length === 3, 'the hold ending');
    expect(holds(messages)[2]?.hold).toBeNull();
    socket.close();
  });

  it('sends the scheduler mode when someone switches it (scheduler switch spec 5.8)', async () => {
    const modes = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'scheduler_mode') as Array<{
        state: { mode: string; changedBy: string | null };
      }>;
    const { socket, messages } = await open({
      cookie: `pb_session=${await t.login('socks', 'meow-meow')}`,
    });
    await settle();
    expect(modes(messages)).toEqual([]);
    await t.createUser('kit-admin', 'boss-boss', ['admin']);
    const saved = await t.app.inject({
      method: 'PUT',
      url: '/api/settings/farm',
      cookies: { pb_session: await t.login('kit-admin', 'boss-boss') },
      payload: { schedulerMode: 'shadow' },
    });
    expect(saved.statusCode).toBe(200);
    await waitFor(() => modes(messages).length === 1, 'the mode from the settings');
    expect(modes(messages)[0]?.state).toMatchObject({ mode: 'shadow', changedBy: 'kit-admin' });
    const tiger = await t.login('tiger', 'roar-roar');
    const switched = await t.app.inject({
      method: 'PUT',
      url: '/api/scheduler/mode',
      cookies: { pb_session: tiger },
      payload: { mode: 'on' },
    });
    expect(switched.statusCode).toBe(200);
    await waitFor(() => modes(messages).length === 2, 'the new mode');
    expect(modes(messages)[1]?.state).toMatchObject({ mode: 'on', changedBy: 'tiger' });
    await t.app.inject({
      method: 'PUT',
      url: '/api/scheduler/mode',
      cookies: { pb_session: tiger },
      payload: { mode: 'shadow' },
    });
    await waitFor(() => modes(messages).length === 3, 'the mode back');
    socket.close();
  });

  it('sends no hold to a token without printers.view', async () => {
    const cookie = await t.login('tiger', 'roar-roar');
    const created = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: cookie },
      payload: { name: 'hold-less', permissions: ['notifications.view'] },
    });
    const { socket, messages } = await open({ authorization: `Bearer ${created.json().token}` });
    await settle();
    expect(messages.some((m) => (m as { type: string }).type === 'hold')).toBe(false);
    socket.close();
  });

  it('sends who is on the way on connect and whenever it changes, in the visit too', async () => {
    const tiger = await t.accounts.findUserByUsername('tiger');
    const by = { userId: tiger?.id ?? '', username: 'tiger' };
    const ways = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'on_my_way') as Array<{
        onMyWay: { username: string; userId: string; since: string; until: string } | null;
      }>;
    const { socket, messages } = await open({
      cookie: `pb_session=${await t.login('socks', 'meow-meow')}`,
    });
    await waitFor(() => ways(messages).length === 1, 'on my way on connect');
    expect(ways(messages)[0]?.onMyWay).toBeNull();

    await t.farm.goOnMyWay({ by, forS: 30 * 60, via: 'web' });
    await waitFor(() => ways(messages).length === 2, 'on my way being set');
    expect(ways(messages)[1]?.onMyWay).toMatchObject({ username: 'tiger', userId: by.userId });
    await waitFor(
      () =>
        (visits(messages).at(-1)?.visit as { onMyWay?: { username: string } | null } | undefined)
          ?.onMyWay?.username === 'tiger',
      'a visit that says who is on the way',
    );

    await t.farm.cancelOnMyWay(by.userId);
    await waitFor(() => ways(messages).length === 3, 'on my way ending');
    expect(ways(messages)[2]?.onMyWay).toBeNull();
    socket.close();
  });

  it('sends a presence message to those who see printers whenever presence at a location changes', async () => {
    const farm = (await t.locations.list())[0]?.id ?? '';
    const presence = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'presence');
    const viewer = await open({ cookie: `pb_session=${await t.login('socks', 'meow-meow')}` });
    const blind = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: await t.login('tiger', 'roar-roar') },
      payload: { name: 'presence-blind', permissions: ['notifications.view'] },
    });
    const without = await open({ authorization: `Bearer ${blind.json().token}` });
    await settle();
    expect(presence(viewer.messages)).toEqual([]);

    await t.app.inject({
      method: 'POST',
      url: '/api/presence/changes',
      cookies: { pb_session: await t.login('tiger', 'roar-roar') },
      payload: { kind: 'stay_until', locationId: farm, until: '2026-10-26T20:00:00Z' },
    });
    await waitFor(() => presence(viewer.messages).length === 1, 'the presence message');
    expect(presence(viewer.messages)[0]).toEqual({ type: 'presence', locationId: farm });
    await settle();
    expect(presence(without.messages)).toEqual([]);
    viewer.socket.close();
    without.socket.close();
  });
  it('sends blocks after every block write and block_warnings when the list of late prints changes', async () => {
    await t.createUser('whiskers', 'purr-purr', ['admin']);
    const admin = await t.login('whiskers', 'purr-purr');
    const sim = await MoonrakerSim.start({ apiKey: 'cat-key' });
    onTestFinished(() => sim.stop());
    const created = await t.printers.create({
      adapter: 'moonraker',
      name: 'Pumpkin',
      baseUrl: sim.url,
      apiKey: 'cat-key',
    });
    await t.farm.reload(created.id);
    await waitFor(() => t.farm.view(created.id)?.needsCheck !== null, 'Pumpkin online');
    await t.farm.clearNeedsCheck([created.id], { userId: null, via: 'web' });
    sim.setFileMetadata('laser-mouse.gcode', { estimated_time: 6 * 3600 + 60 });
    sim.setStatus({
      print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 60 },
      virtual_sdcard: { progress: 0.01 },
    });
    await waitFor(() => t.farm.view(created.id)?.remainingS === 6 * 3600, 'Pumpkin ETA');

    const blocks = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'blocks');
    const warnings = (messages: unknown[]) =>
      messages.filter((m) => (m as { type: string }).type === 'block_warnings') as Array<{
        warnings: Array<{ printerName: string; blockId: string }>;
      }>;
    const { socket, messages } = await open({
      cookie: `pb_session=${await t.login('socks', 'meow-meow')}`,
    });
    await waitFor(() => warnings(messages).length === 1, 'the warnings on connect');
    expect(warnings(messages)[0]?.warnings).toEqual([]);
    expect(blocks(messages)).toEqual([]);

    // The print ends at 09:00; a cut from 08:00 without overrun is a warning.
    const set = await t.app.inject({
      method: 'POST',
      url: '/api/print-blocks',
      cookies: { pb_session: admin },
      payload: {
        scope: { kind: 'farm' },
        note: 'planned power cut',
        timing: { kind: 'once', from: '2026-10-26T08:00:00Z', until: '2026-10-26T10:00:00Z' },
      },
    });
    const blockId = set.json().block.id;
    await waitFor(() => warnings(messages).length === 2, 'the warning being sent');
    expect(blocks(messages)).toEqual([{ type: 'blocks', blockId }]);
    expect(warnings(messages)[1]?.warnings).toMatchObject([{ printerName: 'Pumpkin', blockId }]);

    await t.app.inject({
      method: 'DELETE',
      url: `/api/print-blocks/${blockId}`,
      cookies: { pb_session: admin },
    });
    await waitFor(() => warnings(messages).length === 3, 'the warning being cleared');
    expect(blocks(messages)).toHaveLength(2);
    expect(warnings(messages)[2]?.warnings).toEqual([]);

    const blind = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: await t.login('tiger', 'roar-roar') },
      payload: { name: 'block-blind', permissions: ['notifications.view'] },
    });
    const without = await open({ authorization: `Bearer ${blind.json().token}` });
    await settle();
    expect(
      without.messages.some((m) => /blocks|block_warnings/.test((m as { type: string }).type)),
    ).toBe(false);
    socket.close();
    without.socket.close();
  });

  it('offers warnings, visits and the forecast once per window for a burst of printer updates', async () => {
    const { socket } = await open({ cookie: `pb_session=${await t.login('socks', 'meow-meow')}` });
    const warnings = vi.spyOn(PrintBlocks.prototype, 'warnings');
    onTestFinished(() => warnings.mockRestore());
    for (let i = 0; i < 10; i++) await t.hooks.printerUpdated.promise(view(`Tiger ${i}`));
    // At most one pass, or none when an earlier update's window is still open.
    expect(warnings.mock.calls.length).toBeLessThanOrEqual(1);
    const before = warnings.mock.calls.length;
    // What the burst changed still goes out, at the end of the window.
    await waitFor(() => warnings.mock.calls.length === before + 1, 'the pass after the burst');
    socket.close();
  });

  it('works out no block warnings for a printer update nobody who sees printers watches', async () => {
    await settle();
    const blind = await t.app.inject({
      method: 'POST',
      url: '/api/tokens',
      cookies: { pb_session: await t.login('tiger', 'roar-roar') },
      payload: { name: 'update-blind', permissions: ['notifications.view'] },
    });
    const { socket } = await open({ authorization: `Bearer ${blind.json().token}` });
    const warnings = vi.spyOn(PrintBlocks.prototype, 'warnings');
    onTestFinished(() => warnings.mockRestore());
    await t.hooks.printerUpdated.promise(view('Mittens'));
    expect(warnings).not.toHaveBeenCalled();
    socket.close();
  });
});
