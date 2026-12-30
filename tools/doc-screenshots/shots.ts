/**
 * Every screenshot in docs/user/screenshots, in both languages. `pnpm docs:screenshots` takes them;
 * `pnpm docs:user --check` fails on a shot without its files and on a file without its shot.
 */
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ACCESS_PARTS, type AccessPart, rectangleBed } from '@plastic-barrel/core';
import { GCODE_KIND, PROJECT_KIND } from '@plastic-barrel/db';
import { box, bracket, save } from '@plastic-barrel/fill/testing';
import type { Page } from 'playwright-core';
import {
  type Account,
  DOCS_ADMIN,
  type DocsFarm,
  PLATES_PROFILE,
  PRINTER_NAMES,
  type PrinterName,
  until,
} from './farm.ts';

export type Shot = {
  /** The file name without `.png`, in kebab case. */
  name: string;
  /**
   * The page to open. `{Luna}` stands for the id of the printer named Luna, and so on for the
   * farm's other printers. `{plate:handles}` stands for the id of the catalog's plate "Wand handles
   * x4", and so on for `clips` and `mice`.
   */
  route: string;
  /**
   * desktop is 1440×900, for setup and settings pages; phone is 390×844, for daily work; tablet is
   * 1280×800, for a kiosk on the wall.
   */
  viewport: 'desktop' | 'phone' | 'tablet';
  /** Who the shot signs in as: the admin (the default), the operator `socks` or the kiosk. */
  as?: Account;
  /** A Playwright selector of the element to crop to, when the whole screen would bury the point. */
  crop?: string;
  /**
   * The screen's height instead of the viewport's: taller for a dialog that would otherwise scroll,
   * shorter for the top of a page.
   */
  height?: number;
  /** Opens the page without signing in, as a visitor sees it. */
  signedOut?: boolean;
  /**
   * Changes the farm before the page opens: a finished print, a hold, someone's week. A shot with a
   * setUp runs on a farm of its own, so its changes reach no other shot and `--only` takes the same
   * picture as a full run.
   */
  setUp?: (farm: DocsFarm) => Promise<void>;
  /** Brings the page into the state the shot shows, after the route has loaded. */
  prepare?: (farm: DocsFarm, page: Page) => Promise<void>;
};

/**
 * Cameras on the printers, the farm's public address, and Luna's and Ginger's toolhead cameras
 * turned on for other apps. Smudge keeps an entry an earlier farm wrote, whose key this farm does
 * not hold.
 */
async function cameraFeeds(farm: DocsFarm): Promise<void> {
  const mjpeg = (name: string) => ({
    name,
    service: 'mjpegstreamer',
    stream_url: '/webcam/?action=stream',
    snapshot_url: '/webcam/?action=snapshot',
  });
  farm.sims.Luna.setWebcams([
    mjpeg('Cam'),
    { name: 'Nose', service: 'webrtc-go2rtc', stream_url: '/nose/' },
  ]);
  farm.sims.Tom.setWebcams([mjpeg('Cam')]);
  farm.sims.Ginger.setWebcams([mjpeg('Cam'), mjpeg('Toolhead')]);
  const lost =
    'https://old.catfarm.example/api/camera-feeds/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  farm.sims.Smudge.setWebcams([
    mjpeg('Cam'),
    {
      ...mjpeg('Cam (farm)'),
      uid: 'smudge-old-farm-cam',
      stream_url: `${lost}/stream`,
      snapshot_url: `${lost}/snapshot`,
    },
  ]);
  await until('the cameras', () =>
    PRINTER_NAMES.every((name) => farm.t.farm.view(farm.printerIds[name])?.cameras.length),
  );
  await farm.send('admin', 'PUT', '/api/settings/farm', {
    publicUrl: 'https://farm.catfarm.example',
  });
  await farm.send('admin', 'PUT', `/api/camera-feeds/${farm.printerIds.Luna}/Cam`);
  await farm.send('admin', 'PUT', `/api/camera-feeds/${farm.printerIds.Ginger}/Toolhead`);
  await until('the entries on the printers', async () => {
    const { rows } = (await farm.send('admin', 'GET', '/api/camera-feeds')) as {
      rows: Array<{ status: string }>;
    };
    return rows.filter((row) => row.status === 'on').length === 2;
  });
}

/** The farm lets AI clients in at its public address. */
async function aiClientsOn(farm: DocsFarm): Promise<void> {
  await farm.send('admin', 'PUT', '/api/settings/farm', {
    aiClientsFeature: 'on',
    publicUrl: 'https://farm.catfarm.example',
  });
}

/** What Claude opens the farm with when someone presses Connect there. */
const CLAUDE_ASKS = new URLSearchParams({
  response_type: 'code',
  client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: createHash('sha256').update('cat wand').digest('base64url'),
  code_challenge_method: 'S256',
  state: 'feather',
  resource: 'https://farm.catfarm.example/mcp',
});

/** Whether the shot runs on the farm the shots share, which no shot changes. */
export function sharesFarm(shot: Shot): boolean {
  return shot.setUp === undefined;
}

/** The operator's week: Monday to Friday 08:00 to 18:00, lunch 12:40 to 13:40. */
async function operatorWeek(farm: DocsFarm): Promise<void> {
  await farm.send('operator', 'PUT', `/api/schedules/me/${farm.locationId}`, {
    weekly: [1, 2, 3, 4, 5].map((day) => ({ day, from: '08:00', to: '18:00' })),
    breaks: [{ days: [1, 2, 3, 4, 5], from: '12:40', to: '13:40' }],
  });
}

/**
 * The operator's week and rows in the location's queues: wand handles and feather clips in Day, laser
 * mice in Night. Ginger has a black PLA spool, so the player has a plate for it. With `player`, the
 * auto starts switch is on and waits until Ginger takes its plate. The plates' filament profile is
 * new, so a start waits for a person; with `linked` it is not, and the forecast plans the plates.
 */
async function catQueues(
  farm: DocsFarm,
  options: { player?: boolean; linked?: boolean } = {},
): Promise<void> {
  if (options.linked !== true) await newProfile(farm);
  await operatorWeek(farm);
  farm.sims.Ginger.setActiveSpool(11);
  await until('Ginger to have spool 11', () => {
    return farm.t.farm.view(farm.printerIds.Ginger)?.spool?.id === '11';
  });
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ id: string; preset: string | null }>;
  const queue = (preset: string) => {
    const found = queues.find((one) => one.preset === preset);
    if (found === undefined) throw new Error(`The docs farm has no ${preset} queue`);
    return found.id;
  };
  const { parts, plates } = farm.catalog;
  const rows: Array<[string, string, Record<string, number>]> = [
    ['day', plates.handles, { [parts.handle]: 40 }],
    ['day', plates.clips, { [parts.clipA]: 48, [parts.clipB]: 48 }],
    ['night', plates.mice, { [parts.mouse]: 24 }],
  ];
  const groups = new Map<string, number>();
  for (const [preset, plateId, targets] of rows) {
    const next = (groups.get(preset) ?? 0) + 1;
    groups.set(preset, next);
    await farm.send('admin', 'POST', `/api/queues/${queue(preset)}/rows`, {
      plateIds: [plateId],
      targets,
      rules: {},
      group: { newAt: next },
    });
  }
  if (options.player === true) {
    await farm.send('admin', 'PUT', '/api/scheduler/mode', { mode: 'on' });
    await until('Ginger to take a plate', async () => {
      const { entries } = (await farm.send(
        'admin',
        'GET',
        `/api/scheduler/decision-log?printerId=${farm.printerIds.Ginger}`,
      )) as { entries: unknown[] };
      return entries.length > 0;
    });
  }
}

/** Takes the links off the profile the plates print with, as one that has just come with a file. */
async function newProfile(farm: DocsFarm): Promise<void> {
  const { colours } = farm.t;
  for (const { id, name, filamentIds } of await colours.listProfiles()) {
    if (name !== PLATES_PROFILE) continue;
    for (const filamentId of filamentIds) await colours.unlinkProfile(id, filamentId);
  }
}

/**
 * The feather clips sliced again with a profile nobody linked, first in Day for an order due in four
 * days: they wait while Ginger prints the wand handles behind them.
 */
async function clipsWaitForLinks(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const { clipA, clipB } = catalog.parts;
  await catQueues(farm, { linked: true });
  const clips = await t.plates.get(catalog.plates.clips);
  const first = clips?.versions[0];
  if (clips === null || first === undefined) throw new Error('The clips have no version');
  const fresh = await t.colours.createProfile({
    name: 'Cat PLA Basic 24 October',
    printerProfileId: clips.printerProfileId,
    material: 'PLA',
  });
  const files = await t.plateFiles.files(first.id);
  const version = await t.plates.addVersion(clips.id, {
    yields: first.yields,
    slots: first.slots.map((slot) => ({ ...slot, filamentProfileId: fresh.id })),
    durationS: first.durationS,
    bedTempC: first.bedTempC,
  });
  await t.database.db.transaction().execute(async (trx) => {
    if (files.marked !== null) await t.plateFiles.attach(trx, version.id, 'marked', files.marked);
    if (files.thumbnail !== null) {
      await t.plateFiles.attach(trx, version.id, 'thumbnail', files.thumbnail);
    }
  });
  const order = (await farm.send('admin', 'POST', '/api/orders', {
    name: 'Cat wands for the shelter',
    deadline: '2026-10-30T23:59:00.000Z',
    target: { kind: 'product', productId: catalog.products.wand, kits: 12 },
    parts: [],
  })) as { id: string };
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ id: string; preset: string | null }>;
  const day = queues.find((queue) => queue.preset === 'day');
  await farm.send('admin', 'POST', `/api/orders/${order.id}/queue`, {
    queueId: day?.id,
    group: { newAt: 1 },
    rows: [{ plateIds: [clips.id], targets: { [clipA]: null, [clipB]: null } }],
  });
  await farm.send('admin', 'PUT', '/api/scheduler/mode', { mode: 'on' });
  await until('Ginger to print', async () => {
    return (await t.runs.open(farm.printerIds.Ginger)) !== null;
  });
}

/** The profile the catalog's plates use, under the name of an earlier calibration, with its links. */
async function earlierProfile(farm: DocsFarm): Promise<void> {
  const profiles = (await farm.send('admin', 'GET', '/api/filament-profiles')) as Array<{
    name: string;
    printerProfileId: string;
    material: string;
  }>;
  const black = profiles.find((profile) => profile.name === PLATES_PROFILE);
  if (black === undefined) throw new Error(`The docs farm has no profile ${PLATES_PROFILE}`);
  const { id } = (await farm.send('admin', 'POST', '/api/filament-profiles', {
    name: 'Cat PLA Basic 18 September',
    printerProfileId: black.printerProfileId,
    material: black.material,
  })) as { id: string };
  await farm.send('admin', 'POST', `/api/filament-profiles/${id}/filaments`, {
    filamentIds: ['1', '2'],
  });
}

/**
 * A week behind the queues of `catQueues`, for the time bars: every printer printed each day, a
 * print of Tom failed and waited the morning for a check, one of Luna was cancelled, one of Ginger
 * paused for a new spool, and Smudge was off the network for a day and a half.
 */
async function catWeek(farm: DocsFarm): Promise<void> {
  await catQueues(farm, { player: true, linked: true });
  const { t, catalog, printerIds } = farm;
  const midnight = new Date(farm.now());
  midnight.setUTCHours(0, 0, 0, 0);
  /** A moment `daysAgo` days before today, at an hour of that day. */
  const at = (daysAgo: number, hour: number) =>
    new Date(midnight.getTime() + (hour - daysAgo * 24) * 3600_000);
  const users = (await farm.send('admin', 'GET', '/api/users')) as Array<{ id: string }>;
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ rows: Array<{ id: string; plateIds: string[] }> }>;
  const rows = queues.flatMap((queue) => queue.rows);
  type Name = keyof typeof printerIds;
  const print = async (
    printer: Name,
    plate: 'handles' | 'clips' | 'mice',
    [from, to, cleared]: [Date, Date, Date],
    how: { outcome?: 'complete' | 'cancelled' | 'error'; reason?: string; rejected?: number } = {},
  ) => {
    const plateId = catalog.plates[plate];
    const version = (await t.plates.get(plateId))?.versions.at(-1);
    if (version === undefined) throw new Error(`The plate ${plate} has no version`);
    const outcome = how.outcome ?? 'complete';
    const part = Object.keys(version.yields)[0] ?? '';
    const run = await t.runs.create({
      printerId: printerIds[printer],
      printerName: printer,
      versionId: version.id,
      source: 'manager',
      startedBy: null,
      path: `${plate}.gcode`,
      state: 'printing',
      yields: version.yields,
      allocation: [],
      slots: [{ slot: 0, spoolId: '11', filamentId: '1', manual: null }],
      overrides: { block: null, overBudget: false },
      at: from,
      rowId: rows.find((row) => row.plateIds.includes(plateId))?.id ?? null,
      ended: { outcome, at: to, printedS: (to.getTime() - from.getTime()) / 1000 },
    });
    await t.database.db
      .updateTable('print_runs')
      .set({
        settled_at: cleared,
        reason: how.reason ?? null,
        rejects: JSON.stringify(how.rejected === undefined ? {} : { [part]: how.rejected }),
      })
      .where('id', '=', run.id)
      .execute();
    await t.farmActions.record({
      kind: 'plate_cleared',
      printerId: printerIds[printer],
      printerName: printer,
      locationId: farm.locationId,
      runId: run.id,
      userId: users[0]?.id ?? null,
      via: 'web',
      at: cleared,
    });
    return run.id;
  };
  const names = Object.keys(printerIds) as Name[];
  for (const [index, name] of names.entries()) {
    for (let day = 7; day >= 1; day--) {
      const late = index * 0.4;
      if (name === 'Smudge' && (day === 4 || day === 3)) continue;
      if (name === 'Tom' && day === 3) {
        await print(name, 'mice', [at(3, 0), at(3, 3.5), at(3, 11.8)], {
          outcome: 'error',
          reason: 'Move out of range: 221.400 118.200 12.400',
          rejected: 4,
        });
        await t.printerLog.setStretch(
          printerIds.Tom,
          'needs_check',
          { subject: 'print_failed' },
          at(3, 3.5),
        );
        await t.printerLog.setStretch(printerIds.Tom, 'needs_check', null, at(3, 11.7));
        await t.printerLog.addEvent(
          printerIds.Tom,
          { condition: 'klipper_restart', subject: 'whiskers' },
          at(3, 11.5),
        );
      } else {
        await print(name, 'mice', [at(day, late), at(day, 7 + late), at(day, 8.4 + late / 2)]);
      }
      if (name === 'Luna' && day === 2) {
        await print(name, 'clips', [at(2, 12.5), at(2, 14), at(2, 14.4)], {
          outcome: 'cancelled',
          reason: 'cancelled',
        });
      } else {
        const clips = await print(
          name,
          'clips',
          [at(day, 12.3 + late), at(day, 16 + late), at(day, 17.5)],
          name === 'Ginger' && day === 5 ? { rejected: 2 } : {},
        );
        if (name === 'Ginger' && day === 2) {
          await t.printerLog.addEvent(
            printerIds.Ginger,
            { condition: 'paused', subject: 'runout' },
            at(2, 13.2),
            at(2, 14),
          );
          await t.runs.recordSpoolChange(clips, {
            slot: 0,
            at: at(2, 13.9),
            spoolId: '14',
            filamentId: '1',
            manual: null,
          });
        }
      }
    }
  }
  await t.printerLog.setStretch(printerIds.Smudge, 'offline', { subject: null }, at(4, 2));
  await t.printerLog.setStretch(printerIds.Smudge, 'offline', null, at(3, 14));
}

/** The team Evening, the operator and the admin, and a queue "Evening work" for it alone. */
async function eveningTeam(farm: DocsFarm): Promise<void> {
  const ids = await Promise.all(
    (['operator', 'admin'] as const).map(
      async (who) => ((await farm.send(who, 'GET', '/api/auth/me')) as { id: string }).id,
    ),
  );
  // A person with a week has a colour of their own in the calendar.
  await farm.send('admin', 'PUT', `/api/schedules/me/${farm.locationId}`, {
    weekly: [2, 4].map((day) => ({ day, from: '14:00', to: '21:00' })),
  });
  const team = (await farm.send('admin', 'POST', '/api/teams', {
    name: 'Evening',
    userIds: ids,
  })) as { id: string };
  await farm.send('admin', 'POST', '/api/queues', {
    owner: { kind: 'location', id: farm.locationId },
    name: 'Evening work',
    conditions: {
      type: 'group',
      op: 'and',
      not: false,
      children: [{ type: 'only', not: false, userIds: [], teamIds: [team.id] }],
    },
  });
}

