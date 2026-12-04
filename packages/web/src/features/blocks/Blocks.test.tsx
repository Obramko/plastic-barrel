import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { BlockWarning, PrintBlockView } from '../../app/blocks.ts';
import type { LocationView } from '../../app/locations.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { BlockBanner, OverrunWarnings } from './BlockBanner.tsx';
import { BlocksPage } from './BlocksPage.tsx';

const clock = new FakeClock(TEST_NOW);

const CAT_ROOM: LocationView = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Cat room',
  timeZone: 'Europe/Paris',
  isDefault: true,
  sort: 0,
  lastVisitAt: null,
  powerSourceId: null,
};

const POLICY = {
  overrunMin: 0,
  preheatBeforeEndMin: 0,
  autoStartAfter: false,
  measurementsAllowed: false,
};

const OUTAGE: PrintBlockView = {
  id: '00000000-0000-4000-8000-0000000000f1',
  scope: { kind: 'farm' },
  note: 'Power outage',
  timing: { kind: 'once', from: '2026-10-26T22:10:00.000Z', until: null },
  policy: POLICY,
  announce: { recipients: 'nobody', groupChats: false },
  setById: null,
  setBy: 'tabby',
  createdAt: '2026-10-26T22:10:00.000Z',
};

const NIGHT: PrintBlockView = {
  ...OUTAGE,
  id: '00000000-0000-4000-8000-0000000000f2',
  scope: { kind: 'location', id: CAT_ROOM.id },
  note: 'Neighbours sleep',
  timing: { kind: 'weekly', stretches: [{ day: 1, from: '22:00', to: '07:00' }] },
  policy: { ...POLICY, preheatBeforeEndMin: 10, autoStartAfter: true },
  setBy: 'pepper',
};

const tiger = printer({ id: '00000000-0000-4000-8000-000000000003', name: 'Tiger' });

const WARNING: BlockWarning = {
  printerId: tiger.id,
  printerName: 'Tiger',
  blockId: OUTAGE.id,
  note: 'Power outage',
  endsAt: '2026-10-27T01:20:00.000Z',
  limit: '2026-10-27T00:30:00.000Z',
};

const farm = { ...DEFAULT_SETTINGS, timeZone: 'Europe/Paris' };

function blocksFetch(
  blocks: PrintBlockView[],
  feature: 'on' | 'off' = 'on',
  extra: (method: string, path: string, body: unknown) => unknown = () => null,
  options: { stretches?: { blockId: string; from: string }[]; userZone?: string } = {},
) {
  return fakeFetch((method, path, body) => {
    const answer = extra(method, path, body);
    if (answer !== null && answer !== undefined)
      return answer as { status: number; body?: unknown };
    if (path === '/api/auth/me') {
      return {
        status: 200,
        body: me({
          roles: ['admin'],
          permissions: ['blocks.manage', 'printers.view', 'settings.manage'],
        }),
      };
    }
    if (path === '/api/print-blocks') {
      const printers = (options.stretches ?? []).map((stretch) => ({
        id: tiger.id,
        name: 'Tiger',
        stretches: [
          {
            from: stretch.from,
            to: null,
            blockIds: [stretch.blockId],
            notes: [''],
            policy: POLICY,
          },
        ],
      }));
      return { status: 200, body: { blocks, printers } };
    }
    if (path === '/api/locations') return { status: 200, body: [CAT_ROOM] };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/printers') return { status: 200, body: [tiger] };
    if (path === '/api/settings') {
      const settings = { ...farm, printBlocksFeature: feature };
      const effective = { ...settings, timeZone: options.userZone ?? settings.timeZone };
      return { status: 200, body: { farm: settings, mine: {}, effective } };
    }
    return { status: 404 };
  });
}

