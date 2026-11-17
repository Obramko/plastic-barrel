import { DEFAULT_SETTINGS, FakeClock } from '@plastic-barrel/core';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App.tsx';
import type { Me, PrinterView } from '../../app/api.ts';
import {
  cell,
  fakeFetch,
  me,
  place,
  pressWhenEnabled,
  printer,
  printing,
  printRun,
  TEST_NOW,
  visitResponse,
} from '../../test/fixtures.ts';

const clock = new FakeClock(TEST_NOW);

class FakeSocket {
  static last: FakeSocket | null = null;
  onopen = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose = null;
  constructor() {
    FakeSocket.last = this;
  }
  close() {}
  send(message: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

type Camera = PrinterView['cameras'][number];

function camera(name: string): Camera {
  return {
    name,
    enabled: true,
    service: 'mjpegstreamer',
    streamFormat: 'mjpeg',
    streamUrl: `http://cat.local/${name}/stream`,
    snapshotUrl: `http://cat.local/${name}/snapshot`,
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
  };
}

const WINDOW_RACK = '00000000-0000-4000-8000-0000000000c2';
const catTower = place({ rows: 2, columns: 2 });
const windowRack = place({ id: WINDOW_RACK, name: 'Window rack', rows: 1, columns: 2, sort: 1 });
const inRack = (column: number) => ({ id: WINDOW_RACK, name: 'Window rack', row: 0, column });
const id = (n: number) => `00000000-0000-4000-8000-00000000004${n}`;

const mittens = printer({ id: id(1), name: 'Mittens', tags: [], cameras: [camera('Frame')] });
const whiskers = printing({
  id: id(2),
  name: 'Whiskers',
  place: cell(0, 1),
  tags: ['tall'],
  cameras: [camera('Frame'), camera('Toolhead')],
});
const fluffy = printer({
  id: id(3),
  name: 'Fluffy',
  place: cell(1, 0),
  tags: [],
  cameras: [camera('Frame')],
});
const tigger = printer({
  id: id(4),
  name: 'Tigger',
  place: inRack(0),
  tags: ['tall'],
  cameras: [camera('Frame')],
});
const snowball = printer({ id: id(5), name: 'Snowball', place: inRack(1), tags: [] });
const socks = printer({
  id: id(6),
  name: 'Socks',
  place: null,
  tags: [],
  cameras: [camera('Frame')],
});
const farm = [socks, snowball, tigger, fluffy, whiskers, mittens];

interface ServeOptions {
  user?: Me;
  printers?: PrinterView[];
  settings?: Record<string, unknown>;
  hold?: unknown;
  actionsFail?: boolean;
  /** Answers first; null leaves the request to the rest. */
  route?: (
    method: string,
    path: string,
    body: unknown,
  ) => { status: number; body?: unknown } | null;
}

function serve(options: ServeOptions = {}) {
  let printers = options.printers ?? farm;
  const replaced = (ids: string[], change: Partial<PrinterView>) => {
    printers = printers.map((view) => (ids.includes(view.id) ? { ...view, ...change } : view));
    return { status: 200, body: printers.filter((view) => ids.includes(view.id)) };
  };
  return fakeFetch((method, path, body) => {
    const routed = options.route?.(method, path, body);
    if (routed != null) return routed;
    if (path === '/api/auth/me') return { status: 200, body: options.user ?? me() };
    if (path === '/api/settings') {
      const effective = { ...DEFAULT_SETTINGS, ...options.settings };
      return { status: 200, body: { farm: DEFAULT_SETTINGS, mine: {}, effective } };
    }
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: printers };
    if (path === '/api/places') return { status: 200, body: [catTower, windowRack] };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/hold' && options.hold !== undefined) {
      return { status: 200, body: options.hold };
    }
    if (path === '/api/printers/needs-check/clear') {
      if (options.actionsFail === true) return { status: 500, body: { error: 'Boom' } };
      return replaced((body as { ids: string[] }).ids, { needsCheck: null });
    }
    if (path === '/api/printers/plate-cleared') {
      if (options.actionsFail === true) return { status: 409, body: { error: 'Boom' } };
      const ids = (body as { printers: Array<{ id: string }> }).printers.map(({ id }) => id);
      const cleared = replaced(ids, { state: 'idle', waitingSince: null });
      return { status: 200, body: { printers: cleared.body, repeats: [] } };
    }
    // The runs the plates wait on: none, so a clear names no run.
    if (path === '/api/print-runs') return { status: 200, body: [] };
    return { status: 404, body: { error: 'Not found' } };
  });
}

