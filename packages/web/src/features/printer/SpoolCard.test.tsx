import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { SpoolCard } from './SpoolCard.tsx';

const clock = new FakeClock(TEST_NOW);

const operator = me();
const viewer = me({ roles: ['viewer'], permissions: ['printers.view'] });

const LUNA_ID = '00000000-0000-4000-8000-000000000021';

type Spool = NonNullable<PrinterView['spool']>;
type SpoolmanStatus = 'available' | 'unavailable' | 'unconfigured' | 'rejected';

const mustardSpool: Spool = {
  id: '42',
  filamentId: 'mustard',
  material: 'PLA',
  colour: 'E0B030',
  remainingG: 640,
  spoolmanG: 640,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: 'Furball PLA Mustard',
  vendor: 'Furball',
  multiColourHexes: null,
  multiColourKind: null,
  comment: null,
};

const rainbowSpool: Spool = {
  id: '58',
  filamentId: 'rainbow',
  material: 'PLA',
  colour: '',
  remainingG: 880,
  spoolmanG: 880,
  correction: null,
  initialG: 1000,
  source: 'spoolman',
  filamentName: 'Furball PLA Rainbow',
  vendor: 'Furball',
  multiColourHexes: ['#d03030', '#e0c020', '#3070d0'],
  multiColourKind: 'coaxial',
  comment: null,
};

function filament(
  id: string,
  hexes: string[],
  kind: 'coaxial' | 'longitudinal' | null,
  named: string,
) {
  return {
    id,
    name: `Furball PLA ${named}`,
    vendor: 'Furball',
    material: 'PLA',
    colourHex: hexes.length === 1 ? `#${hexes[0]}` : null,
    multiColourHexes: hexes.length > 1 ? hexes.map((hex) => `#${hex}`) : null,
    multiColourKind: kind,
    namedColour: {
      id: `00000000-0000-4000-8000-${id.length.toString().padStart(12, '0')}`,
      name: named,
    },
  };
}

const NAMED = [
  { id: '00000000-0000-4000-8000-000000000101', name: 'red', hex: '#d03030', filamentIds: [] },
  { id: '00000000-0000-4000-8000-000000000102', name: 'yellow', hex: '#e0c020', filamentIds: [] },
  { id: '00000000-0000-4000-8000-000000000103', name: 'blue', hex: '#3070d0', filamentIds: [] },
  { id: '00000000-0000-4000-8000-000000000104', name: 'mustard', hex: '#e0b030', filamentIds: [] },
];

interface ServeOptions {
  user?: Me;
  spoolman?: SpoolmanStatus;
  rainbow?: 'coaxial' | 'longitudinal';
  advice?: { advice: 'change_now' | 'leave_it' | 'none'; idleS: number; runoutAt: string | null };
  /** The state of Luna's open run; no open run when left out. */
  run?: 'printing' | 'paused';
}

/** The queries of the spool list's requests, in order. */
let spoolQueries: URLSearchParams[] = [];

