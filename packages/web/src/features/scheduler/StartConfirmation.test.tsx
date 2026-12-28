import { FakeClock } from '@plastic-barrel/core';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, schedulerStart, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { StartDecision } from './queries.ts';
import { StartConfirmation } from './StartConfirmation.tsx';

const clock = new FakeClock(TEST_NOW);

type Spool = NonNullable<PrinterView['spool']>;

const byHand: Spool = {
  id: null,
  filamentId: null,
  material: 'PETG',
  colour: 'orange',
  remainingG: 300,
  spoolmanG: null,
  correction: null,
  initialG: 1000,
  source: 'manual',
  filamentName: null,
  vendor: null,
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};

function open(spool: Spool, printers: PrinterView[]) {
  const whiskers = printers[0] ?? printer();
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: me() };
    if (path === '/api/printers') return { status: 200, body: printers };
    if (path === '/api/named-colours') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
  const start = schedulerStart({
    loadedSpool: {
      spoolId: spool.id,
      filamentId: spool.filamentId,
      material: spool.material,
      colour: spool.colour,
      colourName: null,
      label: 'PETG, orange · Entered by hand',
    },
  });
  renderInApp(
    <StartConfirmation
      printerId={whiskers.id}
      printerName={whiskers.name}
      start={start}
      onClose={() => {}}
    />,
    { clock, fetch },
  );
}

describe('the scheduler start confirmation', () => {
  it('draws the loaded spool by its label, a hand-entered colour as words, never as a code', async () => {
    const whiskers = printer({ spool: byHand });
    open(byHand, [whiskers]);
    const dialog = await screen.findByRole('dialog');
    expect(await screen.findByText('PETG, orange')).toBeInTheDocument();
    expect(screen.getByTestId('spool-label-details')).toHaveTextContent(
      'Entered by hand · ≈ 300 g left',
    );
    expect(dialog).not.toHaveTextContent('#orange');
  });

  it('says the decision’s words while the printer list has not come', async () => {
    open(byHand, []);
    expect(await screen.findByText('PETG, orange · Entered by hand')).toBeInTheDocument();
  });
});

