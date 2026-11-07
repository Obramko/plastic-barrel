import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeFetch, me, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterPathLine } from '../printer/PrinterPathLine.tsx';
import { FilesSettings, type FilesSettingsProps } from './FilesSettings.tsx';

const FARM = {
  printerPathTemplate: '{customer}/{plate} v{version}',
  printerPathPrefix: '',
  sharedFolderName: 'Shared',
  plateAutoVersion: 'on',
  filesAutoDistribute: 'off',
  printerUploadConcurrency: 2,
  gcodeMaxMiB: 512,
  fileBackendGcode: 'disk',
} as unknown as FilesSettingsProps['farm'];

function open() {
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me')
      return { status: 200, body: me({ permissions: ['settings.manage'] }) };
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
  it('the Files tab lists its three sections on the left', async () => {
    open();
    const nav = await screen.findByRole('navigation', { name: 'Parts of the file settings' });
    expect(nav).toHaveTextContent('Paths on printers');
    expect(nav).toHaveTextContent('New files');
    expect(nav).toHaveTextContent('Sending to printers');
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
              name: 'Ручки махалок x4',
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
