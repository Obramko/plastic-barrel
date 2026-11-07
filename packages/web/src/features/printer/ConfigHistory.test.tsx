import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ConfigFilesPanel } from './ConfigFiles.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = '00000000-0000-4000-8000-000000000031';
const BACKUPS = `/api/printers/${MITTENS}/config-backups`;

const files = [{ path: 'printer.cfg', sizeBytes: 29, modifiedAt: '2026-10-26T07:33:20.000Z' }];

const version = (id: number, takenAt: string, removed = false) => ({
  id,
  takenAt,
  removed,
  sizeBytes: removed ? null : 29,
  modifiedAt: removed ? null : '2026-10-26T07:33:20.000Z',
});

const history = {
  lastRun: { takenAt: '2026-10-26T22:00:00.000Z', changes: [], skipped: [] },
  files: [
    {
      path: 'printer.cfg',
      versions: [
        version(3, '2026-10-26T22:00:00.000Z'),
        version(2, '2026-10-26T12:00:00.000Z'),
        version(1, '2026-10-25T09:00:00.000Z'),
      ],
    },
  ],
};

function diffBody(from: number, to: number) {
  return {
    from: { ...version(from, '2026-10-26T12:00:00.000Z'), path: 'printer.cfg' },
    to: { ...version(to, '2026-10-26T22:00:00.000Z'), path: 'printer.cfg' },
    unified: '--- printer.cfg\n+++ printer.cfg\n',
    hunks: [
      {
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: [
          { kind: 'context', text: '[printer]' },
          { kind: 'removed', text: `max_velocity: ${from}00` },
          { kind: 'added', text: `max_velocity: ${to}00` },
          { kind: 'context', text: 'max_accel: 3000' },
        ],
      },
    ],
  };
}

function serve(body: unknown = history) {
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === `/api/printers/${MITTENS}/config-files`) return { status: 200, body: files };
    if (path === BACKUPS && method === 'GET') return { status: 200, body };
    if (path === BACKUPS && method === 'POST') {
      return {
        status: 200,
        body: { takenAt: '2026-10-26T23:43:00.000Z', changes: [], skipped: [] },
      };
    }
    if (path === `${BACKUPS}/diff`) {
      return { status: 200, body: diffBody(Number(query.get('from')), Number(query.get('to'))) };
    }
    return { status: 404, body: { error: 'not here' } };
  });
}

async function openHistory() {
  const user = userEvent.setup();
  const region = await screen.findByRole('region', { name: 'Configuration files' });
  await user.click(await within(region).findByRole('button', { name: 'History of printer.cfg' }));
  return { user, dialog: await screen.findByRole('dialog', { name: 'History of printer.cfg' }) };
}

afterEach(() => activateLocale('en'));

describe('configuration history', () => {
  it('shows what changed between the last two versions, in words as well as colour', async () => {
    const fetch = serve();
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch });
    const { dialog } = await openHistory();

    const versions = within(dialog).getByRole('list', { name: 'Versions' });
    const items = within(versions).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Oct 26, 22:00 · 29 byte',
      'Oct 26, 12:00 · 29 byte',
      'Oct 25, 09:00 · 29 byte',
    ]);

    const changes = await within(dialog).findByRole('list', { name: 'Changes' });
    expect(changes).toHaveTextContent('Removed: max_velocity: 200');
    expect(changes).toHaveTextContent('Added: max_velocity: 300');
    expect(changes).not.toHaveTextContent('Removed: [printer]');
    expect(within(dialog).getByText('1 line added, 1 line removed')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path.endsWith('/diff'))).toBe(true);
  });

  it('compares any two versions the person picks', async () => {
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch: serve() });
    const { user, dialog } = await openHistory();
    const changes = await within(dialog).findByRole('list', { name: 'Changes' });
    expect(changes).toHaveTextContent('Removed: max_velocity: 200');

    await user.click(within(dialog).getByRole('button', { name: /From/ }));
    await user.click(await screen.findByRole('option', { name: 'Oct 25, 09:00' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('list', { name: 'Changes' })).toHaveTextContent(
        'Removed: max_velocity: 100',
      ),
    );
  });

  it('says there is nothing to compare yet with a single version', async () => {
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, {
      clock,
      fetch: serve({
        lastRun: null,
        files: [{ path: 'printer.cfg', versions: [version(1, '2026-10-25T09:00:00.000Z')] }],
      }),
    });
    const { dialog } = await openHistory();
    expect(
      await within(dialog).findByText(
        'Only one version so far. A new one appears when the file changes.',
      ),
    ).toBeInTheDocument();
  });

  it('backs up now and shows when the last backup ran', async () => {
    const fetch = serve();
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    expect(await within(region).findByText('Last backup Oct 26, 22:00')).toBeInTheDocument();
    const listed = () =>
      fetch.calls.filter((call) => call.method === 'GET' && call.path === BACKUPS).length;
    const before = listed();
    await userEvent.setup().click(within(region).getByRole('button', { name: 'Back up now' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({ method: 'POST', path: BACKUPS, body: undefined }),
    );
    await waitFor(() => expect(listed()).toBeGreaterThan(before));
  });

  it('names the files the last backup could not copy, and only those', async () => {
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, {
      clock,
      fetch: serve({
        ...history,
        lastRun: {
          ...history.lastRun,
          skipped: [
            { path: 'macros/purr.cfg', reason: 'no_answer' },
            { path: 'tabby.png', reason: 'binary' },
          ],
        },
      }),
    });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    expect(
      await within(region).findByText(
        'Not copied this time: macros/purr.cfg. The last copies stay.',
      ),
    ).toBeInTheDocument();
  });

  it('offers neither history nor backups to someone who does not manage printers', async () => {
    const fetch = serve();
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage={false} />, { clock, fetch });
    const region = await screen.findByRole('region', { name: 'Configuration files' });
    await within(region).findAllByRole('listitem');
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderInApp(<ConfigFilesPanel printerId={MITTENS} canManage />, { clock, fetch: serve() });
    const region = await screen.findByRole('region', { name: 'Файли конфігурації' });
    expect(
      await within(region).findByRole('button', { name: 'Створити резервну копію зараз' }),
    ).toBeInTheDocument();
  });
});
