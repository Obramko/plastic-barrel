import { FakeClock, SERVICE_ACTIONS } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  bedLevels,
  fakeFetch,
  klipperLevels,
  lightLevels,
  maintenanceLevels,
  me,
  printerModel,
  printerProfile,
  SERVICE_DEFAULTS,
  serviceLevels,
  TEST_NOW,
  timingLevels,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ModelDialog } from '../models/ModelDialog.tsx';
import { ProfileDialog } from '../models/ProfileDialog.tsx';
import { PrinterOwnSettings } from '../printer/PrinterOwnSettings.tsx';
import { FilesSettings, type FilesSettingsProps } from './FilesSettings.tsx';

const MACROS = SERVICE_ACTIONS.map((action) => ({
  action,
  name: `PB_${action.toUpperCase()}`,
  text: `[gcode_macro PB_${action.toUpperCase()}]\n`,
}));
/** Both labels of the sizes field, on the farm and on a level below it. */
const SIZES_LABEL = /sizes and formats/i;
const MACRO_TEXT = MACROS.map((macro) => macro.text).join('\n');

function farmSettings(
  overrides: Record<string, unknown> = {},
  language: 'en' | 'uk' = 'en',
): FilesSettingsProps['farm'] {
  return {
    printerPathTemplate: '{customer}/{plate} v{version}',
    printerPathPrefix: '',
    sharedFolderName: 'Shared',
    plateAutoVersion: 'on',
    filesAutoDistribute: 'off',
    printerUploadConcurrency: 2,
    gcodeMaxMiB: 512,
    projectMaxMiB: 256,
    fileBackendGcode: 'disk',
    fileBackendImage: 'disk',
    fileBackendConfig: 'database',
    fileReserveMiB: 1024,
    gcodeCompress: 'on',
    gcodeCompressLevel: 3,
    versionFilesCleanup: 'off',
    versionFilesKeep: 3,
    versionFilesKeepDays: 90,
    configBackupIntervalH: 24,
    configBackupKeepVersions: 50,
    language,
    ...SERVICE_DEFAULTS,
    ...overrides,
  } as unknown as FilesSettingsProps['farm'];
}

/** The pictures of the page whose address names this action. */
function pictures(action: string): HTMLImageElement[] {
  return Array.from(document.querySelectorAll<HTMLImageElement>('img')).filter(
    (image) => new URL(image.src).searchParams.get('action') === action,
  );
}

function openFarm(farm = farmSettings()) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['settings.manage'] }) };
    if (path === '/api/service-files/macros') {
      return { status: 200, body: { text: MACRO_TEXT, macros: MACROS } };
    }
    if (path === '/api/settings/farm' && method === 'PUT') return { status: 200, body: {} };
    return { status: 200, body: {} };
  });
  renderInApp(<FilesSettings farm={farm} />, { fetch, clock: new FakeClock(TEST_NOW) });
  return { fetch };
}

async function openServiceFiles(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Service files' }));
}

/** Opens the "Service files" tab of a model or profile dialog and returns its panel. */
async function openServiceTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('tab', { name: 'Service files' }));
  return screen.getByRole('tabpanel', { name: 'Service files' });
}

