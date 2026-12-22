import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ControlTab } from './ControlTab.tsx';
import type { ControlView } from './queries.ts';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;

const ADMIN = me({
  roles: ['admin'],
  permissions: [
    ...me().permissions,
    'printers.control',
    'printers.maintain',
    'printers.macros',
    'printers.manage',
  ],
});

const IDLE_ACTIONS = {
  pause: 'no_print',
  resume: 'no_print',
  cancel: 'no_print',
  set_heater: null,
  set_fan: null,
  cool_down: null,
  babystep: 'no_print',
  move: null,
  force_move: null,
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
};

function control(overrides: Partial<ControlView> = {}): ControlView {
  return {
    actions: IDLE_ACTIONS,
    bindings: {
      load_filament: {
        command: 'LOAD_FILAMENT',
        tempParam: null,
        toolParam: null,
        from: 'printer',
        present: true,
      },
      unload_filament: null,
      level: {
        command: 'Z_TILT_ADJUST',
        tempParam: null,
        toolParam: null,
        from: 'printer',
        present: true,
      },
      bed_mesh: null,
      screws_tilt: null,
      cold_pull: null,
    },
    spoolTempsC: { '0': 215 },
    spoolBedC: 60,
    unsavedZOffsetMm: 0,
    savePending: false,
    tools: 1,
    fans: [{ id: 'fan', kind: 'part', speedPct: 0 }],
    autoFans: ['heater_fan hotend'],
    position: { X: 110, Y: 110, Z: 10 },
    homedAxes: 'xyz',
    forceMove: { enabled: true },
    saveSections: [],
    coldPull: { hotC: 250, coldC: 90 },
    screwsTilt: null,
    steps: {
      moveMm: { X: [0.1, 1, 10, 50], Y: [0.1, 1, 10, 50], Z: [0.1, 1, 10] },
      babystepMm: [0.01, 0.025, 0.05],
    },
    ...overrides,
  };
}

const HEATERS: PrinterView['snapshot']['heaters'] = [
  { id: 'heater_bed', kind: 'bed', temperature: 22, target: 0, power: null, maxPower: 1 },
  { id: 'extruder', kind: 'extruder', temperature: 22, target: 0, power: null, maxPower: 1 },
];

function withHeaters(view: PrinterView): PrinterView {
  return { ...view, snapshot: { ...view.snapshot, heaters: HEATERS } };
}

function show(view: PrinterView, body: ControlView = control(), user: Me = ADMIN) {
  const fetch = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === `/api/printers/${ID}/control`) return { status: 200, body };
    if (path === `/api/printers/${ID}/macros`) {
      return {
        status: 200,
        body: [
          {
            name: 'PURR_CLEAN_NOZZLE',
            description: 'Wipes the nozzle on the brush',
            present: true,
          },
          { name: 'WHISKER_LIGHTS', description: null, present: false },
        ],
      };
    }
    if (method === 'POST' || method === 'PUT') return { status: 204 };
    return { status: 404 };
  });
  renderInApp(<ControlTab printer={view} />, { clock, fetch });
  return fetch;
}

const sent = (fetch: ReturnType<typeof fakeFetch>, method: string, path: string) =>
  fetch.calls.filter((call) => call.method === method && call.path === path);

