import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SpoolCard } from './SpoolCard.tsx';

const clock = new FakeClock(TEST_NOW);
const MURKA = '00000000-0000-4000-8000-000000000031';
const CAT_PROFILE = '00000000-0000-4000-8000-000000000301';
const PLA = '00000000-0000-4000-8000-000000000311';
const PETG = '00000000-0000-4000-8000-000000000312';
const WHITE = '00000000-0000-4000-8000-000000000321';
const OLD = '00000000-0000-4000-8000-00000000c0de';
const CREAM = '00000000-0000-4000-8000-000000000322';

const spool: NonNullable<PrinterView['spool']> = {
  id: '11',
  filamentId: 'f-white',
  material: 'PLA',
  colour: 'F5F5F0',
  remainingG: 120,
  spoolmanG: 120,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};

const PROFILES = {
  pla: {
    id: PLA,
    name: 'Cat PLA Basic',
    printerProfileId: CAT_PROFILE,
    material: 'PLA',
    filamentIds: ['f-white', 'f-cream'],
  },
  petg: {
    id: PETG,
    name: 'Tabby PETG',
    printerProfileId: CAT_PROFILE,
    material: 'PETG',
    filamentIds: [],
  },
};
const NAMED = [
  { id: WHITE, name: 'white', hex: '#f5f5f0', filamentIds: ['f-white'] },
  { id: CREAM, name: 'cream', hex: '#efe0b0', filamentIds: ['f-cream'] },
  { id: OLD, name: 'rust', hex: '#aa5522', filamentIds: [], deleted: true },
];

function murka(patch: Partial<PrinterView> = {}): PrinterView {
  return printer({ id: MURKA, name: 'Murka', profileId: CAT_PROFILE, spool, ...patch });
}