/**
 * Night's conditions as a tree (queue condition groups spec): Saturday and Sunday while someone is
 * here, or any other day without people while the spool lasts.
 */
async function weekendNight(farm: DocsFarm): Promise<void> {
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ id: string; preset: string | null }>;
  const night = queues.find((one) => one.preset === 'night');
  if (night === undefined) throw new Error('The docs farm has no night queue');
  const weekend = { type: 'days', not: false, days: [6, 7] };
  await farm.send('admin', 'PATCH', `/api/queues/${night.id}`, {
    conditions: {
      type: 'group',
      op: 'or',
      not: false,
      children: [
        {
          type: 'group',
          op: 'and',
          not: false,
          children: [weekend, { type: 'here', not: false }],
        },
        {
          type: 'group',
          op: 'and',
          not: false,
          children: [
            { ...weekend, not: true },
            { type: 'away', not: false },
            { type: 'spoolLasts', not: false },
          ],
        },
      ],
    },
  });
}

/**
 * An order of 30 wand handles with rows in two queues (shared order counter spec 7): Night prints
 * until the order has them all, Manual not more than 10 of them.
 */
async function wandsOrderInQueues(farm: DocsFarm): Promise<void> {
  const { parts, plates } = farm.catalog;
  const order = (await farm.send('admin', 'POST', '/api/orders', {
    name: 'Cat wands for the shelter',
    deadline: null,
    target: { kind: 'part', partId: parts.handle, count: 30 },
    parts: [],
  })) as { id: string };
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ id: string; preset: string | null; rows: Array<{ group: number }> }>;
  for (const [preset, cap] of [
    ['night', null],
    ['manual', 10],
  ] as const) {
    const queue = queues.find((one) => one.preset === preset);
    if (queue === undefined) throw new Error(`The docs farm has no ${preset} queue`);
    await farm.send('admin', 'POST', `/api/orders/${order.id}/queue`, {
      queueId: queue.id,
      group: { newAt: Math.max(0, ...queue.rows.map((row) => row.group)) + 1 },
      rows: [{ plateIds: [plates.handles], targets: { [parts.handle]: cap } }],
    });
  }
}

/**
 * An order of 30 cat wands, 12 of them by Friday and the rest in two weeks (order dates spec), in
 * the Day queue, with handles for all of Friday's wands and clips for a third of them.
 */
async function wandsByDates(farm: DocsFarm): Promise<string> {
  const { parts, plates, products } = farm.catalog;
  const order = (await farm.send('admin', 'POST', '/api/orders', {
    name: 'Cat wands for the shelter',
    deadline: '2026-11-13T23:59:00.000Z',
    earlier: [{ deadline: '2026-10-30T23:59:00.000Z', quantity: 12 }],
    target: { kind: 'product', productId: products.wand, kits: 30 },
    parts: [],
  })) as { id: string };
  await farm.send('admin', 'PATCH', `/api/orders/${order.id}`, {
    made: { [parts.handle]: 16, [parts.clipA]: 4, [parts.clipB]: 4 },
  });
  const queues = (await farm.send(
    'admin',
    'GET',
    `/api/locations/${farm.locationId}/queues`,
  )) as Array<{ id: string; preset: string | null }>;
  const day = queues.find((one) => one.preset === 'day');
  if (day === undefined) throw new Error('The docs farm has no Day queue');
  await farm.send('admin', 'POST', `/api/orders/${order.id}/queue`, {
    queueId: day.id,
    group: { newAt: 1 },
    rows: [
      { plateIds: [plates.handles], targets: { [parts.handle]: null } },
      { plateIds: [plates.clips], targets: { [parts.clipA]: null, [parts.clipB]: null } },
    ],
  });
  return order.id;
}

/** Opens the order of `wandsByDates` from the list, where the forecast is already in. */
async function openWandsByDates(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Cat wands for the shelter' }).click();
}

/** Ends a print on a simulated printer and waits until the farm asks for the plate to be cleared. */
async function finish(farm: DocsFarm, name: 'Luna' | 'Tom'): Promise<void> {
  farm.sims[name].finishPrint('complete');
  await until(`${name} to wait for a clear`, () => {
    return farm.t.farm.view(farm.printerIds[name])?.state === 'awaiting_clear';
  });
}

/**
 * Prints four wand handles for an order on Ginger from the manager, to the end, so the plate waits
 * to be cleared with every way to clear it: rejects and a repeat.
 */
async function handlesOnGinger(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const printerId = farm.printerIds.Ginger;
  const sim = farm.sims.Ginger;
  const version = await t.database.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', catalog.plates.handles)
    .executeTakeFirstOrThrow();
  const created = await t.orders.create(
    {
      name: 'Cat wands for the shop',
      deadline: null,
      target: { kind: 'part', partId: catalog.parts.handle, count: 4 },
      parts: [],
    },
    null,
  );
  const path = 'Wand handles.gcode';
  sim.files.put(path, new Uint8Array(4));
  const run = await t.runs.create({
    printerId,
    printerName: 'Ginger',
    versionId: version.id,
    source: 'manager',
    startedBy: null,
    path,
    state: 'starting',
    yields: { [catalog.parts.handle]: 4 },
    allocation: [{ orderId: created.id, partId: catalog.parts.handle, count: 4 }],
    slots: [{ slot: 0, spoolId: null, filamentId: null, manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
  });
  await t.hooks.runChanged.promise({ runId: run.id, printerId });
  const runState = async () => (await t.runs.get(run.id))?.state;
  sim.startPrint(path);
  await until('the run to print', async () => (await runState()) === 'printing');
  sim.finishPrint('complete');
  await until('the run to end', async () => (await runState()) === 'ended');
  await until('Ginger to wait for a clear', () => {
    return t.farm.view(printerId)?.state === 'awaiting_clear';
  });
}

/**
 * Adds the AI connection "Whisker mini", a free model at the keyless preset, checked an hour ago;
 * returns its id. Nothing asks a provider: the check time is written straight to the database.
 */
async function addWhiskerMini(farm: DocsFarm): Promise<string> {
  const { id } = (await farm.send('admin', 'POST', '/api/settings/ai-connections', {
    name: 'Whisker mini',
    preset: 'kilo',
    model: 'tabby/whisker-mini',
    acceptsImages: false,
  })) as { id: string };
  await farm.t.database.db
    .updateTable('ai_connections')
    .set({ checked_at: new Date(farm.now().getTime() - 3_600_000) })
    .where('id', '=', id)
    .execute();
  return id;
}

/** Opens what the farm asks before it uses "Whisker mini" for a use of the AI section. */
function turnOn(use: 'colour_suggestions' | 'part_suggestions') {
  return async (_farm: DocsFarm, page: Page) => {
    await page
      .getByRole('button', { name: /Not used|Не використовується/ })
      .nth(use === 'colour_suggestions' ? 0 : 1)
      .click();
    await page.getByRole('option', { name: 'Whisker mini' }).click();
    await page.getByRole('dialog').waitFor();
  };
}

/**
 * Adds the AI connection "Whisker large", a model at OpenRouter with a key valid for 20 more days,
 * so its card says the key expires soon. Nothing asks a provider.
 */
async function addWhiskerLarge(farm: DocsFarm): Promise<string> {
  const validUntil = new Date(farm.now().getTime() + 20 * 86_400_000).toISOString().slice(0, 10);
  const { id } = (await farm.send('admin', 'POST', '/api/settings/ai-connections', {
    name: 'Whisker large',
    preset: 'openrouter',
    model: 'tabby/whisker-large',
    acceptsImages: false,
    key: 'sk-docs-example',
    keyValidUntil: validUntil,
  })) as { id: string };
  await farm.t.database.db
    .updateTable('ai_connections')
    .set({ checked_at: new Date(farm.now().getTime() - 86_400_000) })
    .where('id', '=', id)
    .execute();
  return id;
}

/** What people ask in the shots of Help and Ask AI, and the model's words; the farm adds the time and the page. */
const HELP_TALK = {
  en: {
    farm: 'when does Luna finish?',
    docs: 'how do I connect Spoolman?',
    stop: 'what do I check first?',
    stopped:
      'Klipper lost contact with Tom’s control board, and Smudge stopped at the same moment.',
    advice:
      'Two printers at once point to what they share. Check the power strip first, then the cable to Tom’s board.',
    ends: (time: string) => `Luna ends its print today at ${time}.`,
    steps:
      '1. Open **Farm settings**, then **External services**, then **Spoolman**.\n2. Fill in **Name** and **Address**.\n3. Press **Add Spoolman**.',
  },
  uk: {
    farm: 'коли закінчить Luna?',
    docs: 'як підключити Spoolman?',
    stop: 'що перевірити спершу?',
    stopped: 'Klipper втратив зв’язок із платою Tom, і тієї самої миті зупинився Smudge.',
    advice:
      'Два принтери одразу вказують на те, що в них спільне. Перевірте спершу мережевий подовжувач, а потім кабель до плати Tom.',
    ends: (time: string) => `Luna закінчить друк сьогодні о ${time}.`,
    steps:
      '1. Відкрийте **Налаштування ферми**, далі **Зовнішні сервіси**, далі **Spoolman**.\n2. Заповніть поля **Назва** й **Адреса**.\n3. Натисніть **Додати Spoolman**.',
  },
};

/**
 * A model on this computer that answers the questions of `HELP_TALK` from the facts it gets, and the
 * connection "Whisker mini" to it, picked for both kinds of questions.
 */
async function answeringModel(farm: DocsFarm, acceptsImages = false): Promise<void> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: { content: string }[];
    };
    const told = messages.map(({ content }) => content).join('\n');
    const { uk } = HELP_TALK;
    const talk = [uk.farm, uk.docs, uk.stop].some((said) => told.includes(said)) ? 'uk' : 'en';
    const words = HELP_TALK[talk];
    const isHowTo = told.lastIndexOf(words.docs) > told.lastIndexOf(words.farm);
    const block = /<block id="(\w+)" title="[^"]*Spoolman/.exec(told)?.[1];
    const ends = /Luna[^\n]*?ends today (\d\d:\d\d)/.exec(told)?.[1] ?? '';
    const isStop = told.includes(words.stop);
    const said = !told.includes('<block')
      ? {
          kind: isHowTo ? 'how_to' : 'farm',
          topics: isHowTo ? [] : ['printers'],
          question: isStop ? words.stop : isHowTo ? words.docs : words.farm,
          search: 'Spoolman',
        }
      : isHowTo
        ? { answer: words.steps, used: [block] }
        : isStop
          ? { answer: words.stopped, used: ['F1'], advice: words.advice }
          : { answer: words.ends(ends), used: ['F1'] };
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(said) },
          },
        ],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The run ends with the last shot; the model does not hold it up.
  server.unref();
  const { port } = server.address() as AddressInfo;
  const { id } = (await farm.send('admin', 'POST', '/api/settings/ai-connections', {
    name: 'Whisker mini',
    preset: 'ollama',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'whisker-mini',
    acceptsImages,
  })) as { id: string };
  for (const use of ['farm_questions', 'docs_questions']) {
    await farm.send('admin', 'PUT', `/api/settings/ai-uses/${use}`, { connectionId: id });
  }
}

/** The printer profile "Cat Tower 0.4", which the catalog's plates are for. */
async function catTower(farm: DocsFarm): Promise<string> {
  const plate = await farm.t.database.db
    .selectFrom('plates')
    .select('printer_profile_id')
    .where('id', '=', farm.catalog.plates.handles)
    .executeTakeFirstOrThrow();
  return plate.printer_profile_id;
}

/**
 * Links Cat PLA Basic to both Spoolman filaments and names their colours, black and pink, so a list
 * without tracking has colours to tick; returns the ids an untracked list needs.
 */
/**
 * Ginger, in auto with the black spool on, led through a change to the pink one up to `step`.
 */
async function changingFilament(farm: DocsFarm, step: 'start' | 'pull' | 'look'): Promise<void> {
  const ginger = farm.printerIds.Ginger;
  const change = () => farm.t.farm.view(ginger)?.filamentChange ?? null;
  const reach = (wanted: 'pull' | 'look') =>
    until(`the change at ${wanted}`, () => {
      if (change()?.step === wanted) return true;
      farm.sims.Ginger.heatUp();
      void farm.t.lightSchedule.advance(1000);
      return false;
    });
  /** Filament in the sensor or none, as a person pulls it out and pushes it in. */
  const filament = async (present: boolean) => {
    farm.sims.Ginger.setFilament(present);
    await until('Ginger’s filament sensor', () =>
      (farm.t.farm.view(ginger)?.snapshot.filamentSensors ?? []).some(
        (sensor) => sensor.filamentDetected === present,
      ),
    );
  };
  await farm.send('admin', 'PUT', `/api/printers/${ginger}/filament`, { spoolId: '11' });
  await filament(true);
  if (step === 'start') return;
  await farm.send('operator', 'POST', `/api/printers/${ginger}/filament-change`, {
    tool: 0,
    tempC: 215,
    spool: { spoolId: '12' },
  });
  await reach('pull');
  if (step === 'pull') return;
  // The sensor moves the pull step on.
  await filament(false);
  await until('the change at insert', () => change()?.step === 'insert');
  await filament(true);
  await farm.send('operator', 'POST', `/api/printers/${ginger}/filament-change/press`, {
    press: 'load',
    step: 'insert',
  });
  await reach('look');
}

async function catPlaColours(
  farm: DocsFarm,
): Promise<{ pla: string; petg: string; black: string; pink: string }> {
  const tower = await catTower(farm);
  const profiles = await farm.t.colours.listProfiles();
  const of = (name: string) =>
    profiles.find((profile) => profile.name === name && profile.printerProfileId === tower)?.id ??
    '';
  const pla = of('Cat PLA Basic');
  await farm.t.colours.linkProfile(pla, ['1', '2']);
  const named = await farm.t.colours.listNamed();
  const colour = (name: string) => named.find((one) => one.name === name)?.id ?? '';
  const filaments = new Map(
    [
      ['1', 'Cat PLA Black', '#1a1a1a'],
      ['2', 'Cat PLA Pink', '#f4a6c0'],
    ].map(([id = '', name = '', colourHex = '']) => [
      id,
      {
        id,
        name,
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex,
        multiColourHexes: null,
        multiColourKind: null,
      },
    ]),
  );
  await farm.t.colours.linkFilament('1', colour('black'), filaments);
  await farm.t.colours.linkFilament('2', colour('pink'), filaments);
  return { pla, petg: of('Cat PETG'), black: colour('black'), pink: colour('pink') };
}

/**
 * Three more filaments in Spoolman whose names say an effect: a matte black without a colour name, a
 * silk pink linked to pink, and a white marked as glow.
 */
async function filamentsWithEffects(farm: DocsFarm): Promise<void> {
  for (const [id, name, colourHex] of [
    [3, 'Cat PLA Matte Black', '1a1a1a'],
    [4, 'Cat PLA Silk Pink', 'f0a0bc'],
    [5, 'Cat PLA Glow White', 'f4f8e8'],
  ] as const) {
    farm.spoolman.filaments.set(id, {
      id,
      name,
      vendor: 'Whisker Works',
      material: 'PLA',
      colourHex,
    });
  }
  // The farm keeps Spoolman's lists for a minute.
  await farm.send('admin', 'POST', '/api/spoolman/refresh');
  const pink = (await farm.t.colours.listNamed()).find((colour) => colour.name === 'pink');
  const glow = (await farm.t.effects.list()).find((effect) => effect.builtin === 'glow');
  await farm.send('admin', 'POST', '/api/filaments/colour-links', {
    newColours: [],
    links: [
      { filamentId: '4', colourId: pink?.id },
      { filamentId: '5', effectId: glow?.id },
    ],
  });
}

/** Luna with spool 11 of Cat PLA Black active. */
async function lunaOnSpool11(farm: DocsFarm): Promise<void> {
  farm.sims.Luna.setActiveSpool(11);
  await until('Luna to have spool 11', () => {
    return farm.t.farm.view(farm.printerIds.Luna)?.spool?.id === '11';
  });
}

/**
 * Luna on spool 11, whose grams the farm corrects: Spoolman counted 965 g on each of three 1 kg
 * spools Luna used up, so Luna takes 3.6 % more than Spoolman counts.
 */
