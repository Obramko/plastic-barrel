import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, SERVICE_DEFAULTS, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterPathLine } from '../printer/PrinterPathLine.tsx';
import { FilesSettings, type FilesSettingsProps } from './FilesSettings.tsx';

const FARM = {
  printerPathTemplate: '{customer}/{plate} v{version}',
  printerPathPrefix: '',
  sharedFolderName: 'Shared',
  oneOffKeepDays: 0,
  oneOffFolderName: 'One-off',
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
  fillComputeAt: 'choose',
  ...SERVICE_DEFAULTS,
} as unknown as FilesSettingsProps['farm'];

function open() {
  const fetch = fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['settings.manage'] }) };
    if (path === '/api/one-off-files') return { status: 200, body: [] };
    if (path === '/api/files/repack') {
      return {
        status: 200,
        body: { state: 'idle', pending: { files: 0, bytes: 0, neededBytes: 0 }, run: null },
      };
    }
    if (path === '/api/files/version-cleanup') {
      const versions = query.get('keep') === '3' ? 0 : 4;
      return { status: 200, body: { versions, plates: 1, bytes: versions * 3_000_000 } };
    }
    if (path === '/api/printer-path/preview' && method === 'POST') {
      const { template } = body as { template: string };
      return {
        status: 200,
        body: { path: `${template.replace('{plate}', 'Wand handles x4')}.gcode` },
      };
    }
    return { status: 200, body: {} };
  });
  renderInApp(<FilesSettings farm={FARM} />, { fetch, clock: new FakeClock(TEST_NOW) });
  return { fetch };
}

