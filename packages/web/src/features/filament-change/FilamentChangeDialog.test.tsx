import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, filamentChange, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import type { SpoolRow } from '../production/queries.ts';
import { FilamentChangeDialog } from './FilamentChangeDialog.tsx';
import type { FilamentChange, FilamentSuggestion } from './queries.ts';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;
const BASE = `/api/printers/${ID}/filament-change`;
const WORKER = me({ permissions: [...me().permissions, 'printers.maintain', 'prints.pause'] });

function row(id: string, name: string, extra: Partial<SpoolRow> = {}): SpoolRow {
  return {
    id,
    filament: {
      id: `f${id}`,
      name,
      vendor: 'Whisker Works',
      material: 'PLA',
      colourHex: '#e58fb0',
      multiColourHexes: null,
      multiColourKind: null,
    },
    remainingG: 640,
    state: 'started',
    link: 'linked',
    printer: null,
    comment: null,
    ...extra,
  } as SpoolRow;
}

const PINK = row('14', 'Cat PLA Pink');
const BLACK = row('12', 'Cat PLA Black', { link: 'not_linked' });

function suggestion(overrides: Partial<FilamentSuggestion> = {}): FilamentSuggestion {
  return {
    tool: 0,
    tools: [0],
    reason: 'next_plate',
    plate: { id: '00000000-0000-4000-8000-0000000000f1', name: 'Ears x12' },
    profileId: '00000000-0000-4000-8000-0000000000c1',
    needsG: 80,
    spool: PINK,
    tempC: 215,
    ...overrides,
  };
}

function changing(overrides: Partial<FilamentChange> = {}): PrinterView {
  return printer({
    mode: 'manual',
    filamentChange: filamentChange({
      spool: {
        id: '14',
        filamentId: 'f14',
        filamentName: 'Cat PLA Pink',
        vendor: 'Whisker Works',
        material: 'PLA',
        colourHex: '#e58fb0',
        multiColourHexes: null,
        multiColourKind: null,
        comment: null,
      },
      ...overrides,
    }),
  });
}

function show(
  view: PrinterView,
  {
    user = WORKER,
    answer = () => ({ status: 204 }),
    suggested = suggestion(),
    spoolman = 'ready',
  }: {
    user?: Me;
    answer?: (method: string, path: string) => { status: number; body?: unknown };
    suggested?: FilamentSuggestion;
    spoolman?: string;
  } = {},
) {
  const onClose = vi.fn();
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === `${BASE}/suggestion`) return { status: 200, body: suggested };
    if (path === '/api/external-services') {
      return { status: 200, body: { services: [], spoolman: { status: spoolman }, printers: [] } };
    }
    if (path === '/api/spools') {
      return {
        status: 200,
        body: {
          spoolman: 'ready',
          total: 2,
          found: 2,
          colours: [],
          run: null,
          linked: { count: 1, spools: [PINK] },
          other: { count: 1, spools: [BLACK] },
        },
      };
    }
    if (method !== 'GET') return answer(method, path);
    return { status: 404 };
  });
  renderInApp(<FilamentChangeDialog printer={view} onClose={onClose} />, { clock, fetch });
  const sent = () =>
    fetch.calls
      .filter((call) => call.method !== 'GET')
      .map(({ method, path, body }) => ({ method, path, body }));
  return { sent, onClose, user: userEvent.setup() };
}

const button = (name: string) => screen.findByRole('button', { name });

describe('FilamentChangeDialog, before the start', () => {
  it('starts with the suggested spool and says why it is suggested', async () => {
    const { sent, user } = show(printer());
    expect(await screen.findByText('The next plate needs it: Ears x12.')).toBeInTheDocument();
    await user.click(await button('Start'));
    await waitFor(() =>
      expect(sent()).toEqual([
        { method: 'POST', path: BASE, body: { tool: 0, tempC: 215, spool: { spoolId: '14' } } },
      ]),
    );
  });

  it('leaves the spool for later', async () => {
    const { sent, user } = show(printer());
    await user.click(await button('Decide later'));
    await waitFor(() => expect(sent()[0]?.body).toEqual({ tool: 0, tempC: 215, spool: null }));
  });

  it('takes another spool from the list', async () => {
    const { sent, user } = show(printer());
    await user.click(await button('Another spool'));
    expect(await screen.findByText('Suit the next plate')).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /Cat PLA Black/ }));
    await user.click(await button('Take this spool'));
    await user.click(await button('Start'));
    await waitFor(() => expect(sent()[0]?.body).toMatchObject({ spool: { spoolId: '12' } }));
  });

  it('opens the list at once when no spool suits', async () => {
    show(printer(), { suggested: suggestion({ spool: null }) });
    expect(
      await screen.findByText('No free spool of the filament needed. Choose what you put in.'),
    ).toBeInTheDocument();
    expect(await button('Take this spool')).toBeInTheDocument();
  });

  it('does not start without a temperature', async () => {
    show(printer(), { suggested: suggestion({ tempC: null }) });
    expect(await button('Start')).toBeDisabled();
  });

  it('asks a farm without Spoolman for the filament at the end', async () => {
    const { sent, user } = show(printer(), {
      spoolman: 'unconfigured',
      suggested: suggestion({ reason: null, spool: null }),
    });
    expect(await screen.findByText(/you say what you put in at the end/)).toBeInTheDocument();
    await user.click(await button('Start'));
    await waitFor(() => expect(sent()[0]?.body).toMatchObject({ spool: null }));
  });
});

