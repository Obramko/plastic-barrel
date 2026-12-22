import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ControlTab } from './ControlTab.tsx';
import type { ControlView } from './queries.ts';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;
const OPERATOR = me({
  permissions: [...me().permissions, 'printers.control', 'printers.maintain'],
});

type Screws = NonNullable<ControlView['screwsTilt']>;
type Last = NonNullable<Screws['last']>;

const CORNERS: Screws['screws'] = [
  { id: 'screw1', x: 30, y: 30 },
  { id: 'screw2', x: 190, y: 30 },
  { id: 'screw3', x: 190, y: 190 },
  { id: 'screw4', x: 30, y: 190 },
];

const OFF: Last = {
  at: '2026-10-25T16:52:00.000Z',
  bedC: 60,
  out: 2,
  of: 3,
  screws: [
    { id: 'screw1', z: 2.36, sign: 'CW', adjust: '00:00', base: true, state: 'base', diffMm: 0 },
    {
      id: 'screw2',
      z: 2.99,
      sign: 'CW',
      adjust: '01:15',
      base: false,
      state: 'turn',
      diffMm: 0.63,
    },
    {
      id: 'screw3',
      z: 2.19,
      sign: 'CCW',
      adjust: '00:20',
      base: false,
      state: 'turn',
      diffMm: -0.17,
    },
    {
      id: 'screw4',
      z: 2.39,
      sign: 'CW',
      adjust: '00:04',
      base: false,
      state: 'level',
      diffMm: 0.03,
    },
  ],
};

const LEVEL: Last = {
  ...OFF,
  out: 0,
  screws: OFF.screws.map((screw) =>
    screw.base ? screw : { ...screw, adjust: '00:02', state: 'level', diffMm: 0.02 },
  ),
};

function screws(changes: Partial<Screws> = {}): Screws {
  return {
    screws: CORNERS,
    thread: 'CW-M3',
    bed: { minX: 0, minY: 0, maxX: 220, maxY: 220 },
    toleranceMm: 0.05,
    run: null,
    last: null,
    ...changes,
  };
}

const ACTIONS = Object.fromEntries(
  ['pause', 'resume', 'cancel', 'babystep'].map((action) => [action, 'no_print']),
);

function control(screwsTilt: Screws | null, changes: Partial<ControlView> = {}): ControlView {
  const builtIn = (command: string) => ({
    command,
    tempParam: null,
    toolParam: null,
    from: 'printer' as const,
    present: true,
  });
  return {
    actions: {
      ...ACTIONS,
      set_heater: null,
      set_fan: null,
      cool_down: null,
      move: null,
      home: null,
      motors_off: null,
      load_filament: null,
      unload_filament: null,
      cold_pull: null,
      level: null,
      bed_mesh: null,
      screws_tilt: null,
      save_config: 'nothing_to_save',
      macro: null,
    },
    bindings: {
      load_filament: null,
      unload_filament: null,
      level: builtIn('Z_TILT_ADJUST'),
      bed_mesh: builtIn('BED_MESH_CALIBRATE'),
      screws_tilt: screwsTilt === null ? null : builtIn('SCREWS_TILT_CALCULATE'),
      cold_pull: null,
    },
    spoolTempsC: { '0': 215 },
    spoolBedC: 60,
    unsavedZOffsetMm: 0,
    savePending: false,
    tools: 1,
    fans: [],
    autoFans: [],
    position: null,
    homedAxes: '',
    forceMove: null,
    saveSections: [],
    coldPull: { hotC: 250, coldC: 90 },
    screwsTilt,
    steps: {
      moveMm: { X: [0.1, 1, 10, 50], Y: [0.1, 1, 10, 50], Z: [0.1, 1, 10] },
      forceMoveMm: { X: [1], Y: [1], Z: [1] },
      babystepMm: [0.01, 0.025, 0.05],
    },
    ...changes,
  };
}

function withBed(view: PrinterView, temperature = 22, target = 0): PrinterView {
  return {
    ...view,
    snapshot: {
      ...view.snapshot,
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature, target, power: null, maxPower: 1 },
        { id: 'extruder', kind: 'extruder', temperature: 22, target: 0, power: null, maxPower: 1 },
      ],
    },
  };
}

function show(body: ControlView, view: PrinterView = withBed(printer())) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: OPERATOR };
    if (path === `/api/printers/${ID}/control`) return { status: 200, body };
    if (method === 'POST' || method === 'PUT') return { status: 204 };
    return { status: 404 };
  });
  renderInApp(<ControlTab printer={view} />, { clock, fetch });
  return fetch;
}

const sent = (fetch: ReturnType<typeof fakeFetch>, method: string, path: string) =>
  fetch.calls.filter((call) => call.method === method && call.path === path);

async function open() {
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Measure…' }));
  return screen.findByRole('dialog', { name: 'Bed screws on Mittens' });
}

