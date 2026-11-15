/**
 * Every screenshot in docs/user/screenshots, in both languages. `pnpm docs:screenshots` takes them;
 * `pnpm docs:user --check` fails on a shot without its files and on a file without its shot.
 */
import type { Page } from 'playwright-core';
import { type Account, type DocsFarm, until } from './farm.ts';

export type Shot = {
  /** The file name without `.png`, in kebab case. */
  name: string;
  /**
   * The page to open. `{Luna}` stands for the id of the printer named Luna, and so on for the
   * farm's other printers.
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
      priority: 1,
      deadline: null,
      target: { kind: 'part', partId: catalog.parts.handle, count: 4 },
      batchSize: 4,
      parts: [],
    },
    { userId: null },
  );
  const batchId = created.order.batches[0]?.id ?? '';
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
    allocation: [{ orderId: created.order.id, batchId, partId: catalog.parts.handle, count: 4 }],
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

/** Clicks the button whose name matches, in either language, and waits for its menu. */
function openMenu(name: RegExp): NonNullable<Shot['prepare']> {
  return async (_farm, page) => {
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('menu').waitFor();
  };
}

/** Presses the button whose name matches, in either language, and waits for its dialog. */
function press(name: RegExp): NonNullable<Shot['prepare']> {
  return async (_farm, page) => {
    await page.getByRole('button', { name }).first().click();
    await page.getByRole('dialog').waitFor();
  };
}

export const shots: readonly Shot[] = [
  { name: 'farm-overview', route: '/', viewport: 'desktop' },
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
  { name: 'filaments-colour-names', route: '/filaments', viewport: 'desktop' },
  {
    name: 'telegram-link',
    route: '/account?tab=notifications',
    viewport: 'desktop',
    crop: 'role=region[name="Telegram"]',
  },

  // Daily work: phone, as the operator.
  { name: 'farm-phone', route: '/', viewport: 'phone', as: 'operator', setUp: operatorWeek },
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
  { name: 'printer-condition', route: '/condition', viewport: 'phone', as: 'operator' },

  // The kiosk on the wall.
  { name: 'kiosk-overview', route: '/', viewport: 'tablet', as: 'kiosk' },
  { name: 'kiosk-printer', route: '/printers/{Smudge}', viewport: 'tablet', as: 'kiosk' },
  {
    name: 'quiet-hours',
    route: '/account?tab=notifications',
    viewport: 'desktop',
    crop: 'role=region[name=/^(Quiet hours|Тихі години)$/]',
    prepare: async (_farm, page) => {
      const nights = [1, 2, 3, 4, 5].map((day) => ({ day, from: '23:00', to: '07:00' }));
      const weekend = [6, 7].map((day) => ({ day, from: '23:00', to: '10:00' }));
      const saved = await page.request.put('/api/me/quiet-hours', {
        data: { weekly: [...nights, ...weekend], dangerRings: true },
      });
      if (!saved.ok()) throw new Error(`Could not set quiet hours: ${saved.status()}`);
      await page.reload();
      await page
        .getByRole('region', { name: /^(Quiet hours|Тихі години)$/ })
        .getByRole('status')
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