describe('FilamentChangeDialog, under way', () => {
  it('asks for nothing while the printer works', async () => {
    show(changing({ step: 'unload' }));
    expect(await screen.findByText('The printer is working')).toBeInTheDocument();
    expect(screen.queryByText('Your move')).not.toBeInTheDocument();
    expect(screen.getByText('Do not pull yet: the printer says when.')).toBeInTheDocument();
  });

  it.each([
    ['pull', 'Pull the old filament out', 'It is out', 'pulled'],
    ['pull', 'Pull the old filament out', 'Unload again', 'unload'],
    ['insert', 'Put the new filament in', 'It is in, load it', 'load'],
    ['look', 'Does it run clean?', 'Yes, clean', 'clean'],
    ['look', 'Does it run clean?', 'Feed more', 'feed'],
    ['look', 'Does it run clean?', 'It did not load, try again', 'retry'],
  ] as const)('at %s says "%s" and sends "%s"', async (step, title, label, press) => {
    const { sent, user } = show(changing({ step }));
    expect(await screen.findByText('Your move')).toBeInTheDocument();
    expect(screen.getByText(title)).toBeInTheDocument();
    await user.click(await button(label));
    await waitFor(() =>
      expect(sent()).toEqual([{ method: 'POST', path: `${BASE}/press`, body: { press, step } }]),
    );
  });

  it('shows what the filament sensor sees while the person acts', async () => {
    const view = changing({ step: 'insert' });
    const sensor = {
      name: 'runout',
      kind: 'switch',
      enabled: true,
      filamentDetected: true,
    } as const;
    show({ ...view, snapshot: { ...view.snapshot, filamentSensors: [sensor] } });
    expect(await screen.findByText('Filament present')).toBeInTheDocument();
  });

  it('offers to unload first once the filament was put in before', async () => {
    show(changing({ step: 'insert', attempt: 2 }));
    expect(await screen.findByText('Put the filament in again')).toBeInTheDocument();
    expect(await button('Unload first')).toBeInTheDocument();
  });

  it('says why the printer failed, in its own words when it has no code', async () => {
    show(changing({ step: 'load', failure: 'Extrude below minimum temp' }));
    expect(await screen.findByText('The filament did not load')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Extrude below minimum temp');
    expect(await button('Load again')).toBeInTheDocument();
  });

  it('asks once before it stops, and says the printer is left empty', async () => {
    const { sent, user } = show(changing({ step: 'insert' }));
    await user.click(await button('Stop the change'));
    expect(await screen.findByText(/the printer is marked as empty/)).toBeInTheDocument();
    expect(sent()).toEqual([]);
    await user.click(await button('Stop the change'));
    await waitFor(() =>
      expect(sent()).toEqual([{ method: 'DELETE', path: BASE, body: undefined }]),
    );
  });

  it('shows why a press was refused', async () => {
    const { user } = show(changing(), {
      answer: () => ({ status: 409, body: { code: 'change_moved_on', error: 'moved' } }),
    });
    await user.click(await button('It is out'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The filament change has moved on.');
  });
});

describe('FilamentChangeDialog, at the end', () => {
  it('asks for the spool when none was chosen', async () => {
    const { sent, user } = show(changing({ step: 'done', spool: null }));
    expect(await screen.findByText('What did you put in?')).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /Cat PLA Pink/ }));
    await user.click(await button('Write this spool down'));
    await waitFor(() =>
      expect(sent()).toEqual([{ method: 'PUT', path: `${BASE}/spool`, body: { spoolId: '14' } }]),
    );
  });

  it('does not ask while the farm writes the chosen spool down', async () => {
    show(changing({ step: 'done' }));
    expect(await screen.findByText('Writing the spool down…')).toBeInTheDocument();
    expect(screen.queryByText('What did you put in?')).not.toBeInTheDocument();
  });

  it('returns an auto printer to auto, or leaves it in manual', async () => {
    const { sent, user } = show(changing({ step: 'done', recorded: true, heatOff: true }));
    expect(await button('Leave in manual')).toBeInTheDocument();
    await user.click(await button('Done, back to auto'));
    await waitFor(() =>
      expect(sent()).toEqual([
        { method: 'POST', path: `${BASE}/finish`, body: { backToAuto: true } },
      ]),
    );
  });

  it('only finishes on a printer that was in manual', async () => {
    const { sent, user } = show(changing({ step: 'done', recorded: true, fromAuto: false }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: 'Done, back to auto' })).not.toBeInTheDocument();
    await waitFor(() => expect(sent()[0]?.body).toEqual({ backToAuto: false }));
  });

  it('resumes the paused print', async () => {
    const { sent, user } = show(changing({ step: 'done', recorded: true, inPause: true }));
    expect(await button('Not yet')).toBeInTheDocument();
    await user.click(await button('Resume the print'));
    await waitFor(() => expect(sent()[0]?.path).toBe(`/api/printers/${ID}/resume`));
  });

  it('offers no resume without its permission', async () => {
    const user = me({ permissions: ['printers.view', 'printers.maintain'] });
    show(changing({ step: 'done', recorded: true, inPause: true }), { user });
    expect(await button('Done')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume the print' })).not.toBeInTheDocument();
  });
});
