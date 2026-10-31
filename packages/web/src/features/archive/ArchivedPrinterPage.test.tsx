import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  archivedLogEntry,
  archivedPrinter,
  MITTENS_ID,
  PUMPKIN_ID,
  serveArchive,
} from '../../test/archive.ts';
import { me, notification, TEST_NOW } from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const VIEW = ['notifications.view', 'printers.view'];
const viewer = me({ permissions: VIEW });
const owner = me({
  roles: ['admin'],
  permissions: [...VIEW, 'printers.archive', 'printers.delete', 'printers.manage'],
});

function renderPage(fetch: typeof globalThis.fetch, path = `/archive/${MITTENS_ID}`) {
  const history = createMemoryHistory({ initialEntries: [path] });
  render(<App fetch={fetch} clock={clock} history={history} />);
  return history;
}

const page = async () => screen.findByRole('heading', { level: 1, name: 'Mittens' });

describe('an archived printer', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    activateLocale('en');
  });

  it('the archived page has no camera, temperatures or controls', async () => {
    const fetch = serveArchive(owner, {
      notifications: [
        notification({ printerId: MITTENS_ID, printerName: 'Mittens', kind: 'print_finished' }),
      ],
    });
    renderPage(fetch);
    await page();
    expect(screen.getByText('Archived Oct 28, 2026')).toBeInTheDocument();
    expect(screen.getByText('Tabby 250')).toBeInTheDocument();
    expect(screen.getByText('Was in left rack · B3, Warehouse')).toBeInTheDocument();
    const log = await screen.findByRole('region', { name: 'Log' });
    expect(await within(log).findByText('Archived by alice')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Print finished',
    );
    expect(screen.getByRole('region', { name: 'Bed level' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Configuration backups' })).toBeInTheDocument();
    for (const name of ['Heaters', 'Current print', 'Last print', 'Cameras', 'Temperatures']) {
      expect(screen.queryByRole('region', { name })).toBeNull();
    }
    // The only choice on the page is the period of the bed chart.
    expect(
      screen.getAllByRole('radiogroup').map((group) => group.textContent?.slice(0, 6)),
    ).toEqual(['Period']);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /light|pause|resume|stop/i })).toBeNull();
    // Nothing is asked of the printer itself, only of what the archive holds.
    const asked = fetch.calls
      .map((call) => call.path)
      .filter((path) => path.startsWith(`/api/printers/${MITTENS_ID}`));
    expect(new Set(asked)).toEqual(
      new Set([
        `/api/printers/${MITTENS_ID}/log`,
        `/api/printers/${MITTENS_ID}/bed-measurements`,
        `/api/printers/${MITTENS_ID}/config-backups`,
      ]),
    );
  });

  it('shows the log, notifications and backups the archive holds', async () => {
    renderPage(
      serveArchive(owner, {
        log: [
          archivedLogEntry(),
          archivedLogEntry({
            id: '00000000-0000-4000-8000-0000000000e2',
            condition: 'klipper_shutdown',
            subject: null,
            severity: 'critical',
            raisedAt: '2026-10-25T21:58:00.000Z',
            clearedAt: '2026-10-25T22:15:00.000Z',
          }),
        ],
        backups: {
          lastRun: null,
          files: [
            {
              path: 'printer.cfg',
              versions: [
                { id: 7, takenAt: '2026-10-27T10:00:00.000Z', sizeBytes: 2048, removed: false },
                { id: 6, takenAt: '2026-10-12T10:00:00.000Z', sizeBytes: 1024, removed: false },
              ],
            },
          ],
        },
      }),
    );
    await page();
    const log = await screen.findByRole('region', { name: 'Log' });
    expect(await within(log).findByText('Klipper shut down')).toBeInTheDocument();
    const backups = screen.getByRole('region', { name: 'Configuration backups' });
    expect(await within(backups).findByText('printer.cfg')).toBeInTheDocument();
    expect(backups).toHaveTextContent('2 versions');
    expect(backups).toHaveTextContent('Oct 27, 2026');
  });

  it('opens the history of a backed-up file for someone who manages printers', async () => {
    const backups = {
      lastRun: null,
      files: [
        {
          path: 'printer.cfg',
          versions: [
            { id: 7, takenAt: '2026-10-27T10:00:00.000Z', sizeBytes: 2048, removed: false },
          ],
        },
      ],
    };
    renderPage(serveArchive(owner, { backups }));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'History of printer.cfg' }));
    expect(
      await screen.findByRole('dialog', { name: 'History of printer.cfg' }),
    ).toBeInTheDocument();
  });

  it('keeps the content of the backups from someone who may not manage printers', async () => {
    const backups = {
      lastRun: null,
      files: [
        {
          path: 'printer.cfg',
          versions: [
            { id: 7, takenAt: '2026-10-27T10:00:00.000Z', sizeBytes: 2048, removed: false },
          ],
        },
      ],
    };
    renderPage(serveArchive(viewer, { backups }));
    await screen.findByText('printer.cfg');
    expect(screen.queryByRole('button', { name: /History of/ })).toBeNull();
  });

  it('Restore and Delete are hidden without printers.archive and printers.delete', async () => {
    const buttons = async (user: Me) => {
      const { unmount } = render(
        <App
          fetch={serveArchive(user)}
          clock={clock}
          history={createMemoryHistory({ initialEntries: [`/archive/${MITTENS_ID}`] })}
        />,
      );
      await page();
      const found = {
        restore: screen.queryByRole('button', { name: 'Restore to the farm' }) !== null,
        remove: screen.queryByRole('button', { name: 'Delete Mittens…' }) !== null,
        section: screen.queryByRole('region', { name: 'Delete for good' }) !== null,
      };
      unmount();
      return found;
    };
    expect(await buttons(viewer)).toEqual({ restore: false, remove: false, section: false });
    expect(await buttons(me({ permissions: [...VIEW, 'printers.archive'] }))).toEqual({
      restore: true,
      remove: false,
      section: false,
    });
    expect(await buttons(me({ permissions: [...VIEW, 'printers.delete'] }))).toEqual({
      restore: false,
      remove: true,
      section: true,
    });
  });

  it('says so when the printer is not in the archive', async () => {
    renderPage(serveArchive(owner, { archive: [] }));
    expect(await screen.findByText('This printer is not in the archive.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Archive' })).toHaveAttribute('href', '/archive');
  });

  it('restores the printer and opens its page', async () => {
    const fetch = serveArchive(owner);
    const history = renderPage(fetch);
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Restore to the farm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore Mittens?' });
    expect(dialog).toHaveTextContent(
      'Mittens comes back without a place and needs a check before it prints on its own.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${MITTENS_ID}`));
    expect(fetch.calls.filter((call) => call.path.endsWith('/restore'))).toEqual([
      { method: 'POST', path: `/api/archive/printers/${MITTENS_ID}/restore`, body: {} },
    ]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Mittens' })).toBeInTheDocument();
  });

  it('restore with a taken name shows the name field and sends it', async () => {
    const fetch = serveArchive(owner, { taken: ['Mittens'] });
    const history = renderPage(fetch);
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Restore to the farm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore Mittens?' });
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));

    expect(
      await within(dialog).findByText(
        'Another printer on the farm is called Mittens. Choose a new name.',
      ),
    ).toBeInTheDocument();
    const field = within(dialog).getByRole('textbox', { name: 'New name' });
    expect(field).toHaveValue('Mittens 2');
    await user.clear(field);
    await user.type(field, 'Mittens Two');
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${MITTENS_ID}`));
    expect(fetch.calls.filter((call) => call.path.endsWith('/restore')).map((c) => c.body)).toEqual(
      [{}, { name: 'Mittens Two' }],
    );
  });

  it('keeps the name field when the new name is taken too', async () => {
    renderPage(serveArchive(owner, { taken: ['Mittens', 'Mittens 2'] }));
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Restore to the farm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Restore Mittens?' });
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    await within(dialog).findByRole('textbox', { name: 'New name' });
    await user.click(within(dialog).getByRole('button', { name: 'Restore' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Another printer on the farm is called Mittens 2. Choose a new name.',
    );
    expect(within(dialog).getByRole('textbox', { name: 'New name' })).toHaveValue('Mittens 2');
  });

  it('the delete dialog lists the counts and keeps the button disabled until the name is typed exactly', async () => {
    const fetch = serveArchive(owner);
    renderPage(fetch);
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Delete Mittens…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Mittens for good?' });
    expect(within(dialog).getByText('300 log entries')).toBeInTheDocument();
    expect(within(dialog).getByText('12 bed measurements')).toBeInTheDocument();
    expect(within(dialog).getByText('8 configuration versions')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Notifications about Mittens stay. This cannot be undone.');
    const confirm = within(dialog).getByRole('button', { name: 'Delete for good' });
    expect(confirm).toBeDisabled();
    const field = within(dialog).getByRole('textbox', { name: 'Type Mittens to confirm' });
    await user.type(field, 'Mitten');
    expect(confirm).toBeDisabled();
    await user.type(field, 's');
    expect(confirm).toBeEnabled();
    await user.clear(field);
    await user.type(field, 'mittens');
    expect(confirm).toBeDisabled();
    await user.clear(field);
    await user.type(field, 'Mittens ');
    expect(confirm).toBeDisabled();
    expect(fetch.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('counts a single item in the singular', async () => {
    renderPage(
      serveArchive(owner, {
        archive: [archivedPrinter({ counts: { log: 1, bedMeasurements: 0, configVersions: 1 } })],
      }),
    );
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Delete Mittens…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Mittens for good?' });
    expect(within(dialog).getByText('1 log entry')).toBeInTheDocument();
    expect(within(dialog).getByText('0 bed measurements')).toBeInTheDocument();
    expect(within(dialog).getByText('1 configuration version')).toBeInTheDocument();
  });

  it('after delete the list no longer shows the printer', async () => {
    const fetch = serveArchive(owner, {
      archive: [archivedPrinter(), archivedPrinter({ id: PUMPKIN_ID, name: 'Biscuit' })],
    });
    const history = renderPage(fetch);
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Delete Mittens…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Mittens for good?' });
    await user.type(within(dialog).getByRole('textbox'), 'Mittens');
    await user.click(within(dialog).getByRole('button', { name: 'Delete for good' }));

    await waitFor(() => expect(history.location.pathname).toBe('/archive'));
    expect(fetch.calls).toContainEqual({
      method: 'DELETE',
      path: `/api/printers/${MITTENS_ID}`,
      body: undefined,
    });
    const list = await screen.findByRole('list', { name: 'Archived printers' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).queryByText('Mittens')).toBeNull();
    expect(within(list).getByText('Biscuit')).toBeInTheDocument();
  });

  it('says why a printer cannot be deleted yet', async () => {
    renderPage(
      serveArchive(owner, {
        deleteAnswer: {
          status: 409,
          body: { code: 'printer_has_blocks', error: 'A print block is set' },
        },
      }),
    );
    const user = userEvent.setup();
    await page();
    await user.click(screen.getByRole('button', { name: 'Delete Mittens…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Mittens for good?' });
    await user.type(within(dialog).getByRole('textbox'), 'Mittens');
    await user.click(within(dialog).getByRole('button', { name: 'Delete for good' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A print block is set on this printer. Lift it first.',
    );
    expect(screen.getByRole('dialog', { name: 'Delete Mittens for good?' })).toBeInTheDocument();
  });

  it('speaks Ukrainian', async () => {
    activateLocale('uk');
    renderPage(serveArchive(owner));
    expect(await screen.findByRole('button', { name: 'Повернути на ферму' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Видалити Mittens…' })).toBeInTheDocument();
  });
});
