import { FakeClock } from '@plastic-barrel/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me, PrinterView } from '../../app/api.ts';
import { fakeFetch, me, printer, printing, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { ControlTab } from './ControlTab.tsx';
import type { ControlView } from './queries.ts';

const clock = new FakeClock(TEST_NOW);
const ID = printer().id;
const CONTROL = `/api/printers/${ID}/control`;
const FORCE = `/api/printers/${ID}/force-move`;

const PERSON = me({ permissions: [...me().permissions, 'printers.operate', 'printers.control'] });

type Camera = PrinterView['cameras'][number];

function camera(overrides: Partial<Camera> = {}): Camera {
  return {
    name: 'Whisker cam',
    enabled: true,
    service: 'mjpegstreamer',
    streamFormat: 'mjpeg',
    streamUrl: 'http://luna.local/webcam/?action=stream',
    snapshotUrl: 'http://luna.local/webcam/?action=snapshot',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
    ...overrides,
  };
}

const IDLE_ACTIONS: ControlView['actions'] = {
  set_heater: null,
  set_fan: null,
  cool_down: null,
  babystep: 'no_print',
  move: null,
  force_move: null,
  home: null,
  motors_off: null,
};

function control(overrides: Partial<ControlView> = {}): ControlView {
  return {
    actions: IDLE_ACTIONS,
    bindings: {
      load_filament: null,
      unload_filament: null,
      level: null,
      bed_mesh: null,
      screws_tilt: null,
      cold_pull: null,
    },
    spoolTempsC: { '0': 215 },
    spoolBedC: 60,
    unsavedZOffsetMm: 0,
    savePending: false,
    tools: 1,
    fans: [],
    autoFans: [],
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

function luna(overrides: Partial<PrinterView> = {}): PrinterView {
  const view = printer({ name: 'Luna', mode: 'manual', cameras: [camera()], ...overrides });
  return {
    ...view,
    snapshot: {
      ...view.snapshot,
      heaters: [
        { id: 'heater_bed', kind: 'bed', temperature: 22, target: 0, power: null, maxPower: 1 },
        { id: 'extruder', kind: 'extruder', temperature: 22, target: 0, power: null, maxPower: 1 },
      ],
    },
  };
}

interface Handle {
  change: (next: PrinterView) => void;
}

/** The tab of a printer whose state a test changes, as the event stream does. */
function Page({ first, kiosk, handle }: { first: PrinterView; kiosk: boolean; handle: Handle }) {
  const [shown, setShown] = useState(first);
  useEffect(() => {
    handle.change = (next) => act(() => setShown(next));
  }, [handle]);
  return <ControlTab printer={shown} kiosk={kiosk} />;
}

function show(
  view: PrinterView = luna(),
  options: { user?: Me; kiosk?: boolean; now?: () => ControlView | null; held?: boolean } = {},
) {
  const { user = PERSON, kiosk = false, now = control, held = false } = options;
  const state = {
    answer: { status: 204 } as { status: number; body?: unknown },
    /** Whether the network drops before the answer to a command arrives. */
    isLost: false,
  };
  const waiting: Array<() => void> = [];
  const plain = fakeFetch((method, path) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === CONTROL) {
      const body = now();
      return body === null ? { status: 500 } : { status: 200, body };
    }
    if (path.endsWith('/lights')) return { status: 200, body: [] };
    if (method === 'POST') return state.answer;
    return { status: 404 };
  });
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await plain(input, init);
      if (held && plain.calls.at(-1)?.method === 'POST') {
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
      if (state.isLost && plain.calls.at(-1)?.method === 'POST') throw new TypeError('network');
      return response;
    },
    { calls: plain.calls },
  );
  const handle: Handle = { change: () => {} };
  renderInApp(<Page first={view} kiosk={kiosk} handle={handle} />, { clock, fetch });
  return {
    fetch,
    state,
    change: (next: PrinterView) => handle.change(next),
    arrive: () => {
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

const OPEN = 'Move with camera…';

async function open(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: OPEN }));
  return within(await screen.findByRole('dialog', { name: 'Movement: Luna' }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the button Move with camera', () => {
  it('opens the dialog beside the camera', async () => {
    show();
    const dialog = await open();
    expect(dialog.getByRole('img', { name: 'Whisker cam' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Move X by 10 mm' })).toBeEnabled();
    expect(dialog.getByText('X 110.0 · Y 110.0 · Z 10.0')).toBeInTheDocument();
  });

  it.each<[string, Partial<PrinterView>, { user?: Me; kiosk?: boolean }]>([
    ['no camera', { cameras: [] }, {}],
    ['a camera that is off', { cameras: [camera({ enabled: false })] }, {}],
    ['a hidden camera', { hiddenCameras: ['Whisker cam'] }, {}],
    ['a camera with no address', { cameras: [camera({ streamUrl: null, snapshotUrl: null })] }, {}],
    [
      'a person who may only stop and switch motors off',
      {},
      { user: me({ permissions: [...me().permissions, 'printers.operate'] }) },
    ],
    ['a kiosk', {}, { kiosk: true }],
  ])('is absent with %s', async (_, view, options) => {
    show(luna(view), options);
    await screen.findByRole('region', { name: 'Movement' });
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
  });
});

describe('the dialog that moves a printer by its camera', () => {
  it('has the emergency stop in its head', async () => {
    show();
    const dialog = await open();
    expect(dialog.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
  });

  it('opens during a print, with the arrows greyed and the reason', async () => {
    const view = printing();
    show(luna({ snapshot: view.snapshot, state: view.state }), {
      now: () => control({ actions: { ...IDLE_ACTIONS, move: 'printing', home: 'printing' } }),
    });
    const dialog = await open();
    expect(dialog.getByRole('button', { name: 'Move X by 10 mm' })).toBeDisabled();
    expect(dialog.getByText(/^Printing: moves are not available/)).toBeInTheDocument();
  });

  it('says that the first action switches a printer in auto to manual', async () => {
    const { change } = show(luna({ mode: 'auto' }));
    const dialog = await open();
    const note = 'In auto: the first action switches it to manual';
    expect(dialog.getByText(note)).toBeInTheDocument();
    change(luna({ mode: 'manual' }));
    expect(dialog.queryByText(note)).toBeNull();
  });

  it('stays open on what it knew when a poll fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let fails = false;
    show(luna(), { now: () => (fails ? null : control()) });
    const dialog = await open(user);
    fails = true;
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await screen.findByText('Could not load what the printer takes.')).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Move X by 10 mm' })).toBeInTheDocument();
  });

  it('stays open without a picture when its camera is hidden', async () => {
    const { change } = show();
    const dialog = await open();
    change(luna({ hiddenCameras: ['Whisker cam'] }));
    expect(dialog.queryByRole('img', { name: 'Whisker cam' })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Emergency stop' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Move X by 10 mm' })).toBeEnabled();
  });

  it('keeps the heat folded behind the temperatures', async () => {
    const user = userEvent.setup();
    show();
    const dialog = await open(user);
    const line = dialog.getByText('bed 22 °C, nozzle 22 °C');
    const set = dialog.getAllByText('Set')[0] as HTMLElement;
    expect(set).not.toBeVisible();
    await user.click(line);
    expect(set).toBeVisible();
  });

  it('starts at 10 mm with forced moves off each time', async () => {
    const user = userEvent.setup();
    show();
    let dialog = await open(user);
    await user.click(dialog.getByRole('radio', { name: '1' }));
    await user.click(dialog.getByRole('switch', { name: /^Forced moves/ }));
    await user.click(await screen.findByRole('button', { name: 'Turn on' }));
    expect(await dialog.findByRole('button', { name: 'Force X by 1 mm' })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Close' }));
    dialog = await open(user);
    expect(dialog.getByRole('button', { name: 'Move X by 10 mm' })).toBeInTheDocument();
  });

  it('plays the camera chosen of several', async () => {
    const user = userEvent.setup();
    show(luna({ cameras: [camera(), camera({ name: 'Paw cam' })] }));
    const dialog = await open(user);
    expect(dialog.getAllByRole('img').map((image) => image.getAttribute('alt'))).toEqual([
      'Whisker cam',
    ]);
    await user.click(dialog.getByRole('radio', { name: 'Paw cam' }));
    expect(dialog.getAllByRole('img').map((image) => image.getAttribute('alt'))).toEqual([
      'Paw cam',
    ]);
  });

  it('loads a snapshot again a second after the last one arrived', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show(luna({ cameras: [camera({ streamUrl: null })] }));
    const dialog = await open(user);
    const image = dialog.getByRole('img', { name: 'Whisker cam' });
    const first = image.getAttribute('src');
    // On a slow link the picture is still on its way: asking again would drop it.
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(image.getAttribute('src')).toBe(first);
    fireEvent.load(image);
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    const second = image.getAttribute('src');
    expect(second).not.toBe(first);
    fireEvent.error(image);
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    expect(image.getAttribute('src')).not.toBe(second);
  });

  it('asks again for a snapshot that never arrives', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    show(luna({ cameras: [camera({ streamUrl: null })] }));
    const dialog = await open(user);
    const image = dialog.getByRole('img', { name: 'Whisker cam' });
    const first = image.getAttribute('src');
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(image.getAttribute('src')).not.toBe(first);
  });

  it('says that the printer may have moved when the answer to a move is lost', async () => {
    const user = userEvent.setup();
    const { state } = show();
    const dialog = await open(user);
    state.isLost = true;
    await user.click(dialog.getByRole('button', { name: 'Move X by 10 mm' }));
    expect(
      await dialog.findByText(
        'No answer came, but the printer may have moved. Check before you press again.',
      ),
    ).toBeInTheDocument();
    expect(dialog.queryByText(/Try again in a moment/)).toBeNull();
  });

  it.each<
    [string, (state: { isLost: boolean; answer: { status: number; body?: unknown } }) => void]
  >([
    [
      'the network drops',
      (state) => {
        state.isLost = true;
      },
    ],
    [
      'a proxy gives up',
      (state) => {
        state.answer = { status: 504 };
      },
    ],
  ])('no longer knows how far forced moves went when %s, until homing', async (_, lose) => {
    const user = userEvent.setup();
    const { state } = show();
    const dialog = await open(user);
    await user.click(dialog.getByRole('switch', { name: /^Forced moves/ }));
    await user.click(await screen.findByRole('button', { name: 'Turn on' }));
    const up = await dialog.findByRole('button', { name: 'Force Z by 10 mm' });
    await user.click(up);
    expect(await dialog.findByText('By force: Z +10 mm')).toBeInTheDocument();
    lose(state);
    await user.click(up);
    expect(await dialog.findByText('By force: distance unknown')).toBeInTheDocument();
    state.isLost = false;
    state.answer = { status: 204 };
    await waitFor(() => expect(up).toBeEnabled());
    await user.click(up);
    await waitFor(() => expect(dialog.queryByText(/^No answer came/)).toBeNull());
    await waitFor(() => expect(up).toBeEnabled());
    expect(dialog.getByText('By force: distance unknown')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Home all axes' }));
    expect(await dialog.findByText('X 110.0 · Y 110.0 · Z 10.0')).toBeInTheDocument();
  });

  it('says why the last motion failed, not an earlier one', async () => {
    const user = userEvent.setup();
    const { state } = show();
    const dialog = await open(user);
    const refuse = (error: string) => {
      state.answer = { status: 502, body: { code: 'command_failed', message: 'failed', error } };
    };
    refuse('Must home axis first');
    await user.click(dialog.getByRole('button', { name: 'Move X by 10 mm' }));
    expect(await dialog.findByText('Must home axis first')).toBeInTheDocument();
    refuse('Probe asleep');
    const home = dialog.getByRole('button', { name: 'Home all axes' });
    await waitFor(() => expect(home).toBeEnabled());
    await user.click(home);
    expect(await dialog.findByText('Probe asleep')).toBeInTheDocument();
    expect(dialog.queryByText('Must home axis first')).toBeNull();
    state.answer = { status: 204 };
    await waitFor(() => expect(home).toBeEnabled());
    await user.click(home);
    await waitFor(() => expect(dialog.queryByText('Probe asleep')).toBeNull());
  });

  it('shows how far forced moves went in place of the position', async () => {
    const user = userEvent.setup();
    const { fetch, state } = show();
    const dialog = await open(user);
    await user.click(dialog.getByRole('switch', { name: /^Forced moves/ }));
    await user.click(await screen.findByRole('button', { name: 'Turn on' }));
    const up = await dialog.findByRole('button', { name: 'Force Z by 10 mm' });
    await user.click(up);
    expect(await dialog.findByText('By force: Z +10 mm')).toBeInTheDocument();
    expect(dialog.queryByText(/^X 110/)).toBeNull();
    await user.click(up);
    expect(await dialog.findByText('By force: Z +20 mm')).toBeInTheDocument();

    state.answer = {
      status: 502,
      body: { code: 'command_failed', message: 'failed', error: 'Stepper asleep' },
    };
    await user.click(up);
    expect(await dialog.findByText('Stepper asleep')).toBeInTheDocument();
    expect(dialog.getByText('By force: Z +20 mm')).toBeInTheDocument();
    expect(fetch.calls.filter(({ path }) => path === FORCE)).toHaveLength(3);

    state.answer = { status: 204 };
    await waitFor(() => expect(up).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: 'Force X by -10 mm' }));
    expect(await dialog.findByText('By force: X -10 mm, Z +20 mm')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Home all axes' }));
    expect(await dialog.findByText('X 110.0 · Y 110.0 · Z 10.0')).toBeInTheDocument();
    expect(dialog.queryByText(/^By force/)).toBeNull();
  });

  it('shows the position again once somebody homed the axes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let homed = false;
    show(luna(), {
      now: () => (homed ? control() : control({ position: null, homedAxes: '' })),
    });
    const dialog = await open(user);
    await user.click(dialog.getByRole('switch', { name: /^Forced moves/ }));
    await user.click(await screen.findByRole('button', { name: 'Turn on' }));
    await user.click(await dialog.findByRole('button', { name: 'Force Z by 10 mm' }));
    expect(await dialog.findByText('By force: Z +10 mm')).toBeInTheDocument();
    homed = true;
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await dialog.findByText('X 110.0 · Y 110.0 · Z 10.0')).toBeInTheDocument();
  });

  it('leaves the arrows of the tab waiting when it closes during a move', async () => {
    const user = userEvent.setup();
    const { arrive } = show(luna(), { held: true });
    const dialog = await open(user);
    await user.click(dialog.getByRole('button', { name: 'Move X by 10 mm' }));
    await user.click(dialog.getByRole('button', { name: 'Close' }));
    const forward = await screen.findByRole('button', { name: 'Move Y by 10 mm' });
    expect(forward).toBeDisabled();
    arrive();
    await waitFor(() => expect(forward).toBeEnabled());
  });

  it('says under the arrows that another action is under way', async () => {
    const busy = Object.fromEntries(
      Object.keys(IDLE_ACTIONS).map((action) => [action, 'action_in_progress']),
    ) as ControlView['actions'];
    show(luna(), { now: () => control({ actions: busy }) });
    const dialog = await open();
    expect(dialog.getByText(/^Another action is under way/)).toBeInTheDocument();
  });
});
