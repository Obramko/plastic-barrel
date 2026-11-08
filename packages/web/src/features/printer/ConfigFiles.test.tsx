import { FakeClock } from '@plastic-barrel/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ConfigFilesPanel } from './ConfigFiles.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';

const files = [
  { path: 'macros/purr.cfg', sizeBytes: 812, modifiedAt: '2026-10-26T07:33:20.000Z' },
  { path: 'printer.cfg', sizeBytes: 29, modifiedAt: '2026-10-26T07:33:20.000Z' },
];

function serve(contentStatus = 200) {
  return fakeFetch((_method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${MITTENS}/config-files`) return { status: 200, body: files };
    if (path === `/api/printers/${MITTENS}/config-files/content`) {
      return contentStatus === 200
        ? {
            status: 200,
            body: { path: query.get('path'), content: '[printer]\nkinematics: corexy\n' },
          }
        : { status: contentStatus, body: { error: 'no' } };
    }
    return { status: 404, body: { error: 'not here' } };
  });
}

afterEach(() => activateLocale('en'));

describe('config files panel', () => {
  it('lists the files, without a way in for someone who does not manage printers', async () => {
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage={false} />, {
      clock,
      fetch: serve(),
    });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    const items = await within(region).findAllByRole('listitem');
    expect(items[0]).toHaveTextContent('macros/purr.cfg');
    expect(items[0]).toHaveTextContent('812 byte');
    expect(items[1]).toHaveTextContent('printer.cfg');
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('shows a file as plain text to someone who manages printers', async () => {
    const fetch = serve();
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    expect(fetch.calls.some((call) => call.path.endsWith('/content'))).toBe(false);
    await userEvent
      .setup()
      .click(await within(region).findByRole('button', { name: 'Show printer.cfg' }));
    const dialog = await screen.findByRole('dialog', { name: 'printer.cfg' });
    expect(await within(dialog).findByText(/kinematics: corexy/)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('may hold secrets');
  });

  it('offers no plain-text view of archives, pictures and compiled files', async () => {
    const binaries = [
      { path: 'backups/whiskers-20261022.zip', sizeBytes: 9000, modifiedAt: files[0]?.modifiedAt },
      { path: 'shapers/belts.png', sizeBytes: 9000, modifiedAt: files[0]?.modifiedAt },
      { path: 'scripts/shaper.pyc', sizeBytes: 9000, modifiedAt: files[0]?.modifiedAt },
      { path: '.moonraker.conf.bkp', sizeBytes: 900, modifiedAt: files[0]?.modifiedAt },
    ];
    const fetch = fakeFetch((_method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === `/api/printers/${MITTENS}/config-files`) return { status: 200, body: binaries };
      return { status: 404, body: { error: 'not here' } };
    });
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    const items = await within(region).findAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(
      within(region)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label') ?? button.textContent),
    ).toEqual(['Back up now', 'History of .moonraker.conf.bkp', 'Show .moonraker.conf.bkp']);
  });

  it('says when a file is too large to show', async () => {
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch: serve(413) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Show printer.cfg' }));
    const dialog = await screen.findByRole('dialog', { name: 'printer.cfg' });
    expect(
      await within(dialog).findByText('The file is too large to show here.'),
    ).toBeInTheDocument();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch: serve() });
    const region = await screen.findByRole('region', { name: 'Файли конфігурації' });
    expect(
      await within(region).findByRole('button', { name: 'Показати printer.cfg' }),
    ).toBeInTheDocument();
  });
});
