import { FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, Place, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import {
  CAT_TOWER_ID,
  fakeFetch,
  me,
  place,
  printer,
  TEST_NOW,
  visitResponse,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class SilentSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  close() {}
}

const SUNNY_ID = '00000000-0000-4000-8000-0000000000c2';
const NEW_PLACE_ID = '00000000-0000-4000-8000-0000000000c9';

const tower = place();
const sunnyTable = place({
  id: SUNNY_ID,
  name: 'Sunny table',
  kind: 'table',
  rows: 2,
  columns: 2,
  sort: 1,
});

function on(target: Place, row: number, column: number): PrinterView['place'] {
  return { id: target.id, name: target.name, row, column };
}

const luna = printer({
  id: '00000000-0000-4000-8000-000000000021',
  name: 'Luna',
  place: on(tower, 1, 1),
});
const oreo = printer({
  id: '00000000-0000-4000-8000-000000000022',
  name: 'Oreo',
  place: on(sunnyTable, 0, 0),
});
const ginger = printer({
  id: '00000000-0000-4000-8000-000000000023',
  name: 'Ginger',
  place: null,
});

const manager = me({ permissions: ['printers.view', 'printers.manage'] });

interface Options {
  /** Answers every printer move with this status instead of doing it. */
  moveStatus?: number;
  /** Answers every place change with this status instead of doing it. */
  placeStatus?: number;
  /** The body of that answer. */
  placeError?: { error: string; code?: string };
}

/** A fake server that keeps places and printers and changes them as the requests say. */
function serve(
  user: Me,
  start: { places?: Place[]; printers?: PrinterView[] } = {},
  options: Options = {},
) {
  let places = start.places ?? [tower, sunnyTable];
  let printers = start.printers ?? [luna, oreo, ginger];
  const sorted = () => [...places].sort((a, b) => a.sort - b.sort);
  return fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/print-runs') return { status: 200, body: [] };
    if (path === '/api/places' && method === 'GET') return { status: 200, body: sorted() };
    if (path === '/api/places' && method === 'POST') {
      const created = {
        ...place({ id: NEW_PLACE_ID, sort: places.length }),
        ...(body as Partial<Place>),
      };
      places = [...places, created];
      return { status: 201, body: created };
    }
    const placeMatch = /^\/api\/places\/(.+)$/.exec(path);
    if (placeMatch !== null) {
      const id = placeMatch[1];
      if (options.placeStatus !== undefined) {
        return { status: options.placeStatus, body: options.placeError ?? { error: 'Refused' } };
      }
      if (method === 'PATCH') {
        places = places.map((p) => (p.id === id ? { ...p, ...(body as Partial<Place>) } : p));
        return { status: 200, body: places.find((p) => p.id === id) };
      }
      if (method === 'DELETE') {
        places = places.filter((p) => p.id !== id);
        printers = printers.map((p) => (p.place?.id === id ? { ...p, place: null } : p));
        return { status: 204 };
      }
    }
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/printers' && method === 'POST') {
      const created = printer({
        id: '00000000-0000-4000-8000-000000000029',
        name: (body as { name: string }).name,
        place: null,
      });
      printers = [...printers, created];
      return { status: 201, body: created };
    }
    const printerMatch = /^\/api\/printers\/([^/]+)$/.exec(path);
    if (printerMatch !== null && method === 'PATCH') {
      if (options.moveStatus !== undefined) {
        return { status: options.moveStatus, body: { error: 'Refused' } };
      }
      const placement = (body as { placement: { placeId: string; row: number; column: number } })
        .placement;
      const target = places.find((p) => p.id === placement?.placeId);
      printers = printers.map((p) =>
        p.id === printerMatch[1]
          ? {
              ...p,
              place:
                placement === null || target === undefined
                  ? null
                  : on(target, placement.row, placement.column),
            }
          : p,
      );
      return { status: 200, body: printers.find((p) => p.id === printerMatch[1]) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function renderEdit(fetch: typeof globalThis.fetch) {
  return render(
    <App
      fetch={fetch}
      clock={clock}
      history={createMemoryHistory({ initialEntries: ['/farm/edit'] })}
    />,
  );
}

async function placeRegion(name: string) {
  return screen.findByRole('region', { name });
}

describe('edit farm: places', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds a place with its name, kind and size', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add place' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add place' });
    await user.click(within(dialog).getByLabelText('Name'));
    await user.paste('Window sill');
    await user.click(within(dialog).getByRole('radio', { name: 'Table' }));
    await user.click(within(dialog).getByRole('button', { name: 'More rows' }));
    await user.click(within(dialog).getByRole('button', { name: 'More columns' }));
    await user.click(within(dialog).getByRole('button', { name: 'More columns' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add place' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/places',
        body: { name: 'Window sill', kind: 'table', rows: 2, columns: 3 },
      }),
    );
    expect(await placeRegion('Window sill')).toBeInTheDocument();
  });

  it('renames and resizes a place', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit Cat tower' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Cat tower' });
    const name = within(dialog).getByLabelText('Name');
    expect(name).toHaveValue('Cat tower');
    await user.clear(name);
    await user.paste('Cat condo');
    await user.click(within(dialog).getByRole('button', { name: 'Fewer rows' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/places/${CAT_TOWER_ID}`,
        body: { name: 'Cat condo', kind: 'rack', rows: 2, columns: 4 },
      }),
    );
    expect(await placeRegion('Cat condo')).toBeInTheDocument();
  });

  it('says which printers stand in the way when a place cannot shrink', async () => {
    renderEdit(
      serve(
        manager,
        {},
        { placeStatus: 400, placeError: { error: 'Luna would be outside', code: 'shrink' } },
      ),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit Cat tower' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Cat tower' });
    await user.click(within(dialog).getByRole('button', { name: 'Fewer rows' }));
    await user.click(within(dialog).getByRole('button', { name: 'Fewer rows' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Luna would stand outside Cat tower. Move it first.',
    );
  });

  it('does not blame the size for any other refusal of a place', async () => {
    renderEdit(
      serve(manager, {}, { placeStatus: 400, placeError: { error: 'body/name is too long' } }),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit Cat tower' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Cat tower' });
    await user.click(within(dialog).getByRole('button', { name: 'Fewer rows' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('The server did not accept the place. Check the fields.');
    expect(alert).not.toHaveTextContent(/outside/);
  });

  it('asks before closing a place dialog with changes, and saves on Save', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add place' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add place' });
    // Nothing typed yet: the dialog closes at once.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Add place' }));
    const again = await screen.findByRole('dialog', { name: 'Add place' });
    await user.click(within(again).getByLabelText('Name'));
    await user.paste('Window sill');
    await user.keyboard('{Escape}');
    let question = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(question).getByRole('button', { name: 'Stay' }));
    expect(await screen.findByRole('dialog', { name: 'Add place' })).toBeInTheDocument();
    expect(within(again).getByLabelText('Name')).toHaveValue('Window sill');

    await user.click(within(again).getByRole('button', { name: 'Cancel' }));
    question = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(question).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(fetch.calls).toContainEqual({
      method: 'POST',
      path: '/api/places',
      body: { name: 'Window sill', kind: 'rack', rows: 1, columns: 1 },
    });
  });

  it('keeps the sizes between 1 and 20', async () => {
    renderEdit(serve(manager));
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add place' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add place' });
    expect(within(dialog).getByRole('button', { name: 'Fewer rows' })).toBeDisabled();
    const columns = within(dialog).getByLabelText('Columns');
    await user.clear(columns);
    await user.type(columns, '25');
    await user.tab();
    expect(columns).toHaveValue('20');
  });

  it('deletes a place after asking, and its printers become unplaced', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Delete Cat tower' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Cat tower?' });
    expect(dialog).toHaveTextContent('Luna stays on the farm without a place.');
    await user.click(within(dialog).getByRole('button', { name: 'Delete place' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'DELETE',
        path: `/api/places/${CAT_TOWER_ID}`,
        body: undefined,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Cat tower' })).toBeNull());
    expect(await placeRegion('Unplaced')).toHaveTextContent('Luna');
  });

  it('counts the printers left without a place with the Ukrainian plural', async () => {
    activateLocale('uk');
    const kittens = Array.from({ length: 5 }, (_, i) =>
      printer({ id: `p${i}`, name: `Kitten ${i + 1}`, place: on(tower, 0, i % 4) }),
    );
    renderEdit(serve(manager, { places: [tower], printers: kittens }));
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Видалити Cat tower' }));
    const dialog = await screen.findByRole('dialog', { name: 'Видалити Cat tower?' });
    expect(dialog).toHaveTextContent('5 принтерів залишаться на фермі без місця.');
  });

  it('moves a place up in the order', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Move Sunny table up' }));
    await waitFor(() => {
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/places/${SUNNY_ID}`,
        body: { sort: 0 },
      });
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/places/${CAT_TOWER_ID}`,
        body: { sort: 1 },
      });
    });
    expect(screen.getByRole('button', { name: 'Move Sunny table up' })).toBeDisabled();
  });

  it('names heat with no print behind it as the farm does, not as heating', async () => {
    const heater = { id: 'heater_bed', kind: 'bed', temperature: 60, target: 60 };
    const hot = {
      ...luna,
      state: 'heating',
      snapshot: {
        ...luna.snapshot,
        heaters: [heater],
        job: { ...luna.snapshot.job, state: 'error' },
      },
    } as PrinterView;
    const fetch = serve(manager, { printers: [hot, oreo, ginger] });
    renderEdit(fetch);
    const rack = await placeRegion('Cat tower');
    expect(await within(rack).findByText('Heaters on, no print')).toBeInTheDocument();
  });

  it('names the heat of a bed measurement as the measurement, as /status does', async () => {
    const heater = { id: 'heater_bed', kind: 'bed', temperature: 48, target: 60 };
    const measuring = {
      ...luna,
      state: 'heating',
      snapshot: { ...luna.snapshot, heaters: [heater] },
      bedLevel: {
        ...luna.bedLevel,
        running: { trigger: 'manual', phase: 'heating', startedAt: '2026-11-29T09:00:00.000Z' },
      },
    } as PrinterView;
    const fetch = serve(manager, { printers: [measuring, oreo, ginger] });
    renderEdit(fetch);
    const rack = await placeRegion('Cat tower');
    expect(await within(rack).findByText('Measuring the bed')).toBeInTheDocument();
    expect(within(rack).queryByText('Heaters on, no print')).toBeNull();
  });

  it('is closed to whoever cannot manage printers', async () => {
    const fetch = serve(me());
    renderEdit(fetch);
    expect(
      await screen.findByText('Changing the farm needs the printers.manage permission.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add place' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add printer' })).toBeNull();
    expect(fetch.calls.some((call) => call.path === '/api/places')).toBe(false);
  });

  it('leads back to the farm', async () => {
    renderEdit(serve(manager));
    expect(await screen.findByRole('link', { name: 'Back to the farm' })).toHaveAttribute(
      'href',
      '/',
    );
  });
});

describe('edit farm: a broken printer', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows a printer out of service as out of service, not its state', async () => {
    const broken = { ...luna, mode: 'out_of_service' as const, state: 'printing' };
    renderEdit(serve(manager, { printers: [broken, oreo, ginger] }));
    const tower = await placeRegion('Cat tower');
    const name = await within(tower).findByRole('link', { name: 'Settings of Luna' });
    const tile = name.closest('[data-out-of-service]') as HTMLElement;
    expect(tile).toHaveAttribute('data-out-of-service', 'true');
    expect(tile).toHaveClass('bg-chrome');
    expect(within(tile).getByText('Out of service').closest('.text-err')).not.toBeNull();
    expect(tile).not.toHaveTextContent('Printing');
  });
});

describe('edit farm: printers', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', SilentSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('moves a printer to a free cell picked from a list', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Move Luna' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Luna' });
    await user.click(within(dialog).getByRole('button', { name: /Place/ }));
    await user.click(await screen.findByRole('option', { name: 'Sunny table' }));
    await user.click(within(dialog).getByRole('button', { name: /Cell/ }));
    // Oreo stands at A1 of the table, so only the other three cells are offered.
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'A2',
      'B1',
      'B2',
    ]);
    await user.click(screen.getByRole('option', { name: 'B1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${luna.id}`,
        body: { placement: { placeId: SUNNY_ID, row: 1, column: 0 } },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await placeRegion('Sunny table')).toHaveTextContent('Luna');
  });

  it('takes a printer off its place', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Move Oreo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Oreo' });
    await user.click(within(dialog).getByRole('button', { name: /Place/ }));
    await user.click(await screen.findByRole('option', { name: 'No place' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PATCH',
        path: `/api/printers/${oreo.id}`,
        body: { placement: null },
      }),
    );
    expect(await placeRegion('Unplaced')).toHaveTextContent('Oreo');
  });

  it.each([
    [409, 'That cell is already taken. Pick another one.'],
    [400, 'That place or cell no longer exists. Pick another one.'],
  ])('explains a move the server refuses with %i', async (status, message) => {
    renderEdit(serve(manager, {}, { moveStatus: status }));
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Move Ginger' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Ginger' });
    await user.click(within(dialog).getByRole('button', { name: /Place/ }));
    await user.click(await screen.findByRole('option', { name: 'Cat tower' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
  });

  it('gives every printer a Move button, the way to move on a phone', async () => {
    renderEdit(serve(manager));
    for (const name of ['Luna', 'Oreo', 'Ginger']) {
      const button = await screen.findByRole('button', { name: `Move ${name}` });
      // 44 px square: big enough for a finger.
      expect(button).toHaveClass('size-11');
    }
    // Edit mode never folds a place away, as the farm page does on a phone.
    expect(within(screen.getByRole('main')).queryByRole('button', { expanded: false })).toBeNull();
  });

  it('asks for the printer by an address the server container can reach', async () => {
    renderEdit(serve(manager));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add printer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add printer' });
    // Names that only mDNS resolves, such as mittens.local, do not resolve inside Docker.
    expect(within(dialog).getByLabelText('Moonraker URL')).toHaveAccessibleDescription(
      /IP address, such as http:\/\/192\.168\.1\.20:7125/,
    );
  });

  it('adds a printer through the dialog', async () => {
    const fetch = serve(manager);
    renderEdit(fetch);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add printer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add printer' });
    // Pasting instead of typing key by key keeps the test fast when every worker is busy.
    const fill = async (label: string, text: string) => {
      await user.click(within(dialog).getByLabelText(label));
      await user.paste(text);
    };
    await fill('Name', 'Whiskers');
    await fill('Moonraker URL', 'http://whiskers.local:7125');
    await fill('Tags', 'big-bed, 0.6-nozzle');
    await user.click(within(dialog).getByRole('button', { name: /Place/ }));
    await user.click(await screen.findByRole('option', { name: 'Cat tower' }));
    await user.click(within(dialog).getByRole('button', { name: /Cell/ }));
    await user.click(await screen.findByRole('option', { name: 'A2' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add printer' }));

    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers',
        body: {
          name: 'Whiskers',
          baseUrl: 'http://whiskers.local:7125',
          apiKey: null,
          tags: ['big-bed', '0.6-nozzle'],
          placement: { placeId: CAT_TOWER_ID, row: 0, column: 1 },
        },
      }),
    );
    expect(await placeRegion('Unplaced')).toHaveTextContent('Whiskers');
  });

  it('leads from each printer to its settings', async () => {
    renderEdit(serve(manager));
    expect(await screen.findByRole('link', { name: 'Settings of Luna' })).toHaveAttribute(
      'href',
      `/printers/${luna.id}/settings?from=farm-edit`,
    );
  });
});