function open(path: string, options: ServeOptions = {}) {
  const history = createMemoryHistory({ initialEntries: ['/settings', path], initialIndex: 1 });
  const fetch = serve(options);
  render(<App fetch={fetch} clock={clock} history={history} />);
  return { history, fetch };
}

const shown = (name: string) => screen.findByRole('heading', { level: 1, name });

function stubPhone() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  vi.stubGlobal('WebSocket', FakeSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fullscreenEnabled');
  Reflect.deleteProperty(document.documentElement, 'requestFullscreen');
});

describe('the walk-through screen', () => {
  it('shows the printer in the address with its state, file and place', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    expect(await screen.findByText('Cat tower · A2 · 2 of 6')).toBeInTheDocument();
    expect(screen.getByText('Printing')).toBeInTheDocument();
    expect(screen.getByText('laser-mouse_x6.gcode')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open printer' })).toBeInTheDocument();
  });

  it('shows the plate and file of a start under way, not the file Klipper still reports', async () => {
    const heating = printer({ ...mittens, state: 'heating' });
    heating.snapshot.job = {
      ...heating.snapshot.job,
      state: 'complete',
      filename: 'cat-wand-caps.gcode',
      thumbnail: { modifiedS: 1 },
    };
    const run = printRun({
      printerId: heating.id,
      state: 'preheating',
      versionId: 'version-body',
      plate: { id: 'plate-body', name: 'Cat wand body', versionNumber: 3 },
      path: 'cat-wand-body.gcode',
    });
    open(`/walk?printer=${heating.id}`, {
      printers: [heating],
      route: (_method, path) => (path === '/api/print-runs' ? { status: 200, body: [run] } : null),
    });
    await shown('Mittens');
    expect(await screen.findByText('cat-wand-body.gcode')).toBeInTheDocument();
    expect(screen.getByText('Cat wand body')).toBeInTheDocument();
    expect(screen.queryByText('cat-wand-caps.gcode')).toBeNull();
    const picture = document.querySelector('img[src*="thumbnail"]');
    expect(picture?.getAttribute('src')).toBe('/api/plate-versions/version-body/files/thumbnail');
  });

  it('has no sidebar and no bottom navigation', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    expect(screen.queryByRole('complementary', { name: 'Main menu' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
  });

  it('next and previous move through the list and wrap', async () => {
    open(`/walk?printer=${socks.id}`);
    const user = userEvent.setup();
    await shown('Socks');
    await user.click(await screen.findByRole('button', { name: 'Next printer: Mittens' }));
    await shown('Mittens');
    await user.click(await screen.findByRole('button', { name: 'Previous printer: Socks' }));
    await shown('Socks');
  });

  it('keeps the focus on the button that moved', async () => {
    open(`/walk?printer=${mittens.id}`);
    const user = userEvent.setup();
    await shown('Mittens');
    await user.click(await screen.findByRole('button', { name: 'Next printer: Whiskers' }));
    await shown('Whiskers');
    expect(screen.getByRole('button', { name: 'Next printer: Fluffy' })).toHaveFocus();
  });

  it('moving replaces the address', async () => {
    const { history } = open(`/walk?printer=${mittens.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Next printer: Whiskers' }));
    await shown('Whiskers');
    await user.click(await screen.findByRole('button', { name: 'Next printer: Fluffy' }));
    await shown('Fluffy');
    expect(history.location.search).toContain(fluffy.id);
    history.back();
    await waitFor(() => expect(history.location.pathname).toBe('/settings'));
  });

  it('the arrow keys move and Esc closes', async () => {
    const { history } = open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await shown('Fluffy');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });

  it('moving keeps one emergency stop on the screen', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await shown('Fluffy');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Emergency stop' })).toHaveLength(1),
    );
  });

  it('a shut-down printer’s slide restarts it', async () => {
    const stopped = { ...mittens, snapshot: { ...mittens.snapshot, klippy: 'shutdown' as const } };
    const path = `/api/printers/${stopped.id}/restart`;
    const { fetch } = open(`/walk?printer=${stopped.id}`, {
      printers: [stopped, fluffy],
      route: (method, url) => (method === 'POST' && url === path ? { status: 204 } : null),
    });
    await shown('Mittens');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Restart firmware' }));
    expect(screen.queryByRole('button', { name: 'Emergency stop' })).not.toBeInTheDocument();
    const dialog = await screen.findByRole('dialog', { name: 'Restart firmware on Mittens?' });
    await user.click(within(dialog).getByRole('button', { name: 'Restart firmware' }));
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.path === path)).toEqual([
        { method: 'POST', path, body: { kind: 'firmware' } },
      ]),
    );
  });

  it('a swipe moves also when the printers arrive after the screen opened', async () => {
    stubPhone();
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    const picture = await screen.findByRole('img', { name: 'Frame' });
    const finger = (type: string, clientX: number) => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { pointerId: 1, pointerType: 'touch', clientX, clientY: 100 });
      fireEvent(picture, event);
    };
    finger('pointerdown', 300);
    finger('pointerup', 200);
    await shown('Fluffy');
  });

  it('leaves the keys alone while a modifier is held', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('heading', { level: 1, name: 'Whiskers' })).toBeInTheDocument();
  });

  it('the arrow keys on the camera switch change the camera, not the printer', async () => {
    open(`/walk?printer=${whiskers.id}`);
    const user = userEvent.setup();
    await shown('Whiskers');
    await user.click(await screen.findByRole('radio', { name: 'Frame' }));
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('img', { name: 'Toolhead' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Whiskers' })).toBeInTheDocument();
  });

  it('Esc closes from the camera switch too', async () => {
    const { history } = open(`/walk?printer=${whiskers.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Frame' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(history.location.pathname).toBe('/'));
  });

  it('Close goes back to the printer page that opened it', async () => {
    const { history } = open(`/walk?printer=${tigger.id}&back=${fluffy.id}&tag=tall`);
    const user = userEvent.setup();
    await shown('Tigger');
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    await waitFor(() => expect(history.location.pathname).toBe(`/printers/${fluffy.id}`));
    expect(history.location.search).toBe('?tag=tall');
  });

  it('the tag narrows the walk', async () => {
    open('/walk?tag=tall');
    const user = userEvent.setup();
    await shown('Whiskers');
    await user.click(await screen.findByRole('button', { name: 'Next printer: Tigger' }));
    await shown('Tigger');
    await user.click(await screen.findByRole('button', { name: 'Next printer: Whiskers' }));
    await shown('Whiskers');
  });

  it('a printer outside the list starts the walk at the first', async () => {
    const { history } = open('/walk?printer=the-cat-that-left');
    await shown('Mittens');
    await waitFor(() => expect(history.location.search).toContain(mittens.id));
  });

  it('a printer that leaves the list hands over to the one after it', async () => {
    const printers = [...farm];
    open(`/walk?printer=${whiskers.id}`, { printers });
    await shown('Whiskers');
    printers.splice(printers.indexOf(whiskers), 1);
    act(() => FakeSocket.last?.send({ type: 'printer_removed', printerId: whiskers.id }));
    await shown('Fluffy');
  });

  it('says so when no printer is left', async () => {
    const printers = [whiskers];
    open(`/walk?printer=${whiskers.id}`, { printers });
    await shown('Whiskers');
    printers.pop();
    act(() => FakeSocket.last?.send({ type: 'printer_removed', printerId: whiskers.id }));
    expect(await screen.findByText('No printers to show')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('a printer without a camera says so', async () => {
    open(`/walk?printer=${snowball.id}`);
    await shown('Snowball');
    expect(await screen.findByText('This printer has no camera')).toBeInTheDocument();
  });

  it('several cameras show one at a time', async () => {
    open(`/walk?printer=${whiskers.id}`);
    const user = userEvent.setup();
    expect(await screen.findByRole('img', { name: 'Frame' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Toolhead' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Toolhead' }));
    expect(await screen.findByRole('img', { name: 'Toolhead' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Frame' })).toBeNull();
  });

  it('the first camera is back when the walk comes to another printer', async () => {
    open(`/walk?printer=${whiskers.id}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Toolhead' }));
    await user.click(screen.getByRole('button', { name: 'Next printer: Fluffy' }));
    await shown('Fluffy');
    await user.click(await screen.findByRole('button', { name: 'Previous printer: Whiskers' }));
    await shown('Whiskers');
    expect(await screen.findByRole('img', { name: 'Frame' })).toBeInTheDocument();
  });

  it('the buttons sit where the setting says on a computer', async () => {
    open(`/walk?printer=${mittens.id}`, { settings: { walkButtonsComputer: 'above' } });
    const nav = await screen.findByRole('navigation', { name: 'Other printers' });
    const picture = await screen.findByRole('img', { name: 'Frame' });
    expect(nav.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the buttons beside the camera are no navigation of their own', async () => {
    open(`/walk?printer=${mittens.id}`);
    expect(
      await screen.findByRole('button', { name: 'Previous printer: Socks' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Other printers' })).toBeNull();
  });

  it('the buttons come after the body on a phone by default', async () => {
    stubPhone();
    open(`/walk?printer=${mittens.id}`);
    const nav = await screen.findByRole('navigation', { name: 'Other printers' });
    const picture = await screen.findByRole('img', { name: 'Frame' });
    expect(nav.compareDocumentPosition(picture) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('a list of one printer shows no previous or next', async () => {
    open(`/walk?printer=${whiskers.id}`, { printers: [whiskers] });
    await shown('Whiskers');
    expect(screen.queryByRole('button', { name: /printer:/ })).toBeNull();
  });

  it('offers no full screen where the browser has none', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', { value: false, configurable: true });
    open(`/walk?printer=${mittens.id}`);
    await shown('Mittens');
    expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
  });

  it('asks the browser for full screen', async () => {
    const requestFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      value: requestFullscreen,
      configurable: true,
    });
    open(`/walk?printer=${mittens.id}`);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Full screen' }));
    expect(requestFullscreen).toHaveBeenCalledOnce();
  });

  it('offers no full screen on a phone', async () => {
    stubPhone();
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    open(`/walk?printer=${mittens.id}`);
    await shown('Mittens');
    expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
  });

  it('the dashboard opens it with its tag', async () => {
    const { history } = open('/?tag=tall');
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Walk-through' }));
    await waitFor(() => expect(history.location.pathname).toBe('/walk'));
    await shown('Whiskers');
    expect(history.location.search).toContain('tag=tall');
  });

  it('the printer page opens it at that printer', async () => {
    const { history } = open(`/printers/${fluffy.id}`);
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Walk-through' }));
    await shown('Fluffy');
    expect(history.location.pathname).toBe('/walk');
    expect(history.location.search).toContain(`printer=${fluffy.id}`);
    expect(history.location.search).toContain(`back=${fluffy.id}`);
  });

  it('a printer outside the tag opens the whole farm, as its page walks it', async () => {
    const { history } = open(`/printers/${fluffy.id}?tag=tall`);
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Walk-through' }));
    await shown('Fluffy');
    expect(history.location.search).not.toContain('tag=tall');
  });

  it('asks a person without printers.view to get access', async () => {
    open('/walk', { user: me({ permissions: ['tokens.own'] }) });
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading the printers…' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Mittens' })).toBeNull();
  });

  it('reads in Ukrainian', async () => {
    open(`/walk?printer=${snowball.id}`, { settings: { language: 'uk' } });
    expect(await screen.findByText('У цього принтера немає камери')).toBeInTheDocument();
    expect(await screen.findByText('Window rack · 2 · 5 з 6')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Відкрити принтер' })).toBeInTheDocument();
  });
});

describe('actions on a slide', () => {
  const waiting = {
    ...fluffy,
    state: 'awaiting_clear' as const,
    waitingSince: TEST_NOW.toISOString(),
  };
  const unchecked = { ...fluffy, needsCheck: { reason: 'print_failed' } };
  const others = farm.filter((view) => view.id !== fluffy.id);
  const viewer = me({ roles: ['viewer'], permissions: ['printers.view'] });

  it('"Cleared" clears the plate without leaving the screen', async () => {
    const { fetch, history } = open(`/walk?printer=${fluffy.id}`, {
      printers: [...others, waiting],
    });
    await pressWhenEnabled(
      userEvent.setup(),
      await screen.findByRole('button', { name: 'Cleared' }),
    );
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers/plate-cleared',
        body: { printers: [{ id: fluffy.id }] },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cleared' })).toBeNull());
    expect(history.location.pathname).toBe('/walk');
    expect(screen.getByRole('heading', { level: 1, name: 'Fluffy' })).toBeInTheDocument();
  });

  it('"Checked" marks the printer as checked', async () => {
    const { fetch } = open(`/walk?printer=${fluffy.id}`, { printers: [...others, unchecked] });
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Checked, ready to run' }));
    await waitFor(() =>
      expect(fetch.calls).toContainEqual({
        method: 'POST',
        path: '/api/printers/needs-check/clear',
        body: { ids: [fluffy.id] },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Checked, ready to run' })).toBeNull(),
    );
  });

  it('shows both when the printer waits for both, the check first', async () => {
    const both = { ...waiting, needsCheck: { reason: 'print_cancelled' } };
    open(`/walk?printer=${fluffy.id}`, { printers: [...others, both] });
    const checked = await screen.findByRole('button', { name: 'Checked, ready to run' });
    const cleared = screen.getByRole('button', { name: 'Cleared' });
    expect(
      checked.compareDocumentPosition(cleared) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('a printer with nothing to confirm shows no buttons', async () => {
    open(`/walk?printer=${fluffy.id}`);
    await shown('Fluffy');
    expect(screen.queryByRole('button', { name: 'Cleared' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Checked, ready to run' })).toBeNull();
  });

  it('a person who may not operate gets no buttons', async () => {
    const both = { ...waiting, needsCheck: { reason: 'print_cancelled' } };
    open(`/walk?printer=${fluffy.id}`, { user: viewer, printers: [...others, both] });
    await shown('Fluffy');
    await screen.findByText('Print cancelled');
    expect(screen.queryByRole('button', { name: 'Cleared' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Checked, ready to run' })).toBeNull();
  });

  it('"Print" opens the start for the printer on screen, and the arrows stay put', async () => {
    const printerOperator = me({ permissions: ['printers.view', 'prints.start'] });
    const { history } = open(`/walk?printer=${fluffy.id}`, {
      user: printerOperator,
      route: (_method, path) =>
        path === `/api/printers/${fluffy.id}/plates`
          ? { status: 200, body: { printable: [], hurdles: [], refusals: [] } }
          : null,
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Print' }));
    await screen.findByRole('dialog', { name: /Fluffy/ });
    const before = history.location.search;
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(history.location.search).toBe(before);
  });

  const job = (state: 'printing' | 'paused') => ({
    ...fluffy,
    state,
    snapshot: { ...fluffy.snapshot, job: { ...fluffy.snapshot.job, state } },
  });

  it.each([
    ['printing', job('printing')],
    ['paused', job('paused')],
    ['off line', { ...fluffy, state: 'offline' as const }],
  ])('a printer %s shows no "Print"', async (_name, busy) => {
    open(`/walk?printer=${fluffy.id}`, {
      user: me({ permissions: ['printers.view', 'prints.start'] }),
      printers: [...others, busy],
    });
    await shown('Fluffy');
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
  });

  it('a person who may not start prints gets no "Print"', async () => {
    open(`/walk?printer=${fluffy.id}`);
    await shown('Fluffy');
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
  });

  it('says so when the server does not take it', async () => {
    open(`/walk?printer=${fluffy.id}`, { printers: [...others, waiting], actionsFail: true });
    await pressWhenEnabled(
      userEvent.setup(),
      await screen.findByRole('button', { name: 'Cleared' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not mark the plate as cleared. Try again.',
    );
  });

  it('a failed action does not follow the walk to the next printer', async () => {
    open(`/walk?printer=${fluffy.id}`, { printers: [...others, waiting], actionsFail: true });
    const user = userEvent.setup();
    await pressWhenEnabled(user, await screen.findByRole('button', { name: 'Cleared' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Next printer: Tigger' }));
    await shown('Tigger');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a clearing hold on the walk-through', () => {
  const waiting = { ...fluffy, state: 'awaiting_clear' as const };
  const hold = { note: 'Visitors', endsAt: null, setBy: 'tom', announce: false };

  it('asks before recording a cleared plate', async () => {
    const { fetch } = open(`/walk?printer=${fluffy.id}`, {
      printers: [...farm.filter((view) => view.id !== fluffy.id), waiting],
      hold: { hold },
    });
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Cleared' });
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/hold')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await pressWhenEnabled(user, screen.getByRole('button', { name: 'Cleared' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(fetch.calls.some((call) => call.path === '/api/printers/plate-cleared')).toBe(false);
  });
});

describe('a person on the walk-through', () => {
  it('sees why a printer needs them', async () => {
    const stopped = { ...fluffy, needsCheck: { reason: 'print_failed' } };
    open(`/walk?printer=${fluffy.id}`, {
      printers: [...farm.filter((view) => view.id !== fluffy.id), stopped],
    });
    expect(await screen.findByText('Print failed')).toBeInTheDocument();
    const heading = await shown('Fluffy');
    expect(within(heading.closest('main') as HTMLElement).getByText('Needs a check')).toBeVisible();
  });
});

describe('slideshow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1000));
  const onScreen = () => screen.getByRole('heading', { level: 1, hidden: true }).textContent;
  const bar = () => document.querySelector('[data-countdown]');

  async function play() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Play' }));
    return user;
  }

  it('starts paused and plays on "Play"', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    pass(30);
    expect(onScreen()).toBe('Whiskers');
    await play();
    pass(10);
    await shown('Fluffy');
  });

  it('uses the person’s interval', async () => {
    open(`/walk?printer=${whiskers.id}`, { settings: { walkIntervalS: 5 } });
    await shown('Whiskers');
    await play();
    pass(5);
    await shown('Fluffy');
  });

  it('a key or a press restarts the countdown without stopping', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    await play();
    pass(7);
    fireEvent.pointerDown(window);
    pass(9);
    expect(onScreen()).toBe('Whiskers');
    pass(1);
    await shown('Fluffy');
  });

  it('a move by hand restarts the countdown', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    await play();
    pass(7);
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await shown('Fluffy');
    pass(9);
    expect(onScreen()).toBe('Fluffy');
    pass(1);
    await shown('Tigger');
  });

  it('switching the camera restarts the countdown', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    const user = await play();
    pass(7);
    await user.click(await screen.findByRole('radio', { name: 'Toolhead' }));
    pass(9);
    expect(onScreen()).toBe('Whiskers');
  });

  it('"Pause" stops it', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    const user = await play();
    await user.click(await screen.findByRole('button', { name: 'Pause' }));
    pass(30);
    expect(onScreen()).toBe('Whiskers');
  });

  it('shows a bar while it plays', async () => {
    open(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    expect(bar()).toBeNull();
    const user = await play();
    expect(bar()).not.toBeNull();
    expect(bar()).toHaveAttribute('aria-hidden', 'true');
    await user.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(bar()).toBeNull();
  });

  it('waits while a hold’s question is open on the slide', async () => {
    const waiting = { ...fluffy, state: 'awaiting_clear' as const };
    const { fetch } = open(`/walk?printer=${fluffy.id}`, {
      printers: [...farm.filter((view) => view.id !== fluffy.id), waiting],
      hold: { hold: { note: 'Visitors', endsAt: null, setBy: 'tom', announce: false } },
    });
    await shown('Fluffy');
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/hold')).toBe(true));
    pass(1);
    const user = await play();
    await pressWhenEnabled(user, await screen.findByRole('button', { name: 'Cleared' }));
    await screen.findByRole('dialog');
    pass(30);
    expect(onScreen()).toBe('Fluffy');
  });

  it('goes on when the hold’s question goes away by itself', async () => {
    const waiting = { ...fluffy, state: 'awaiting_clear' as const };
    const { fetch } = open(`/walk?printer=${fluffy.id}`, {
      printers: [...farm.filter((view) => view.id !== fluffy.id), waiting],
      hold: { hold: { note: 'Visitors', endsAt: null, setBy: 'tom', announce: false } },
    });
    await shown('Fluffy');
    await waitFor(() => expect(fetch.calls.some((call) => call.path === '/api/hold')).toBe(true));
    pass(1);
    const user = await play();
    await pressWhenEnabled(user, await screen.findByRole('button', { name: 'Cleared' }));
    await screen.findByRole('dialog');
    act(() => FakeSocket.last?.send({ type: 'printer', printer: fluffy }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(bar()).not.toBeNull());
    pass(10);
    await shown('Tigger');
  });

  it('on a phone the button is named "Start the slideshow"', async () => {
    stubPhone();
    open(`/walk?printer=${whiskers.id}`);
    expect(await screen.findByRole('button', { name: 'Start the slideshow' })).toBeInTheDocument();
  });

  it('reads in Ukrainian', async () => {
    open(`/walk?printer=${whiskers.id}`, { settings: { language: 'uk' } });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByRole('button', { name: 'Автопоказ' }));
    expect(await screen.findByRole('button', { name: 'Пауза' })).toBeInTheDocument();
  });
});

describe('light on the neighbours', () => {
  const lit = farm.map((view) =>
    view.id === snowball.id ? { ...view, cameras: [camera('Frame')] } : view,
  );

  function light(printerId: string) {
    return {
      id: `${printerId}:Frame`,
      name: 'Frame',
      kind: 'klipper_led',
      shared: false,
      printerIds: [printerId],
      cameras: [],
      mode: 'auto',
      level: null,
      on: false,
      health: 'ok',
      note: null,
      supportsBrightness: true,
      supportsColour: true,
    };
  }

  const looker = me({ permissions: ['printers.view', 'lights.use'] });

  function serveLights(options: ServeOptions & { idleLimitS?: number } = {}) {
    const held = new Map<string, string>();
    let count = 0;
    const fetch = serve({
      printers: lit,
      user: looker,
      ...options,
      route(method, path, body) {
        const lights = /^\/api\/printers\/([^/]+)\/lights$/.exec(path);
        if (lights !== null) return { status: 200, body: [light(lights[1] as string)] };
        if (method === 'POST' && path === '/api/camera-leases') {
          count += 1;
          const lease = `lease-${count}`;
          held.set(lease, (body as { printerId: string }).printerId);
          return {
            status: 201,
            body: { id: lease, ttlS: 45, idleLimitS: options.idleLimitS ?? 300, active: true },
          };
        }
        if (method === 'DELETE' && path.startsWith('/api/camera-leases/')) {
          held.delete(path.split('/').at(-1) as string);
          return { status: 204 };
        }
        if (method === 'PUT' && path.startsWith('/api/camera-leases/')) {
          return { status: 200, body: { alive: true, active: true } };
        }
        return null;
      },
    });
    return { fetch, held, opened: () => count };
  }

  function openLit(path: string, options: ServeOptions & { idleLimitS?: number } = {}) {
    const server = serveLights(options);
    const history = createMemoryHistory({ initialEntries: [path] });
    render(<App fetch={server.fetch} clock={clock} history={history} />);
    return server;
  }

  const holders = (held: Map<string, string>) =>
    [...new Set(held.values())].map((id) => farm.find((view) => view.id === id)?.name).sort();

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', undefined);
  });

  it('holds leases on the printer on screen and one neighbour on each side', async () => {
    const { held } = openLit(`/walk?printer=${whiskers.id}`);
    await waitFor(() => expect(holders(held)).toEqual(['Fluffy', 'Mittens', 'Whiskers']));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(held.size).toBe(3);
  });

  it('two on each side reach further', async () => {
    const { held } = openLit(`/walk?printer=${whiskers.id}`, { settings: { walkLightAhead: 2 } });
    await waitFor(() =>
      expect(holders(held)).toEqual(['Fluffy', 'Mittens', 'Socks', 'Tigger', 'Whiskers']),
    );
  });

  it('zero lights only the printer on screen', async () => {
    const { held } = openLit(`/walk?printer=${whiskers.id}`, { settings: { walkLightAhead: 0 } });
    await waitFor(() => expect(holders(held)).toEqual(['Whiskers']));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(holders(held)).toEqual(['Whiskers']);
  });

  it('moving on gives back the lease of the printer that left the set', async () => {
    const { held } = openLit(`/walk?printer=${whiskers.id}`);
    await waitFor(() => expect(holders(held)).toEqual(['Fluffy', 'Mittens', 'Whiskers']));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next printer: Fluffy' }));
    await waitFor(() => expect(holders(held)).toEqual(['Fluffy', 'Tigger', 'Whiskers']));
  });

  it('a neighbour that stays one keeps its lease', async () => {
    const { held, opened } = openLit(`/walk?printer=${whiskers.id}`, {
      settings: { walkLightAhead: 2 },
    });
    await waitFor(() => expect(held.size).toBe(5));
    const tiggerLease = [...held].find(([, id]) => id === tigger.id)?.[0];
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next printer: Fluffy' }));
    await waitFor(() => expect(holders(held)).toContain('Snowball'));
    await waitFor(() => expect(opened()).toBeGreaterThan(5));
    expect(held.has(tiggerLease as string)).toBe(true);
  });

  it('no leases without lights.use', async () => {
    const { opened } = openLit(`/walk?printer=${whiskers.id}`, {
      user: me({ permissions: ['printers.view'] }),
    });
    await shown('Whiskers');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(opened()).toBe(0);
  });

  it('a neighbour without a camera or offline holds no lease', async () => {
    const printers = lit.map((view) =>
      view.id === mittens.id
        ? { ...view, cameras: [] }
        : view.id === fluffy.id
          ? { ...view, state: 'offline' as const }
          : view,
    );
    const { held } = openLit(`/walk?printer=${whiskers.id}`, { printers });
    await waitFor(() => expect(holders(held)).toContain('Whiskers'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(holders(held)).toEqual(['Whiskers']);
  });

  it('a neighbour opens no stream', async () => {
    openLit(`/walk?printer=${whiskers.id}`);
    await shown('Whiskers');
    await screen.findByRole('img', { name: 'Frame' });
    expect(document.querySelectorAll('img')).toHaveLength(1);
  });

  describe('with time passing', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true, now: TEST_NOW });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('a slideshow alone does not keep the lights on', async () => {
      const realClock = {
        now: () => new Date(),
      };
      const server = serveLights({ settings: { walkIntervalS: 5 }, idleLimitS: 300 });
      const history = createMemoryHistory({ initialEntries: [`/walk?printer=${whiskers.id}`] });
      render(<App fetch={server.fetch} clock={realClock} history={history} />);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(await screen.findByRole('button', { name: 'Play' }));
      await waitFor(() => expect(server.held.size).toBe(3));
      for (let second = 0; second < 340; second += 5) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
      }
      expect(server.held.size).toBe(0);
      expect(
        await screen.findByText('The light turned off because of inactivity'),
      ).toBeInTheDocument();
    });
  });
});