/** A profile with its own sizes; the model may carry values too. */
function openProfile(
  levels: Parameters<typeof serviceLevels>[0] = {},
  language: 'en' | 'uk' = 'en',
) {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['settings.manage'] }) };
    if (path === '/api/settings') {
      return { status: 200, body: { farm: { language }, mine: {}, effective: { language } } };
    }
    if (path.startsWith('/api/printer-profiles/') && path.endsWith('/settings')) {
      return {
        status: 200,
        body: {
          ...bedLevels({}, 'profile'),
          ...lightLevels({}, 'profile'),
          ...timingLevels({}, 'profile'),
          ...serviceLevels(levels, 'profile'),
          ...maintenanceLevels({}, 'profile'),
          ...klipperLevels({}, 'profile'),
          coolingMin: { value: 20, from: 'farm', farm: 20, model: null, profile: null },
          offlineNotifyMin: { value: 5, from: 'farm', farm: 5, model: null, profile: null },
          leftOnWarnMin: { value: 60, from: 'farm', farm: 60, model: null, profile: null },
          pausedHotNozzle: {
            value: 'warn',
            from: 'farm',
            farm: 'warn',
            model: null,
            profile: null,
          },
          visitNozzleHeat: {
            value: 'off',
            from: 'farm',
            farm: 'off',
            model: null,
            profile: null,
          },
        },
      };
    }
    return { status: 200, body: {} };
  });
  renderInApp(
    <ProfileDialog
      model={printerModel({ name: 'Cat Tower' })}
      profile={printerProfile({ name: 'Cat Tower 0.4' })}
      isOpen
      onClose={() => {}}
    />,
    { fetch, clock: new FakeClock(TEST_NOW) },
  );
  return { fetch };
}

/** The answer of a model's, a profile's or a printer's settings, with the usual own values. */
function settingsAnswer(
  answer: 'model' | 'profile' | 'printer',
  levels: Parameters<typeof serviceLevels>[0] = {},
  timing: Parameters<typeof timingLevels>[0] = {},
) {
  const level = (value: number | string) => ({
    value,
    from: 'farm',
    farm: value,
    model: null,
    ...(answer === 'model' ? {} : { profile: null }),
    ...(answer === 'printer' ? { printer: null } : {}),
  });
  return {
    ...bedLevels({}, answer),
    ...lightLevels({}, answer),
    ...timingLevels(timing, answer),
    ...serviceLevels(levels, answer),
    ...maintenanceLevels({}, answer),
    ...klipperLevels({}, answer),
    // Only a printer's answer has the plate choice, which goes by where the printer stands.
    coolingMin: level(20),
    offlineNotifyMin: level(5),
    leftOnWarnMin: level(60),
    pausedHotNozzle: level('warn'),
    visitNozzleHeat: level('off'),
  };
}

/** A fake server for the three places that edit own settings; `puts` records what was saved. */
function ownServer(
  levels: Parameters<typeof serviceLevels>[0] = {},
  language: 'en' | 'uk' = 'en',
  timing: Parameters<typeof timingLevels>[0] = {},
) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['settings.manage', 'printers.manage'] }) };
    if (path === '/api/settings') {
      return { status: 200, body: { farm: { language }, mine: {}, effective: { language } } };
    }
    if (path === '/api/printer-profiles' || path.endsWith('/light-descriptors')) {
      return { status: 200, body: [] };
    }
    if (path.startsWith('/api/printer-models/') && path.endsWith('/settings')) {
      return { status: 200, body: settingsAnswer('model', levels) };
    }
    if (path.startsWith('/api/printer-profiles/') && path.endsWith('/settings')) {
      return { status: 200, body: settingsAnswer('profile', levels) };
    }
    if (path.startsWith('/api/printers/') && path.endsWith('/settings')) {
      return { status: 200, body: settingsAnswer('printer', levels, timing) };
    }
    if (method === 'PATCH') return { status: 200, body: printerProfile({ name: 'Cat Tower 0.4' }) };
    // Lists the page reads on the side, such as the profiles, are empty.
    return { status: 200, body: method === 'GET' ? [] : {} };
  });
}

function openModel(levels: Parameters<typeof serviceLevels>[0] = {}) {
  const fetch = ownServer(levels);
  renderInApp(
    <ModelDialog model={printerModel({ name: 'Cat Tower' })} isOpen onClose={() => {}} />,
    {
      fetch,
      clock: new FakeClock(TEST_NOW),
    },
  );
  return { fetch };
}