async function lunaOnCorrectedSpool(farm: DocsFarm): Promise<void> {
  const luna = farm.printerIds.Luna;
  const black = farm.spoolman.filaments.get(1);
  if (black === undefined) throw new Error('No Cat PLA Black in Spoolman');
  farm.spoolman.filaments.set(1, { ...black, density: 1.24 });
  for (const id of [31, 32, 33]) {
    farm.spoolman.spools.set(id, {
      id,
      filamentId: 1,
      usedG: 965,
      remainingG: 35,
      initialG: 1000,
      registered: '2026-09-01T08:00:00Z',
      firstUsed: '2026-09-02T08:00:00Z',
      lastUsed: '2026-09-20T18:00:00Z',
      archived: true,
    });
  }
  for (const [day, id] of ['31', '32', '33', '11'].entries()) {
    await farm.t.spoolHistory.record(
      luna,
      [{ tool: null, spool: { id, filamentId: '1' } }],
      new Date(Date.UTC(2026, 8, 2 + day)),
      'printer',
    );
  }
  // All that was used of spool 11 was used on Luna.
  const record = (await farm.t.spoolWeights.all()).get('11');
  if (record === undefined) throw new Error('The farm knows no spool 11');
  await farm.t.spoolWeights.put([
    { ...record, printerId: luna, density: 1.24, pointUsedG: 0, realG: 0, legs: [] },
  ]);
  // The farm keeps Spoolman's lists for a minute.
  farm.t.clock.advance(61_000);
  await farm.send('admin', 'GET', '/api/spools?limit=1');
  await farm.send('admin', 'PUT', `/api/printers/${luna}/filament`, { spoolId: '11' });
  await farm.t.farm.refreshSpoolWeights();
  await until('the grams on Luna to be corrected', () => {
    return farm.t.farm.view(luna)?.spool?.correction != null;
  });
}

/** Luna with a spool per tool: T0 prints from spool 11, T1 holds any Cat PETG without tracking. */
export async function lunaWithTwoTools(farm: DocsFarm): Promise<void> {
  const ids = await catPlaColours(farm);
  const id = farm.printerIds.Luna;
  farm.sims.Luna.giveTools([
    { spoolId: 11, savedId: 11 },
    { spoolId: 12, savedId: 12 },
  ]);
  farm.sims.Luna.setActiveSpool(11);
  await farm.t.farm.reload(id);
  await until('Luna to have a spool on each tool', () => {
    const spools = farm.t.farm.view(id)?.tools?.map((tool) => tool.spool?.id);
    return spools?.join() === '11,12';
  });
  const unlinked = await farm.t.farm.unlinkSpool(
    id,
    { kind: 'untracked', entries: [{ filamentProfileId: ids.petg, namedColourIds: [] }] },
    1,
  );
  if (unlinked?.ok !== true) throw new Error('The spool stayed on T1 of Luna');
}

/**
 * Laser mice with black bodies and pink ears for an order, paused on Ginger while it prints the bodies,
 * with more spools in Spoolman: two black, two pink and a plain PLA no profile links.
 */
async function miceOrderPausedOnGinger(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const ids = await catPlaColours(farm);
  farm.sims.Ginger.setActiveSpool(11);
  await until('Ginger to have spool 11', () => {
    return farm.t.farm.view(farm.printerIds.Ginger)?.spool?.id === '11';
  });
  farm.spoolman.filaments.set(3, {
    id: 3,
    name: 'Plain PLA',
    vendor: 'Whisker Works',
    material: 'PLA',
    colourHex: 'F5F5F0',
  });
  for (const [id, filamentId, remainingG] of [
    [13, 1, 1000],
    [14, 2, 310],
    [15, 3, 720],
  ] as const) {
    farm.spoolman.spools.set(id, {
      id,
      filamentId,
      remainingG,
      initialG: 1000,
      registered: '2026-10-20T10:00:00Z',
    });
  }
  const order = await t.orders.create(
    {
      name: 'Laser mice for the shelter',
      deadline: null,
      target: { kind: 'part', partId: catalog.parts.mouse, count: 4 },
      parts: [
        {
          partId: catalog.parts.mouse,
          margin: null,
          rules: [
            { roleId: catalog.roles.body, materials: null, mode: 'named', values: [ids.black] },
            { roleId: catalog.roles.ears, materials: null, mode: 'named', values: [ids.pink] },
          ],
        },
      ],
    },
    null,
  );
  const plate = await t.plates.get(catalog.plates.mice);
  const version = plate?.versions.find((one) => one.roles.length > 0);
  if (version === undefined) throw new Error('The laser mice have no version with colours');
  const path = 'Laser mice.gcode';
  const sim = farm.sims.Ginger;
  const printerId = farm.printerIds.Ginger;
  sim.files.put(path, new Uint8Array(4));
  const run = await t.runs.create({
    printerId,
    printerName: 'Ginger',
    versionId: version.id,
    source: 'manager',
    startedBy: null,
    path,
    state: 'starting',
    yields: { [catalog.parts.mouse]: 4 },
    allocation: [{ orderId: order.id, partId: catalog.parts.mouse, count: 4 }],
    slots: [{ slot: 0, spoolId: '11', filamentId: '1', manual: null }],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
  });
  await t.hooks.runChanged.promise({ runId: run.id, printerId });
  const runState = async () => (await t.runs.get(run.id))?.state;
  sim.startPrint(path);
  await until('the run to print', async () => (await runState()) === 'printing');
  sim.pausePrint();
  await until('the run to pause', async () => (await runState()) === 'paused');
}

/**
 * "Tail clip", the same clip as "Feather clip A" under another name: it has a product, a plate and an
 * order of its own.
 */
async function sameClipTwice(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const tail = await t.parts.create('Tail clip');
  const mouse = await t.products.create({
    name: 'Feather mouse',
    customerId: null,
    lines: [{ partId: tail.id, quantity: 2, margin: null }],
  });
  const clips = await t.plates.get(catalog.plates.clips);
  const slots = clips?.versions[0]?.slots;
  if (clips === null || slots === undefined) throw new Error('The clips have no version');
  const plate = await t.plates.create({
    name: 'Tail clips x6',
    printerProfileId: clips.printerProfileId,
    requiredTags: [],
  });
  await t.plates.addVersion(plate.id, { yields: { [tail.id]: 6 }, slots });
  await t.orders.create(
    {
      name: 'Feather mice for the shop',
      deadline: null,
      target: { kind: 'product', productId: mouse.id, kits: 10 },
      parts: [],
    },
    null,
  );
}

/** Opens **Merge with another part** on the page of "Feather clip A" and picks "Tail clip". */
async function mergeTailClip(farm: DocsFarm, page: Page): Promise<void> {
  await page.locator(`a[href="/parts/${farm.catalog.parts.clipA}"]`).first().click();
  await page.getByRole('button', { name: /^(Merge|Об’єднати)$/ }).click();
  // The box is drawn, so the press goes to its row.
  await page.getByRole('dialog').locator('label', { hasText: 'Tail clip' }).click();
  await page.getByRole('region', { name: /^(What changes|Що зміниться)$/ }).waitFor();
}

/**
 * Gives "Wand handles x4" versions 2 and 3, re-slices with the same parts and file, so the plate
 * page lists three versions with version 3 current.
 */
async function threeHandleVersions(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const plate = await t.plates.get(catalog.plates.handles);
  const first = plate?.versions[0];
  if (first === undefined) throw new Error('The wand handles have no version');
  const files = await t.plateFiles.files(first.id);
  for (const durationS of [7500, 7200]) {
    const version = await t.plates.addVersion(catalog.plates.handles, {
      yields: first.yields,
      slots: first.slots,
      durationS,
      bedTempC: first.bedTempC,
    });
    await t.database.db.transaction().execute(async (trx) => {
      if (files.marked !== null) await t.plateFiles.attach(trx, version.id, 'marked', files.marked);
      if (files.thumbnail !== null) {
        await t.plateFiles.attach(trx, version.id, 'thumbnail', files.thumbnail);
      }
    });
  }
}

/** Attaches a slicer project to the newest version of a plate. */
async function attachProject(farm: DocsFarm, plateId: string, project: Uint8Array): Promise<void> {
  const { t } = farm;
  const version = (await t.plates.get(plateId))?.versions[0];
  if (version === undefined) throw new Error('The plate has no version');
  const { sha256 } = await t.files.put(Readable.from([Buffer.from(project)]), PROJECT_KIND);
  const report = {
    plateIndex: 1,
    slicer: { name: 'OrcaSlicer', version: '2.5.4', checked: true },
    objectSettings: [],
    differences: [],
  };
  await t.versionProjects.attach(version.id, sha256, report, null, farm.now());
}

/**
 * Projects to fill a bed from: one feather clip on "Feather clips x10", a wand handle with three clips
 * on "Wand handles x4", a second printer profile with a plate of its own, and that printer's copy mode,
 * which has none.
 */
async function projectsToFill(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const settings = {
    printable_area: ['0x0', '220x0', '220x220', '0x220'],
    printable_height: '250',
    brim_type: 'no_brim',
  };
  const clip = { file: 'clip', settings: { name: 'Feather clip' } };
  const large = bracket(84, 58, 16);
  await attachProject(
    farm,
    catalog.plates.clips,
    save({ meshes: { clip: large }, objects: [{ id: 100, ...clip }], settings }),
  );
  await attachProject(
    farm,
    catalog.plates.handles,
    save({
      meshes: { handle: box(120, 18), clip: bracket(48, 36, 10) },
      objects: [
        { id: 100, file: 'handle', settings: { name: 'Wand handle' } },
        { id: 101, ...clip },
        { id: 102, ...clip },
        { id: 103, ...clip },
      ],
      settings,
    }),
  );
  const model = await t.models.createModel({
    vendor: 'Whisker Works',
    name: 'Mittens 180',
    bed: { polygon: rectangleBed(180, 180), exclude: [], maxHeight: 180 },
  });
  const profile = await t.models.createProfile({
    modelId: model.id,
    name: 'Mittens 180 0.4',
    variant: '0.4',
    nozzleDiameters: [0.4],
  });
  await t.models.createProfile({
    modelId: model.id,
    name: 'Mittens 180 0.4 copy',
    variant: '0.4',
    nozzleDiameters: [0.4, 0.4],
    mode: 'copy',
    bed: { polygon: rectangleBed(90, 180), exclude: [], maxHeight: 180 },
  });
  const plate = await t.plates.create({
    name: 'Scratching post feet x2',
    printerProfileId: profile.id,
    requiredTags: [],
  });
  const filament = await t.colours.createProfile({
    name: 'Cat PLA on Mittens',
    printerProfileId: profile.id,
    material: 'PLA',
  });
  const yields = (await t.plates.get(catalog.plates.clips))?.versions[0]?.yields ?? {};
  await t.plates.addVersion(plate.id, {
    yields,
    slots: [{ slot: 0, filamentProfileId: filament.id, grams: 12 }],
  });
  await attachProject(
    farm,
    plate.id,
    save({
      meshes: { foot: box(60, 60) },
      settings: { ...settings, printable_area: ['0x0', '180x0', '180x180', '0x180'] },
    }),
  );
}

/**
 * "Cat wand", a plate whose project holds a wand handle and three feather clips and which says which
 * object is which part, beside the plates of `projectsToFill`.
 */
async function catWandToFill(farm: DocsFarm): Promise<void> {
  await projectsToFill(farm);
  const { t, catalog } = farm;
  const clips = await t.plates.get(catalog.plates.clips);
  const slots = clips?.versions[0]?.slots;
  if (clips === null || slots === undefined) throw new Error('The clips have no version');
  const { handle, clipA } = catalog.parts;
  const plate = await t.plates.create({
    name: 'Cat wand',
    printerProfileId: clips.printerProfileId,
    requiredTags: [],
  });
  const version = await t.plates.addVersion(plate.id, {
    yields: { [handle]: 1, [clipA]: 3 },
    slots,
  });
  const objects = [
    { name: 'Wand handle', partId: handle },
    ...[1, 2, 3].map(() => ({ name: 'Feather clip', partId: clipA })),
  ];
  await t.database.db.transaction().execute((trx) =>
    t.plateFiles.setObjects(
      trx,
      version.id,
      objects.map((object) => ({ ...object, outline: null })),
    ),
  );
  const clip = { file: 'clip', settings: { name: 'Feather clip' } };
  await attachProject(
    farm,
    plate.id,
    save({
      meshes: { handle: box(120, 18), clip: bracket(84, 58, 16) },
      objects: [
        { id: 100, file: 'handle', settings: { name: 'Wand handle' } },
        { id: 101, ...clip },
        { id: 102, ...clip },
        { id: 103, ...clip },
      ],
      settings: {
        printable_area: ['0x0', '220x0', '220x220', '0x220'],
        printable_height: '250',
        brim_type: 'no_brim',
      },
    }),
  );
}

/** Waits until no search of the page runs any more, so every run takes the same beds. */
async function searchesEnded(page: Page, count: number): Promise<void> {
  const more = page.getByRole('button', { name: /^(Search more|Шукати ще)$/ });
  await more.nth(count - 1).waitFor({ timeout: 120_000 });
}

/** Six versions of "Wand handles x4" made 200 days ago, each with moves of its own, for Old versions. */
async function sixOldVersions(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const plate = await t.plates.get(catalog.plates.handles);
  const first = plate?.versions[0];
  if (first === undefined) throw new Error('The wand handles have no version');
  let seed = 1;
  const number = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed / 2147483647) * 220;
  };
  for (let made = 2; made <= 6; made += 1) {
    const version = await t.plates.addVersion(catalog.plates.handles, {
      yields: first.yields,
      slots: first.slots,
      durationS: 7200,
      bedTempC: first.bedTempC,
    });
    const moves = Array.from(
      { length: 200_000 },
      () => `G1 X${number().toFixed(3)} Y${number().toFixed(3)} E0.04\n`,
    );
    const file = await t.files.put(Readable.from([Buffer.from(moves.join(''))]), GCODE_KIND);
    await t.database.db.transaction().execute(async (trx) => {
      await t.plateFiles.attach(trx, version.id, 'original', file.sha256);
      await t.plateFiles.attach(trx, version.id, 'marked', file.sha256);
    });
  }
  await t.database.db
    .updateTable('plate_versions')
    .set({ created_at: new Date(farm.now().getTime() - 200 * 24 * 3600_000) })
    .where('plate_id', '=', catalog.plates.handles)
    .execute();
}

/** Links plate 1 of the slicer project "Cat wand" to "Wand handles x4", as the OrcaSlicer plugin does. */
async function linkCatWand(farm: DocsFarm): Promise<void> {
  const key = { printerProfileId: await catTower(farm), projectName: 'Cat wand', plateKey: '#1' };
  await farm.t.slicerLinks.put(key, farm.catalog.plates.handles, null, farm.now());
}

/** A fixture gcode of the core package, with a last line that makes its bytes its own. */
function fixtureGcode(name: string, note: string): Uint8Array {
  const fixture = join(
    import.meta.dirname,
    '..',
    '..',
    'packages/core/src/printing/fixtures',
    name,
  );
  return new Uint8Array(Buffer.concat([readFileSync(fixture), Buffer.from(`; ${note}\n`)]));
}

/**
 * Opens the admin's slicer address for "Cat Tower 0.4" and answers a function that sends a file
 * through it as the OrcaSlicer plugin does: a session with these fields, the bytes, the finish. It
 * waits until the farm has read the file and answers the upload it made.
 */
