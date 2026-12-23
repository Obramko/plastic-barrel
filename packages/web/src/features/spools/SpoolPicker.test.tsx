import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { Me } from '../../app/api.ts';
import { fakeFetch, me, printerProfile, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SpoolPicker, type SpoolPickerProps } from './SpoolPicker.tsx';

const clock = new FakeClock(TEST_NOW);

const LUNA = { id: '00000000-0000-4000-8000-0000000000f1', name: 'Luna' };
const TIGER = { id: '00000000-0000-4000-8000-0000000000f2', name: 'Tiger' };
const CAT_PRINTER = printerProfile({
  id: '00000000-0000-4000-8000-0000000000e1',
  name: 'Cat printer 220',
});

const mapper = me({ username: 'tabby', permissions: ['printers.view', 'filaments.map'] });
const viewer = me({ username: 'tom', permissions: ['printers.view'] });

interface Filament {
  id: string;
  name: string;
  vendor: string;
  material: string;
  namedColour: string | null;
  hex: string;
}

const FILAMENTS = {
  mustard: f('mustard', 'Furball PLA Mustard', 'PLA', 'mustard', 'e0b030'),
  black: f('black', 'Furball PLA Black', 'PLA', 'black', '111111'),
  grey: f('grey', 'Furball PLA Light Grey', 'PLA', 'grey', 'bbbbbb'),
  hotPink: f('hot-pink', 'Catnip PLA Hot Pink', 'PLA', 'pink', 'e04080'),
  petg: f('petg', 'Furball PETG Black', 'PETG', 'black', '111111'),
};

function f(id: string, name: string, material: string, namedColour: string, hex: string) {
  return { id, name, vendor: name.split(' ')[0] ?? '', material, namedColour, hex };
}

interface Spool {
  id: string;
  filament: Filament;
  remainingG: number;
  state: 'new' | 'started';
  printer: { id: string; name: string; printing: boolean } | null;
  /** Spoolman's grams of a spool the farm corrected for Tiger. */
  spoolmanG?: number;
}

function spool(
  id: string,
  filament: Filament,
  remainingG: number,
  printer: Spool['printer'] = null,
): Spool {
  return { id, filament, remainingG, state: remainingG >= 1000 ? 'new' : 'started', printer };
}

function fewSpools(tigerPrinting = false): Spool[] {
  return [
    spool('42', FILAMENTS.mustard, 640, { ...LUNA, printing: false }),
    spool('57', FILAMENTS.mustard, 1000),
    spool('33', FILAMENTS.black, 910),
    spool('47', FILAMENTS.grey, 810, { ...TIGER, printing: tigerPrinting }),
    spool('45', FILAMENTS.hotPink, 450),
    spool('70', FILAMENTS.petg, 800),
  ];
}

/** 187 spools: 140 linked black, 10 hot pink not linked and 37 PETG. */
function manySpools(): Spool[] {
  return [
    ...Array.from({ length: 140 }, (_, i) => spool(String(100 + i), FILAMENTS.black, 100 + i)),
    ...Array.from({ length: 10 }, (_, i) => spool(String(300 + i), FILAMENTS.hotPink, 500)),
    ...Array.from({ length: 37 }, (_, i) => spool(String(400 + i), FILAMENTS.petg, 700)),
  ];
}

const PROFILES = [
  {
    id: 'fp-basic',
    name: 'Cat PLA Basic',
    printerProfileId: CAT_PRINTER.id,
    material: 'PLA',
    filamentIds: ['mustard', 'black', 'grey'],
  },
  {
    id: 'fp-silk',
    name: 'Cat PLA Silk',
    printerProfileId: CAT_PRINTER.id,
    material: 'PLA',
    filamentIds: [] as string[],
  },
];

interface ServeOptions {
  user?: Me;
  spools?: Spool[];
  spoolman?: 'available' | 'unavailable' | 'unconfigured' | 'rejected';
  /** What Spoolman holds once the farm refreshes from it; the same spools when left out. */
  afterRefresh?: Spool[];
  /** The paused run `runId` names: its slot's profile and the filaments its orders' colours take. */
  run?: { profileId: string; takes: string[] | null };
}

