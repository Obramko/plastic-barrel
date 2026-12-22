import type { PrinterWarning } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newToken } from '../auth/tokens.ts';
import { type PrintFarm, printFarm } from '../print-test-support.ts';

const LOST = "Lost communication with MCU 'mcu'\nOnce the underlying issue is corrected, …";
const DAY = 24 * 3600 * 1000;

let farm: PrintFarm;
let admin: string;
let socks: string;
let extension: string;
let kiosk: string;
let luna: string;
let tiger: string;
let whiskers: string;
let day = 1;

/** Seconds past noon of a day of its own for each test, so their stops never meet. */
const at = (seconds: number) => new Date(Date.UTC(2026, 8, day, 12, 0, 0) + seconds * 1000);

const get = (url: string, session = admin) =>
  farm.t.app.inject({ method: 'GET', url, cookies: { pb_session: session } });

async function stopped(
  printerId: string,
  message: string | null,
  seconds: number,
  condition: PrinterWarning['condition'] = 'klipper_shutdown',
): Promise<string> {
  const warning = { condition, subject: null, severity: 'critical' as const, message, value: null };
  const id = await farm.t.printerLog.add(printerId, warning, at(seconds));
  await farm.t.printerLog.clear(id, at(seconds + 1));
  return id;
}

const ofEntry = (printerId: string, entryId: string, query = '', session = admin) =>
  get(`/api/printers/${printerId}/log/${entryId}/explanation${query}`, session);

async function failedRun(reason: string | undefined, seconds: number, outcome = 'error') {
  const run = await farm.t.runs.create({
    printerId: luna,
    printerName: 'Luna',
    versionId: null,
    source: 'manager',
    startedBy: null,
    path: 'laser-mice.gcode',
    state: 'printing',
    yields: {},
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: at(seconds - 600),
    ended: {
      outcome: outcome as 'error',
      at: at(seconds),
      ...(reason === undefined ? {} : { reason }),
    },
  });
  return run.id;
}

const notify = (detail: string | null, change: object = {}) =>
  farm.t.notifications.add({
    kind: 'needs_check',
    printerId: luna,
    printerName: 'Luna',
    reason: 'klipper_error',
    detail,
    createdAt: at(1),
    ...change,
  });

async function link(session: string, address: string, chatKind: 'private' | 'group') {
  const created = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/codes',
    cookies: { pb_session: session },
    payload: { channel: 'telegram' },
  });
  const redeemed = await farm.t.app.inject({
    method: 'POST',
    url: '/api/channel-links/redeem',
    headers: { authorization: `Bearer ${extension}` },
    payload: { channel: 'telegram', address, code: created.json().code, chatKind },
  });
  expect(redeemed.statusCode).toBe(200);
}

const ofMessage = (address: string, id: string, query = '') =>
  farm.t.app.inject({
    method: 'GET',
    url: `/api/channel-links/telegram/${address}/notifications/${id}/explanation${query}`,
    headers: { authorization: `Bearer ${extension}` },
  });