async function slicerAddress(
  farm: DocsFarm,
): Promise<(name: string, gcode: Uint8Array, fields: object) => Promise<string>> {
  const printerProfileId = await catTower(farm);
  const { endpoint, key } = (await farm.send('admin', 'POST', '/api/slicer-endpoints', {
    printerProfileId,
  })) as { endpoint: { segment: string }; key: string };
  const slicer = async (method: string, path: string, body?: Uint8Array | object) => {
    const bytes = body instanceof Uint8Array;
    const answer = await fetch(new URL(`/slicer/${endpoint.segment}/farm/${path}`, farm.baseUrl), {
      method,
      headers: {
        'x-api-key': key,
        ...(body === undefined
          ? {}
          : { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }),
      },
      ...(body === undefined ? {} : { body: bytes ? body : JSON.stringify(body) }),
    });
    if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}`);
    return (await answer.json()) as {
      id: string;
      state: string;
      result?: { uploadId?: string } | null;
    };
  };
  return async (name, gcode, fields) => {
    const { id } = await slicer('POST', 'sessions', {
      name,
      sizeBytes: gcode.length,
      plainSizeBytes: gcode.length,
      encoding: 'identity',
      ...fields,
    });
    await slicer('PATCH', `sessions/${id}?offset=0`, gcode);
    await slicer('POST', `sessions/${id}/finish`);
    let uploadId: string | undefined;
    await until('the farm to read the file', async () => {
      const session = await slicer('GET', `sessions/${id}`);
      uploadId = session.result?.uploadId;
      return session.state !== 'processing';
    });
    return uploadId ?? '';
  };
}

/**
 * Sends plate 1 of the slicer project "Cat wand" through the admin's slicer address, as the
 * OrcaSlicer plugin does when its window picks "Wand handles x4" with **Remember for this slicer
 * plate** ticked and **New version right away** not: the file waits with the plate picked.
 */
async function sendCatWandFromSlicer(farm: DocsFarm): Promise<void> {
  const send = await slicerAddress(farm);
  await send(
    'Cat wand.gcode',
    fixtureGcode('orca-wand-handles-one-slot.gcode', 're-sliced for the docs'),
    {
      print: false,
      slicerPlate: { projectName: 'Cat wand', plateKey: '#1' },
      target: { plateId: farm.catalog.plates.handles },
      autoVersion: false,
      remember: true,
    },
  );
}

/** The wand handles' gcode with other objects on its bed, as `EXCLUDE_OBJECT_DEFINE` lines. */
function withObjects(defines: readonly string[], note: string): Uint8Array {
  const text = Buffer.from(fixtureGcode('orca-wand-handles-one-slot.gcode', note))
    .toString('latin1')
    .split('\n')
    .filter((line) => !line.startsWith('EXCLUDE_OBJECT_DEFINE'))
    .flatMap((line, index, lines) =>
      index === lines.findIndex((one) => one.startsWith('EXCLUDE_OBJECT_START'))
        ? [...defines, line]
        : [line],
    )
    .join('\n');
  return new TextEncoder().encode(text);
}

/** The wand handles' gcode that prints its plate this many times, as `M808` around its layers tells. */
function repeating(passes: number): Uint8Array {
  const lines = Buffer.from(fixtureGcode('orca-wand-handles-one-slot.gcode', 'handles on a belt'))
    .toString('latin1')
    .split('\n');
  const first = lines.indexOf(';LAYER_CHANGE');
  const last = lines.findLastIndex((line) => line.startsWith('EXCLUDE_OBJECT_END'));
  lines.splice(last + 1, 0, 'M808');
  lines.splice(first, 0, `M808 L${passes}`);
  return new TextEncoder().encode(lines.join('\n'));
}

/** "Belt handles.gcode" waits to be linked: it prints its four wand handles five times. */
async function beltHandlesWait(farm: DocsFarm): Promise<string> {
  return uploadFromBrowser(farm, 'Belt handles.gcode', repeating(5));
}

/** "Belt handles.gcode" linked to a plate of its own, whose code pushes the handles off the belt. */
async function beltHandles(farm: DocsFarm): Promise<{ id: string; plateId: string }> {
  const uploadId = await beltHandlesWait(farm);
  const upload = (await farm.send('admin', 'GET', `/api/uploads/${uploadId}`)) as {
    analysis: { objects: Array<{ name: string }> };
    proposal: { profileId: string };
  };
  const profiles = (await farm.send('admin', 'GET', '/api/filament-profiles')) as Array<{
    id: string;
    name: string;
  }>;
  const filament = profiles.find(({ name }) => name === PLATES_PROFILE);
  return (await farm.send('admin', 'POST', `/api/uploads/${uploadId}/confirm`, {
    profileId: upload.proposal.profileId,
    plate: { name: 'Belt handles', requiredTags: [] },
    clearsItself: true,
    objects: upload.analysis.objects.map(({ name }) => ({
      object: name,
      partId: farm.catalog.parts.handle,
    })),
    slots: [{ slot: 0, filamentProfileId: filament?.id, grams: 10, feed: 'tool' }],
    durationS: 2 * 3600,
    bedTempC: 60,
  })) as { id: string; plateId: string };
}

/** Ginger, a belt printer here, is in the third of the five passes of "Belt handles". */
export async function beltHandlesOnGinger(
  farm: DocsFarm,
  version?: { id: string },
  rowId?: string,
): Promise<void> {
  const { t } = farm;
  const printerId = farm.printerIds.Ginger;
  const sim = farm.sims.Ginger;
  const versionId = (version ?? (await beltHandles(farm))).id;
  const spoolId = t.farm.view(printerId)?.spool?.id ?? null;
  const [person] = (await farm.send('admin', 'GET', '/api/users')) as Array<{ id: string }>;
  sim.addLoops();
  const runId = await t.printStarts.start({
    printerId,
    target: { kind: 'version', versionId },
    slots: [{ slot: 0, spoolId, filamentId: spoolId === null ? null : '1', manual: null }],
    by: person?.id ?? null,
    overrideBlock: true,
    power: 'wait',
    ...(rowId === undefined ? {} : { row: { rowId, orderId: null } }),
  });
  const run = () => t.runs.get(runId);
  await until('the bed to heat', () =>
    Boolean(t.farm.view(printerId)?.snapshot.heaters.some(({ target }) => target > 0)),
  );
  const path = (await run())?.path ?? '';
  sim.setFileMetadata(path, { estimated_time: 2 * 3600, filament_total: 4000 });
  sim.heatUp();
  await until('the belt to print', async () => (await run())?.state === 'printing');
  const seen = () => t.farm.view(printerId);
  while ((seen()?.passes?.number ?? 1) < 3 || (seen()?.passes?.progress ?? 0) < 0.4) {
    sim.tick(300);
    const { print_stats: job } = sim.status() as { print_stats: { print_duration: number } };
    await until('the farm to see the belt move', () => {
      return seen()?.snapshot.job.printDurationS === job.print_duration;
    });
  }
}

/**
 * "Belt handles" in the schedule: Ginger is in the third of the passes a row needs, more of them are
 * in the forecast, and Ginger made the plate five times the day before.
 */
async function beltSchedule(farm: DocsFarm): Promise<void> {
  const { t, printerIds } = farm;
  await catQueues(farm, { linked: true });
  const version = await beltHandles(farm);
  const day = (
    (await farm.send('admin', 'GET', `/api/locations/${farm.locationId}/queues`)) as Array<{
      id: string;
      preset: string | null;
    }>
  ).find((queue) => queue.preset === 'day');
  const row = (await farm.send('admin', 'POST', `/api/queues/${day?.id}/rows`, {
    plateIds: [version.plateId],
    targets: { [farm.catalog.parts.handle]: 60 },
    rules: {},
    group: { newAt: 1 },
  })) as { id: string };
  const from = farm.now().getTime() - 26 * 3600_000;
  let first: string | null = null;
  for (let pass = 1; pass <= 5; pass++) {
    const start = new Date(from + (pass - 1) * 2 * 3600_000);
    const end = new Date(start.getTime() + 2 * 3600_000);
    const run: { id: string } = await t.runs.create({
      printerId: printerIds.Ginger,
      printerName: 'Ginger',
      versionId: version.id,
      source: 'manager',
      startedBy: null,
      path: 'Belt handles.gcode',
      state: 'printing',
      yields: { [farm.catalog.parts.handle]: 4 },
      allocation: [],
      slots: [{ slot: 0, spoolId: '11', filamentId: '1', manual: null }],
      overrides: { block: null, overBudget: false },
      at: start,
      rowId: null,
      loop: { pass, markMm: 0, markS: 0, ...(first === null ? {} : { id: first }) },
      ended: { outcome: 'complete', at: end, printedS: 2 * 3600 },
    });
    first ??= run.id;
  }
  await beltHandlesOnGinger(farm, version, row.id);
  await farm.send('admin', 'PUT', '/api/scheduler/mode', { mode: 'on' });
}

/** Objects no plate of the docs farm holds, as an exporter names them. */
const UNKNOWN_OBJECTS = [
  'WAND_GRIP_V3.stl_id_0_copy_0',
  'MOUSE_LID_FINAL.stl_id_1_copy_0',
  'temp_tower.stl_id_2_copy_0',
] as const;

/** Uploads a gcode as the browser does, as the admin, and answers the waiting upload. */
async function uploadFromBrowser(farm: DocsFarm, name: string, gcode: Uint8Array): Promise<string> {
  const answer = await farm.api(`/api/uploads?source=browser&name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: gcode,
  });
  if (!answer.ok) throw new Error(`Upload of ${name} answered ${answer.status}`);
  const { result } = (await answer.json()) as { result: { upload?: { id: string } } };
  return result.upload?.id ?? '';
}

/** Moves the time an upload came in, which the database sets on its own clock. */
async function arrivedAt(farm: DocsFarm, uploadId: string, hoursAgo: number): Promise<void> {
  await farm.t.database.db
    .updateTable('plate_uploads')
    .set({ created_at: new Date(farm.now().getTime() - hoursAgo * 3600_000) })
    .where('id', '=', uploadId)
    .execute();
}

/**
 * Four one-off files on the Plates page: "Keychain cat" printing on Ginger, a laser mouse that
 * needs a filament change at a pause and so starts nowhere, a whisker comb not printed yet and a
 * cat bookmark printed three times, last on Luna.
 */
async function oneOffFiles(farm: DocsFarm): Promise<void> {
  const { t } = farm;
  const send = await slicerAddress(farm);
  const once = { print: false, oneOff: { printerId: null } };
  const hours = (n: number) => new Date(farm.now().getTime() - n * 3600_000);

  const bookmark = await send(
    'Cat bookmark.gcode',
    fixtureGcode('orca-wand-handles-one-slot.gcode', 'a cat bookmark'),
    once,
  );
  await arrivedAt(farm, bookmark, 20);
  // Printed three times: twice on Tom yesterday, and on Luna this morning.
  for (const [printer, start, end] of [
    ['Tom', 19, 17],
    ['Tom', 16, 14],
    ['Luna', 3, 5 / 6],
  ] as const) {
    await t.runs.create({
      printerId: farm.printerIds[printer],
      printerName: printer,
      versionId: null,
      uploadId: bookmark,
      source: 'manager',
      startedBy: null,
      path: 'One-off/Cat bookmark.gcode',
      state: 'printing',
      yields: {},
      allocation: [],
      slots: [],
      overrides: { block: null, overBudget: false },
      at: hours(start),
      ended: { outcome: 'complete', at: hours(end), printedS: Math.round((start - end) * 3600) },
    });
  }

  const comb = await uploadFromBrowser(
    farm,
    'Whisker comb.gcode',
    fixtureGcode('orca-wand-handles-one-slot.gcode', 'a whisker comb'),
  );
  await farm.send('admin', 'POST', `/api/uploads/${comb}/one-off`);
  await arrivedAt(farm, comb, 1.5);

  const mouse = await send(
    'Laser mouse two colours.gcode',
    fixtureGcode('prusa-laser-mouse-pause-change.gcode', 'two colours'),
    once,
  );
  await arrivedAt(farm, mouse, 0.75);

  const keychain = await send(
    'Keychain cat.gcode',
    fixtureGcode('orca-wand-handles-one-slot.gcode', 'a keychain cat'),
    once,
  );
  await arrivedAt(farm, keychain, 0.5);
  // Printing on Ginger, 34 % of the way through (2448 s of two hours).
  const printerId = farm.printerIds.Ginger;
  const sim = farm.sims.Ginger;
  const path = 'One-off/Keychain cat.gcode';
  sim.files.put(path, new Uint8Array(4));
  sim.setFileMetadata(path, { estimated_time: 2 * 3600 });
  const run = await t.runs.create({
    printerId,
    printerName: 'Ginger',
    versionId: null,
    uploadId: keychain,
    source: 'manager',
    startedBy: null,
    path,
    state: 'starting',
    yields: {},
    allocation: [],
    slots: [],
    overrides: { block: null, overBudget: false },
    at: t.clock.now(),
  });
  await t.hooks.runChanged.promise({ runId: run.id, printerId });
  sim.startPrint(path);
  await until(
    'the keychain to print',
    async () => (await t.runs.get(run.id))?.state === 'printing',
  );
  sim.setStatus({
    print_stats: { state: 'printing', filename: path, print_duration: 2448 },
    heater_bed: { temperature: 60, target: 60, power: 0.3 },
    extruder: { temperature: 215, target: 215, power: 0.4 },
    virtual_sdcard: { progress: 0.34 },
  });
  await until('Ginger to be a third through', () => {
    return t.farm.view(printerId)?.snapshot.job.printDurationS === 2448;
  });
}

/** A file dropped in the browser that waits to be linked: a pass that cleans the bed. */
/** "Twin wand.gcode" waits: a left and a right wand handle, two parts the catalog does not have. */
async function twinWandWaits(farm: DocsFarm): Promise<void> {
  await uploadFromBrowser(
    farm,
    'Twin wand.gcode',
    fixtureGcode('superslicer-twins-two-tools.gcode', 'a twin wand'),
  );
}

async function bedSweepWaits(farm: DocsFarm): Promise<void> {
  await uploadFromBrowser(
    farm,
    'Bed sweep.gcode',
    fixtureGcode('orca-wand-handles-one-slot.gcode', 'a bed sweep'),
  );
}

/**
 * Sign-in with Google set up as the guide describes: the farm's public address, the client ID, a
 * saved secret and new users from catfarm.example.
 */
async function googleSignIn(farm: DocsFarm): Promise<void> {
  await farm.send('admin', 'PUT', '/api/settings/farm', {
    publicUrl: 'https://farm.catfarm.example',
    googleClientId: '1234-catfarm.apps.googleusercontent.com',
    googleNewUsers: 'on',
    googleDomains: 'catfarm.example',
  });
  await farm.send('admin', 'PUT', '/api/settings/google/client-secret', {
    value: 'docs-farm-only-secret',
  });
}

/**
 * The Google Chat bot set up and heard from: a service account key made here for the shots (not a
 * real account), and a request from Google a quarter of an hour ago.
 */