function serve(
  profiles: Array<(typeof PROFILES)[keyof typeof PROFILES]>,
  spoolman: 'available' | 'unconfigured' = 'available',
) {
  return fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/external-services') {
      return {
        status: 200,
        body: {
          services: [],
          spoolman: { status: spoolman, readAt: null, filaments: null, spools: null },
          printers: [],
        },
      };
    }
    if (path === '/api/spoolman/filaments') {
      return { status: 200, body: { spoolman: 'available', total: 0, filaments: [] } };
    }
    if (path === '/api/named-colours') return { status: 200, body: NAMED };
    if (path === '/api/filament-profiles') return { status: 200, body: profiles };
    if (path === '/api/visits/forecast') {
      return {
        status: 200,
        body: { locations: [], advice: {}, onHold: false, computedAt: TEST_NOW.toISOString() },
      };
    }
    if (method === 'PUT' && path === `/api/printers/${MURKA}/loaded`) {
      return { status: 200, body: murka({ spool: null }) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

async function render(view: PrinterView, profiles = [PROFILES.pla, PROFILES.petg]) {
  const fetch = serve(profiles);
  renderInApp(<SpoolCard printer={view} canOperate />, { fetch, clock });
  await screen.findByRole('region', { name: 'Filament' });
  return fetch;
}

const sent = (fetch: ReturnType<typeof serve>) =>
  fetch.calls.filter((call) => call.method === 'PUT').map((call) => call.body);

async function openUnlink() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Unlink the spool' }));
  const dialog = await screen.findByRole('dialog', { name: 'Unlink the spool from Murka' });
  return { user, dialog };
}

describe('unlinking a spool (untracked filament design 5, 7)', () => {
  it('offers "Unlink the spool" and leaves the printer empty', async () => {
    const fetch = await render(murka());
    const { user, dialog } = await openUnlink();
    expect(within(dialog).getByRole('radio', { name: /Printer is empty/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Unlink the spool' }));
    await waitFor(() => expect(sent(fetch)).toEqual([{ kind: 'empty' }]));
  });

  it('starts the list from the spool: its profile, ticked with its colour', async () => {
    const fetch = await render(murka());
    const { user, dialog } = await openUnlink();
    await user.click(within(dialog).getByRole('radio', { name: /Spool not tracked/ }));
    expect(await within(dialog).findByRole('checkbox', { name: 'white' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'cream' })).not.toBeChecked();
    // No ticks means any colour.
    await user.click(within(dialog).getByRole('checkbox', { name: 'white' }));
    await user.click(within(dialog).getByRole('button', { name: 'Unlink the spool' }));
    await waitFor(() =>
      expect(sent(fetch)).toEqual([
        { kind: 'untracked', entries: [{ filamentProfileId: PLA, namedColourIds: [] }] },
      ]),
    );
  });

  it('asks for the material first when there are several, at once for the profile with one', async () => {
    await render(murka({ spool: { ...spool, filamentId: 'f-other' } }));
    const { user, dialog } = await openUnlink();
    await user.click(within(dialog).getByRole('radio', { name: /Spool not tracked/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Add a profile' }));
    expect(within(dialog).getByRole('button', { name: /Material/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Filament profile/ })).toBeNull();
  });

  it('shows the profiles at once with one material', async () => {
    await render(murka({ spool: { ...spool, filamentId: 'f-other' } }), [PROFILES.pla]);
    const { user, dialog } = await openUnlink();
    await user.click(within(dialog).getByRole('radio', { name: /Spool not tracked/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Add a profile' }));
    expect(within(dialog).queryByRole('button', { name: /Material/ })).toBeNull();
    expect(within(dialog).getByRole('button', { name: /Filament profile/ })).toBeInTheDocument();
  });

  it('opens with the last list', async () => {
    await render(murka({ untrackedLast: [{ filamentProfileId: PETG, namedColourIds: [] }] }));
    const { user, dialog } = await openUnlink();
    await user.click(within(dialog).getByRole('radio', { name: /Spool not tracked/ }));
    expect(
      await within(dialog).findByRole('button', { name: /Filament profile/ }),
    ).toHaveTextContent('Tabby PETG');
  });

  it('leaves a deleted colour out of the list it opens with', async () => {
    const last = [{ filamentProfileId: PLA, namedColourIds: [WHITE, OLD] }];
    const fetch = await render(murka({ untrackedLast: last }));
    const { user, dialog } = await openUnlink();
    await user.click(within(dialog).getByRole('radio', { name: /Spool not tracked/ }));
    expect(await within(dialog).findByRole('checkbox', { name: 'white' })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Unlink the spool' }));
    await waitFor(() =>
      expect(sent(fetch)).toEqual([
        { kind: 'untracked', entries: [{ filamentProfileId: PLA, namedColourIds: [WHITE] }] },
      ]),
    );
  });

  it('a list that names a deleted colour says so, not "any colour"', async () => {
    const at = TEST_NOW.toISOString();
    const entries = [{ filamentProfileId: PLA, namedColourIds: [OLD] }];
    await render(murka({ spool: null, untracked: { since: at, changedAt: at, entries } }));
    expect(await screen.findByText('rust (deleted)')).toBeInTheDocument();
    expect(screen.queryByText('any colour')).toBeNull();
  });

  it('a printer without tracking shows since when, its list and "Change the list"', async () => {
    await render(
      murka({
        spool: null,
        untracked: {
          since: TEST_NOW.toISOString(),
          changedAt: TEST_NOW.toISOString(),
          entries: [
            { filamentProfileId: PLA, namedColourIds: [WHITE, CREAM] },
            { filamentProfileId: PETG, namedColourIds: [] },
          ],
        },
      }),
    );
    expect(await screen.findByText(/^Tracking off since/)).toBeInTheDocument();
    expect(await screen.findByText('Cat PLA Basic')).toBeInTheDocument();
    expect(screen.getByText('cream')).toBeInTheDocument();
    expect(screen.getAllByText('any colour')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Change the list' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a spool' })).toBeInTheDocument();
  });

  it('an empty printer says since when and offers a spool or a list', async () => {
    await render(murka({ spool: null, empty: { since: TEST_NOW.toISOString(), by: 'by_hand' } }));
    expect(await screen.findByText(/^Empty since/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Spool not tracked' })).toBeInTheDocument();
  });

  it('a printer with no spool chosen offers "Empty or not tracked…"', async () => {
    await render(murka({ spool: null }));
    expect(
      await screen.findByRole('button', { name: 'Empty or not tracked…' }),
    ).toBeInTheDocument();
  });
});

describe('a printer that keeps a spool per tool (untracked filament per head design 2.1)', () => {
  const held = (tool: number, patch: object = {}) => ({
    tool,
    spool: null,
    untracked: null,
    untrackedLast: null,
    empty: null,
    ...patch,
  });
  const since = '2026-12-10T12:20:00.000Z';
  const list = [{ filamentProfileId: PLA, namedColourIds: [WHITE] }];
  const untracked = { since, changedAt: since, entries: list };
  const tool = (name: string) => screen.findByRole('region', { name });

  it('shows what each tool holds, and takes the spool off one of them', async () => {
    const fetch = await render(
      murka({ tools: [held(0, { spool }), held(1, { untracked, untrackedLast: list })] }),
    );
    const user = userEvent.setup();
    expect(await within(await tool('T1')).findByText('Cat PLA Basic')).toBeInTheDocument();
    expect(within(await tool('T1')).queryByRole('button', { name: 'Unlink the spool' })).toBeNull();
    await user.click(
      await within(await tool('T0')).findByRole('button', { name: 'Unlink the spool' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Unlink the spool from Murka T0' });
    expect(within(dialog).getByRole('radio', { name: /T0 is empty/ })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Unlink the spool' }));
    await waitFor(() => expect(sent(fetch)).toEqual([{ kind: 'empty', tool: 0 }]));
  });

  it('changes the list of the tool that has one', async () => {
    const fetch = await render(
      murka({ tools: [held(0, { spool }), held(1, { untracked, untrackedLast: list })] }),
    );
    const user = userEvent.setup();
    await user.click(
      await within(await tool('T1')).findByRole('button', { name: 'Change the list' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'What is on Murka T1' });
    await user.click(await within(dialog).findByRole('checkbox', { name: 'cream' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent(fetch)).toEqual([
        {
          kind: 'untracked',
          tool: 1,
          entries: [{ filamentProfileId: PLA, namedColourIds: [WHITE, CREAM] }],
        },
      ]),
    );
  });

  it('asks about the filament of the tool that ran out, and of no other', async () => {
    await render(
      murka({
        tools: [held(0, { spool }), held(1, { untracked, untrackedLast: list })],
        spoolQuestion: { since, spoolId: null, untracked: true, tool: 1 },
      }),
    );
    const question = 'The filament ran out. Same filament loaded?';
    expect(await within(await tool('T1')).findByText(question)).toBeInTheDocument();
    expect(screen.getAllByText(question)).toHaveLength(1);
    expect(
      within(await tool('T0')).getByRole('button', { name: 'Spool replaced' }),
    ).toBeInTheDocument();
  });

  it('stays one filament on a farm without Spoolman, which keeps it per printer', async () => {
    const byHand = { ...spool, id: null, filamentId: null, source: 'manual' as const };
    renderInApp(
      <SpoolCard printer={murka({ spool: byHand, tools: [held(0), held(1)] })} canOperate />,
      { fetch: serve([], 'unconfigured'), clock },
    );
    expect(await screen.findByText('Entered by hand')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'T1' })).toBeNull();
  });
});
