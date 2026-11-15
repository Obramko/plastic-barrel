/**
 * Every screenshot in docs/user/screenshots, in both languages. `pnpm docs:screenshots` takes them;
 * `pnpm docs:user --check` fails on a shot without its files and on a file without its shot.
 */
import type { Page } from 'playwright-core';
import type { DocsFarm } from './farm.ts';

export type Shot = {
  /** The file name without `.png`, in kebab case. */
  name: string;
  /**
   * The page to open. `{Luna}` stands for the id of the printer named Luna, and so on for the
   * farm's other printers.
   */
  route: string;
  /** desktop is 1440×900, for setup and settings pages; phone is 390×844, for daily work. */
  viewport: 'desktop' | 'phone';
  /** A Playwright selector of the element to crop to, when the whole screen would bury the point. */
  crop?: string;
  /** Opens the page without signing in, as a visitor sees it. */
  signedOut?: boolean;
  /** Brings the farm and the page into the state the shot shows, after the route has loaded. */
  prepare?: (farm: DocsFarm, page: Page) => Promise<void>;
};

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