async function googleChatBot(farm: DocsFarm): Promise<void> {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await farm.send('admin', 'PUT', '/api/settings/google/service-account-key', {
    value: JSON.stringify({
      type: 'service_account',
      client_email: 'farm-bot@catfarm-123.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    }),
  });
  await farm.send('admin', 'PUT', '/api/channel-links/google-chat/bot', {
    username: 'google-chat-app',
    lastEventAt: new Date(farm.now().getTime() - 15 * 60_000).toISOString(),
  });
}

/** The id of the admin the shots sign in as. */
async function adminId(farm: DocsFarm): Promise<string> {
  const row = await farm.t.database.db
    .selectFrom('users')
    .select('id')
    .where('username', '=', DOCS_ADMIN.username)
    .executeTakeFirstOrThrow();
  return row.id;
}

/** The admin's own Telegram chat, linked, so the account page lists it with its switch. */
/**
 * Makes Tom a K1C with Helper Script whose model has the board fan quirk ticked, and waits until the
 * farm's file carries it (F184).
 */
async function tomWithBoardFanQuirk(farm: DocsFarm): Promise<void> {
  const tom = farm.printerIds.Tom;
  farm.sims.Tom.setKlipperSections({
    'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
    'temperature_fan soc_fan': { pin: 'PB2', target_temp: '45' },
    fan_feedback: {},
  });
  const modelId = (await farm.t.printers.get(tom))?.modelId;
  if (modelId == null) throw new Error('Tom has no model');
  await farm.send('admin', 'PUT', `/api/printer-models/${modelId}/settings`, {
    quirkBoardFan: 'on',
  });
  await until('the quirk in Tom’s file', () =>
    (farm.t.farm.view(tom)?.farmConfig?.items ?? []).some((item) => item.kind === 'quirk'),
  );
}

async function linkedTelegramChat(farm: DocsFarm): Promise<void> {
  const now = farm.t.clock.now();
  await farm.t.channels.createCode(
    await adminId(farm),
    'telegram',
    'docs-code',
    new Date(now.getTime() + 600_000),
  );
  await farm.t.channels.redeemCode('docs-code', 'telegram', '4242', now, {
    locale: 'en',
    actor: '4242',
  });
}

/** Push turned on for the admin on the phone that takes the shot, and on a laptop. */
async function pushDevices(farm: DocsFarm): Promise<void> {
  const laptop = await farm.t.login(DOCS_ADMIN.username, DOCS_ADMIN.password);
  const devices = [
    { name: 'Chrome on Android', session: farm.sessions.admin },
    { name: 'Firefox on Linux', session: laptop },
  ];
  for (const { name, session } of devices) {
    const added = await farm.t.app.inject({
      method: 'POST',
      url: '/api/push/devices',
      cookies: { pb_session: session },
      payload: {
        endpoint: `https://fcm.googleapis.com/fcm/send/${name.replaceAll(' ', '-')}`,
        p256dh: 'docs',
        auth: 'docs',
        name,
      },
    });
    if (added.statusCode !== 201) throw new Error(`Could not turn push on: ${added.body}`);
    // The list is in the order they were added.
    farm.t.clock.advance(60_000);
  }
}

/** The "Night shift" Telegram group, linked by the admin, so the Groups section lists it. */
async function nightShiftGroup(farm: DocsFarm): Promise<void> {
  const now = farm.t.clock.now();
  const code = 'docs-group-code';
  await farm.t.channels.createCode(
    await adminId(farm),
    'telegram',
    createHash('sha256').update(code.toUpperCase()).digest('hex'),
    new Date(now.getTime() + 600_000),
  );
  await farm.send('admin', 'POST', '/api/channel-links/redeem', {
    channel: 'telegram',
    address: '-1007',
    code,
    chatKind: 'group',
    title: 'Night shift',
  });
}

/** The team's Google Chat space, linked by the admin, so the Google page lists it. */
async function linkedSpace(farm: DocsFarm): Promise<void> {
  const now = farm.t.clock.now();
  const code = 'docs-space-code';
  await farm.t.channels.createCode(
    await adminId(farm),
    'google-chat',
    createHash('sha256').update(code.toUpperCase()).digest('hex'),
    new Date(now.getTime() + 600_000),
  );
  await farm.send('admin', 'POST', '/api/channel-links/redeem', {
    channel: 'google-chat',
    address: 'spaces/catfarm',
    code,
    chatKind: 'group',
    title: 'Cat farm',
  });
}

/** The token in the address of a bot's Connect button in the docs. */
const DOCS_OFFER = 'docs-farm-only-offer';

/** An offer to link the team's Google Chat space, as the bot's Connect button carries it. */
async function googleChatOffer(farm: DocsFarm): Promise<void> {
  const now = farm.t.clock.now();
  await farm.t.channels.createOffer(
    {
      tokenHash: createHash('sha256').update(DOCS_OFFER).digest('hex'),
      channel: 'google-chat',
      address: 'spaces/catfarm',
      chatKind: 'group',
      title: 'Cat farm',
      actor: 'users/101',
      expiresAt: new Date(now.getTime() + 15 * 60_000),
    },
    now,
  );
}

/** Clicks the button whose name matches, in either language, and waits for its menu. */
function openMenu(name: RegExp): NonNullable<Shot['prepare']> {
  return async (_farm, page) => {
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('menu').waitFor();
  };
}

/** Opens Old versions in the file settings and waits until the files are counted. */
const openOldVersions: NonNullable<Shot['prepare']> = async (_farm, page) => {
  await page.getByRole('button', { name: /^(Old versions|Старі версії)$/ }).click();
  await page.getByText(/^\d.*(files of|файли) \d/).waitFor();
};

/** Presses the button whose name matches, in either language, and waits for its dialog. */
function press(name: RegExp): NonNullable<Shot['prepare']> {
  return async (_farm, page) => {
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('dialog').waitFor();
  };
}

/** Clears Ginger's wand handles with "Repair, all rejected", a clogged nozzle and the extruder. */
async function gingerInRepair(farm: DocsFarm): Promise<void> {
  await handlesOnGinger(farm);
  await farm.send('operator', 'POST', '/api/printers/plate-cleared', {
    printers: [
      {
        id: farm.printerIds.Ginger,
        outcome: 'repair_all_rejected',
        reasons: ['clogged_nozzle', 'extruder'],
      },
    ],
  });
  await until('Ginger to be out of service', () => {
    return farm.t.farm.view(farm.printerIds.Ginger)?.mode === 'out_of_service';
  });
}

/** Luna's own files, changed over three days and of different print times, for the Files tab. */
async function catFilesOnLuna(farm: DocsFarm): Promise<void> {
  const sim = farm.sims.Luna;
  const now = Math.floor(farm.t.clock.now().getTime() / 1000);
  const HOUR = 3600;
  const files = [
    { path: 'Laser mouse x2.gcode', ageH: 3, printS: 2 * HOUR + 40 * 60 },
    { path: 'Calibration cube.gcode', ageH: 30, printS: 25 * 60 },
    { path: 'Scratching post base.gcode', ageH: 52, printS: 5 * HOUR + 10 * 60 },
    { path: 'Feather clips x12.gcode', ageH: 75, printS: HOUR + 15 * 60 },
  ];
  for (const file of files) {
    sim.files.put(file.path, new Uint8Array(4), now - file.ageH * HOUR);
    sim.files.setMetadata(file.path, { slicer: 'OrcaSlicer', estimated_time: file.printS });
  }
}

/** Opens "Repair, all rejected…" and ticks a clogged nozzle and "Other" with a note. */
/** Forty cleared prints of wand handles over a month, six of them with rejects, for Rejects. */
async function monthOfRejects(farm: DocsFarm): Promise<void> {
  const { t, catalog } = farm;
  const DAY = 24 * 3600_000;
  const now = farm.now().getTime();
  const version = await t.database.db
    .selectFrom('plate_versions')
    .select('id')
    .where('plate_id', '=', catalog.plates.handles)
    .executeTakeFirstOrThrow();
  const reasons = (await farm.send('admin', 'GET', '/api/reject-reasons')) as Array<{
    id: string;
    key: string | null;
  }>;
  const reason = (key: string) => reasons.find((one) => one.key === key)?.id ?? null;
  // Which of the forty had rejects, how many of the four handles, and why.
  const rejected = new Map<number, readonly [number, string | null]>([
    [2, [4, 'off_bed']],
    [6, [4, 'off_bed']],
    [11, [1, 'stringing']],
    [17, [2, 'layer_shift']],
    [26, [1, null]],
    [35, [2, 'stringing']],
  ]);
  for (let index = 0; index < 40; index += 1) {
    const name = PRINTER_NAMES[index % PRINTER_NAMES.length] ?? 'Luna';
    const at = new Date(now - DAY - index * 0.7 * DAY);
    const [count, key] = rejected.get(index) ?? [0, null];
    const run = await t.database.db
      .insertInto('print_runs')
      .values({
        printer_id: farm.printerIds[name],
        printer_name: name,
        version_id: version.id,
        source: 'manager',
        state: 'ended',
        outcome: 'complete',
        yields: JSON.stringify({ [catalog.parts.handle]: 4 }),
        rejects: JSON.stringify(count === 0 ? {} : { [catalog.parts.handle]: count }),
        reject_reason_id: key === null ? null : reason(key),
        reached_at: JSON.stringify({ ended: at.toISOString() }),
        created_at: new Date(at.getTime() - 3 * 3600_000),
        settled_at: at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await t.database.db
      .insertInto('print_run_slots')
      .values({ run_id: run.id, slot: 0, filament_id: index % 3 === 2 ? '2' : '1' })
      .execute();
    await t.database.db
      .insertInto('print_run_allocations')
      .values({ run_id: run.id, position: 0, part_id: catalog.parts.handle, count: 4 })
      .execute();
  }
}

/**
 * A month of work on every printer, for the time and bed columns of Printer condition: each prints
 * in a rhythm of its own, waits to be cleared and stands idle; Ginger was out of reach for two days
 * and Smudge out of service for one; Luna and Smudge measured their beds every few days, Smudge's
 * bed drifting up.
 */
async function monthOfWork(farm: DocsFarm): Promise<void> {
  const db = farm.t.database.db;
  const HOUR = 3600_000;
  const now = farm.now().getTime();
  const start = now - 31 * 24 * HOUR;
  await db
    .updateTable('printers')
    .set({ created_at: new Date(start - 30 * 24 * HOUR) })
    .execute();
  // Hours of printing, waiting to be cleared and idle, over and over.
  const rhythm: Record<PrinterName, readonly [number, number, number]> = {
    Luna: [6, 0.5, 1],
    Tom: [4, 2, 2],
    Ginger: [8, 1, 3],
    Smudge: [3, 3, 4],
  };
  for (const name of PRINTER_NAMES) {
    const [printing, waiting, idle] = rhythm[name];
    const rows = [];
    // Up to a day ago, so nothing seeded overlaps what the printers do on screen.
    for (let at = start; at + (printing + waiting) * HOUR < now - 24 * HOUR; ) {
      const ended = at + printing * HOUR;
      rows.push({
        printer_id: farm.printerIds[name],
        printer_name: name,
        source: 'manager' as const,
        state: 'ended',
        outcome: 'complete',
        yields: JSON.stringify({}),
        reached_at: JSON.stringify({ ended: new Date(ended).toISOString() }),
        printed_s: printing * 3600,
        created_at: new Date(at),
        settled_at: new Date(ended + waiting * HOUR),
      });
      at = ended + (waiting + idle) * HOUR;
    }
    await db.insertInto('print_runs').values(rows).execute();
  }
  await db
    .insertInto('printer_downtime')
    .values([
      {
        printer_id: farm.printerIds.Ginger,
        kind: 'offline',
        started_at: new Date(now - 12 * 24 * HOUR),
        ended_at: new Date(now - 10 * 24 * HOUR),
      },
      {
        printer_id: farm.printerIds.Smudge,
        kind: 'out_of_service',
        started_at: new Date(now - 6 * 24 * HOUR),
        ended_at: new Date(now - 5 * 24 * HOUR),
      },
    ])
    .execute();
  const measurements = [];
  for (let day = 28; day > 1; day -= 4) {
    for (const [name, base, rise, durationS] of [
      ['Luna', 0.11, 0, 235],
      ['Smudge', 0.12, 0.004, 250],
    ] as const) {
      measurements.push({
        printer_id: farm.printerIds[name],
        kind: 'controlled',
        outcome: 'done',
        trigger: 'automatic',
        started_at: new Date(now - day * 24 * HOUR),
        duration_s: durationS + (day % 3) * 5,
        deviation_mm: Math.round((base + rise * (28 - day) + (day % 2) * 0.01) * 100) / 100,
        limit_mm: 0.3,
      });
    }
  }
  await db.insertInto('bed_measurements').values(measurements).execute();
  // The farm reads a printer's newest bed when it loads the printer. Luna prints and Smudge waits
  // for a check already, so loading them again latches nothing new.
  for (const name of ['Luna', 'Smudge'] as const) await farm.t.farm.reload(farm.printerIds[name]);
}

async function openRepairDialog(farm: DocsFarm, page: Page): Promise<void> {
  await openMenu(/^(More ways to clear|Інші способи зняти плиту)/)(farm, page);
  await page
    .getByRole('menuitem', { name: /^(Repair, all rejected…|Ремонт, усе в брак…)/ })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/^(Clogged nozzle|Забилось сопло)$/).click();
  await dialog.getByText(/^(Other|Інше)$/).click();
  const uk = (await page.evaluate("localStorage.getItem('pb.locale')")) === 'uk';
  await dialog.getByRole('textbox').fill(uk ? 'Тріснув обдув' : 'Cracked fan duct');
}

/** Tom's Klipper loses its board, and Smudge's does a second later, as when a power strip goes off. */
async function klipperStopsOnTom(farm: DocsFarm): Promise<void> {
  for (const name of ['Tom', 'Smudge'] as const) {
    farm.sims[name].setKlippy('shutdown', "Lost communication with MCU 'mcu'");
    await until(`${name}'s Klipper to stop`, () => {
      return farm.t.farm.view(farm.printerIds[name])?.state === 'error';
    });
  }
}

/** Presses "Explain" on Tom's page. */
async function explainTom(_farm: DocsFarm, page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /^(Explain why|Пояснити, чому)/ })
    .first()
    .click();
  await page.getByRole('heading', { name: /^(What to check|Що перевірити)$/ }).waitFor();
}

/** Presses the switch of forced moves on the Control tab, which asks before it turns on. */
async function askForcedMoves(page: Page): Promise<void> {
  // The switch's own input is hidden, so the press goes to its label.
  await page.locator('label', { hasText: 'FORCE_MOVE' }).click();
  await page.getByRole('dialog').waitFor();
}

/** One camera on Ginger. It has no stream, which moves: each run takes the same picture. */
async function cameraOnGinger(farm: DocsFarm): Promise<void> {
  farm.sims.Ginger.setWebcams([
    {
      name: 'Cam',
      service: 'mjpegstreamer',
      stream_url: '',
      snapshot_url: '/webcam/?action=snapshot',
    },
  ]);
  await until(
    "Ginger's camera",
    () => farm.t.farm.view(farm.printerIds.Ginger)?.cameras.length === 1,
  );
}

/** Opens the dialog that moves a printer by its camera, with the picture loaded. */
async function openMoveWithCamera(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^(Move with camera|Рух з камерою)/ }).click();
  await until('the picture in the dialog', () =>
    page.evaluate(
      "[...document.querySelectorAll('[role=dialog] img')].some((image) => image.naturalWidth > 0)",
    ),
  );
}

/** Asks the AI about Tom, whose Klipper stopped. */
async function askAboutTom(_farm: DocsFarm, page: Page): Promise<void> {
  await page.getByRole('button', { name: /^(Ask AI|Спитати ШІ)/ }).click();
  const uk = (await page.evaluate("localStorage.getItem('pb.locale')")) === 'uk';
  const words = HELP_TALK[uk ? 'uk' : 'en'];
  const field = page.getByRole('dialog').getByRole('textbox');
  await field.fill(words.stop);
  await field.press('Enter');
  await page.getByText(words.advice).waitFor();
}