beforeAll(async () => {
  farm = await printFarm();
  const { t } = farm;
  await t.createUser('whiskers', 'purr-purr', ['admin']);
  await t.createUser('socks', 'meow-meow', ['viewer']);
  admin = await t.login('whiskers', 'purr-purr');
  socks = await t.login('socks', 'meow-meow');
  const attic = (await t.locations.create({ name: 'Attic', timeZone: null })).id;
  const table = await t.places.create({
    name: 'Attic table',
    kind: 'table',
    rows: 1,
    columns: 1,
    locationId: attic,
  });
  const placement = { placeId: table.id, row: 0, column: 0 };
  luna = (await farm.addPrinter('Luna')).id;
  tiger = (await farm.addPrinter('Tiger')).id;
  whiskers = (await farm.addPrinter('Whiskers', { placement })).id;
  const token = await t.app.inject({
    method: 'POST',
    url: '/api/tokens',
    cookies: { pb_session: admin },
    payload: { name: 'telegram', permissions: ['channels.link'] },
  });
  extension = token.json().token;
  await link(socks, '7001', 'private');
  await link(admin, '-900', 'group');
  const made = await t.app.inject({
    method: 'POST',
    url: '/api/kiosks',
    cookies: { pb_session: admin },
    payload: {
      name: 'Sill screen',
      kind: 'touch',
      shows: { locations: [], places: [], printers: [luna] },
    },
  });
  const session = newToken();
  await t.kiosks.createScreenSession(
    {
      kioskId: made.json().id,
      tokenHash: session.hash,
      name: null,
      connectedBy: 'whiskers',
    },
    (n) => `Screen ${n}`,
    t.clock.now(),
    new Date(t.clock.now().getTime() + 14 * DAY),
  );
  kiosk = session.value;
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('why a printer stopped', () => {
  it('names the printer of the same location that stopped at the same moment', async () => {
    day = 1;
    const entry = await stopped(luna, LOST, 0);
    await stopped(tiger, "mcu 'mcu': Unable to connect", 2);
    await stopped(whiskers, LOST, 1);
    const response = await ofEntry(luna, entry, '?language=en');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      cause: 'board_lost',
      message: "Lost communication with MCU 'mcu'",
      what: 'The printer lost contact with its control board.',
      together: {
        sentence: 'Tiger stopped at the same moment, so start with the power they share.',
        printers: [{ id: tiger, name: 'Tiger' }],
      },
      checks: expect.arrayContaining([expect.stringContaining('power')]),
    });
  });

  it('keeps stops apart that shared power does not explain', async () => {
    day = 2;
    const late = await stopped(luna, LOST, 0);
    await stopped(tiger, LOST, 11);
    expect((await ofEntry(luna, late)).json().together).toBeNull();
    day = 3;
    const pressed = await stopped(luna, 'Shutdown due to webhooks request', 0);
    await stopped(tiger, 'Shutdown due to webhooks request', 0);
    expect((await ofEntry(luna, pressed)).json()).toMatchObject({
      cause: 'emergency_stop',
      together: null,
    });
    day = 4;
    const lost = await stopped(luna, LOST, 0);
    await stopped(tiger, 'Shutdown due to webhooks request', 1);
    expect((await ofEntry(luna, lost)).json().together).toBeNull();
  });

  it('tells a kiosk only of the printers it shows', async () => {
    day = 5;
    const own = await stopped(luna, LOST, 0);
    const other = await stopped(tiger, LOST, 1);
    const seen = await ofEntry(luna, own, '', kiosk);
    expect(seen.statusCode).toBe(200);
    expect(seen.json().together).toBeNull();
    expect((await ofEntry(tiger, other, '', kiosk)).statusCode).toBe(404);
  });

  it('answers in the language asked for, else the reader’s own', async () => {
    day = 6;
    const entry = await stopped(luna, LOST, 0);
    const uk = 'Принтер втратив зв’язок зі своєю платою керування.';
    expect((await ofEntry(luna, entry, '?language=uk')).json().what).toBe(uk);
    expect((await ofEntry(luna, entry, '', socks)).json().what).toMatch(/^The printer lost/);
    const set = await farm.t.app.inject({
      method: 'PUT',
      url: '/api/settings/mine',
      cookies: { pb_session: socks },
      payload: { language: 'uk' },
    });
    expect(set.statusCode).toBe(200);
    expect((await ofEntry(luna, entry, '', socks)).json().what).toBe(uk);
    expect((await ofEntry(luna, entry, '?language=de')).statusCode).toBe(400);
  });

  it('has nothing to say about an unknown stop, another entry or one that is gone', async () => {
    day = 7;
    const unknown = await stopped(luna, 'Unhandled exception during run', 0);
    const hot = await stopped(luna, LOST, 1, 'driver_overheated');
    const known = await stopped(luna, LOST, 20);
    for (const [printer, entry] of [
      [luna, unknown],
      [luna, hot],
      [tiger, known],
      [luna, crypto.randomUUID()],
    ] as const) {
      const response = await ofEntry(printer, entry);
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('not_explained');
    }
  });
});