describe('the Files settings', () => {
  it('the Files tab lists its sections on the left', async () => {
    open();
    const nav = await screen.findByRole('navigation', { name: 'Parts of the file settings' });
    for (const section of [
      'Paths on printers',
      'New files',
      'One-off files',
      'Sending to printers',
      'Storage',
      'Old versions',
      'Compression',
      'Configuration backups',
    ]) {
      expect(nav).toHaveTextContent(section);
    }
  });

  it('sets where beds are filled', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Filling beds' }));
    expect(screen.getByRole('radio', { name: /^Let people choose/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /^Always on the server/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { fillComputeAt: 'server' },
      }),
    );
  });

  it('sets where new files are stored and the free space to keep', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Storage' }));
    const storage = screen.getByRole('group', { name: 'Storage' });
    expect(storage).toHaveAccessibleDescription(/apply to new files only/);
    const pictures = within(storage).getByRole('radiogroup', {
      name: 'Where new pictures are stored',
    });
    const gcode = within(storage).getByRole('radiogroup', { name: 'Where sliced files are kept' });
    expect(
      within(
        within(storage).getByRole('radiogroup', {
          name: 'Where new configuration backups are stored',
        }),
      ).getByRole('radio', { name: 'In the database' }),
    ).toBeChecked();
    await user.click(within(pictures).getByRole('radio', { name: 'In the database' }));
    await user.click(within(gcode).getByRole('radio', { name: 'In the database' }));
    const reserve = within(storage).getByRole('textbox', { name: 'Free space to keep (MiB)' });
    await user.clear(reserve);
    await user.type(reserve, '512');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { fileBackendImage: 'database', fileBackendGcode: 'database', fileReserveMiB: 512 },
      }),
    );
  });

  it('says what a cleanup of old versions would free before it is switched on', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Old versions' }));
    const cleanup = screen.getByRole('switch', {
      name: 'Delete the files of old plate versions',
    });
    expect(cleanup).not.toBeChecked();
    expect(
      screen.getByText(/slicer project are deleted.*cannot make the version again/),
    ).toBeVisible();
    const freed = screen.getByRole('region', { name: 'What it would free now' });
    expect(
      await within(freed).findByText('With these numbers there is nothing to delete.'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'A version less' }));
    expect(
      await within(freed).findByText(/^12(\.0)? MB: the files of 4 versions\.$/),
    ).toBeVisible();
    expect(fetch.calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(cleanup);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { versionFilesCleanup: 'on', versionFilesKeep: 2 },
      }),
    );
  });

  it('sets how long one-off files stay and their folder on printers', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'One-off files' }));
    const days = screen.getByRole('textbox', { name: 'Keep one-off files (days)' });
    expect(days).toHaveValue('0');
    expect(days).toHaveAccessibleDescription(
      '0 keeps one-off files until someone deletes them. 30 removes a file 30 days after its last print.',
    );
    const folder = screen.getByRole('textbox', { name: 'Folder for one-off files' });
    expect(folder).toHaveAccessibleDescription(
      'The folder on the printers for one-off files, such as One-off/Keychain cat.gcode.',
    );
    await user.clear(days);
    await user.type(days, '30');
    await user.clear(folder);
    await user.type(folder, 'Once');
    expect(folder).toHaveAccessibleDescription(
      'The folder on the printers for one-off files, such as Once/Keychain cat.gcode.',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { oneOffKeepDays: 30, oneOffFolderName: 'Once' },
      }),
    );
  });

  it('shows the folder as the printers get it, a slash made a dash', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'One-off files' }));
    const folder = screen.getByRole('textbox', { name: 'Folder for one-off files' });
    await user.clear(folder);
    await user.type(folder, 'Cats/Once');
    expect(folder).toHaveAccessibleDescription(
      'The folder on the printers for one-off files, such as Cats-Once/Keychain cat.gcode.',
    );
  });

  it('sets the configuration backups', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Configuration backups' }));
    const interval = screen.getByRole('textbox', { name: 'Configuration backup interval (hours)' });
    await user.clear(interval);
    await user.type(interval, '12');
    const keep = screen.getByRole('textbox', { name: 'Configuration versions kept per file' });
    await user.clear(keep);
    await user.type(keep, '20');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { configBackupIntervalH: 12, configBackupKeepVersions: 20 },
      }),
    );
  });

  it('sets the compression level and reads the count again after the save', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Compression' }));
    expect(await screen.findByText('All stored files match these settings.')).toBeVisible();
    const level = screen.getByRole('textbox', { name: 'Compression level, 1 to 19' });
    await user.clear(level);
    await user.type(level, '9');
    const reads = () => fetch.calls.filter((call) => call.path === '/api/files/repack').length;
    const before = reads();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { gcodeCompressLevel: 9 },
      }),
    );
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('the level goes away with the switch off', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    await user.click(await screen.findByRole('button', { name: 'Compression' }));
    await user.click(screen.getByRole('switch', { name: 'Compress sliced files' }));
    expect(screen.queryByRole('textbox', { name: 'Compression level, 1 to 19' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { gcodeCompress: 'off' },
      }),
    );
  });

  it('the preview follows the template as it is typed', async () => {
    const user = userEvent.setup();
    open();
    const field = await screen.findByRole('textbox', { name: 'Path template' });
    await user.clear(field);
    await user.paste('toys/{plate}');
    expect(await screen.findByText('toys/Wand handles x4.gcode')).toBeInTheDocument();
  });

  it('a token button adds its token to the template', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: '{date}' }));
    expect(screen.getByRole('textbox', { name: 'Path template' })).toHaveValue(
      '{customer}/{plate} v{version}{date}',
    );
  });

  it('a template that gives an empty path cannot be saved', async () => {
    const user = userEvent.setup();
    const { fetch } = open();
    const field = await screen.findByRole('textbox', { name: 'Path template' });
    await user.clear(field);
    await user.paste('toys/');
    expect(await screen.findByText(/This gives no file name/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method === 'PUT')).toHaveLength(0),
    );
  });
});

describe('the path a printer gets', () => {
  it('UTF-8 off on Socks shows the transliterated path', async () => {
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/plates') {
        return {
          status: 200,
          body: [
            {
              id: 'p',
              name: 'Ручки дражнилок x4',
              printerProfileId: 'cat-tower',
              versions: [
                { id: 'v1', number: 1 },
                { id: 'v2', number: 2 },
              ],
            },
          ],
        };
      }
      if (path === '/api/printers/socks/printer-path') {
        return { status: 200, body: { path: 'farm/Ruchky makhalok x4 v2.gcode' } };
      }
      return { status: 404 };
    });
    renderInApp(<PrinterPathLine printerId="socks" profileId="cat-tower" />, {
      fetch,
      clock: new FakeClock(TEST_NOW),
    });
    expect(await screen.findByText('farm/Ruchky makhalok x4 v2.gcode')).toBeInTheDocument();
    expect(fetch.calls.find((call) => call.path.endsWith('printer-path'))).toBeDefined();
  });
});