describe('bed screws', () => {
  it('has a row between levelling and the bed mesh that says what runs', async () => {
    show(control(screws()));
    const row = (await screen.findByText('Bed screws')).closest('li') as HTMLElement;
    expect(row).toHaveTextContent('SCREWS_TILT_CALCULATE after heating the bed to 60 °C');
    const names = screen
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.font-medium')?.textContent);
    expect(names.indexOf('Bed screws')).toBe(names.indexOf('Level the gantry') + 1);
    expect(names.indexOf('Bed mesh')).toBe(names.indexOf('Bed screws') + 1);
  });

  it('has no row on a printer without screws', async () => {
    show(control(null));
    expect(await screen.findByText('Level the gantry')).toBeInTheDocument();
    expect(screen.queryByText('Bed screws')).not.toBeInTheDocument();
  });

  it('starts at the bed temperature of the last print, which the person may change', async () => {
    const fetch = show(control(screws()));
    const dialog = await open();
    expect(dialog).toHaveTextContent('From the last print: 60 °C. 0 measures it cold.');
    expect(dialog).toHaveTextContent(
      'The bed heats to 60 °C, then the printer homes and measures the height over each of the 4 screws.',
    );
    const user = userEvent.setup();
    const field = within(dialog).getByRole('textbox', { name: 'Bed temperature, °C' });
    await user.clear(field);
    await user.type(field, '0');
    await user.tab();
    expect(dialog).toHaveTextContent(
      'The printer homes and measures the height over each of the 4 screws.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Measure' }));
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/maintenance/screws_tilt`)[0]?.body).toEqual({
        bedC: 0,
      }),
    );
  });

  it('shows the run under way while the printer measures', async () => {
    show(control(screws({ run: { stage: 'measuring', bedC: 60, screw: 2, of: 4 } })));
    const dialog = await open();
    expect(dialog).toHaveTextContent('Measuring: screw 2 of 4');
    expect(dialog).toHaveTextContent('Keep your hands off the bed while the printer measures.');
    expect(dialog).toHaveTextContent('You may close this; the printer carries on.');
  });

  it('shows the heating with the bed temperature now', async () => {
    show(
      control(screws({ run: { stage: 'heating', bedC: 60, screw: null, of: 4 } })),
      withBed(printer(), 42, 60),
    );
    expect(await open()).toHaveTextContent('Heating the bed: 42 of 60 °C');
  });

  it('opens on the last result with each screw beside its place and its turn in words', async () => {
    const fetch = show(control(screws({ last: OFF })));
    const dialog = await open();
    expect(dialog).toHaveTextContent('2 of 3 out of tolerance');
    expect(dialog).toHaveTextContent('Measured at');
    expect(dialog).toHaveTextContent('bed 60 °C · tolerance 0.05 mm');
    expect(dialog).toHaveTextContent('Front leftBase, leave it');
    expect(dialog).toHaveTextContent(
      'Front right1¼ turns clockwise01:15 · 0.63 mm0.63 mm from the base',
    );
    expect(dialog).toHaveTextContent(
      'Back right⅓ turn counter-clockwise00:20 · 0.17 mm0.17 mm from the base',
    );
    expect(dialog).toHaveTextContent('Back leftLevel00:04 · 0.03 mm0.03 mm from the base');
    expect(dialog).toHaveTextContent('Turn 2 screws, then measure again.');
    expect(dialog).toHaveTextContent('Done switches the bed off.');
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole('button', { name: 'Measure again' }));
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/maintenance/screws_tilt`)[0]?.body).toEqual({
        bedC: 60,
      }),
    );
  });

  it('Done switches the bed off when the farm heated it', async () => {
    const fetch = show(control(screws({ last: OFF })));
    const dialog = await open();
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(sent(fetch, 'PUT', `/api/printers/${ID}/heaters/heater_bed`)[0]?.body).toEqual({
        targetC: 0,
      }),
    );
  });

  it('Done leaves a bed the farm did not heat alone', async () => {
    const fetch = show(control(screws({ last: { ...OFF, bedC: 0 } })));
    const dialog = await open();
    expect(dialog).not.toHaveTextContent('Done switches the bed off.');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent(fetch, 'PUT', `/api/printers/${ID}/heaters/heater_bed`)).toHaveLength(0);
  });

  it('offers the bed mesh once every screw is level', async () => {
    const fetch = show(control(screws({ last: LEVEL })));
    const dialog = await open();
    expect(dialog).toHaveTextContent('Screws level');
    await userEvent
      .setup()
      .click(within(dialog).getByRole('button', { name: 'Measure the bed mesh' }));
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/maintenance/bed_mesh`)).toHaveLength(1),
    );
  });

  it('greys the bed mesh with its reason while the printer waits for a check', async () => {
    show(
      control(screws({ last: LEVEL }), {
        actions: { ...control(null).actions, bed_mesh: 'needs_check' },
      }),
    );
    const dialog = await open();
    expect(within(dialog).getByRole('button', { name: 'Measure the bed mesh' })).toBeDisabled();
    expect(dialog).toHaveTextContent('Waits for a check: mark the printer as checked first');
  });

  it('numbers the screws and lists them on any other bed', async () => {
    const three = CORNERS.slice(0, 3);
    show(
      control(
        screws({
          screws: three,
          last: { ...OFF, of: 2, out: 2, screws: OFF.screws.slice(0, 3) },
        }),
      ),
    );
    const dialog = await open();
    const list = within(dialog).getByRole('list');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveTextContent('2Front right1¼ turns clockwise');
  });

  it.each([
    ['02:00', '2 turns clockwise'],
    ['01:00', '1 turn clockwise'],
    ['01:05', '1 turn and 5 min clockwise'],
    ['00:08', '8 min of a turn clockwise'],
    ['00:45', '¾ turn clockwise'],
  ])('says %s as "%s"', async (adjust, words) => {
    const last: Last = {
      ...OFF,
      screws: OFF.screws.map((screw) => (screw.id === 'screw2' ? { ...screw, adjust } : screw)),
    };
    show(control(screws({ last })));
    expect(await open()).toHaveTextContent(`Front right${words}`);
  });
});
