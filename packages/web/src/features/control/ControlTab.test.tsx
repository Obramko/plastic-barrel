import { FakeClock } from '@plastic-barrel/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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

/** Shows the tab with a server that keeps every move, homing and motors off until `arrive`. */
function showMoving(
  options: {
    view?: PrinterView;
    /** What the printer takes, asked again on every poll. */
    now?: () => ControlView;
    answer?: { status: number; body?: unknown };
  } = {},
) {
  const { view = printer({ mode: 'manual' }), now = control, answer = { status: 204 } } = options;
  const waiting: Array<() => void> = [];
  const plain = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: ADMIN };
    if (path === `/api/printers/${ID}/control`) return { status: 200, body: now() };
    if (path === `/api/printers/${ID}/macros`) return { status: 200, body: [] };
    if (/\/(move|force-move|home|motors-off)$/.test(path)) return answer;
    if (method === 'POST' || method === 'PUT') return { status: 204 };
    return { status: 404 };
  });
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await plain(input, init);
      const path = plain.calls.at(-1)?.path ?? '';
      if (/\/(move|force-move|home|motors-off)$/.test(path)) {
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      return response;
    },
    { calls: plain.calls },
  );
  renderInApp(<ControlTab printer={view} />, { clock, fetch });
  return {
    fetch,
    arrive: () => {
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

const BUSY = Object.fromEntries(
  Object.keys(IDLE_ACTIONS).map((action) => [action, 'action_in_progress']),
) as ControlView['actions'];
const ANOTHER_ACTION = /^Another action is under way/;

describe('one motion at a time', () => {
  it('takes no second move until the first one ends', async () => {
    const user = userEvent.setup();
    const { fetch, arrive } = showMoving();
    const right = await screen.findByRole('button', { name: 'Move X by 10 mm' });
    const back = screen.getByRole('button', { name: 'Move Y by 10 mm' });
    const home = screen.getByRole('button', { name: 'Home all axes' });
    await user.click(right);
    expect(right).toHaveAttribute('data-pending', 'true');
    expect(right).toHaveFocus();
    expect(back).toBeDisabled();
    expect(home).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Motors off' })).toBeDisabled();
    await user.click(right);
    await user.click(back);
    await user.click(home);
    expect(sent(fetch, 'POST', `/api/printers/${ID}/move`)).toHaveLength(1);
    expect(sent(fetch, 'POST', `/api/printers/${ID}/home`)).toHaveLength(0);
    arrive();
    await waitFor(() => expect(back).toBeEnabled());
    await user.click(back);
    expect(sent(fetch, 'POST', `/api/printers/${ID}/move`)).toHaveLength(2);
    arrive();
    await waitFor(() => expect(right).toBeEnabled());
  });

  it('keeps the arrows waiting while the axes home', async () => {
    const user = userEvent.setup();
    const { arrive } = showMoving();
    const home = await screen.findByRole('button', { name: 'Home all axes' });
    await user.click(home);
    expect(home).toHaveAttribute('data-pending', 'true');
    expect(screen.getByRole('button', { name: 'Move X by 10 mm' })).toBeDisabled();
    arrive();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move X by 10 mm' })).toBeEnabled(),
    );
  });

  it('keeps the arrows waiting when a heater answers during a move', async () => {
    const user = userEvent.setup();
    const { fetch, arrive } = showMoving({ view: withHeaters(printer({ mode: 'manual' })) });
    await user.click(await screen.findByRole('button', { name: 'Move X by 10 mm' }));
    const polls = () => sent(fetch, 'GET', `/api/printers/${ID}/control`).length;
    const before = polls();
    await user.click(screen.getAllByRole('button', { name: 'Off' })[0] as HTMLElement);
    await waitFor(() => expect(polls()).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Move Y by 10 mm' })).toBeDisabled();
    arrive();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move Y by 10 mm' })).toBeEnabled(),
    );
  });

  it('gives the arrows back after a refused move', async () => {
    const user = userEvent.setup();
    const { arrive } = showMoving({
      answer: {
        status: 502,
        body: { code: 'command_failed', message: 'failed', error: 'Move out of range' },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Move X by 10 mm' }));
    arrive();
    expect(await screen.findByText('Move out of range')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Move Y by 10 mm' })).toBeEnabled(),
    );
  });

  it("says nothing about another action during a person's own short move", async () => {
    const user = userEvent.setup();
    let actions: ControlView['actions'] = IDLE_ACTIONS;
    const said: string[] = [];
    const watch = new MutationObserver(() => {
      if (screen.queryByText(ANOTHER_ACTION) !== null) said.push('said');
    });
    const { fetch, arrive } = showMoving({
      view: withHeaters(printer({ mode: 'manual' })),
      now: () => control({ actions }),
    });
    const right = await screen.findByRole('button', { name: 'Move X by 10 mm' });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    await user.click(right);
    actions = BUSY;
    // Any answer refreshes what the printer takes, here in the middle of the move.
    await user.click(screen.getAllByRole('button', { name: 'Off' })[0] as HTMLElement);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Switch heaters off' })).toBeDisabled(),
    );
    actions = IDLE_ACTIONS;
    const polls = sent(fetch, 'GET', `/api/printers/${ID}/control`).length;
    arrive();
    await waitFor(() => expect(right).not.toHaveAttribute('data-pending'));
    expect(sent(fetch, 'GET', `/api/printers/${ID}/control`).length).toBeGreaterThan(polls);
    expect(right).toBeEnabled();
    watch.disconnect();
    expect(said).toEqual([]);
  });

  it('says that another action is under way once an own move takes 15 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      let actions: ControlView['actions'] = IDLE_ACTIONS;
      const { arrive } = showMoving({ now: () => control({ actions }) });
      await user.click(await screen.findByRole('button', { name: 'Move X by 10 mm' }));
      actions = BUSY;
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(screen.queryByText(ANOTHER_ACTION)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(1_500));
      expect(screen.getByText(ANOTHER_ACTION)).toBeInTheDocument();
      actions = IDLE_ACTIONS;
      arrive();
      await waitFor(() => expect(screen.queryByText(ANOTHER_ACTION)).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  it("says at once that somebody else's action is under way", async () => {
    showMoving({ now: () => control({ actions: BUSY }) });
    expect(await screen.findByText(ANOTHER_ACTION)).toBeInTheDocument();
  });
});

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