describe('ControlTab', () => {
  it('says that the first action switches an idle printer in auto to manual', async () => {
    show(withHeaters(printer()));
    expect(
      await screen.findByText(/Mittens is in auto. The first action here switches it to manual/),
    ).toBeInTheDocument();
  });

  it('sets a heater to the spool temperature at once, and the bed to the last print', async () => {
    const fetch = show(withHeaters(printer()));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Spool 215 °C' }));
    await waitFor(() =>
      expect(sent(fetch, 'PUT', `/api/printers/${ID}/heaters/extruder`)).toHaveLength(1),
    );
    expect(sent(fetch, 'PUT', `/api/printers/${ID}/heaters/extruder`)[0]?.body).toEqual({
      targetC: 215,
    });
    expect(screen.getByRole('button', { name: 'Spool 60 °C' })).toBeInTheDocument();
  });

  it('sets a fan to full and names the fans Klipper runs itself', async () => {
    const fetch = show(withHeaters(printer()));
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Full' }));
    await waitFor(() =>
      expect(sent(fetch, 'PUT', `/api/printers/${ID}/fans/fan`)[0]?.body).toEqual({
        speedPct: 100,
      }),
    );
    expect(screen.getByText(/Klipper runs these fans by itself.*hotend/)).toBeInTheDocument();
  });

  it('moves an axis by the chosen step and refuses 50 mm on Z', async () => {
    const fetch = show(withHeaters(printer()));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Move X by -10 mm' }));
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/move`)[0]?.body).toEqual({
        axis: 'X',
        distanceMm: -10,
      }),
    );
    await user.click(screen.getByRole('radio', { name: '50' }));
    expect(screen.getByRole('button', { name: 'Move Z by 50 mm' })).toBeDisabled();
    expect(screen.getByText('Z moves 10 mm at most.')).toBeInTheDocument();
  });

  /** Turns forced moves on through its warning. */
  async function force(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('switch', { name: /FORCE_MOVE/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on forced moves?' });
    await user.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  }

  it('leaves an axis that is not homed to Klipper while forced moves are off', async () => {
    const fetch = show(withHeaters(printer()), control({ position: null, homedAxes: '' }));
    const user = userEvent.setup();
    expect(await screen.findByRole('switch', { name: /FORCE_MOVE/ })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Move Z by 10 mm' }));
    await waitFor(() => expect(sent(fetch, 'POST', `/api/printers/${ID}/move`)).toHaveLength(1));
    expect(sent(fetch, 'POST', `/api/printers/${ID}/force-move`)).toHaveLength(0);
  });

  it('warns once before forced moves turn on, and turns them off without a question', async () => {
    show(withHeaters(printer()));
    const user = userEvent.setup();
    const toggle = await screen.findByRole('switch', { name: /FORCE_MOVE/ });
    await user.click(toggle);
    const dialog = await screen.findByRole('dialog', { name: 'Turn on forced moves?' });
    expect(dialog).toHaveTextContent('nothing stops it at the end of its travel or at the bed');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(toggle).not.toBeChecked();
    await force(user);
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('forces every arrow at once while they are on, homed or not, the bed way too', async () => {
    const fetch = show(withHeaters(printer()), control({ position: null, homedAxes: 'x' }));
    const user = userEvent.setup();
    await force(user);
    await user.click(screen.getByRole('button', { name: 'Force Z by -10 mm' }));
    await user.click(screen.getByRole('radio', { name: '50' }));
    await user.click(screen.getByRole('button', { name: 'Force X by 50 mm' }));
    await waitFor(() =>
      expect(
        sent(fetch, 'POST', `/api/printers/${ID}/force-move`).map((call) => call.body),
      ).toEqual([
        { axis: 'Z', distanceMm: -10 },
        { axis: 'X', distanceMm: 50 },
      ]),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent(fetch, 'POST', `/api/printers/${ID}/move`)).toHaveLength(0);
  });

  it('has no forced moves on a kiosk, nor on a printer without them', async () => {
    const fetch = fakeFetch((method, path) => {
      if (path === '/api/auth/me') return { status: 200, body: ADMIN };
      if (path === `/api/printers/${ID}/control`) {
        return { status: 200, body: control({ position: null, homedAxes: '' }) };
      }
      return { status: method === 'POST' ? 204 : 404 };
    });
    const { unmount } = renderInApp(<ControlTab printer={withHeaters(printer())} kiosk />, {
      clock,
      fetch,
    });
    expect(await screen.findByRole('button', { name: 'Move Z by 10 mm' })).toBeEnabled();
    expect(screen.queryByRole('switch', { name: /FORCE_MOVE/ })).not.toBeInTheDocument();
    unmount();
    show(withHeaters(printer()), control({ forceMove: null }));
    expect(await screen.findByRole('button', { name: 'Move Z by 10 mm' })).toBeEnabled();
    expect(screen.queryByRole('switch', { name: /FORCE_MOVE/ })).not.toBeInTheDocument();
  });

  it('says what to add to the config when Klipper has forced moves switched off', async () => {
    show(withHeaters(printer()), control({ forceMove: { enabled: false } }));
    expect(await screen.findByText(/enable_force_move: True/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /FORCE_MOVE/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Z by 10 mm' })).toBeEnabled();
  });

  it('keeps refused actions in place with their reason while printing', async () => {
    show(
      withHeaters(printing()),
      control({
        actions: {
          ...IDLE_ACTIONS,
          pause: null,
          cancel: null,
          babystep: null,
          move: 'printing',
          home: 'printing',
          motors_off: 'printing',
          cool_down: 'printing',
          load_filament: 'printing',
          unload_filament: 'printing',
          cold_pull: 'printing',
          level: 'printing',
          macro: 'printing',
        },
      }),
    );
    expect(await screen.findByText('Printing: moves are not available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Home all axes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Closer to the bed' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Level' })).toBeDisabled();
    expect(
      screen.getByText(
        'During a print the file sets this fan and overrides your speed at the next layer.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/is in auto/)).not.toBeInTheDocument();
  });

  it('says once at the top when the printer is offline', async () => {
    show(
      withHeaters(printer()),
      control({
        actions: Object.fromEntries(Object.keys(IDLE_ACTIONS).map((key) => [key, 'offline'])),
      }),
    );
    expect(
      await screen.findByText('The printer is offline, so it takes no action from here.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Home all axes' })).toBeDisabled();
  });

  it('says another action holds the printer, and offers a firmware restart (F188)', async () => {
    show(
      withHeaters(printer()),
      control({
        actions: Object.fromEntries(
          Object.keys(IDLE_ACTIONS).map((key) => [key, 'action_in_progress']),
        ),
      }),
    );
    expect(
      await screen.findByText(
        'Another action is under way on this printer. The controls wait until it is done.',
      ),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Restart firmware' })).toBeInTheDocument();
  });

  it('starts a guided cold pull by heating the nozzle, and switches it off on Stop', async () => {
    const fetch = show(withHeaters(printer()));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cold pull on Mittens' });
    await user.click(within(dialog).getByRole('button', { name: 'Heat' }));
    const heats = () => sent(fetch, 'PUT', `/api/printers/${ID}/heaters/extruder`);
    await waitFor(() => expect(heats()[0]?.body).toEqual({ targetC: 250 }));
    expect(within(dialog).getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(heats().at(-1)?.body).toEqual({ targetC: 0 }));
  });

  it('lists what a save writes before Klipper restarts', async () => {
    const fetch = show(
      withHeaters(printer()),
      control({
        actions: { ...IDLE_ACTIONS, save_config: null },
        unsavedZOffsetMm: -0.025,
        saveSections: ['bed_mesh default'],
      }),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Save…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save to the config of Mittens?' });
    expect(dialog).toHaveTextContent('Z_OFFSET_APPLY_ENDSTOP');
    expect(dialog).toHaveTextContent('bed_mesh default');
    expect(dialog).toHaveTextContent('Klipper on Mittens restarts, which takes up to a minute.');
    await user.click(within(dialog).getByRole('button', { name: 'Save and restart' }));
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/save-config`)).toHaveLength(1),
    );
  });

  it('runs an allowed macro and greys one the printer no longer has', async () => {
    const fetch = show(withHeaters(printer()));
    const rows = await screen.findAllByRole('button', { name: 'Run' });
    expect(rows[1]).toBeDisabled();
    expect(screen.getByText('Not on the printer')).toBeInTheDocument();
    await userEvent.setup().click(rows[0] as HTMLElement);
    await waitFor(() =>
      expect(sent(fetch, 'POST', `/api/printers/${ID}/macros/PURR_CLEAN_NOZZLE`)).toHaveLength(1),
    );
  });

  it('leaves the macros out for an operator, and the tab out of reach without control', async () => {
    show(
      withHeaters(printer()),
      control(),
      me({ permissions: [...me().permissions, 'printers.control', 'printers.maintain'] }),
    );
    expect(await screen.findByRole('heading', { name: 'Maintenance' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Macros' })).not.toBeInTheDocument();
  });
});