function openPrinter(
  part: 'own' | 'service',
  levels: Parameters<typeof serviceLevels>[0] = {},
  language: 'en' | 'uk' = 'en',
  timing: Parameters<typeof timingLevels>[0] = {},
) {
  const fetch = ownServer(levels, language, timing);
  renderInApp(
    <PrinterOwnSettings
      printerId="00000000-0000-4000-8000-000000000001"
      availability="available"
      part={part}
    />,
    { fetch, clock: new FakeClock(TEST_NOW) },
  );
  return { fetch };
}

/** The settings the three places saved, as their request bodies. */
const saved = (fetch: ReturnType<typeof fakeFetch>) =>
  fetch.calls.filter((call) => call.method === 'PUT' && call.path.endsWith('/settings'));

beforeEach(async () => {
  await activateLocale('en');
});

describe('the service files settings', () => {
  it('each file has its switch, thumbnail and description', async () => {
    const user = userEvent.setup();
    openFarm(farmSettings({ serviceFileCleared: 'on', serviceFileRepeat: 'off' }));
    await openServiceFiles(user);

    const names: Array<[string, string, string]> = [
      ['Cleared', 'cleared', 'Cleared.gcode'],
      ['Cleared, all rejected', 'cleared_all_rejected', 'Cleared, all rejected.gcode'],
      ['Cleared, some rejected', 'cleared_some_rejected', 'Cleared, some rejected.gcode'],
      ['Cleared, repeat', 'cleared_repeat', 'Cleared, repeat.gcode'],
      ['Spool replaced', 'spool_replaced', 'Spool replaced.gcode'],
      ['Repair', 'repair', 'Repair.gcode'],
      ['Repair, all rejected', 'repair_all_rejected', 'Repair, all rejected.gcode'],
    ];
    // One switch for each file, and one for the repeat on a short spool.
    expect(screen.getAllByRole('switch')).toHaveLength(8);
    for (const [title, action, file] of names) {
      const row = screen.getByRole('group', { name: title });
      expect(within(row).getByText(file)).toBeInTheDocument();
      expect(row.querySelector('p')).toHaveTextContent(/\w/);
      // The largest picture of the farm's sizes, as the server draws it.
      const big = pictures(action).find((image) => image.src.includes('width=300'));
      expect(big).toBeDefined();
      expect(big?.src).toContain('height=300');
      expect(big?.src).toContain('style=coloured');
      expect(big?.src).toContain('language=en');
      // Shown at a third of its size.
      expect(big).toHaveAttribute('width', '100');
      // A hairline keeps the dark style from blending into the page.
      expect(big).toHaveClass('border', 'border-rule');
    }
    expect(screen.getByRole('switch', { name: 'Cleared On' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Cleared, repeat Off' })).not.toBeChecked();
    // Repair is the one file that is on until it is switched off.
    expect(screen.getByRole('switch', { name: 'Repair On' })).toBeChecked();
    // The small size is shown for every file at its real size.
    for (const [, action] of names) {
      const small = pictures(action).find((image) => image.src.includes('width=32&'));
      expect(small).toHaveAttribute('width', '32');
      expect(small).toHaveAttribute('height', '32');
    }
  });

  it('names the files in the farm language', async () => {
    const user = userEvent.setup();
    openFarm(farmSettings({}, 'uk'));
    await openServiceFiles(user);
    const row = screen.getByRole('group', { name: 'Cleared, repeat' });
    expect(within(row).getByText('Знято, повтор.gcode')).toBeInTheDocument();
    expect(pictures('cleared_repeat')[0]?.src).toContain('language=uk');
    const repair = screen.getByRole('group', { name: 'Repair' });
    expect(within(repair).getByText('Ремонт.gcode')).toBeInTheDocument();
    expect(repair).toHaveTextContent(/Puts the printer out of service/);
    expect(pictures('repair')[0]?.src).toContain('language=uk');
  });

  it('names the files in ASCII on a printer without UTF-8 in file names', async () => {
    openPrinter('service', { farm: { serviceFileRepeat: 'on' } }, 'uk', {
      model: { printerFileNamesUtf8: 'off' },
    });
    const group = await screen.findByRole('region', { name: 'Service files' });
    expect(await within(group).findByText('Zniato, povtor.gcode')).toBeInTheDocument();
    expect(within(group).queryByText('Знято, повтор.gcode')).toBeNull();
  });

  it('the UTF-8 field says so, and that off transliterates', async () => {
    const user = userEvent.setup();
    openPrinter('own', {}, 'en', { model: { printerFileNamesUtf8: 'off' } });
    const field = await screen.findByRole('button', { name: /UTF-8 in file names/ });
    expect(field).toHaveTextContent('Inherited: off, the manager transliterates');
    await user.click(field);
    expect(screen.getByRole('option', { name: 'On' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Off, the manager transliterates' }),
    ).toBeInTheDocument();
  });

  it('saves a switch, the sizes and the style with the farm settings', async () => {
    const user = userEvent.setup();
    const { fetch } = openFarm();
    await openServiceFiles(user);
    await user.click(screen.getByRole('switch', { name: 'Cleared, repeat On' }));
    const sizes = screen.getByRole('textbox', { name: SIZES_LABEL });
    await user.clear(sizes);
    await user.type(sizes, '48x48/PNG');
    await user.click(screen.getByRole('radio', { name: /Dark ground/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
        serviceFileRepeat: 'off',
        serviceThumbnails: '48x48/PNG',
        serviceThumbnailStyle: 'dark',
      }),
    );
  });

  it('the farm lets a repeat go ahead on a spool that may run short', async () => {
    const user = userEvent.setup();
    const { fetch } = openFarm();
    await openServiceFiles(user);
    const group = screen.getByRole('group', { name: 'Repeating a plate' });
    const stop = within(group).getByRole('switch', {
      name: 'Stop a repeat when the spool may run short',
    });
    expect(stop).toBeChecked();
    expect(stop).toHaveAccessibleDescription(/40 g left on the spool, a plate of 55 g/);
    await user.click(stop);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls.find((call) => call.method === 'PUT')?.body).toEqual({
        repeatStopsOnShortSpool: 'off',
      }),
    );
  });

  it('a printer inherits the repeat on a short spool and sets its own', async () => {
    const user = userEvent.setup();
    const { fetch } = openPrinter('service', { profile: { repeatStopsOnShortSpool: 'off' } });
    const field = await screen.findByRole('button', {
      name: /Stop a repeat when the spool may run short$/,
    });
    expect(field).toHaveTextContent('Inherited: off, from the profile');
    await user.click(field);
    await user.click(await screen.findByRole('option', { name: 'On' }));
    await user.click(screen.getByRole('button', { name: 'Save own settings' }));
    await waitFor(() => expect(saved(fetch)).toHaveLength(1));
    expect(saved(fetch)[0]?.body).toEqual({ repeatStopsOnShortSpool: 'on' });
  });

  it('refuses sizes that are not a list of WxH/FORMAT', async () => {
    const user = userEvent.setup();
    const { fetch } = openFarm();
    await openServiceFiles(user);
    const sizes = screen.getByRole('textbox', { name: SIZES_LABEL });
    await user.clear(sizes);
    await user.type(sizes, 'big');
    expect(sizes).toBeInvalid();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('the macro text can be copied', async () => {
    const user = userEvent.setup();
    openFarm();
    await openServiceFiles(user);
    const macros = await screen.findByRole('region', { name: 'Macros' });
    expect(await within(macros).findByRole('textbox', { name: 'Macro text' })).toHaveValue(
      MACRO_TEXT,
    );
    await user.click(within(macros).getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe(MACRO_TEXT);
    expect(within(macros).getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('on a profile the examples use its sizes', async () => {
    const user = userEvent.setup();
    openProfile({ profile: { serviceThumbnails: '220x124/PNG,16x16/PNG' } });
    await openServiceTab(user);
    for (const action of SERVICE_ACTIONS) {
      const wide = pictures(action).find((image) => image.src.includes('width=220'));
      expect(wide?.src).toContain('height=124');
      expect(wide).toHaveAttribute('width', '220');
      expect(wide).toHaveAttribute('height', '124');
      const small = pictures(action).find((image) => image.src.includes('width=16&'));
      expect(small).toHaveAttribute('width', '16');
      expect(small?.src).toContain('height=16');
      // The farm's 300x300 is not one of this profile's sizes.
      expect(pictures(action).some((image) => image.src.includes('width=300'))).toBe(false);
    }
  });

  it('says a format it cannot draw becomes PNG of the same size', async () => {
    const user = userEvent.setup();
    openProfile({ profile: { serviceThumbnails: '220x124/COLPIC,16x16/COLPIC' } });
    const sizes = within(await openServiceTab(user)).getByRole('textbox', { name: SIZES_LABEL });
    expect(sizes).toHaveAccessibleDescription(/cannot draw COLPIC.*PNG of the same size/);
    expect(pictures('cleared')).toHaveLength(2);
  });

  it('an inherited value says where it comes from', async () => {
    const user = userEvent.setup();
    openProfile({
      farm: { serviceFileCleared: 'on', serviceFileAllRejected: 'on', serviceFileRepeat: 'off' },
      model: { serviceFileAllRejected: 'off', serviceThumbnailStyle: 'dark' },
    });
    const group = await openServiceTab(user);
    const button = (title: string) =>
      within(group).getByRole('button', { name: new RegExp(`${title}$`) });
    expect(button('Cleared')).toHaveTextContent('Inherited: on, from the farm');
    expect(button('Cleared, all rejected')).toHaveTextContent('Inherited: off, from the model');
    expect(button('Cleared, repeat')).toHaveTextContent('Inherited: off, from the farm');
    expect(button('Repair')).toHaveTextContent('Inherited: on, from the farm');
    expect(within(group).getByRole('button', { name: /Style$/ })).toHaveTextContent(
      'Inherited: dark ground, from the model',
    );
    // The sizes field shows the inherited value as its placeholder.
    expect(within(group).getByRole('textbox', { name: SIZES_LABEL })).toHaveAttribute(
      'placeholder',
      '32x32/PNG,300x300/PNG',
    );
  });

  it('a profile sets a file on or off for itself', async () => {
    const user = userEvent.setup();
    openProfile({ farm: { serviceFileCleared: 'on' } });
    const group = await openServiceTab(user);
    await user.click(within(group).getByRole('button', { name: /Cleared, repeat$/ }));
    await user.click(await screen.findByRole('option', { name: 'On' }));
    expect(within(group).getByRole('button', { name: /Cleared, repeat$/ })).toHaveTextContent('On');
  });

  it('the printer page shows the block, and an inherited value names its source', async () => {
    openPrinter('service', {
      farm: { serviceFileCleared: 'on' },
      model: { serviceFileAllRejected: 'on' },
      profile: { serviceFileRepeat: 'on', serviceThumbnails: '220x124/PNG,16x16/PNG' },
    });
    const group = await screen.findByRole('region', { name: 'Service files' });
    const button = (title: string) =>
      within(group).findByRole('button', { name: new RegExp(`${title}$`) });
    expect(await button('Cleared')).toHaveTextContent('Inherited: on, from the farm');
    expect(await button('Cleared, all rejected')).toHaveTextContent(
      'Inherited: on, from the model',
    );
    expect(await button('Cleared, repeat')).toHaveTextContent('Inherited: on, from the profile');
    // The examples are at the sizes that apply to this printer.
    expect(pictures('cleared').map((image) => image.getAttribute('width'))).toEqual(['220', '16']);
  });

  it('a printer sets a file for itself and saves only that', async () => {
    const user = userEvent.setup();
    const { fetch } = openPrinter('service');
    const group = await screen.findByRole('region', { name: 'Service files' });
    await user.click(await within(group).findByRole('button', { name: /Cleared, repeat$/ }));
    await user.click(await screen.findByRole('option', { name: 'On' }));
    await user.click(screen.getByRole('button', { name: 'Save own settings' }));
    await waitFor(() => expect(saved(fetch)).toHaveLength(1));
    expect(saved(fetch)[0]?.body).toEqual({ serviceFileRepeat: 'on' });
  });

  it('saving a profile with an unrelated field sends no service file key', async () => {
    const user = userEvent.setup();
    const { fetch } = openProfile();
    const cooling = await screen.findByLabelText('Cooling before clearing (minutes)');
    await user.clear(cooling);
    await user.type(cooling, '45');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved(fetch)).toHaveLength(1));
    expect(Object.keys(saved(fetch)[0]?.body as object)).toEqual(['coolingMin']);
  });

  it('saving a model with an unrelated field sends no service file key', async () => {
    const user = userEvent.setup();
    const { fetch } = openModel();
    const cooling = await screen.findByLabelText('Cooling before clearing (minutes)');
    await user.clear(cooling);
    await user.type(cooling, '45');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saved(fetch)).toHaveLength(1));
    expect(Object.keys(saved(fetch)[0]?.body as object)).toEqual(['coolingMin']);
  });

  it('saving a printer with an unrelated field sends no service file key', async () => {
    const user = userEvent.setup();
    const { fetch } = openPrinter('own');
    const cooling = await screen.findByLabelText('Cooling before clearing (minutes)');
    await user.clear(cooling);
    await user.type(cooling, '45');
    await user.click(screen.getByRole('button', { name: 'Save own settings' }));
    await waitFor(() => expect(saved(fetch)).toHaveLength(1));
    expect(Object.keys(saved(fetch)[0]?.body as object)).toEqual(['coolingMin']);
  });

  it('a profile refuses a sizes list that is not WxH/FORMAT', async () => {
    const user = userEvent.setup();
    const { fetch } = openProfile();
    const sizes = within(await openServiceTab(user)).getByRole('textbox', { name: SIZES_LABEL });
    await user.type(sizes, 'big');
    expect(sizes).toBeInvalid();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch.calls.some((call) => call.method === 'PUT' || call.method === 'PATCH')).toBe(
      false,
    );
  });

  it('a model refuses a sizes list that is not WxH/FORMAT', async () => {
    const user = userEvent.setup();
    const { fetch } = openModel();
    const sizes = within(await openServiceTab(user)).getByRole('textbox', { name: SIZES_LABEL });
    await user.type(sizes, 'big');
    expect(sizes).toBeInvalid();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(fetch.calls.some((call) => call.method === 'PUT' || call.method === 'PATCH')).toBe(
      false,
    );
  });

  it('the examples follow the sizes after a pause and keep the last good ones on a bad value', async () => {
    const user = userEvent.setup();
    openProfile({ profile: { serviceThumbnails: '220x124/PNG' } });
    const sizes = within(await openServiceTab(user)).getByRole('textbox', { name: SIZES_LABEL });
    expect(pictures('cleared')).toHaveLength(1);
    await user.clear(sizes);
    await user.type(sizes, '64x64/PNG');
    // Still the old picture while the person is typing.
    expect(pictures('cleared')[0]?.getAttribute('width')).toBe('220');
    await waitFor(() => expect(pictures('cleared')[0]?.getAttribute('width')).toBe('64'));
    // A value that does not parse leaves the last good pictures where they are.
    await user.type(sizes, ',oops');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(sizes).toBeInvalid();
    expect(pictures('cleared')).toHaveLength(1);
    expect(pictures('cleared')[0]?.getAttribute('width')).toBe('64');
  });
});
