import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  bedLevels,
  fakeFetch,
  klipperLevels,
  lightLevels,
  maintenanceLevels,
  me,
  SERVICE_DEFAULTS,
  serviceLevels,
  TEST_NOW,
  timingLevels,
} from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterOwnSettings } from '../printer/PrinterOwnSettings.tsx';
import { FilesSettings, type FilesSettingsProps } from './FilesSettings.tsx';

const FARM = {
  printerPathTemplate: '{customer}/{plate} v{version}',
  printerPathPrefix: '',
  sharedFolderName: 'Shared',
  plateAutoVersion: 'on',
  filesAutoDistribute: 'off',
  printerUploadConcurrency: 2,
  printerKeepFreeMiB: 0,
  printerKeepFreePct: 0,
  printerDeleteOthersFiles: 'off',
  gcodeMaxMiB: 512,
  projectMaxMiB: 256,
  fileBackendGcode: 'disk',
  fileBackendImage: 'disk',
  fileBackendConfig: 'database',
  fileReserveMiB: 1024,
  gcodeCompress: 'on',
  gcodeCompressLevel: 3,
  configBackupIntervalH: 24,
  configBackupKeepVersions: 50,
  ...SERVICE_DEFAULTS,
} as unknown as FilesSettingsProps['farm'];

function printerAnswer(timing: Parameters<typeof timingLevels>[0]) {
  const level = (value: number | string) => ({
    value,
    from: 'farm',
    farm: value,
    model: null,
    profile: null,
    printer: null,
  });
  return {
    ...bedLevels({}, 'printer'),
    ...lightLevels({}, 'printer'),
    ...timingLevels(timing, 'printer'),
    ...serviceLevels({}, 'printer'),
    ...maintenanceLevels({}, 'printer'),
    ...klipperLevels({}, 'printer'),
    coolingMin: level(20),
    offlineNotifyMin: level(5),
    leftOnWarnMin: level(60),
    pausedHotNozzle: level('warn'),
    visitNozzleHeat: level('off'),
  };
}

describe('keeping space free on printers', () => {
  it('the farm sets the free space and whether others’ files may go', async () => {
    const user = userEvent.setup();
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me')
        return { status: 200, body: me({ permissions: ['settings.manage'] }) };
      if (path === '/api/settings/farm' && method === 'PUT') return { status: 200, body: {} };
      return { status: 200, body: {} };
    });
    renderInApp(<FilesSettings farm={FARM} />, { fetch, clock: new FakeClock(TEST_NOW) });
    await user.click(await screen.findByRole('button', { name: 'Space on printers' }));
    const group = screen.getByRole('group', { name: 'Keep space free on printers' });
    expect(group).toHaveAccessibleDescription(/never deletes a file that is printing/);
    const mib = within(group).getByRole('textbox', { name: 'Free space on each printer (MiB)' });
    await user.clear(mib);
    await user.type(mib, '500');
    const pct = within(group).getByRole('textbox', {
      name: 'Free space on each printer (% of its storage)',
    });
    await user.clear(pct);
    await user.type(pct, '10');
    await user.click(
      within(group).getByRole('checkbox', {
        name: 'Also delete files the manager did not put there',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { printerKeepFreeMiB: 500, printerKeepFreePct: 10, printerDeleteOthersFiles: 'on' },
      }),
    );
  });

  it('a printer shows what it inherits and saves its own free space', async () => {
    const user = userEvent.setup();
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') {
        return { status: 200, body: me({ permissions: ['settings.manage', 'printers.manage'] }) };
      }
      if (path === '/api/settings') {
        return { status: 200, body: { farm: { language: 'en' }, mine: {}, effective: {} } };
      }
      if (path.startsWith('/api/printers/') && path.endsWith('/settings') && method === 'GET') {
        return {
          status: 200,
          body: printerAnswer({
            model: { printerKeepFreeMiB: 500, printerDeleteOthersFiles: 'on' },
          }),
        };
      }
      return { status: 200, body: method === 'GET' ? [] : {} };
    });
    renderInApp(
      <PrinterOwnSettings
        printerId="00000000-0000-4000-8000-000000000001"
        availability="available"
        part="own"
      />,
      { fetch, clock: new FakeClock(TEST_NOW) },
    );
    const group = await screen.findByRole('group', { name: 'Keep space free on printers' });
    const mib = within(group).getByRole('textbox', { name: 'Free space on each printer (MiB)' });
    expect(mib).toHaveAccessibleDescription('Empty uses the model’s value: 500 MiB.');
    expect(
      within(group).getByRole('button', {
        name: /Also delete files the manager did not put there/,
      }),
    ).toHaveTextContent('Inherited: yes');
    await user.type(mib, '200');
    await user.click(screen.getByRole('button', { name: 'Save own settings' }));
    await waitFor(() =>
      expect(
        fetch.calls.find((call) => call.method === 'PUT' && call.path.endsWith('/settings'))?.body,
      ).toEqual({ printerKeepFreeMiB: 200 }),
    );
  });
});