export const shots: readonly Shot[] = [
  { name: 'farm-overview', route: '/', viewport: 'desktop' },
  {
    name: 'farm-filters',
    route: '/?state=printing',
    viewport: 'desktop',
    prepare: press(/^(Filters|Фільтри)/),
  },
  {
    name: 'access-add-user',
    route: '/access',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    prepare: press(/^(Add user|Додати користувача)$/),
  },
  {
    name: 'add-printer',
    route: '/farm/edit',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    prepare: press(/^(Add printer|Додати принтер)$/),
  },
  {
    // Smudge keeps the check of its first connection (farm.ts).
    name: 'printer-needs-check',
    route: '/printers/{Smudge}',
    viewport: 'desktop',
  },
  {
    name: 'quick-search',
    route: '/orders',
    viewport: 'desktop',
    height: 640,
    prepare: async (_farm, page) => {
      await page.keyboard.press('Control+k');
      await page.getByRole('combobox').fill('laser');
      await page.getByRole('option').first().waitFor();
    },
  },
  { name: 'filaments-colour-names', route: '/filaments', viewport: 'desktop' },
  {
    // A new filament profile: the menu counts it, and its card proposes an earlier one's links.
    name: 'filaments-new-profile',
    route: '/filaments?section=profiles',
    viewport: 'desktop',
    setUp: async (farm) => {
      await earlierProfile(farm);
      await newProfile(farm);
    },
    prepare: async (_farm, page) => {
      await page
        .getByRole('button', { name: /^(Link these|Привʼязати ці|Прив’язати ці)/ })
        .waitFor();
    },
  },
  {
    name: 'filaments-effects',
    route: '/filaments?section=effects',
    viewport: 'desktop',
    setUp: filamentsWithEffects,
  },
  {
    name: 'colour-suggestions',
    route: '/filaments',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: filamentsWithEffects,
    prepare: async (_farm, page) => {
      await page
        .getByRole('button', {
          name: /^(Suggest colours and effects|Запропонувати кольори й ефекти)$/,
        })
        .click();
      await page.getByRole('dialog').getByRole('checkbox').first().waitFor();
    },
  },
  {
    name: 'ai-connections',
    route: '/settings?tab=external-services&section=ai',
    viewport: 'desktop',
    height: 1920,
    setUp: async (farm) => {
      const whisker = await addWhiskerMini(farm);
      await addWhiskerLarge(farm);
      for (const use of ['colour_suggestions', 'farm_questions', 'commands']) {
        await farm.send('admin', 'PUT', `/api/settings/ai-uses/${use}`, { connectionId: whisker });
      }
      await farm.send('admin', 'PUT', '/api/settings/ai-uses/part_suggestions', {
        connectionId: whisker,
        sends: ['file_name', 'product_names', 'confirmed_objects'],
      });
    },
    prepare: async (_farm, page) => {
      await page.getByRole('article').nth(1).waitFor();
    },
  },
  {
    name: 'ai-replace-key',
    route: '/settings?tab=external-services&section=ai',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await addWhiskerLarge(farm);
    },
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Replace key|Замінити ключ)$/ }).click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    name: 'ai-turn-on',
    route: '/settings?tab=external-services&section=ai',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await addWhiskerMini(farm);
    },
    prepare: turnOn('colour_suggestions'),
  },
  {
    name: 'ai-turn-on-parts',
    route: '/settings?tab=external-services&section=ai',
    viewport: 'desktop',
    height: 1100,
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await addWhiskerMini(farm);
    },
    prepare: turnOn('part_suggestions'),
  },
  {
    name: 'ai-clients-consent',
    route: `/authorize?${CLAUDE_ASKS}`,
    viewport: 'desktop',
    crop: 'main .surface',
    setUp: aiClientsOn,
  },
  {
    name: 'ai-clients-account',
    route: '/account?tab=ai-clients',
    viewport: 'desktop',
    crop: 'role=tabpanel',
    setUp: async (farm) => {
      await aiClientsOn(farm);
      const me = (await farm.send('admin', 'GET', '/api/auth/me')) as { id: string };
      const client = { userId: me.id, kind: 'oauth', clientId: null } as const;
      const claude = { name: 'Claude', returnHost: 'claude.ai', parts: [...ACCESS_PARTS] };
      const code = {
        name: 'Claude Code',
        returnHost: 'localhost',
        parts: ['printers', 'production'] as AccessPart[],
      };
      const hoursAgo = (hours: number) => new Date(farm.now().getTime() - hours * 3_600_000);
      await farm.t.aiClients.create({ ...client, ...code }, [], hoursAgo(72), false);
      const { id } = await farm.t.aiClients.create(
        { ...client, ...claude },
        [],
        hoursAgo(48),
        false,
      );
      await farm.t.aiClients.touch(id, hoursAgo(2));
    },
  },
  {
    name: 'help-dialog',
    route: '/more',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: answeringModel,
    prepare: async (_farm, page) => {
      const uk = (await page.evaluate('document.documentElement.lang')) === 'uk';
      const talk = HELP_TALK[uk ? 'uk' : 'en'];
      await page.getByRole('button', { name: /^(Help|Довідка)$/ }).click();
      for (const [asked, question] of [talk.farm, talk.docs].entries()) {
        await page.getByRole('dialog').getByRole('textbox').fill(question);
        await page.keyboard.press('Enter');
        await page
          .getByRole('log')
          .getByText(asked === 0 ? /Luna (ends|закінчить) / : /^(Add Spoolman|Додати Spoolman)$/)
          .waitFor();
      }
    },
  },
  {
    name: 'printer-control',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'desktop',
    setUp: cameraOnGinger,
    prepare: async (_farm, page) => {
      await page.getByRole('heading', { name: /Movement|Рух/ }).waitFor();
    },
  },
  {
    name: 'printer-control-phone',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'phone',
    setUp: cameraOnGinger,
    prepare: async (_farm, page) => {
      await page.getByRole('heading', { name: /Movement|Рух/ }).waitFor();
    },
  },
  {
    name: 'move-with-camera',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'desktop',
    height: 800,
    setUp: cameraOnGinger,
    prepare: async (_farm, page) => openMoveWithCamera(page),
  },
  {
    name: 'move-with-camera-phone',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'phone',
    as: 'operator',
    setUp: cameraOnGinger,
    prepare: async (_farm, page) => openMoveWithCamera(page),
  },
  {
    name: 'force-move-dialog',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    prepare: async (_farm, page) => askForcedMoves(page),
  },
  {
    name: 'force-move-on',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'phone',
    as: 'operator',
    crop: '#control-move',
    prepare: async (_farm, page) => {
      await askForcedMoves(page);
      await page.getByRole('button', { name: /^(Turn on|Увімкнути)$/ }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await page
        .getByRole('button', { name: /^(Force Z|Примусово зсунути Z)/ })
        .first()
        .waitFor();
    },
  },
  {
    name: 'printer-console',
    route: '/printers/{Ginger}?tab=console',
    viewport: 'desktop',
    height: 960,
    prepare: async (farm, page) => {
      const { Ginger } = farm.sims;
      Ginger?.clearGcodeStore();
      Ginger?.noteCommand('SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60');
      Ginger?.noteCommand('STATUS');
      Ginger?.emitConsole('// Klipper state: Ready');
      Ginger?.noteCommand('G1 X400');
      Ginger?.emitConsole('!! Must home axis first: 400.000 0.000 0.000 [0.000]');
      Ginger?.noteCommand('PID_CALIBRATE HEATER=extruder TARGET=220');
      Ginger?.emitConsole(
        '// PID parameters: pid_Kp=22.140 pid_Ki=1.143 pid_Kd=107.241\n// The SAVE_CONFIG command will update the printer config file\n// with these parameters and restart the printer.',
      );
      await page.getByText('pid_Kp').waitFor();
      await page.getByRole('button', { name: /^STATUS/ }).waitFor();
    },
  },
  {
    name: 'cold-pull-dialog',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    prepare: async (farm, page) => {
      await page.getByRole('heading', { name: /Maintenance|Обслуговування/ }).waitFor();
      await press(/^(Start…|Почати…)$/)(farm, page);
    },
  },
  {
    // The bed is already at 60 °C, so the measurement does not wait for it to heat.
    name: 'bed-screws-dialog',
    route: '/printers/{Ginger}?tab=control',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      farm.sims.Ginger.setStatus({ heater_bed: { temperature: 60, target: 0 } });
      await until('Ginger’s bed at 60 °C', () =>
        (farm.t.farm.view(farm.printerIds.Ginger)?.snapshot.heaters ?? []).some(
          (heater) => heater.id === 'heater_bed' && heater.temperature >= 60,
        ),
      );
      await farm.send(
        'operator',
        'POST',
        `/api/printers/${farm.printerIds.Ginger}/maintenance/screws_tilt`,
        {
          bedC: 60,
        },
      );
    },
    prepare: async (farm, page) => {
      await page.getByRole('heading', { name: /Maintenance|Обслуговування/ }).waitFor();
      await press(/^(Measure…|Виміряти…)$/)(farm, page);
      await page.getByText(/out of tolerance|поза допуском/).waitFor();
    },
  },
  {
    // Luna's Klipper probes a bed mesh, and a cancel waits behind it (F188).
    name: 'printer-cancel-waiting',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      farm.sims.Luna.beginLongCommand('BED_MESH_CALIBRATE');
      const cancel = farm.send(
        'operator',
        'POST',
        `/api/printers/${farm.printerIds.Luna}/cancel-print`,
      );
      await until('the cancel at Luna', () =>
        farm.sims.Luna.received.some(({ method }) => method === 'printer.print.cancel'),
      );
      await farm.t.lightSchedule.advance(5_000);
      await cancel;
      await until('the cancel to wait', () => {
        return farm.t.farm.view(farm.printerIds.Luna)?.queuedAction?.action === 'cancel';
      });
    },
    prepare: async (_farm, page) => {
      await page.getByText(/^(The cancel waits|Скасування чекає)/).waitFor();
    },
  },
  {
    // Luna prints, and a person asked for a firmware restart once the print ends (F208).
    name: 'printer-restart-after-print',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      await farm.send(
        'operator',
        'PUT',
        `/api/printers/${farm.printerIds.Luna}/restart-after-print`,
        { kind: 'firmware' },
      );
      await until('the restart to wait for Luna', () => {
        return (farm.t.farm.view(farm.printerIds.Luna)?.restartAfterPrint ?? null) !== null;
      });
    },
    prepare: async (_farm, page) => {
      await page.getByText(/^(The firmware restarts|Прошивка перезапуститься)/).waitFor();
    },
  },
  {
    // Luna prints four wand handles; the third is already skipped, the second printing now, and the
    // operator has picked the fourth to exclude (12.4bo).
    name: 'printer-exclude-object',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    height: 1300,
    setUp: async (farm) => {
      const handle = (index: number) => {
        const y = 50 + index * 35;
        return {
          name: `HANDLE_${index + 1}`,
          center: [110, y + 8],
          polygon: [
            [50, y],
            [170, y],
            [170, y + 16],
            [50, y + 16],
          ],
        };
      };
      farm.sims.Luna.setStatus({
        exclude_object: {
          objects: [0, 1, 2, 3].map(handle),
          excluded_objects: ['HANDLE_3'],
          current_object: 'HANDLE_2',
        },
      });
    },
    prepare: async (farm, page) => {
      await press(/^(Exclude an object…|Виключити об’єкт…)$/)(farm, page);
      await page.getByRole('option', { name: /HANDLE_4/ }).click();
      await page.getByRole('button', { name: /^(Exclude object 4|Виключити об’єкт 4)$/ }).waitFor();
    },
  },
  {
    name: 'kiosk-control',
    route: '/printers/{Ginger}',
    viewport: 'tablet',
    as: 'kiosk',
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Control|Керування)$/ }).click();
      await page.getByRole('heading', { name: /Movement|Рух/ }).waitFor();
    },
  },
  {
    // Ginger's bed measured once on request, with the check on and no soak, so the panel holds a value.
    name: 'bed-level-measure',
    route: '/printers/{Ginger}?tab=system',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=region[name=/^(Bed level|Рівень столу)$/]',
    setUp: async (farm) => {
      await farm.send('admin', 'PUT', '/api/settings/farm', { bedCheck: 'on', bedSoakMin: 0 });
      const ginger = farm.printerIds.Ginger;
      farm.sims.Ginger.setStatus({ heater_bed: { temperature: 60, target: 0 } });
      farm.sims.Ginger.nextProbe([
        [0.02, 0.06, 0.11, 0.08, 0.03],
        [0.0, 0.04, 0.09, 0.07, 0.01],
        [-0.03, 0.01, 0.05, 0.04, -0.02],
        [-0.05, -0.02, 0.02, 0.0, -0.04],
        [-0.08, -0.05, -0.01, -0.03, -0.07],
      ]);
      await until('Ginger’s bed check', () => {
        const bed = farm.t.farm.view(ginger)?.bedLevel;
        return bed?.enabled === true && bed.availability === 'available';
      });
      await farm.send('operator', 'POST', `/api/printers/${ginger}/bed-measurements`, {});
      await until('Ginger’s measurement', () => {
        const bed = farm.t.farm.view(ginger)?.bedLevel;
        return bed?.running === null && bed.latest.controlled !== null;
      });
    },
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Measure bed|Виміряти стіл)$/ }).waitFor();
    },
  },
  {
    name: 'printer-maintenance-settings',
    route: '/printers/{Ginger}/settings',
    viewport: 'desktop',
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Maintenance|Обслуговування)$/ }).click();
      await page.getByRole('heading', { name: /Allowed macros|Дозволені макроси/ }).waitFor();
    },
  },
  {
    name: 'telegram-link',
    route: '/notification-settings?section=channels',
    viewport: 'desktop',
    crop: 'role=region[name="Telegram"]',
    setUp: linkedTelegramChat,
    prepare: async (_farm, page) => {
      await page
        .getByRole('switch', { name: /^(Send notifications here|Надсилати сповіщення сюди)$/ })
        .waitFor();
    },
  },
  {
    name: 'push-devices',
    route: '/notification-settings?section=channels',
    viewport: 'phone',
    crop: 'role=region[name=/^(Push notifications|Push-сповіщення)$/]',
    setUp: pushDevices,
    prepare: async (_farm, page) => {
      await page.getByText(/^(This device, on since|Цей пристрій, увімкнено з)/).waitFor();
    },
  },
  {
    name: 'connect-chat',
    route: `/connect/${DOCS_OFFER}`,
    viewport: 'phone',
    setUp: googleChatOffer,
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Connect|Підключити)$/ }).waitFor();
    },
  },
  {
    name: 'sign-in-google',
    route: '/',
    viewport: 'desktop',
    signedOut: true,
    crop: 'main > div',
    setUp: googleSignIn,
    prepare: async (_farm, page) => {
      await page
        .getByRole('link', { name: /^(Sign in with Google|Увійти через Google)$/ })
        .waitFor();
    },
  },
  {
    name: 'google-settings',
    route: '/settings?tab=external-services&section=google',
    viewport: 'desktop',
    height: 1470,
    setUp: async (farm) => {
      await googleSignIn(farm);
      await googleChatBot(farm);
    },
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Replace file|Замінити файл)$/ }).waitFor();
      await page.getByText(/^(The bot is reachable|Бот на зв’язку)$/).waitFor();
    },
  },
  {
    // How the farm shows a spool, with the spool on Luna as its example (spool label design).
    name: 'spoolman-spool-display',
    route: '/settings?tab=external-services&section=spoolman',
    viewport: 'desktop',
    crop: 'section:has(h2:text-matches("^(How to show a spool|Як показувати котушку)$"))',
    setUp: async (farm) => {
      await catPlaColours(farm);
      await lunaOnSpool11(farm);
    },
    prepare: async (_farm, page) => {
      await page
        .getByText(
          /^(Example: a spool on a printer now|Приклад: котушка, що зараз стоїть на принтері)$/,
        )
        .waitFor();
    },
  },
  {
    name: 'space-settings',
    route: '/settings?tab=external-services&section=google',
    viewport: 'desktop',
    crop: 'role=dialog',
    height: 1100,
    setUp: async (farm) => {
      await googleChatBot(farm);
      await linkedSpace(farm);
    },
    prepare: async (_farm, page) => {
      await page
        .getByRole('button', { name: /^(Configure Cat farm|Налаштувати: Cat farm)$/ })
        .click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    // The docs admin is whiskers, so the linked account is whiskers@example.com.
    name: 'account-google',
    route: '/account',
    viewport: 'desktop',
    crop: 'role=region[name="Google"]',
    setUp: async (farm) => {
      await googleSignIn(farm);
      const me = (await farm.send('admin', 'GET', '/api/auth/me')) as { id: string };
      await farm.t.identities.link({
        provider: 'google',
        subject: '104200000000000000001',
        email: 'whiskers@example.com',
        domain: null,
        userId: me.id,
        now: farm.now(),
      });
    },
    prepare: async (_farm, page) => {
      await page.getByText('whiskers@example.com').waitFor();
    },
  },

  // Daily work: phone, as the operator.
  {
    name: 'farm-phone',
    route: '/',
    viewport: 'phone',
    as: 'operator',
    setUp: operatorWeek,
  },
  {
    name: 'next-visit-going',
    route: '/',
    viewport: 'phone',
    as: 'operator',
    crop: 'section:has(h2:text-matches("^(Next visit|Наступний обхід)"))',
    setUp: async (farm) => {
      await operatorWeek(farm);
      await farm.send('operator', 'POST', '/api/visit/on-my-way');
    },
  },
  { name: 'walk-through', route: '/walk?printer={Smudge}', viewport: 'phone', as: 'operator' },
  {
    name: 'my-schedule',
    route: '/account?tab=schedule',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      await operatorWeek(farm);
      await farm.send('operator', 'POST', '/api/schedules/exceptions', {
        locationId: farm.locationId,
        date: '2026-10-30',
        kind: 'off',
      });
    },
  },
  {
    // Someone is always there on weekdays; at the weekend the hours only say someone may be there.
    name: 'location-hours',
    route: '/settings?tab=locations',
    viewport: 'desktop',
    crop: 'role=dialog',
    height: 1500,
    setUp: async (farm) => {
      await farm.send('admin', 'PUT', `/api/locations/${farm.locationId}/hours`, {
        weekly: [
          ...[1, 2, 3, 4, 5].map((day) => ({ day, from: '09:00', to: '20:00' })),
          { day: 6, from: '10:00', to: '18:00' },
          { day: 7, from: '10:00', to: '16:00' },
        ],
        breaks: [],
        assumedDays: [6, 7],
      });
    },
    prepare: press(/^(Working hours|Робочі години)$/),
  },
  {
    name: 'calendar-month',
    route: '/calendar?view=month',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      await operatorWeek(farm);
      await farm.send('admin', 'PUT', `/api/schedules/me/${farm.locationId}`, {
        weekly: [1, 3, 5].map((day) => ({ day, from: '14:00', to: '20:00' })),
      });
    },
  },
  {
    name: 'calendar-teams',
    route: '/calendar?view=people',
    viewport: 'desktop',
    crop: 'section:has(> div > h2:text-matches("^(Teams|Команди)$"))',
    setUp: async (farm) => {
      await operatorWeek(farm);
      await eveningTeam(farm);
    },
  },
  {
    name: 'needs-you-checks',
    route: '/',
    viewport: 'phone',
    as: 'operator',
    crop: 'section:has(h2:text-matches("^(Needs you|Потребують вас)"))',
    setUp: async (farm) => {
      await farm.t.farm.latchNeedsCheck(farm.printerIds.Ginger, 'reconnected');
      await finish(farm, 'Luna');
    },
  },
  {
    name: 'clear-plate-menu',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    setUp: handlesOnGinger,
    prepare: openMenu(/^(More ways to clear|Інші способи зняти плиту)/),
  },
  {
    name: 'rejects-dialog',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: handlesOnGinger,
    prepare: async (farm, page) => {
      await openMenu(/^(More ways to clear|Інші способи зняти плиту)/)(farm, page);
      await page.getByRole('menuitem', { name: /^(Some rejected…|Частковий брак…)/ }).click();
      await page.getByText(/^(How many parts|Скільки деталей)/).waitFor();
    },
  },
  {
    name: 'reject-reason',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: handlesOnGinger,
    prepare: async (farm, page) => {
      // Both languages share the farm, so the plate stays on it: only the page hears it was cleared.
      await page.route('**/api/printers/plate-cleared', (route) =>
        route.fulfill({ json: { printers: [], repeats: [] } }),
      );
      await openMenu(/^(More ways to clear|Інші способи зняти плиту)/)(farm, page);
      await page.getByRole('menuitem', { name: /^(All rejected|Усе в брак)/ }).click();
      await page.getByRole('button', { name: /^(Stringing|Павутиння)$/ }).waitFor();
    },
  },
  {
    name: 'repair-dialog',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: handlesOnGinger,
    prepare: openRepairDialog,
  },
  {
    // Ginger after "Repair, all rejected" with two reasons: out of service, with the repair line.
    name: 'printer-in-repair',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    setUp: gingerInRepair,
  },
  {
    // Ginger in repair, with the start dialog of a plate open from its Print tab.
    name: 'start-in-repair',
    route: '/printers/{Ginger}?tab=print',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: gingerInRepair,
    prepare: async (_farm, page) => {
      await page
        .getByRole('listitem')
        .filter({ hasText: 'Wand handles x4' })
        .getByRole('button', { name: /^(Print|Друкувати)$/ })
        .first()
        .click();
      await page
        .getByRole('checkbox', { name: /^(Print in repair|Друкувати на ремонті)/ })
        .waitFor();
    },
  },
  {
    // Luna's Files tab, newest first, with the sort beside List and Cards.
    name: 'printer-files',
    route: '/printers/{Luna}?tab=files',
    viewport: 'desktop',
    crop: 'main',
    setUp: catFilesOnLuna,
    prepare: async (_farm, page) => {
      await page.getByText('Laser mouse x2.gcode').waitFor();
    },
  },
  {
    name: 'printer-failed-print',
    route: '/printers/{Tom}',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      farm.sims.Tom.failPrint('Heater extruder not heating at expected rate');
      await until('Tom to need a check', () => {
        return farm.t.farm.view(farm.printerIds.Tom)?.needsCheck?.reason === 'print_failed';
      });
    },
  },
  {
    // Tom's Klipper stopped, and the operator asked why.
    name: 'explain-stop',
    route: '/printers/{Tom}',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: klipperStopsOnTom,
    prepare: explainTom,
  },
  {
    // The operator asks the AI about the same stop; the farm allows photos in questions.
    name: 'ask-ai-printer',
    route: '/printers/{Tom}',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await klipperStopsOnTom(farm);
      await answeringModel(farm, true);
      await farm.send('admin', 'PUT', '/api/settings/farm', { questionsAllowPhotos: 'on' });
    },
    prepare: askAboutTom,
  },
  {
    // Tom is a K1C with Helper Script; its model has the board fan quirk ticked (F184).
    name: 'printer-klipper-config',
    route: '/printers/{Tom}',
    viewport: 'desktop',
    crop: 'role=region[name=/^(Klipper config from the farm|Конфіг Klipper від ферми)$/]',
    setUp: tomWithBoardFanQuirk,
    prepare: async (_farm, page) => {
      await page.getByText('[include plastic-barrel.cfg]').waitFor();
    },
  },
  {
    // Tom's quirks: the Creality K1 group open with the board fan quirk ticked on its model (F184).
    name: 'printer-quirks-settings',
    route: '/printers/{Tom}/settings',
    viewport: 'desktop',
    setUp: tomWithBoardFanQuirk,
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Quirks|Примхи)$/ }).click();
      await page.getByRole('checkbox', { name: /mainboard fan|материнської плати/ }).waitFor();
    },
  },
  {
    name: 'filament-change-start',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=dialog',
    setUp: (farm) => changingFilament(farm, 'start'),
    prepare: async (_farm, page) => {
      await page
        .getByRole('button', { name: /^(Filament|Філамент)$/ })
        .first()
        .click();
      await page.getByRole('menuitem', { name: /^(Change filament…|Замінити філамент…)$/ }).click();
      await page.getByRole('radio', { name: /Cat PLA Pink/ }).click({ force: true });
      await page.getByRole('button', { name: /^(Take this spool|Взяти цю котушку)$/ }).click();
      await page.getByLabel(/^(Nozzle temperature|Температура сопла)/).fill('215');
      await page.keyboard.press('Tab');
    },
  },
  {
    name: 'filament-change-pull',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=dialog',
    setUp: (farm) => changingFilament(farm, 'pull'),
    prepare: press(/^(Continue|Продовжити)$/),
  },
  {
    name: 'filament-change-check',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=dialog',
    setUp: (farm) => changingFilament(farm, 'look'),
    prepare: press(/^(Continue|Продовжити)$/),
  },
  {
    name: 'spool-question',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    crop: 'section:has(h2:text-matches("^(Filament|Філамент)$"))',
    setUp: async (farm) => {
      farm.sims.Luna.setActiveSpool(11);
      await until('Luna to have spool 11', () => {
        return farm.t.farm.view(farm.printerIds.Luna)?.spool?.id === '11';
      });
      await farm.t.farm.askSpoolReplaced(farm.printerIds.Luna, '11');
    },
  },
  {
    // Grams corrected for Luna, with their explanation open (corrected grams design). A mouse shows it
    // without switching the number, so this one is not on a phone.
    name: 'spool-corrected',
    route: '/printers/{Luna}',
    viewport: 'desktop',
    // The panel fits without a scroll, which would close the explanation.
    height: 1300,
    crop: 'section:has(h2:text-matches("^(Filament|Філамент)$"))',
    setUp: lunaOnCorrectedSpool,
    prepare: async (_farm, page) => {
      await page.mouse.move(1, 1);
      await page.getByRole('button', { name: /^(Corrected weight|Скоригована вага)$/ }).hover();
      await page.getByRole('tooltip').waitFor();
    },
  },
  {
    // The unlink dialog on its second card, the list started from spool 11 (untracked filament 7.6).
    name: 'spool-unlink',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=dialog',
    setUp: async (farm) => {
      await catPlaColours(farm);
      await lunaOnSpool11(farm);
    },
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Unlink the spool|Відв’язати котушку)$/ }).click();
      await page.getByText(/^(Spool not tracked|Котушка без обліку)$/).click();
      await page.getByRole('checkbox', { name: /^(black|чорний)$/ }).waitFor();
    },
  },
  {
    // Luna without tracking: black Cat PLA Basic or any Cat PETG (untracked filament 10.1).
    name: 'spool-untracked',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    crop: 'section:has(h2:text-matches("^(Filament|Філамент)$"))',
    setUp: async (farm) => {
      const ids = await catPlaColours(farm);
      await lunaOnSpool11(farm);
      await farm.t.farm.unlinkSpool(farm.printerIds.Luna, {
        kind: 'untracked',
        entries: [
          { filamentProfileId: ids.pla, namedColourIds: [ids.black] },
          { filamentProfileId: ids.petg, namedColourIds: [] },
        ],
      });
    },
    prepare: async (_farm, page) => {
      await page.getByText(/^(Cat PETG)$/).waitFor();
    },
  },
  {
    // Luna as a printer with two tools: T0 with spool 11, T1 without tracking (per head design 2.1).
    name: 'spool-per-tool',
    route: '/printers/{Luna}',
    viewport: 'phone',
    as: 'operator',
    crop: 'section:has(h2:text-matches("^(Filament|Філамент)$"))',
    setUp: lunaWithTwoTools,
    prepare: async (_farm, page) => {
      await page.getByText(/^(Cat PETG)$/).waitFor();
    },
  },
  {
    // Change filament on Ginger while its laser mice pause: compatible black spools only.
    name: 'spool-paused-print',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    crop: 'role=dialog',
    setUp: miceOrderPausedOnGinger,
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Change filament|Змінити філамент)$/ }).click();
      await page
        .getByRole('checkbox', { name: /^(Order colours only|Лише кольори замовлень)$/ })
        .waitFor();
      await page
        .getByText(/^(Checking Spoolman for new spools…|Перевірка нових котушок у Spoolman…)$/)
        .waitFor({ state: 'detached' });
    },
  },
  {
    name: 'clearing-hold',
    route: '/',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      await finish(farm, 'Luna');
      await farm.send('admin', 'PUT', '/api/hold', {
        note: 'Visitors on site',
        endsAt: new Date(farm.now().getTime() + 3 * 3600_000).toISOString(),
        announce: { recipients: 'nobody', groupChats: false },
      });
    },
  },
  {
    name: 'print-blocks',
    route: '/print-blocks',
    viewport: 'phone',
    as: 'operator',
    setUp: async (farm) => {
      await farm.send('admin', 'POST', '/api/print-blocks', {
        scope: { kind: 'printer', id: farm.printerIds.Ginger },
        note: 'Moving Ginger to the new rack',
        timing: {
          kind: 'once',
          until: new Date(farm.now().getTime() + 2.5 * 3600_000).toISOString(),
        },
      });
      await farm.send('admin', 'POST', '/api/print-blocks', {
        scope: { kind: 'location', id: farm.locationId },
        note: 'Night at home',
        timing: {
          kind: 'weekly',
          stretches: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '22:00', to: '07:00' })),
        },
        policy: { preheatBeforeEndMin: 10, autoStartAfter: true },
      });
    },
  },
  {
    name: 'printer-condition',
    route: '/condition',
    viewport: 'phone',
    as: 'operator',
    setUp: monthOfWork,
  },
  {
    name: 'printer-condition-time',
    route: '/condition?printer={Smudge}',
    viewport: 'desktop',
    setUp: monthOfWork,
  },
  {
    name: 'rejects-page',
    route: '/rejects',
    viewport: 'desktop',
    height: 1300,
    setUp: monthOfRejects,
  },

  // Orders.
  {
    name: 'order-form-dates',
    route: '/orders',
    viewport: 'desktop',
    crop: 'section:has(> div > h2:text-matches("^(How many and when|Скільки і коли)$"))',
    setUp: async (farm) => {
      await wandsByDates(farm);
    },
    prepare: async (_farm, page) => {
      await openWandsByDates(page);
      await page.getByRole('link', { name: /^(Edit|Змінити)$/ }).click();
      await page.getByRole('textbox', { name: /^(Quantity|Кількість) 2$/ }).waitFor();
    },
  },
  {
    name: 'order-dates',
    route: '/orders',
    viewport: 'desktop',
    setUp: async (farm) => {
      await catQueues(farm, { player: true, linked: true });
      await wandsByDates(farm);
    },
    prepare: async (_farm, page) => {
      await openWandsByDates(page);
      // The radio itself is hidden; its label takes the press.
      await page.getByText(/^(By dates|За датами)$/).click();
      await page
        .getByText(/^(The forecast|On time|Late|За прогнозом|Встигає|Запізниться)/)
        .first()
        .waitFor();
    },
  },

  // Queues and the scheduler.
  {
    name: 'queues-list',
    route: '/queues',
    viewport: 'desktop',
    height: 1100,
    // Queue ends come from the forecast, which runs only while auto starts are on.
    setUp: async (farm) => {
      await catQueues(farm, { player: true, linked: true });
      await wandsOrderInQueues(farm);
    },
  },
  ...(['desktop', 'phone'] as const).map(
    (viewport): Shot => ({
      name: viewport === 'phone' ? 'queue-dialog-conditions-phone' : 'queue-dialog-conditions',
      route: '/queues',
      viewport,
      ...(viewport === 'desktop' ? { height: 1500 } : {}),
      crop: 'fieldset:has(> legend:text-matches("^(Conditions|Умови)$"))',
      setUp: async (farm) => {
        await catQueues(farm);
        await weekendNight(farm);
      },
      prepare: async (_farm, page) => {
        const night = page.getByRole('region', { name: /^(Night|Ніч)$/ });
        await night.getByRole('button', { name: /^(Queue actions|Дії з чергою)$/ }).click();
        await page
          .getByRole('menuitem', { name: /^(Name, colour and conditions|Назва, колір і умови)$/ })
          .click();
        const section = page.locator('fieldset:has(> legend:text-matches("^(Conditions|Умови)$"))');
        await section.waitFor();
        await section.scrollIntoViewIfNeeded();
      },
    }),
  ),
  {
    name: 'queue-dialog-pick',
    route: '/queues',
    viewport: 'phone',
    crop: '[role="radiogroup"]:has-text("first"), [role="radiogroup"]:has-text("першим")',
    setUp: (farm) => catQueues(farm),
    prepare: async (_farm, page) => {
      const night = page.getByRole('region', { name: /^(Night|Ніч)$/ });
      await night.getByRole('button', { name: /^(Queue actions|Дії з чергою)$/ }).click();
      await page
        .getByRole('menuitem', { name: /^(Name, colour and conditions|Назва, колір і умови)$/ })
        .click();
      const field = page.getByRole('radiogroup', {
        name: /^(What to take from a group first|Що брати з групи першим)$/,
      });
      await field.waitFor();
      await field.scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'queue-dialog-team',
    route: '/queues',
    viewport: 'desktop',
    crop: 'fieldset:has(> legend:text-matches("^(Conditions|Умови)$"))',
    setUp: async (farm) => {
      await operatorWeek(farm);
      await eveningTeam(farm);
    },
    prepare: async (_farm, page) => {
      const queue = page.getByRole('region', { name: 'Evening work' });
      await queue.getByRole('button', { name: /^(Queue actions|Дії з чергою)$/ }).click();
      await page
        .getByRole('menuitem', { name: /^(Name, colour and conditions|Назва, колір і умови)$/ })
        .click();
      const section = page.locator('fieldset:has(> legend:text-matches("^(Conditions|Умови)$"))');
      await section.waitFor();
      await section.scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'print-schedule',
    route: '/print-schedule',
    viewport: 'desktop',
    setUp: (farm) => catQueues(farm, { player: true, linked: true }),
    prepare: async (_farm, page) => {
      await page.locator('label:has(input[type="radio"][value="day"])').click();
      await page.getByRole('button', { name: /^(Today|Сьогодні)$/ }).waitFor();
    },
  },
  {
    // One file that prints its plate several times: printing, to come and past.
    name: 'print-schedule-repeats',
    route: '/print-schedule',
    viewport: 'desktop',
    setUp: beltSchedule,
    prepare: async (_farm, page) => {
      await page.locator('label:has(input[type="radio"][value="day"])').click();
      await page.getByRole('button', { name: /^(Today|Сьогодні)$/ }).waitFor();
    },
  },
  {
    // The week before today: a failed, a cancelled and a paused print, a check and a printer offline.
    name: 'print-schedule-past',
    route: '/print-schedule',
    viewport: 'desktop',
    setUp: catWeek,
    prepare: async (_farm, page) => {
      await page.locator('label:has(input[type="radio"][value="week"])').click();
      const earlier = page.getByRole('button', { name: /^(Earlier|Раніше)$/ });
      await earlier.click();
      // The strip has come to its start: the week before is all there is.
      await until('the first week to show', () => earlier.isDisabled());
      await page.getByRole('button', { name: /Move out of range/ }).click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    name: 'print-tab-next',
    route: '/printers/{Ginger}?tab=print',
    viewport: 'phone',
    as: 'operator',
    setUp: (farm) => catQueues(farm, { player: true }),
  },
  {
    name: 'scheduler-switch',
    route: '/',
    viewport: 'desktop',
    crop: '[role="dialog"]',
    setUp: (farm) => catQueues(farm),
    prepare: async (_farm, page) => {
      await page.locator('label:has(input[type="radio"][value="on"])').click();
      await page
        .getByRole('dialog')
        .getByText(/^Ginger/)
        .waitFor();
    },
  },
  {
    name: 'farm-next',
    route: '/',
    viewport: 'desktop',
    setUp: (farm) => catQueues(farm, { player: true }),
  },
  {
    // A plate with a new filament profile waits while the printers print the rest (rethink 6.5b).
    name: 'farm-link-filaments',
    route: '/',
    viewport: 'desktop',
    setUp: clipsWaitForLinks,
    prepare: async (_farm, page) => {
      await page
        .getByRole('link', { name: /(Link filaments to|філаменти до) Cat PLA Basic 24 October/ })
        .waitFor();
    },
  },
  {
    // A new filament profile: the dialog proposes the links of the closest earlier one.
    name: 'confirm-start-links',
    route: '/',
    viewport: 'phone',
    as: 'operator',
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await earlierProfile(farm);
      await catQueues(farm, { player: true });
    },
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /(the start on|старт на) Ginger$/ }).click();
      await page.getByRole('dialog').getByRole('radio').first().waitFor({ state: 'attached' });
    },
  },
  {
    name: 'printer-next-print',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    setUp: (farm) => catQueues(farm, { player: true }),
  },
  {
    name: 'decision-log',
    route: '/decision-log',
    viewport: 'phone',
    as: 'operator',
    setUp: (farm) => catQueues(farm, { player: true }),
  },

  // Plates and files from the OrcaSlicer plugin.
  {
    // The menu of an older version on the plate page: make it current or delete it.
    name: 'plate-versions-menu',
    route: '/plates/{plate:handles}',
    viewport: 'desktop',
    height: 1100,
    setUp: threeHandleVersions,
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Actions for version 2|Дії з версією 2)$/ }).click();
      await page.getByRole('menu').waitFor();
    },
  },
  {
    name: 'fill-the-bed',
    route: '/plates/{plate:clips}/fill',
    viewport: 'desktop',
    height: 1590,
    setUp: projectsToFill,
    prepare: async (_farm, page) => {
      await page.getByText('Mittens 180 0.4', { exact: true }).click();
      await searchesEnded(page, 2);
    },
  },
  {
    name: 'fill-the-bed-sets',
    route: '/plates/{plate:handles}/fill',
    viewport: 'desktop',
    height: 1700,
    setUp: projectsToFill,
    prepare: (_farm, page) => searchesEnded(page, 1),
  },
  {
    name: 'fill-the-bed-part',
    route: '/parts',
    viewport: 'desktop',
    height: 1760,
    setUp: catWandToFill,
    prepare: async (farm, page) => {
      await page.locator(`a[href="/parts/${farm.catalog.parts.clipA}"]`).first().click();
      await page.getByRole('button', { name: /^(Fill the bed|Заповнити стіл)$/ }).click();
      await searchesEnded(page, 1);
    },
  },
  {
    // The page of a plate made for a bed: what goes on it, its project and the ways its file gets here.
    name: 'fill-the-bed-plate',
    route: '/plates/{plate:clips}/fill',
    viewport: 'desktop',
    height: 900,
    setUp: projectsToFill,
    prepare: async (_farm, page) => {
      await searchesEnded(page, 1);
      await page
        .getByRole('button', { name: /^(Create plates and download|Створити плити й завантажити)/ })
        .click();
      await page.getByRole('link', { name: /^Feather clip ×5/ }).click();
      await page
        .getByRole('link', { name: /^(Download the project|Завантажити проєкт)/ })
        .waitFor();
    },
  },
  {
    name: 'fill-the-bed-setting',
    route: '/settings?tab=files',
    viewport: 'desktop',
    height: 640,
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Filling beds|Заповнення столів)$/ }).click();
      await page.getByRole('radiogroup').waitFor();
    },
  },
  {
    name: 'plate-slicer-links',
    route: '/plates/{plate:handles}',
    viewport: 'desktop',
    height: 320,
    setUp: linkCatWand,
  },
  {
    name: 'link-file-from-slicer',
    route: '/plates',
    viewport: 'desktop',
    height: 1100,
    crop: '[role="dialog"]',
    setUp: sendCatWandFromSlicer,
    prepare: press(/^(Link…|Прив’язати…)$/),
  },

  {
    // The file of a belt printer that prints its plate five times.
    name: 'link-file-repeats',
    route: '/plates',
    viewport: 'desktop',
    height: 1300,
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      await beltHandlesWait(farm);
    },
    prepare: press(/^(Link…|Прив’язати…)$/),
  },
  {
    name: 'printer-passes',
    route: '/printers/{Ginger}',
    viewport: 'phone',
    as: 'operator',
    setUp: beltHandlesOnGinger,
  },

  {
    // A file whose slicer named its objects by a number only: three wand handles and three feather
    // clips. The person picked the clips on the bed and gave them a row of their own (12.4bj).
    name: 'link-file-pick-on-bed',
    route: '/plates',
    viewport: 'desktop',
    height: 2200,
    crop: '[role="dialog"]',
    setUp: async (farm) => {
      const handles = [0, 1, 2].map((index) => {
        const x = 40 + index * 30;
        return `EXCLUDE_OBJECT_DEFINE NAME=object_${index + 1} CENTER=${x + 10},110 POLYGON=[[${x},50],[${x + 20},50],[${x + 20},170],[${x},170]]`;
      });
      const clips = [0, 1, 2].map((index) => {
        const y = 60 + index * 40;
        return `EXCLUDE_OBJECT_DEFINE NAME=object_${index + 4} CENTER=160,${y + 10} POLYGON=[[150,${y}],[170,${y}],[170,${y + 20}],[150,${y + 20}]]`;
      });
      await uploadFromBrowser(
        farm,
        'Wand and clips.gcode',
        withObjects([...handles, ...clips], 'named by numbers for the docs'),
      );
    },
    prepare: async (farm, page) => {
      await press(/^(Link…|Прив’язати…)$/)(farm, page);
      for (const number of [4, 5, 6]) {
        await page.getByRole('button', { name: new RegExp(`^(Object|Об’єкт) ${number}$`) }).click();
      }
      await page.getByRole('button', { name: /^(Give them a row|Окремим рядком)$/ }).click();
      await page.getByText(/^(Picked on the bed|Вибрано на столі): 4–6$/).waitFor();
    },
  },

  {
    // Three objects the farm does not know, each with a hint; the lid's is taken already. The
    // answer is made up here, so nothing asks a provider.
    name: 'link-file-ask-ai',
    route: '/plates',
    viewport: 'desktop',
    height: 2200,
    crop: '[role="dialog"] section:has(> h3:text-matches("^(Which part is each object|Яка деталь який об’єкт)$"))',
    setUp: async (farm) => {
      await farm.send('admin', 'PUT', '/api/settings/ai-uses/part_suggestions', {
        connectionId: await addWhiskerMini(farm),
        sends: ['file_name', 'product_names', 'confirmed_objects'],
      });
      const objects = UNKNOWN_OBJECTS.map((name, index) => {
        const x = 40 + index * 45;
        return `EXCLUDE_OBJECT_DEFINE NAME=${name} CENTER=${x + 15},110 POLYGON=[[${x},80],[${x + 30},80],[${x + 30},140],[${x},140]]`;
      });
      await uploadFromBrowser(farm, 'Wand and mouse.gcode', withObjects(objects, 'names to guess'));
    },
    prepare: async (farm, page) => {
      const uk = (await page.evaluate("localStorage.getItem('pb.locale')")) === 'uk';
      const [grip, lid, tower] = UNKNOWN_OBJECTS;
      const hint = { partId: null, newPartName: null };
      await page.route('**/part-suggestions', (route) =>
        route.fulfill({
          json: {
            ai: { state: 'answered', connection: 'Whisker mini', reason: null },
            suggestions: [
              { ...hint, objects: [grip], kind: 'part', partId: farm.catalog.parts.handle },
              {
                ...hint,
                objects: [lid],
                kind: 'new_part',
                newPartName: uk ? 'Кришка мишки' : 'Mouse lid',
              },
              { ...hint, objects: [tower], kind: 'not_a_part' },
            ],
          },
        }),
      );
      await press(/^(Link…|Прив’язати…)$/)(farm, page);
      await page.getByRole('button', { name: /^(Ask AI|Спитати ШІ)$/ }).click();
      await page
        .getByRole('button', { name: /^(Use it for|Взяти для)/ })
        .nth(1)
        .click();
    },
  },

  // Plain printing: one-off files and service plates.
  {
    name: 'one-off-files',
    route: '/plates',
    viewport: 'desktop',
    crop: 'section:has(h2:text-matches("^(One-off files|Разові файли)$"))',
    setUp: oneOffFiles,
    prepare: async (_farm, page) => {
      await page.getByText(/^(Printing on Ginger|Друкується на Ginger)/).waitFor();
    },
  },
  {
    // A new plate with the service box ticked, and the list open on Print once below it.
    name: 'link-file-print-once',
    route: '/plates',
    viewport: 'desktop',
    height: 1400,
    crop: '[role="dialog"]',
    setUp: bedSweepWaits,
    prepare: async (farm, page) => {
      await press(/^(Link…|Прив’язати…)$/)(farm, page);
      // The button's name is its label and the field's: "Show the plates Plate".
      const showPlates = page.getByRole('button', { name: /^(Show the plates|Показати плити)/ });
      await showPlates.click();
      await page.getByRole('option', { name: /^(A new plate|Нова плита)/ }).click();
      // The box itself is hidden under its drawing; a person clicks its words.
      await page.getByText(/^(Service plate, no parts|Сервісна плита, без деталей)$/).click();
      await showPlates.click();
      await page.getByRole('option', { name: /^(Print once|Надрукувати один раз)/ }).waitFor();
    },
  },

  {
    // Two new parts of the file go into a new product named in the dialog.
    name: 'link-file-new-product',
    route: '/plates',
    viewport: 'desktop',
    height: 1600,
    crop: '[role="dialog"] section:has(> h3:text-matches("^(Products|Вироби)$"))',
    setUp: twinWandWaits,
    prepare: async (farm, page) => {
      await press(/^(Link…|Прив’язати…)$/)(farm, page);
      const dialog = page.getByRole('dialog');
      await dialog
        .getByRole('button', {
          name: /^(New product from these parts|Новий виріб із цих деталей)$/,
        })
        .click();
      const uk = (await page.evaluate("localStorage.getItem('pb.locale')")) === 'uk';
      await dialog
        .getByRole('combobox', { name: /^(Product|Виріб)$/ })
        .fill(uk ? 'Подвійна вудка' : 'Twin cat wand');
      // A click on the heading closes the list; Escape on a closed list would close the dialog.
      await dialog.getByRole('heading', { name: /^(Products|Вироби)$/ }).click();
      await dialog.getByText(/^(new|новий)$/).waitFor();
    },
  },

  {
    // Two parts that are the same clip become one.
    name: 'merge-parts',
    route: '/parts',
    viewport: 'desktop',
    height: 1300,
    crop: '[role="dialog"]',
    setUp: sameClipTwice,
    prepare: mergeTailClip,
  },

  // The kiosk on the wall.
  {
    name: 'kiosk-overview',
    route: '/',
    viewport: 'tablet',
    as: 'kiosk',
  },
  { name: 'kiosk-printer', route: '/printers/{Smudge}', viewport: 'tablet', as: 'kiosk' },
  {
    name: 'quiet-hours',
    route: '/notification-settings?section=what-and-when',
    viewport: 'desktop',
    crop: 'role=region[name=/^(Quiet hours|Тихі години)$/]',
    prepare: async (_farm, page) => {
      const nights = [1, 2, 3, 4, 5].map((day) => ({ day, from: '23:00', to: '07:00' }));
      const weekend = [6, 7].map((day) => ({ day, from: '23:00', to: '10:00' }));
      const saved = await page.request.put('/api/me/quiet-hours', {
        data: {
          weekly: [...nights, ...weekend],
          dangerRings: true,
          modes: { now: 'silent', visit: 'report', dispatcher: 'silent' },
          reports: { evening: [], morning: ['telegram'] },
        },
      });
      if (!saved.ok()) throw new Error(`Could not set quiet hours: ${saved.status()}`);
      await page.reload();
      await page
        .getByRole('region', { name: /^(Quiet hours|Тихі години)$/ })
        .getByRole('status')
        .waitFor();
    },
  },
  {
    name: 'old-versions',
    route: '/settings?tab=files',
    viewport: 'desktop',
    setUp: sixOldVersions,
    prepare: openOldVersions,
  },
  {
    name: 'visit-lights-setting',
    route: '/settings?tab=lights',
    viewport: 'desktop',
    crop: 'role=radiogroup[name=/^(Light the printers for a visit|Світло на принтерах для обходу)$/]',
  },
  {
    name: 'camera-feeds',
    route: '/settings?tab=lights',
    viewport: 'desktop',
    crop: 'role=region[name=/^(Cameras in other apps|Камери в інших програмах)$/]',
    setUp: cameraFeeds,
    prepare: async (_farm, page) => {
      await page
        .getByText(/^(Old farm entry, does not work|Старий запис ферми, не працює)$/)
        .waitFor();
    },
  },
  {
    name: 'visit-heat-setting',
    route: '/settings',
    viewport: 'desktop',
    crop: 'role=radiogroup[name=/^(Heat the nozzle for a visit|Гріти сопло до обходу)$/]',
  },
  {
    name: 'notification-settings',
    route: '/notification-settings?section=what-and-when',
    viewport: 'desktop',
    prepare: async (_farm, page) => {
      await page
        .getByRole('radiogroup', { name: /^(Visit in Telegram|До обходу у Telegram)$/ })
        .waitFor();
    },
  },
  {
    name: 'notification-settings-phone',
    route: '/notification-settings?section=what-and-when',
    viewport: 'phone',
    prepare: async (_farm, page) => {
      // The kind shows in the list of kinds and again under quiet hours.
      await page
        .getByText(/^(Waits for the next visit|Чекає наступного обходу)/)
        .first()
        .waitFor();
    },
  },
  {
    name: 'notification-single-kinds',
    route: '/notification-settings?section=what-and-when',
    viewport: 'desktop',
    crop: 'role=group[name=/^(Single kinds|Окремі види)/]',
    prepare: async (_farm, page) => {
      await page.getByRole('button', { name: /^(Single kinds|Окремі види)/ }).click();
      const paused = page.getByRole('radiogroup', {
        name: /^(Print paused in Telegram|Друк на паузі у Telegram)$/,
      });
      await paused.getByText(/^(Silent|Тихо)$/).click();
    },
  },
  {
    name: 'spool-runout-away',
    route: '/notification-settings?section=what-and-when',
    viewport: 'desktop',
    crop: 'role=radiogroup[name=/^(A spool that will run out when nobody is there|Котушка, яка закінчиться, коли нікого немає)$/]',
  },
  {
    name: 'notification-groups',
    route: '/notification-settings?section=groups',
    viewport: 'desktop',
    setUp: nightShiftGroup,
    prepare: async (_farm, page) => {
      await page.getByRole('region', { name: 'Night shift' }).waitFor();
    },
  },
  {
    name: 'notification-group-quiet',
    route: '/notification-settings?section=groups',
    viewport: 'desktop',
    crop: 'role=region[name="Night shift"]',
    setUp: async (farm) => {
      await nightShiftGroup(farm);
      const weekdays = [1, 2, 3, 4, 5].map((day) => ({ day, from: '19:00', to: '07:00' }));
      await farm.send('admin', 'PUT', '/api/channel-links/telegram/-1007/settings', {
        quiet: {
          weekly: weekdays,
          dangerRings: true,
          modes: { now: 'silent', visit: 'report', dispatcher: 'report' },
          evening: false,
          morning: true,
        },
      });
    },
    prepare: async (_farm, page) => {
      const group = page.getByRole('region', { name: 'Night shift' });
      await group.getByRole('button', { name: /^(Quiet hours|Тихі години)/ }).click();
      await group
        .getByRole('button', { name: /^(From the staffed hours|З годин із людьми)$/ })
        .waitFor();
    },
  },
];

export function shotNames(): string[] {
  return shots.map((shot) => shot.name);
}

/** The shots `--only` names, or all of them; an unknown name is an error that lists the known ones. */
export function selectShots(only: readonly string[]): readonly Shot[] {
  if (only.length === 0) return shots;
  const unknown = only.filter((name) => !shots.some((shot) => shot.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `No shot named ${unknown.join(', ')}. The shots are: ${shotNames().join(', ')}`,
    );
  }
  return shots.filter((shot) => only.includes(shot.name));
}