describe('why a print failed', () => {
  const explain = (id: string, session = admin) =>
    get(`/api/print-runs/${id}/explanation?language=en`, session);
  const causeOf = async (id: string) => {
    const one = (await get(`/api/print-runs/${id}`)).json().stopCause;
    const listed = (await get(`/api/print-runs?printerId=${luna}`)).json();
    expect(listed.find((run: { id: string }) => run.id === id).stopCause).toBe(one);
    return one;
  };

  it('reads the printer’s own reason', async () => {
    day = 8;
    const id = await failedRun('Probe samples exceed samples_tolerance', 0);
    expect(await causeOf(id)).toBe('probe_uneven');
    expect((await explain(id)).json().cause).toBe('probe_uneven');
    // A kiosk shows no print history, so it has no use for this one.
    expect((await explain(id, kiosk)).statusCode).toBe(403);
  });

  it('takes the stop of the printer within a minute when the reason is only the farm’s', async () => {
    day = 9;
    await stopped(luna, 'Heater extruder not heating at expected rate', 5);
    await stopped(luna, LOST, 30);
    await stopped(tiger, LOST, 0);
    const near = await failedRun('Klipper shut down during the print', 0);
    expect(await causeOf(near)).toBe('heater_slow');
    expect((await explain(near)).json().what).toMatch(/nozzle/);
    const far = await failedRun('Klipper shut down during the print', 91);
    expect(await causeOf(far)).toBeNull();
    expect((await explain(far)).json().code).toBe('not_explained');
  });

  it('leaves alone a reason it does not know, and a print that did not fail', async () => {
    day = 10;
    await stopped(luna, LOST, 0);
    const own = await failedRun('Unhandled exception during run', 1);
    const cancelled = await failedRun(undefined, 2, 'cancelled');
    for (const id of [own, cancelled]) {
      expect(await causeOf(id)).toBeNull();
      expect((await explain(id)).statusCode).toBe(404);
    }
    expect((await explain(crypto.randomUUID())).statusCode).toBe(404);
  });
});

describe('the stop a notification told of', () => {
  it('names who stopped together also when the message came minutes after the stop', async () => {
    day += 1;
    await stopped(luna, LOST, 0);
    await stopped(tiger, LOST, 2);
    // The printer tells of the failed print only once its Klipper runs again.
    const { id } = await notify(LOST, { kind: 'print_failed', createdAt: at(300) });
    expect((await ofMessage('7001', id)).json().together.printers).toEqual([
      { id: tiger, name: 'Tiger' },
    ]);
  });

  it('is not looked for in what a person wrote', async () => {
    day += 1;
    const { id } = await notify(LOST, { kind: 'sent_to_repair', createdAt: at(1) });
    expect((await ofMessage('7001', id)).json()).toMatchObject({ code: 'not_explained' });
    const list = (await get('/api/notifications')).json() as Array<{
      id: string;
      stopCause: unknown;
    }>;
    expect(list.find((one) => one.id === id)?.stopCause).toBeNull();
  });

  it('is named in the list, and explained in a private chat and a group', async () => {
    day = 11;
    await stopped(tiger, LOST, 0);
    const told = await notify(LOST);
    const plain = await notify('Unhandled exception during run');
    const list = (await get('/api/notifications')).json() as Array<{
      id: string;
      stopCause: string | null;
    }>;
    const cause = (id: string) => list.find((entry) => entry.id === id)?.stopCause;
    expect(cause(told.id)).toBe('board_lost');
    expect(cause(plain.id)).toBeNull();

    const inPrivate = await ofMessage('7001', told.id, '?language=en');
    expect(inPrivate.statusCode).toBe(200);
    expect(inPrivate.json()).toMatchObject({
      printerName: 'Luna',
      cause: 'board_lost',
      together: { printers: [{ id: tiger, name: 'Tiger' }] },
    });
    expect((await ofMessage('7001', plain.id)).json().code).toBe('not_explained');
    expect((await ofMessage('7001', crypto.randomUUID())).json().code).toBe('not_explained');
    expect((await ofMessage('404', told.id)).json().code).toBe('link_not_found');
    // A group is nobody by itself: the bot says who pressed.
    expect((await ofMessage('-900', told.id)).json().code).toBe('link_not_found');
  });
});

describe('a printer that was archived', () => {
  it('never counts as stopped together', async () => {
    day = 12;
    const entry = await stopped(luna, LOST, 0);
    await stopped(tiger, LOST, 1);
    expect((await ofEntry(luna, entry)).json().together).not.toBeNull();
    const archived = await farm.t.app.inject({
      method: 'POST',
      url: `/api/printers/${tiger}/archive`,
      cookies: { pb_session: admin },
    });
    expect(archived.statusCode).toBeLessThan(300);
    expect((await ofEntry(luna, entry)).json().together).toBeNull();
  });
});