describe('the print blocks page', () => {
  it('lists the blocks in force, weekly and coming up', async () => {
    renderInApp(<BlocksPage />, { clock, fetch: blocksFetch([OUTAGE, NIGHT]) });
    const now = await screen.findByRole('region', { name: 'In force now' });
    expect(within(now).getByText('Power outage')).toBeInTheDocument();
    expect(within(now).getByText('Whole farm')).toBeInTheDocument();
    expect(within(now).getByText('Set by tabby')).toBeInTheDocument();
    const weekly = screen.getByRole('region', { name: 'Weekly' });
    expect(within(weekly).getByText('Neighbours sleep')).toBeInTheDocument();
    expect(within(weekly).getByText('Every week: Mon 22:00–07:00')).toBeInTheDocument();
    expect(within(weekly).getByText('pre-heat 10 min before the end')).toBeInTheDocument();
  });

  it('lifting a block tells the people its set was announced to', async () => {
    const user = userEvent.setup();
    const told = { ...OUTAGE, announce: { recipients: 'location' as const, groupChats: true } };
    const fetch = blocksFetch([told], 'on', (method, path) =>
      method === 'DELETE' && path === `/api/print-blocks/${OUTAGE.id}` ? { status: 204 } : null,
    );
    renderInApp(<BlocksPage />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Lift Power outage' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/print-blocks/${OUTAGE.id}`,
        body: { announce: { recipients: 'location', groupChats: true } },
      }),
    );
  });

  it('the margin field saves both settings', async () => {
    const user = userEvent.setup();
    const fetch = blocksFetch([], 'on', (method, path, body) =>
      method === 'PUT' && path === '/api/settings/farm'
        ? { status: 200, body: { farm: { ...farm, ...(body as object) } } }
        : null,
    );
    renderInApp(<BlocksPage />, { clock, fetch });
    const share = await screen.findByRole('textbox', { name: /Share of the plate/ });
    await user.clear(share);
    await user.type(share, '8');
    const least = screen.getByRole('textbox', { name: /At least/ });
    await user.clear(least);
    await user.type(least, '15');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: '/api/settings/farm',
        body: { blockMarginPct: 8, blockMarginMin: 15 },
      }),
    );
  });
});