describe('a start that waits for a new filament profile’s links', () => {
  const PROFILE = '00000000-0000-4000-8000-0000000000a1';
  const suggestion = {
    from: { id: 'fp-september', name: 'Tabby PETG 18 September' },
    filamentIds: ['7', '9'],
  };

  const plain = (id: string, name: string) => ({
    id,
    name,
    vendor: 'Tabby',
    material: 'PETG',
    colourHex: '#101010',
    multiColourHexes: null,
    multiColourKind: null,
    namedColour: null,
    effect: null as null | { id: string; builtin: 'glow' | null; name: string | null },
    ordinary: false,
  });

  function wait(options: {
    loaded: string | null;
    permissions?: string[];
    filaments?: Array<ReturnType<typeof plain>>;
    start?: Partial<StartDecision>;
  }) {
    const whiskers = printer();
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') {
        return {
          status: 200,
          body: me({ permissions: options.permissions ?? ['printers.operate', 'filaments.map'] }),
        };
      }
      if (path === '/api/printers') return { status: 200, body: [whiskers] };
      if (path === '/api/named-colours') return { status: 200, body: [] };
      if (path === '/api/spoolman/filaments') {
        return {
          status: 200,
          body: {
            spoolman: 'available',
            total: 2,
            filaments: options.filaments ?? [plain('7', 'Black'), plain('9', 'Orange')],
          },
        };
      }
      if (method === 'POST' && path.endsWith('/start-confirmation')) {
        return { status: 200, body: { decision: null, linked: [] } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    const start = schedulerStart({
      awaitsConfirmation: ['filament_unmapped'],
      loadedSpool: {
        spoolId: '70',
        filamentId: options.loaded,
        material: 'PETG',
        colour: '101010',
        colourName: null,
        label: 'Black PETG · Tabby',
      },
      unmappedSlots: [
        {
          slot: 0,
          filamentProfileId: PROFILE,
          filamentProfileName: 'Tabby PETG 15 December',
          suggestion,
        },
      ],
      ...options.start,
    });
    renderInApp(
      <StartConfirmation
        printerId={whiskers.id}
        printerName={whiskers.name}
        start={start}
        onClose={() => {}}
      />,
      { clock, fetch },
    );
    const sent = () => fetch.calls.filter((call) => call.method === 'POST').map((c) => c.body);
    return { sent };
  }

  it('links the closest earlier profile’s filaments and starts, in one press', async () => {
    const user = userEvent.setup();
    const { sent } = wait({ loaded: '9' });
    const choice = await screen.findByRole('radio', { name: /^Link as Tabby PETG 18 September/ });
    expect(choice).toBeChecked();
    expect(
      await screen.findByText(
        'Links Tabby Black and Tabby Orange. Later starts need no confirmation.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Link and start' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        { links: [{ filamentProfileId: PROFILE, filamentIds: ['7', '9'] }] },
      ]),
    );
  });

  it('says the effect of a filament it would link, so two of one name stay apart', async () => {
    const glow = { id: 'e-glow', builtin: 'glow' as const, name: null };
    wait({
      loaded: '9',
      filaments: [plain('7', 'Black'), { ...plain('9', 'Black'), effect: glow }],
    });
    expect(
      await screen.findByText(
        'Links Tabby Black and Tabby Black (glow). Later starts need no confirmation.',
      ),
    ).toBeInTheDocument();
  });

  it('leads to the filament profiles when the farm has no links to propose', async () => {
    wait({
      loaded: '9',
      start: {
        unmappedSlots: [
          { slot: 0, filamentProfileId: PROFILE, filamentProfileName: 'Tabby PETG 15 December' },
        ],
      },
    });
    expect(
      await screen.findByText(
        'The plate was sliced with the filament profile “Tabby PETG 15 December”, and the farm does not know which filaments suit it. Check that the loaded one does.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('Once the filaments are linked, the farm starts such plates by itself.'),
    ).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Link filaments' })).toHaveAttribute(
      'href',
      '/filaments?section=profiles',
    );
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('links nothing for this time only', async () => {
    const user = userEvent.setup();
    const { sent } = wait({ loaded: '9' });
    await user.click(await screen.findByRole('radio', { name: /^This time only/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm start' }));
    await waitFor(() => expect(sent()).toEqual([{}]));
  });

  it('warns when the loaded filament is not among them, and offers to link it alone', async () => {
    const user = userEvent.setup();
    const { sent } = wait({
      loaded: '4',
      filaments: [plain('7', 'Black'), plain('9', 'Orange'), plain('4', 'White')],
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The loaded spool is not one of them.',
    );
    expect(screen.getByRole('radio', { name: /^This time only/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Confirm start' })).toBeEnabled();
    await user.click(screen.getByRole('radio', { name: /^Link Tabby White/ }));
    await user.click(screen.getByRole('button', { name: 'Link and start' }));
    await waitFor(() =>
      expect(sent()).toEqual([{ links: [{ filamentProfileId: PROFILE, filamentIds: ['4'] }] }]),
    );
  });

  it('warns a person who may not link filaments, and offers nothing', async () => {
    wait({ loaded: '4', permissions: ['printers.operate'] });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Tabby PETG 18 September, the closest earlier profile, prints with Tabby Black and Tabby Orange. The loaded spool is not one of them.',
    );
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm start' })).toBeEnabled();
  });

  it('offers nothing for a spool entered by hand', async () => {
    wait({ loaded: null });
    expect(await screen.findByRole('button', { name: 'Confirm start' })).toBeEnabled();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('of a plate that two heads print', () => {
    const label = (material: string) => ({
      spoolId: material,
      filamentId: material === 'PETG' ? '9' : '4',
      material,
      colour: '101010',
      colourName: null,
      label: `Black ${material} · Tabby`,
    });

    it('shows what is on each head', async () => {
      wait({
        loaded: null,
        start: {
          loadedSpool: null,
          loadedTools: [
            { tool: 0, spool: label('PLA'), untracked: null },
            { tool: 1, spool: null, untracked: 'Tabby PETG, orange' },
            { tool: 2, spool: null, untracked: null },
          ],
          unmappedSlots: [],
        },
      });
      expect(await screen.findByText('T0')).toBeInTheDocument();
      expect(screen.getByText('Black PLA · Tabby')).toBeInTheDocument();
      expect(screen.getByText('T1')).toBeInTheDocument();
      expect(screen.getByText('Tabby PETG, orange')).toBeInTheDocument();
      expect(screen.getByText('No known spool')).toBeInTheDocument();
    });

    it('holds a slot against the filament on its own head', async () => {
      const slot = {
        slot: 1,
        tool: 1,
        filamentProfileId: PROFILE,
        filamentProfileName: 'Tabby PETG 15 December',
        suggestion,
      };
      const heads = (t1: 'PLA' | 'PETG') => ({
        loadedSpool: null,
        loadedTools: [
          { tool: 0, spool: label(t1 === 'PLA' ? 'PETG' : 'PLA'), untracked: null },
          { tool: 1, spool: label(t1), untracked: null },
        ],
        unmappedSlots: [slot],
      });
      wait({ loaded: null, start: heads('PLA') });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The spool on T1 is not one of them.',
      );
      cleanup();
      wait({ loaded: null, start: heads('PETG') });
      expect(await screen.findByRole('radio', { name: /^Link as Tabby PETG/ })).toBeChecked();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('holds a plate that only T1 prints against the spool on T1', async () => {
      const unmappedSlots = [
        {
          slot: 1,
          tool: 1,
          filamentProfileId: PROFILE,
          filamentProfileName: 'Tabby PETG 15 December',
          suggestion,
        },
      ];
      wait({ loaded: '4', start: { unmappedSlots } });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The loaded spool is not one of them.',
      );
    });
  });

  it('offers no links to a person who may not link filaments', async () => {
    wait({ loaded: '9', permissions: ['printers.operate'] });
    expect(await screen.findByText('Black PETG · Tabby')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a start that waits because the loaded filament is not linked to the profile', () => {
  const PROFILE = '00000000-0000-4000-8000-0000000000a2';
  type Slot = NonNullable<StartDecision['notLinkedSlots']>[number];
  const slot: Slot = {
    slot: 0,
    tool: null,
    filamentProfileId: PROFILE,
    filamentProfileName: 'Tabby PETG 18 September',
    filamentId: '4',
    filamentName: 'Tabby White',
  };

  function wait(
    slots: Slot[] | undefined,
    permissions = ['printers.operate', 'filaments.map'],
    changed = false,
  ) {
    const whiskers = printer();
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me({ permissions }) };
      if (path === '/api/printers') return { status: 200, body: [whiskers] };
      if (method === 'POST' && path.endsWith('/start-confirmation')) {
        return changed
          ? { status: 409, body: { error: 'Changed', code: 'start_changed' } }
          : { status: 200, body: { decision: null, linked: [] } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    const start = schedulerStart({
      waitId: '0a1b2c3d',
      awaitsConfirmation: ['filament_not_linked'],
      ...(slots === undefined ? {} : { notLinkedSlots: slots }),
    });
    renderInApp(
      <StartConfirmation
        printerId={whiskers.id}
        printerName={whiskers.name}
        start={start}
        onClose={() => {}}
      />,
      { clock, fetch },
    );
    return () => fetch.calls.filter((call) => call.method === 'POST').map((call) => call.body);
  }

  it('links the loaded filament and starts, in one press', async () => {
    const user = userEvent.setup();
    const sent = wait([slot]);
    expect(
      await screen.findByText(
        'Tabby White is not linked to the filament profile Tabby PETG 18 September; a person confirms the spool.',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: /^Link Tabby White/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Link and start' }));
    await waitFor(() =>
      expect(sent()).toEqual([
        { waitId: '0a1b2c3d', links: [{ filamentProfileId: PROFILE, filamentIds: ['4'] }] },
      ]),
    );
  });

  it('starts this time only', async () => {
    const user = userEvent.setup();
    const sent = wait([slot]);
    await user.click(await screen.findByRole('radio', { name: /^This time only/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm start' }));
    await waitFor(() => expect(sent()).toEqual([{ waitId: '0a1b2c3d' }]));
  });

  it('says that the spool or the plate changed since', async () => {
    const user = userEvent.setup();
    wait([slot], undefined, true);
    await user.click(await screen.findByRole('button', { name: 'Link and start' }));
    expect(
      await screen.findByText(
        'The spool or the plate changed since you saw it, so nothing started. Look again before you confirm.',
      ),
    ).toBeInTheDocument();
  });

  it('names one filament once when two heads of a plate hold it', async () => {
    wait([
      { ...slot, tool: 0 },
      { ...slot, slot: 1, tool: 1 },
    ]);
    expect(await screen.findByRole('radio', { name: /^Link Tabby White(?! and)/ })).toBeChecked();
    expect(screen.getAllByText(/^Tabby White is not linked/)).toHaveLength(1);
  });

  it('offers no link to a person who may not link filaments', async () => {
    wait([slot], ['printers.operate']);
    expect(await screen.findByText(/^Tabby White is not linked/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm start' })).toBeEnabled();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('names the list of a printer without tracking, and only confirms', async () => {
    wait([{ ...slot, filamentId: null, filamentName: null }]);
    expect(
      await screen.findByText(
        'The filament profile Tabby PETG 18 September is not on the printer’s list of filaments; a person confirms the start. Add it to the list to start such plates without a question.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm start' })).toBeEnabled();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('says so in general when the farm names no slot', async () => {
    wait(undefined);
    expect(await screen.findByText(/^The loaded filament is not linked/)).toBeInTheDocument();
  });
});