function serve({
  user = operator,
  spoolman = 'available',
  rainbow,
  advice,
  run,
}: ServeOptions = {}) {
  spoolQueries = [];
  return fakeFetch((method, path, _body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/print-runs' && query.get('open') === 'true') {
      return {
        status: 200,
        body: run === undefined ? [] : [{ id: 'run-1', printerId: LUNA_ID, state: run }],
      };
    }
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
      return {
        status: 200,
        body: {
          spoolman,
          total: 2,
          filaments: [
            filament('mustard', ['e0b030'], null, 'mustard'),
            filament('rainbow', ['d03030', 'e0c020', '3070d0'], rainbow ?? 'coaxial', 'rainbow'),
          ],
        },
      };
    }
    if (path === '/api/named-colours') return { status: 200, body: NAMED };
    if (path === '/api/visits/forecast') {
      return {
        status: 200,
        body: {
          locations: [],
          advice: advice === undefined ? {} : { [LUNA_ID]: advice },
          onHold: false,
          computedAt: TEST_NOW.toISOString(),
        },
      };
    }
    if (path === '/api/filament-profiles' || path === '/api/printer-profiles') {
      return { status: 200, body: [] };
    }
    if (path === '/api/spools') {
      spoolQueries.push(query);
      return {
        status: 200,
        body: {
          spoolman,
          total: 0,
          found: 0,
          linked: { count: 0, spools: [] },
          other: { count: 0, spools: [] },
          colours: [],
        },
      };
    }
    if (method === 'PUT' && path === `/api/printers/${LUNA_ID}/filament`) {
      return { status: 200, body: luna(null) };
    }
    if (method === 'POST' && path === `/api/printers/${LUNA_ID}/spool-replaced`) {
      return { status: 200, body: luna(null) };
    }
    if (method === 'POST' && path === `/api/printers/${LUNA_ID}/spool-kept`) {
      return { status: 200, body: luna(mustardSpool) };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}

function luna(spool: Spool | null, asked = false): PrinterView {
  return printer({
    id: LUNA_ID,
    name: 'Luna',
    spool,
    spoolQuestion: asked ? { since: TEST_NOW.toISOString(), spoolId: spool?.id ?? null } : null,
  });
}

async function renderCard(
  spool: Spool | null,
  options: ServeOptions & { canOperate?: boolean; asked?: boolean } = {},
) {
  const fetch = serve(options);
  const view = luna(spool, options.asked);
  renderInApp(<SpoolCard printer={view} canOperate={options.canOperate ?? true} />, {
    fetch,
    clock,
  });
  await screen.findByRole('region', { name: 'Filament' });
  return fetch;
}

function card() {
  return screen.getByRole('region', { name: 'Filament' });
}

/** Luna's card on a page left open while its spool is changed. */
function SwappedSpool({ old, next }: { old: Spool; next: Spool }) {
  const [spool, setSpool] = useState(old);
  return (
    <>
      <button type="button" onClick={() => setSpool(next)}>
        Swap
      </button>
      <SpoolCard printer={luna(spool)} canOperate />
    </>
  );
}

describe('spool card', () => {
  it('says the printer has no known filament and offers to choose a spool', async () => {
    await renderCard(null);
    expect(within(card()).getByText('Luna has no known filament')).toBeInTheDocument();
    const choose = await within(card()).findByRole('button', { name: 'Choose a spool' });
    expect(within(card()).queryByRole('button', { name: 'Spool replaced' })).toBeNull();
    await userEvent.setup().click(choose);
    expect(await screen.findByRole('dialog', { name: 'Filament on Luna' })).toBeInTheDocument();
  });

  it('shows the spool label, the grams left and the meter', async () => {
    await renderCard(mustardSpool);
    expect(await within(card()).findByText('Furball PLA Mustard')).toBeInTheDocument();
    expect(within(card()).getByText('Furball')).toBeInTheDocument();
    expect(within(card()).getByText('№42')).toBeInTheDocument();
    expect(within(card()).getByText('640 g')).toBeInTheDocument();
    expect(within(card()).getByText('of 1000 g')).toBeInTheDocument();
    expect(within(card()).getByRole('meter', { name: 'Left on the spool' })).toHaveAttribute(
      'aria-valuenow',
      '64',
    );
    expect(within(card()).queryByText(/Nearly empty/)).toBeNull();
  });

  it('says a filament entered by hand comes from no Spoolman', async () => {
    await renderCard({
      ...mustardSpool,
      id: null,
      filamentId: null,
      colour: 'Mustard',
      source: 'manual',
    });
    expect(await within(card()).findByText('PLA, Mustard')).toBeInTheDocument();
    expect(within(card()).getByText('Entered by hand')).toBeInTheDocument();
  });

  it('says when little is left on the spool', async () => {
    await renderCard({ ...mustardSpool, remainingG: 80 });
    expect(await within(card()).findByText(/Nearly empty/)).toBeInTheDocument();
  });

  it('shows corrected grams, and the bar and the words follow a switch to Spoolman’s', async () => {
    const user = userEvent.setup();
    await renderCard({
      ...mustardSpool,
      remainingG: 16,
      spoolmanG: 118,
      correction: { printerId: LUNA_ID, printerName: 'Luna', share: 0.035 },
    });
    const meter = within(card()).getByRole('meter', { name: 'Left on the spool' });
    expect(within(card()).getByText('16 g')).toBeInTheDocument();
    expect(meter).toHaveAttribute('aria-valuenow', '2');
    expect(within(card()).getByText(/Nearly empty/)).toBeInTheDocument();
    await user.click(within(card()).getByRole('button', { name: 'Corrected weight' }));
    expect(within(card()).getByText('118 g')).toBeInTheDocument();
    expect(meter).toHaveAttribute('aria-valuenow', '12');
    expect(within(card()).queryByText(/Nearly empty/)).toBeNull();
    expect(await screen.findByText(/Corrected for this printer: 16/)).toBeInTheDocument();
  });

  it('starts a new spool on the corrected grams, whatever the last one showed', async () => {
    const user = userEvent.setup();
    const correction = { printerId: LUNA_ID, printerName: 'Luna', share: 0.035 };
    const old = { ...mustardSpool, remainingG: 16, spoolmanG: 118, correction };
    const next = { ...old, id: '43', remainingG: 627, spoolmanG: 640 };
    renderInApp(<SwappedSpool old={old} next={next} />, { fetch: serve({}), clock });
    await screen.findByRole('region', { name: 'Filament' });
    await user.click(within(card()).getByRole('button', { name: 'Corrected weight' }));
    expect(within(card()).getByText('118 g')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Swap', hidden: true }));
    expect(await within(card()).findByText('627 g')).toBeInTheDocument();
  });

  it('says when nobody knows how much is left', async () => {
    await renderCard({ ...mustardSpool, remainingG: null });
    expect(
      await within(card()).findByText(
        'How much is left is not known. The scheduler assumes there is enough.',
      ),
    ).toBeInTheDocument();
    expect(within(card()).queryByRole('meter')).toBeNull();
  });

  it('splits a coextruded disc into sectors and names the colours', async () => {
    await renderCard(rainbowSpool);
    expect(await within(card()).findByText('Coextruded: red, yellow, blue')).toBeInTheDocument();
    const disc = within(card()).getByTestId('spool-swatch');
    expect(disc.style.background).toContain('conic-gradient');
  });

  it('draws a longitudinal filament as a radial gradient with the first colour in the centre', async () => {
    await renderCard({ ...rainbowSpool, multiColourKind: 'longitudinal' });
    expect(await within(card()).findByText('Longitudinal: red, yellow, blue')).toBeInTheDocument();
    const disc = within(card()).getByTestId('spool-swatch');
    expect(disc.style.background).toMatch(/^radial-gradient\(.*#d03030 0%/);
  });

  it('shows the runout advice of the visit forecast', async () => {
    await renderCard(mustardSpool, {
      advice: { advice: 'change_now', idleS: 8.5 * 3600, runoutAt: '2026-10-27T01:30:00.000Z' },
    });
    const advice = await within(card()).findByText('Change the spool now.');
    expect(advice.closest('[role="alert"]')).toHaveTextContent(
      /It runs out around \d\d:\d\d; otherwise the printer idles about 8 h 30 min\./,
    );
  });

  it('says a past runout time was the estimate, not what is to come', async () => {
    // TEST_NOW is 23:43; the estimate said 23:20 and the spool still feeds.
    await renderCard(mustardSpool, {
      advice: { advice: 'change_now', idleS: 25 * 60, runoutAt: '2026-10-26T23:20:00.000Z' },
    });
    const advice = await within(card()).findByText('Change the spool now.');
    expect(advice.closest('[role="alert"]')).toHaveTextContent(
      /It was due to run out around \d\d:\d\d; once it does, the printer idles about 25 min\./,
    );
  });

  it('says to leave the spool on when the next visit changes it', async () => {
    await renderCard(mustardSpool, {
      advice: { advice: 'leave_it', idleS: 20 * 60, runoutAt: '2026-10-27T01:30:00.000Z' },
    });
    expect(await within(card()).findByText('Leave the spool on.')).toBeInTheDocument();
    expect(
      within(card()).getByText(/the printer waits about 20 min for the next visit/),
    ).toBeInTheDocument();
  });

  it('opens the spool picker for "Spool replaced"', async () => {
    await renderCard(mustardSpool);
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Spool replaced' }));
    expect(
      await screen.findByRole('dialog', { name: 'Spool replaced on Luna' }),
    ).toBeInTheDocument();
  });

  it('opens the spool picker for "Change filament"', async () => {
    await renderCard(mustardSpool);
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Change filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(
      within(dialog).getByText(
        'Pick the spool that is on the printer now. Spoolman tracks it from here.',
      ),
    ).toBeInTheDocument();
  });

  it('during a paused print the picker lists spools for that print', async () => {
    await renderCard(mustardSpool, { run: 'paused' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Change filament' }));
    await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await waitFor(() => expect(spoolQueries.at(-1)?.get('runId')).toBe('run-1'));
  });

  it('while the print goes on the picker lists every spool', async () => {
    await renderCard(mustardSpool, { run: 'printing' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Change filament' }));
    await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await waitFor(() => expect(spoolQueries).not.toHaveLength(0));
    expect(spoolQueries.every((query) => query.get('runId') === null)).toBe(true);
  });

  it('enters the filament by hand on a farm without Spoolman, colours in their order', async () => {
    const fetch = await renderCard(mustardSpool, { spoolman: 'unconfigured' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Change filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(
      within(dialog).getByText('This farm has no Spoolman, so tell us what is loaded.'),
    ).toBeInTheDocument();
    const material = within(dialog).getByRole('combobox', { name: 'Material' });
    await user.clear(material);
    await user.type(material, 'PLA');
    await user.tab();
    await user.type(within(dialog).getByRole('combobox', { name: 'Colour' }), 'red');
    await user.tab();
    await user.click(within(dialog).getByRole('button', { name: 'Add a colour' }));
    await user.type(within(dialog).getByRole('combobox', { name: 'Colour 2' }), 'yellow');
    await user.tab();
    const left = within(dialog).getByRole('textbox', { name: 'Left on the spool' });
    await user.clear(left);
    await user.type(left, '880');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA_ID}/filament`,
        body: {
          filament: { material: 'PLA', colour: 'red, yellow', remainingG: 880, initialG: 1000 },
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a basic swatch writes its name, not its code', async () => {
    await renderCard(null, { spoolman: 'unconfigured' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Enter the filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.click(await within(dialog).findByRole('button', { name: 'Choose the colour' }));
    const chooser = await screen.findByRole('dialog', { name: 'Choose the colour' });
    const basic = within(chooser).getByRole('listbox', { name: 'Basic colours' });
    await user.click(within(basic).getByRole('option', { name: 'red' }));
    expect(within(dialog).getByRole('combobox', { name: 'Colour' })).toHaveValue('red');
  });

  it('takes a hand-entered colour from the swatches: a named colour by name, another by code', async () => {
    const fetch = await renderCard(null, { spoolman: 'unconfigured' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Enter the filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.type(within(dialog).getByRole('combobox', { name: 'Material' }), 'PLA');
    await user.tab();
    await user.keyboard('{Escape}');
    await user.click(await within(dialog).findByRole('button', { name: 'Choose the colour' }));
    let chooser = await screen.findByRole('dialog', { name: 'Choose the colour' });
    const farm = within(chooser).getByRole('listbox', { name: 'This farm’s colours' });
    await user.click(within(farm).getByRole('option', { name: 'blue' }));
    expect(within(dialog).getByRole('combobox', { name: 'Colour' })).toHaveValue('blue');
    await user.click(within(dialog).getByRole('button', { name: 'Add a colour' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Choose colour 2' }));
    chooser = await screen.findByRole('dialog', { name: 'Choose colour 2' });
    await user.type(
      within(chooser).getByRole('textbox', { name: 'Colour code' }),
      '#A0522D{Enter}',
    );
    await user.keyboard('{Escape}');
    expect(within(dialog).getByRole('combobox', { name: 'Colour 2' })).toHaveValue('#a0522d');
    await user.click(
      within(dialog).getByRole('checkbox', { name: /I do not know how much is left/ }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA_ID}/filament`,
        body: {
          filament: { material: 'PLA', colour: 'blue, #a0522d', remainingG: null, initialG: null },
        },
      }),
    );
  });

  it('sends no grams when the person does not know how much is left', async () => {
    const fetch = await renderCard(null, { spoolman: 'unconfigured' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Enter the filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    await user.type(within(dialog).getByRole('combobox', { name: 'Material' }), 'PETG');
    await user.tab();
    await user.type(within(dialog).getByRole('combobox', { name: 'Colour' }), 'blue');
    await user.tab();
    await user.click(
      within(dialog).getByRole('checkbox', { name: /I do not know how much is left/ }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'PUT',
        path: `/api/printers/${LUNA_ID}/filament`,
        body: { filament: { material: 'PETG', colour: 'blue', remainingG: null, initialG: null } },
      }),
    );
  });

  it('says a spool was replaced on a farm without Spoolman without asking which one', async () => {
    const fetch = await renderCard(
      { ...mustardSpool, id: null, filamentId: null, colour: 'Mustard', source: 'manual' },
      { spoolman: 'unconfigured' },
    );
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Spool replaced' }));
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path.endsWith('/spool-replaced'))).toBe(true),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never offers to enter the filament by hand when Spoolman cannot be reached', async () => {
    await renderCard(mustardSpool, { spoolman: 'unavailable' });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Change filament' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filament on Luna' });
    expect(
      await within(dialog).findByText(
        'Spoolman cannot be reached, so the list may be out of date.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: 'Material' })).toBeNull();
    expect(within(dialog).queryByText(/tell us what is loaded/)).toBeNull();
  });

  it('asks "Spool replaced?" with Yes, which opens the picker, in place of "Spool replaced"', async () => {
    await renderCard(mustardSpool, { asked: true });
    expect(
      within(card()).getByText('The print went on after a runout. Spool replaced?'),
    ).toBeInTheDocument();
    expect(within(card()).queryByRole('button', { name: 'Spool replaced' })).toBeNull();
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'Yes' }));
    expect(
      await screen.findByRole('dialog', { name: 'Spool replaced on Luna' }),
    ).toBeInTheDocument();
  });

  it('answers No with the same spool', async () => {
    const fetch = await renderCard(mustardSpool, { asked: true });
    const user = userEvent.setup();
    await user.click(await within(card()).findByRole('button', { name: 'No' }));
    await waitFor(() =>
      expect(
        fetch.calls.some((call) => call.method === 'POST' && call.path.endsWith('/spool-kept')),
      ).toBe(true),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the question without buttons to someone who may not operate', async () => {
    await renderCard(mustardSpool, { user: viewer, canOperate: false, asked: true });
    expect(
      await within(card()).findByText('The print went on after a runout. Spool replaced?'),
    ).toBeInTheDocument();
    expect(within(card()).queryByRole('button')).toBeNull();
  });

  it('reads only without permission to operate printers', async () => {
    await renderCard(mustardSpool, { user: viewer, canOperate: false });
    expect(await within(card()).findByText('Furball PLA Mustard')).toBeInTheDocument();
    expect(within(card()).queryByRole('button')).toBeNull();
  });
});