describe('the block dialog', () => {
  async function openDialog() {
    const user = userEvent.setup();
    const fetch = blocksFetch([], 'on', (method, path) =>
      method === 'POST' && path === '/api/print-blocks'
        ? { status: 201, body: { block: OUTAGE, warnings: [] } }
        : null,
    );
    renderInApp(<BlocksPage />, { clock, fetch });
    await user.click(await screen.findByRole('button', { name: 'Add block' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add block' });
    return { user, fetch, dialog };
  }

  it('needs a note', async () => {
    const { user, fetch, dialog } = await openDialog();
    await user.clear(within(dialog).getByRole('textbox', { name: /Note, shown to everyone/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add block' }));
    expect(await within(dialog).findByText('Say why, so people understand.')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('a weekly stretch past midnight shows as such', async () => {
    const { dialog } = await openDialog();
    // The "Night at home" preset is weekly, 22:00 to 07:00.
    expect(within(dialog).getByText('Ends the next day.')).toBeInTheDocument();
  });

  it('a farm block shows the farm zone', async () => {
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: /Applies to/ }));
    await user.click(await screen.findByRole('option', { name: 'The whole farm' }));
    expect(
      within(dialog).getByText(
        'Times are in the farm’s zone, Europe/Paris, and the block is in force on every location at once.',
      ),
    ).toBeInTheDocument();
  });

  it('refuses a time that is not hours and minutes instead of starting now', async () => {
    const { user, fetch, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Planned power cut' }));
    const from = within(dialog).getByRole('textbox', { name: /From, time/ });
    await user.clear(from);
    await user.type(from, '9.7');
    await user.click(within(dialog).getByRole('button', { name: 'Add block' }));
    expect(
      await within(dialog).findAllByText(
        'Give the time as hours and minutes, such as 18 or 18.30.',
      ),
    ).not.toHaveLength(0);
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('a date without a time is refused, not read as now', async () => {
    const { user, fetch, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Planned power cut' }));
    await user.clear(within(dialog).getByRole('textbox', { name: /From, time/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add block' }));
    expect(
      await within(dialog).findByText('Give the time too, or clear the date.'),
    ).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows a block’s times in its location’s zone, not in the person’s', async () => {
    const user = userEvent.setup();
    const cut: PrintBlockView = {
      ...OUTAGE,
      id: '00000000-0000-4000-8000-0000000000f3',
      scope: { kind: 'location', id: CAT_ROOM.id },
      note: 'Planned power cut',
      // 14:00 to 16:00 in Paris on 27 October.
      timing: { kind: 'once', from: '2026-10-27T13:00:00.000Z', until: '2026-10-27T15:00:00.000Z' },
    };
    renderInApp(<BlocksPage />, {
      clock,
      fetch: blocksFetch([cut], 'on', () => null, { userZone: 'America/New_York' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Change Planned power cut' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change block' });
    expect(within(dialog).getByRole('textbox', { name: /From, time/ })).toHaveValue('14:00');
    expect(within(dialog).getByRole('textbox', { name: /Until, time/ })).toHaveValue('16:00');
  });

  describe('group chats only', () => {
    const NO_GROUP = 'The farm has no group chat, so nobody will be told.';

    async function chooseGroupChatsOnly(count: number) {
      const user = userEvent.setup();
      const fetch = blocksFetch([], 'on', (method, path) =>
        method === 'GET' && path === '/api/channel-links/group-chats'
          ? { status: 200, body: { count } }
          : null,
      );
      renderInApp(<BlocksPage />, { clock, fetch });
      await user.click(await screen.findByRole('button', { name: 'Add block' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add block' });
      await user.click(within(dialog).getByRole('checkbox', { name: /group chat/ }));
      await waitFor(() =>
        expect(fetch.calls.some((call) => call.path === '/api/channel-links/group-chats')).toBe(
          true,
        ),
      );
      return { user, dialog };
    }

    it('on a farm without one shows the warning', async () => {
      const { user, dialog } = await chooseGroupChatsOnly(0);
      expect(await within(dialog).findByText(NO_GROUP)).toBeInTheDocument();
      // Telling people too reaches someone, so the warning goes.
      await user.click(within(dialog).getByRole('radio', { name: 'Admins only' }));
      expect(within(dialog).queryByText(NO_GROUP)).not.toBeInTheDocument();
    });

    it('on a farm with one shows nothing', async () => {
      const { dialog } = await chooseGroupChatsOnly(1);
      expect(within(dialog).queryByText(NO_GROUP)).not.toBeInTheDocument();
    });
  });

  it('the announcement choice defaults to nobody', async () => {
    const { user, fetch, dialog } = await openDialog();
    expect(within(dialog).getByRole('radio', { name: 'Nobody' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Add block' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          path: '/api/print-blocks',
          body: expect.objectContaining({
            announce: { recipients: 'nobody', groupChats: false },
            timing: {
              kind: 'weekly',
              stretches: expect.arrayContaining([{ day: 1, from: '22:00', to: '07:00' }]),
            },
          }),
        }),
      ),
    );
  });
});

describe('the block banner', () => {
  it('names the block and who set it', async () => {
    renderInApp(<BlockBanner />, { clock, fetch: blocksFetch([OUTAGE]) });
    const strip = await screen.findByRole('status');
    expect(strip).toHaveTextContent('Print block in force: Power outage');
    expect(strip).toHaveTextContent('set by tabby');
    expect(strip).toHaveTextContent('Nothing new starts.');
  });

  it('takes a weekly block as in force only from the server’s stretches', async () => {
    // 23:43 UTC on a Monday is 00:43 in Paris, inside 22:00–07:00 by the farm's clock; the server,
    // which knows the location's zone, has no stretch in force.
    const quiet = blocksFetch([NIGHT]);
    const first = renderInApp(<BlockBanner />, { clock, fetch: quiet });
    await waitFor(() =>
      expect(quiet.calls.some((call) => call.path === '/api/print-blocks')).toBe(true),
    );
    expect(screen.queryByRole('status')).toBeNull();
    first.unmount();
    renderInApp(<BlockBanner />, {
      clock,
      fetch: blocksFetch([NIGHT], 'on', () => null, {
        stretches: [{ blockId: NIGHT.id, from: '2026-10-26T21:00:00.000Z' }],
      }),
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Neighbours sleep');
  });

  it('shows nothing while the print blocks feature is off', async () => {
    const fetch = blocksFetch([OUTAGE], 'off');
    renderInApp(<BlockBanner />, { clock, fetch });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/settings')).toBe(true),
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('the red warning names the printer and the block', async () => {
    const { queryClient } = renderInApp(<OverrunWarnings />, {
      clock,
      fetch: blocksFetch([OUTAGE]),
    });
    queryClient.setQueryData(['block-warnings'], [WARNING]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tiger will not end before Power outage.');
    expect(within(alert).getByRole('link', { name: 'Open the block' })).toBeInTheDocument();
  });
});