function serve({
  user = mapper,
  spools: before = fewSpools(),
  spoolman = 'available',
  afterRefresh,
  run,
}: ServeOptions = {}) {
  const profiles = structuredClone(PROFILES);
  let spools = before;
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/spoolman/refresh' && method === 'POST') {
      spools = afterRefresh ?? spools;
      return { status: 200, body: { spoolman } };
    }
    if (path === '/api/filament-profiles') return { status: 200, body: profiles };
    if (path === '/api/printer-profiles') return { status: 200, body: [CAT_PRINTER] };
    if (path === '/api/named-colours') return { status: 200, body: [] };
    if (path === '/api/spoolman/filaments') {
      return {
        status: 200,
        body: {
          spoolman,
          total: 5,
          filaments: Object.values(FILAMENTS).map((entry) => ({
            id: entry.id,
            name: entry.name,
            vendor: entry.vendor,
            material: entry.material,
            colourHex: entry.hex,
            multiColourHexes: null,
            multiColourKind: null,
            namedColour: null,
          })),
        },
      };
    }
    if (path === '/api/spools')
      return { status: 200, body: list(spools, profiles, query, spoolman, run) };
    const link = /^\/api\/filament-profiles\/([^/]+)\/filaments$/.exec(path);
    if (link !== null && method === 'POST') {
      const profile = profiles.find((entry) => entry.id === link[1]);
      if (profile === undefined) return { status: 404 };
      profile.filamentIds.push(...(body as { filamentIds: string[] }).filamentIds);
      return { status: 200, body: profile };
    }
    if (/^\/api\/printers\/[^/]+\/(filament|spool-replaced)$/.test(path)) {
      return { status: 200, body: { id: LUNA.id, name: LUNA.name } };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

/** A small stand-in for `GET /api/spools` with the same rules as the server. */
function list(
  spools: Spool[],
  profiles: typeof PROFILES,
  query: URLSearchParams,
  spoolman: string,
  run?: ServeOptions['run'],
) {
  const paused = query.get('runId') === null ? undefined : run;
  const profile = profiles.find(
    (entry) => entry.id === (query.get('profileId') ?? paused?.profileId),
  );
  const compatibleOnly = paused !== undefined && query.get('compatibleOnly') === 'true';
  const takes = query.get('orderColoursOnly') === 'true' ? (paused?.takes ?? null) : null;
  const material = query.get('material') ?? profile?.material ?? '';
  const search = (query.get('search') ?? '').toLowerCase();
  const state = query.get('state') ?? 'all';
  const colour = query.get('colour');
  const firstOf = query.get('firstOf');
  const limit = Number(query.get('limit') ?? '20');
  const linkOf = (entry: Spool) =>
    profile === undefined || profile.filamentIds.length === 0
      ? 'unknown'
      : profile.filamentIds.includes(entry.filament.id)
        ? 'linked'
        : entry.filament.material === profile.material
          ? 'not_linked'
          : 'other_material';
  const kept = spools
    .filter(
      (entry) =>
        (material === '' || entry.filament.material === material) &&
        (!compatibleOnly || linkOf(entry) === 'linked' || linkOf(entry) === 'unknown') &&
        (takes === null || takes.includes(entry.filament.id)) &&
        (state === 'all' || entry.state === state) &&
        (colour === null || entry.filament.namedColour === colour) &&
        (search === '' ||
          entry.id.includes(search) ||
          entry.filament.name.toLowerCase().includes(search) ||
          (entry.filament.namedColour ?? '').includes(search)),
    )
    .sort((a, b) => {
      const firstA = firstOf !== null && a.filament.id === firstOf && a.state === 'new' ? 0 : 1;
      const firstB = firstOf !== null && b.filament.id === firstOf && b.state === 'new' ? 0 : 1;
      if (firstA !== firstB) return firstA - firstB;
      if (a.state !== b.state) return a.state === 'started' ? -1 : 1;
      return a.remainingG - b.remainingG;
    })
    .map((entry) => ({
      id: entry.id,
      filament: {
        id: entry.filament.id,
        name: entry.filament.name,
        vendor: entry.filament.vendor,
        material: entry.filament.material,
        colourHex: `#${entry.filament.hex}`,
        multiColourHexes: null,
        multiColourKind: null,
        namedColour: entry.filament.namedColour,
      },
      remainingG: entry.remainingG,
      spoolmanG: entry.spoolmanG ?? entry.remainingG,
      correction:
        entry.spoolmanG === undefined
          ? null
          : { printerId: TIGER.id, printerName: 'Tiger', share: 0.035 },
      state: entry.state,
      link: linkOf(entry),
      printer: entry.printer,
    }));
  const linked = kept.filter((entry) => entry.link === 'linked' || entry.link === 'unknown');
  const other = kept.filter((entry) => entry.link !== 'linked' && entry.link !== 'unknown');
  const colours = [...new Set(kept.map((entry) => entry.filament.namedColour ?? ''))].map(
    (name) => ({
      name,
      hex: null,
      count: kept.filter((entry) => entry.filament.namedColour === name).length,
    }),
  );
  return {
    spoolman,
    total: spools.length,
    found: kept.length,
    linked: { count: linked.length, spools: linked.slice(0, limit) },
    other: { count: other.length, spools: other.slice(0, limit) },
    colours,
    run:
      paused === undefined
        ? null
        : { slot: 0, profileId: paused.profileId, colourRules: paused.takes !== null },
  };
}

const NEXT = { plateName: 'Laser mice', slot: 1 };

function Harness(props: Partial<SpoolPickerProps> & { onDone?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open the picker
      </button>
      <SpoolPicker
        printer={LUNA}
        profileId="fp-basic"
        next={NEXT}
        mode="change"
        isOpen={open}
        onClose={() => setOpen(false)}
        onDone={() => {}}
        {...props}
      />
    </>
  );
}

function open(fetch: typeof globalThis.fetch, props: Partial<SpoolPickerProps> = {}) {
  return renderInApp(<Harness {...props} />, { fetch, clock });
}

function spoolsRequests(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter((call) => call.path === '/api/spools');
}

/** What the picker wrote: every request but the reads and the refresh from Spoolman. */
function writes(fetch: ReturnType<typeof serve>) {
  return fetch.calls.filter(
    (call) => call.method !== 'GET' && call.path !== '/api/spoolman/refresh',
  );
}

describe('the spool picker', () => {
  it('linked spools come first and the others are marked', async () => {
    open(serve());
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    const linked = await within(dialog).findByRole('group', { name: 'Linked to Cat PLA Basic' });
    expect(dialog).toHaveTextContent('Next on Luna: Laser mice, slot 1 uses the profile');
    expect(dialog).toHaveTextContent('Cat PLA Basic (Cat printer 220)');
    expect(within(linked).getAllByRole('radio')).toHaveLength(4);
    expect(within(linked).getByRole('radio', { name: /№42/ })).toBeInTheDocument();
    const grey = within(linked).getByRole('radio', { name: /№47/ });
    expect(grey.closest('label')).toHaveTextContent('on another printer');
    expect(grey.closest('label')).toHaveTextContent('on Tiger');
    const other = within(dialog).getByRole('group', { name: 'Other spools' });
    const pink = within(other).getByRole('radio', { name: /№45/ });
    expect(pink.closest('label')).toHaveTextContent('not linked');
    // The PETG spool is hidden by the material, which the line under the filters says.
    expect(within(dialog).queryByRole('radio', { name: /№70/ })).toBeNull();
    expect(dialog).toHaveTextContent('1 spool of other materials is hidden by it.');
  });

  it('marks a corrected weight inside the choice', async () => {
    const [first, ...others] = fewSpools();
    open(serve({ spools: [{ ...(first as Spool), remainingG: 16, spoolmanG: 118 }, ...others] }));
    const row = (await screen.findByRole('radio', { name: /№42/ })).closest('label');
    expect(row).toHaveTextContent('16 g');
    const marks = screen.getAllByText('Corrected weight');
    expect(marks).toHaveLength(1);
    expect(row).toContainElement(marks[0] as HTMLElement);
    expect(marks[0]?.parentElement?.title).toMatch(/^Corrected for Tiger: it takes 3.5.% more/);
  });

  it('the material filter starts as the profile’s and changing it does not persist', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await within(dialog).findByRole('radio', { name: /№42/ });
    expect(within(dialog).getByRole('button', { name: /Material/ })).toHaveTextContent('PLA');
    await user.click(within(dialog).getByRole('button', { name: /Material/ }));
    await user.click(await screen.findByRole('option', { name: 'All' }));
    expect(await within(dialog).findByRole('radio', { name: /№70/ })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Open the picker' }));
    const again = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(within(again).getByRole('button', { name: /Material/ })).toHaveTextContent('PLA');
    await within(again).findByRole('radio', { name: /№42/ });
    expect(within(again).queryByRole('radio', { name: /№70/ })).toBeNull();
    // Nothing about the profile was written.
    expect(writes(fetch)).toEqual([]);
  });

  it('a not-linked spool asks this time only or save the link, and save needs filaments.map', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    let done = 0;
    open(fetch, { onDone: () => done++ });
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.click(await within(dialog).findByRole('radio', { name: /№45/ }));
    const question = within(dialog).getByRole('radiogroup', {
      name: 'Catnip PLA Hot Pink is not linked to Cat PLA Basic',
    });
    expect(within(question).getByRole('radio', { name: /Use it this time only/ })).toBeChecked();
    await user.click(within(question).getByRole('radio', { name: /Save the link/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Use this spool' }));
    await waitFor(() => expect(done).toBe(1));
    expect(writes(fetch)).toEqual([
      {
        method: 'POST',
        path: '/api/filament-profiles/fp-basic/filaments',
        body: { filamentIds: ['hot-pink'] },
      },
      { method: 'PUT', path: `/api/printers/${LUNA.id}/filament`, body: { spoolId: '45' } },
    ]);
  });

  it('without filaments.map it asks nothing about the link and writes none', async () => {
    const user = userEvent.setup();
    const fetch = serve({ user: viewer });
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.click(await within(dialog).findByRole('radio', { name: /№45/ }));
    expect(within(dialog).queryByRole('radio', { name: /Save the link/ })).toBeNull();
    expect(within(dialog).queryByRole('radio', { name: /Use it this time only/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Use this spool' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        { method: 'PUT', path: `/api/printers/${LUNA.id}/filament`, body: { spoolId: '45' } },
      ]),
    );
  });

  it('a spool on an idle printer asks to take it off', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.click(await within(dialog).findByRole('radio', { name: /№47/ }));
    expect(dialog).toHaveTextContent('Spool №47 is on Tiger now.');
    expect(dialog).toHaveTextContent('Tiger is idle.');
    await user.click(within(dialog).getByRole('button', { name: 'Take it off Tiger and use it' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'PUT',
          path: `/api/printers/${LUNA.id}/filament`,
          body: { spoolId: '47', takeFromPrinterId: TIGER.id },
        },
      ]),
    );
  });

  it('a spool another printer prints from cannot be picked', async () => {
    const user = userEvent.setup();
    const fetch = serve({ spools: fewSpools(true) });
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.click(await within(dialog).findByRole('radio', { name: /№47/ }));
    expect(dialog).toHaveTextContent('Tiger is printing from spool №47.');
    expect(dialog).toHaveTextContent('It cannot be taken off until the print ends.');
    expect(within(dialog).getByRole('button', { name: 'Use this spool' })).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: /Take it off/ })).toBeNull();
  });

  it('187 spools show found N of M, counts in the group titles and show more', async () => {
    const user = userEvent.setup();
    const fetch = serve({ spools: manySpools() });
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(await within(dialog).findByText('Found 150 of 187 spools')).toBeInTheDocument();
    const linked = within(dialog).getByRole('group', { name: 'Linked to Cat PLA Basic: 140' });
    expect(within(linked).getAllByRole('radio')).toHaveLength(20);
    // Quick colour chips stand in for the colour list.
    expect(within(dialog).getByRole('button', { name: /black/ })).toBeInTheDocument();
    // The other group is folded.
    const fold = within(dialog).getByRole('button', { name: 'Other spools: 10' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    await user.click(within(linked).getByRole('button', { name: 'Show 20 more' }));
    await waitFor(() => expect(within(linked).getAllByRole('radio')).toHaveLength(40));
    await user.click(fold);
    const other = within(dialog).getByRole('group', { name: 'Other spools: 10' });
    expect(within(other).getAllByRole('radio')).toHaveLength(10);
  });

  it('reset clears the filters', async () => {
    const user = userEvent.setup();
    const fetch = serve({ spools: manySpools() });
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await within(dialog).findByText('Found 150 of 187 spools');
    await user.type(within(dialog).getByRole('searchbox'), '10');
    await within(dialog).findByText(/^Found \d+ of 187 spools$/);
    await waitFor(() => expect(within(dialog).queryByText('Found 150 of 187 spools')).toBeNull());
    await user.click(within(dialog).getByRole('button', { name: 'Reset filters' }));
    expect(await within(dialog).findByText('Found 187 of 187 spools')).toBeInTheDocument();
    expect(within(dialog).getByRole('searchbox')).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: /Material/ })).toHaveTextContent('All');
    expect(spoolsRequests(fetch).length).toBeGreaterThan(2);
  });

  it('a profile without links lists every spool', async () => {
    open(serve(), { profileId: 'fp-silk' });
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    const all = await within(dialog).findByRole('group', {
      name: 'All spools: the profile has no links yet',
    });
    const radios = within(all).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    for (const radio of radios) expect(radio.closest('label')).toHaveTextContent('not known yet');
    expect(within(dialog).queryByRole('group', { name: 'Other spools' })).toBeNull();
  });

  it('spool replaced opens the same picker with the loaded filament’s unused spools first', async () => {
    const user = userEvent.setup();
    const fetch = serve();
    open(fetch, { mode: 'replaced', loadedFilamentId: 'mustard' });
    const dialog = await screen.findByRole('dialog', { name: 'Spool replaced on Luna' });
    expect(dialog).toHaveTextContent(
      'Pick the spool you put on. Unused spools of the same filament come first.',
    );
    const linked = await within(dialog).findByRole('group', { name: 'Linked to Cat PLA Basic' });
    const first = within(linked).getAllByRole('radio')[0];
    expect(first).toHaveAccessibleName(/№57/);
    expect(first).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Use this spool' }));
    await waitFor(() =>
      expect(writes(fetch)).toEqual([
        {
          method: 'POST',
          path: `/api/printers/${LUNA.id}/spool-replaced`,
          body: { spoolId: '57' },
        },
      ]),
    );
  });

  it('there is no by-hand tab on a farm with Spoolman', async () => {
    open(serve());
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await within(dialog).findByRole('radio', { name: /№42/ });
    expect(within(dialog).queryByRole('tab')).toBeNull();
    expect(within(dialog).queryByText(/by hand/i)).toBeNull();
  });

  it('shows the list at once, refreshes from Spoolman and adds a spool just put in it', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const served = serve({ afterRefresh: [...fewSpools(), spool('88', FILAMENTS.black, 1000)] });
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/api/spoolman/refresh') await gate;
        return served(input, init);
      },
      { calls: served.calls },
    );
    open(fetch);
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await within(dialog).findByRole('radio', { name: /№42/ });
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Checking Spoolman for new spools…',
    );
    expect(within(dialog).queryByRole('radio', { name: /№88/ })).toBeNull();
    release();
    expect(await within(dialog).findByRole('radio', { name: /№88/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).queryByText('Checking Spoolman for new spools…')).toBeNull(),
    );
    expect(served.calls.filter((call) => call.path === '/api/spoolman/refresh')).toEqual([
      { method: 'POST', path: '/api/spoolman/refresh', body: undefined },
    ]);
  });

  it('during a paused print it lists compatible spools of the order’s colours, both boxes on', async () => {
    const user = userEvent.setup();
    const served = serve({ run: { profileId: 'fp-basic', takes: ['black', 'grey', 'hot-pink'] } });
    const asked: URLSearchParams[] = [];
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === '/api/spools') asked.push(url.searchParams);
        return served(input, init);
      },
      { calls: served.calls },
    );
    open(fetch, { profileId: null, pausedRunId: 'run-1' });
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    const compatible = await within(dialog).findByRole('checkbox', { name: 'Compatible only' });
    const colours = within(dialog).getByRole('checkbox', { name: 'Order colours only' });
    expect(compatible).toBeChecked();
    expect(colours).toBeChecked();
    // The run's slot names the profile, so the context line and the material follow it.
    expect(dialog).toHaveTextContent('uses the profile Cat PLA Basic (Cat printer 220).');
    // The boxes hide more than other materials, so the line about the material does not show.
    expect(dialog).not.toHaveTextContent('hidden by it');
    const linked = await within(dialog).findByRole('group', { name: 'Linked to Cat PLA Basic' });
    await waitFor(() => expect(within(linked).getAllByRole('radio')).toHaveLength(2));
    expect(within(dialog).queryByRole('group', { name: 'Other spools' })).toBeNull();
    expect(Object.fromEntries(asked.at(-1) ?? [])).toMatchObject({
      runId: 'run-1',
      compatibleOnly: 'true',
      orderColoursOnly: 'true',
    });
    await user.click(compatible);
    expect(await within(dialog).findByRole('radio', { name: /№45/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio', { name: /№42/ })).toBeNull();
    await user.click(colours);
    expect(await within(dialog).findByRole('radio', { name: /№42/ })).toBeInTheDocument();
  });

  it('shows no order colours box when no colour rule names the slot, and no box outside a pause', async () => {
    open(serve({ run: { profileId: 'fp-basic', takes: null } }), { pausedRunId: 'run-1' });
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(await within(dialog).findByRole('checkbox', { name: 'Compatible only' })).toBeChecked();
    expect(within(dialog).queryByRole('checkbox', { name: 'Order colours only' })).toBeNull();
  });

  it('outside a paused print it has neither box', async () => {
    open(serve());
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await within(dialog).findByRole('radio', { name: /№42/ });
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it('says when the farm’s Spoolman refused the login', async () => {
    open(serve({ spoolman: 'rejected' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(
      await within(dialog).findByText(/Spoolman refused the farm’s login or password/),
    ).toBeInTheDocument();
  });
});
