import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LightView, PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { Cameras } from './Cameras.tsx';
import { LightNote } from './LightControl.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));
const MITTENS = printer({ name: 'Mittens' });
const SOCKS = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });

type Camera = PrinterView['cameras'][number];

function camera(name: string): Camera {
  return {
    name,
    enabled: true,
    service: 'mjpegstreamer',
    streamFormat: 'mjpeg',
    streamUrl: 'http://mittens.local/webcam/?action=stream',
    snapshotUrl: 'http://mittens.local/webcam/?action=snapshot',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
  };
}

function light(overrides: Partial<LightView> = {}): LightView {
  return {
    id: `${MITTENS.id}:Frame light`,
    name: 'Frame light',
    kind: 'klipper_led',
    shared: false,
    printerIds: [MITTENS.id],
    cameras: [],
    mode: 'auto',
    level: null,
    actualLevel: null,
    on: false,
    health: 'ok',
    reason: null,
    note: null,
    supportsBrightness: true,
    supportsColour: true,
    ...overrides,
  };
}

const OPERATOR = ['lights.control', 'lights.use', 'printers.view'];

/** Mittens with a Frame camera, her lights as given, and a server that follows mode changes. */
function show(
  lights: LightView[],
  options: {
    permissions?: string[];
    cameras?: string[];
    failMode?: boolean;
    /** The level the server's settings switch a light on at when no level is sent. */
    settingsLevel?: LightView['level'];
  } = {},
) {
  const current = [...lights];
  /** While set, the lights list is answered only when this settles: a slow refetch. */
  let held: Promise<void> | null = null;
  /** How often the lights list was asked for, answered or not. */
  let asked = 0;
  const fake = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: options.permissions ?? OPERATOR }) };
    }
    if (path === '/api/printers') return { status: 200, body: [MITTENS, SOCKS] };
    if (path === `/api/printers/${MITTENS.id}/lights`) return { status: 200, body: current };
    const mode = /^\/api\/lights\/(.+)\/mode$/.exec(path);
    if (method === 'PUT' && mode !== null) {
      if (options.failMode === true) {
        return { status: 404, body: { error: 'No such light', code: 'light_not_found' } };
      }
      const id = decodeURIComponent(mode[1] ?? '');
      const index = current.findIndex((entry) => entry.id === id);
      const sent = body as { mode: 'auto' | 'on' | 'off'; level?: LightView['level'] };
      const before = current[index];
      if (before === undefined) return { status: 404 };
      const level = sent.mode === 'on' ? (sent.level ?? before.level) : before.level;
      const next: LightView = {
        ...before,
        mode: sent.mode,
        on: sent.mode === 'on' ? true : sent.mode === 'off' ? false : before.on,
        level,
        actualLevel:
          sent.mode === 'on'
            ? (level ?? options.settingsLevel ?? before.actualLevel)
            : sent.mode === 'off'
              ? null
              : before.actualLevel,
      };
      current[index] = next;
      return { status: 200, body: next };
    }
    if (method === 'POST' && path === '/api/camera-leases') {
      return { status: 201, body: { id: 'lease-1', ttlS: 45, idleLimitS: 300, active: true } };
    }
    if (path.startsWith('/api/camera-leases/')) {
      return method === 'DELETE'
        ? { status: 204 }
        : { status: 200, body: { alive: true, active: true } };
    }
    return { status: 404 };
  });
  const fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === `/api/printers/${MITTENS.id}/lights`) {
        asked += 1;
        if (held !== null) await held;
      }
      return fake(input, init);
    },
    { calls: fake.calls },
  );
  /** Holds every answer to the lights list until the returned function is called. */
  const hold = () => {
    let open = () => {};
    held = new Promise<void>((resolve) => {
      open = () => {
        held = null;
        resolve();
      };
    });
    return open;
  };
  /** Changes the lights the server lists, as another person or the printer would. */
  const change = (id: string, overrides: Partial<LightView>) => {
    const index = current.findIndex((entry) => entry.id === id);
    const before = current[index];
    if (before !== undefined) current[index] = { ...before, ...overrides };
  };
  const names = options.cameras ?? ['Frame camera'];
  const view = renderInApp(<Cameras printer={{ ...MITTENS, cameras: names.map(camera) }} />, {
    clock,
    fetch,
  });
  /** Waits until the page has asked for the lights and shown the answer. */
  const loaded = () =>
    waitFor(() =>
      expect(fetch.calls.some((call) => call.path === `/api/printers/${MITTENS.id}/lights`)).toBe(
        true,
      ),
    );
  const modeCalls = () => fetch.calls.filter((call) => call.path.endsWith('/mode'));
  const lightReads = () => asked;
  return { ...view, fetch, loaded, modeCalls, lightReads, hold, change };
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, name = 'Light: Frame camera') {
  await user.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog');
}

describe('the light control by a camera', () => {
  it('shows nothing without a light on the printer', async () => {
    const { loaded } = show([]);
    await screen.findByRole('img', { name: 'Frame camera' });
    await loaded();
    expect(screen.queryByRole('button', { name: /^Light/ })).toBeNull();
    expect(screen.queryByRole('status')?.textContent ?? '').toBe('');
  });

  it('holds a lease on the light of each camera shown, and gives it back when the page goes', async () => {
    const { fetch, unmount } = show([light()]);
    await screen.findByRole('button', { name: 'Light: Frame camera' });
    await waitFor(() =>
      expect(
        fetch.calls.find((call) => call.method === 'POST' && call.path === '/api/camera-leases')
          ?.body,
      ).toEqual({ printerId: MITTENS.id, camera: 'Frame camera' }),
    );
    unmount();
    await waitFor(() =>
      expect(
        fetch.calls.some(
          (call) => call.method === 'DELETE' && call.path === '/api/camera-leases/lease-1',
        ),
      ).toBe(true),
    );
  });

  it('shows nothing for a camera that none of the lights shine for', async () => {
    const { loaded } = show([light({ cameras: ['Toolhead camera'] })]);
    await screen.findByRole('img', { name: 'Frame camera' });
    await loaded();
    expect(screen.queryByRole('button', { name: /^Light/ })).toBeNull();
  });

  it('keeps the manual controls inside a menu, not as visible buttons', async () => {
    const user = userEvent.setup();
    show([light()]);
    const button = await screen.findByRole('button', { name: 'Light: Frame camera' });
    expect(button).toHaveTextContent('Light');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(On|Off|Auto)$/ })).toBeNull();

    const dialog = await openMenu(user);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByText('Frame light')).toBeInTheDocument();
    const items = within(dialog).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual([
      'AutoFollows who is looking',
      'OnStays on until you change it',
      'OffStays off until you change it',
    ]);
    expect(items[0]).toBeChecked();
  });

  it('gives a viewer no menu, only the notes', async () => {
    show([light({ mode: 'on', on: true })], { permissions: ['printers.view'] });
    expect(await screen.findByText('Light switched on by hand')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Light/ })).toBeNull();
  });

  it('says in manual on that the light was switched on by hand, and off likewise', async () => {
    const { unmount } = show([light({ mode: 'on', on: true })]);
    expect(await screen.findByText('Light switched on by hand')).toBeInTheDocument();
    unmount();
    show([light({ mode: 'off' })]);
    expect(await screen.findByText('Light switched off by hand')).toBeInTheDocument();
  });

  it('says nothing by the camera in auto', async () => {
    const { loaded } = show([light()]);
    await screen.findByRole('button', { name: 'Light: Frame camera' });
    await loaded();
    expect(screen.queryByText(/by hand|inactivity|not responding/)).toBeNull();
  });

  it('shows a mark when the light does not respond, and blocks nothing', async () => {
    const user = userEvent.setup();
    show([light({ health: 'not_responding' })]);
    expect(await screen.findByText('Light not responding')).toBeInTheDocument();
    const dialog = await openMenu(user);
    expect(within(dialog).getAllByRole('menuitemradio')).toHaveLength(3);
    for (const item of within(dialog).getAllByRole('menuitemradio')) {
      expect(item).not.toHaveAttribute('aria-disabled', 'true');
    }
  });

  it("shows each light's reason in the menu", async () => {
    const user = userEvent.setup();
    show([
      light({ health: 'not_responding', reason: { code: 'not_found', detail: 'case_light' } }),
      light({
        id: `${MITTENS.id}:Strip`,
        name: 'Frame strip',
        health: 'stuck_on',
        reason: { code: 'failed', detail: 'Not connected' },
      }),
      light({ id: `${MITTENS.id}:Head`, name: 'Head' }),
    ]);
    const dialog = await openMenu(user);
    const frame = within(dialog).getByRole('region', { name: 'Frame light' });
    expect(within(frame).getByText('case_light not found on this printer')).toBeInTheDocument();
    const strip = within(dialog).getByRole('region', { name: 'Frame strip' });
    expect(within(strip).getByText('The last attempt failed: Not connected')).toBeInTheDocument();
    const head = within(dialog).getByRole('region', { name: 'Head' });
    expect(within(head).queryByText(/not responding|not found|failed/)).toBeNull();
  });

  it('says why in Ukrainian', async () => {
    activateLocale('uk');
    const user = userEvent.setup();
    show([
      light({ health: 'not_responding', reason: { code: 'not_found', detail: 'case_light' } }),
    ]);
    expect(await screen.findByText('case_light не знайдено на цьому принтері')).toBeInTheDocument();
    const dialog = await openMenu(user, 'Світло: Frame camera');
    expect(
      within(dialog).getByText('case_light не знайдено на цьому принтері'),
    ).toBeInTheDocument();
  });

  it('shows the sliders only in on, and only for what the light supports', async () => {
    const user = userEvent.setup();
    const { unmount } = show([
      light({ supportsBrightness: false, supportsColour: false, mode: 'on' }),
    ]);
    let dialog = await openMenu(user);
    expect(within(dialog).queryByRole('slider')).toBeNull();
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    unmount();

    const brightnessOnly = show([
      light({ supportsColour: false, mode: 'on', level: { brightnessPct: 80, colour: null } }),
    ]);
    dialog = await openMenu(user);
    expect(within(dialog).getByRole('slider', { name: 'Brightness' })).toHaveValue('80');
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    brightnessOnly.unmount();

    show([light({ mode: 'on', level: { brightnessPct: 80, colour: '#ff4d4d' } })]);
    dialog = await openMenu(user);
    expect(within(dialog).getByRole('slider', { name: 'Brightness' })).toBeInTheDocument();
    const colours = within(dialog).getByRole('radiogroup', { name: 'Colour' });
    expect(within(colours).getByRole('radio', { name: 'Red' })).toBeChecked();
  });

  it('shows no sliders in auto or off', async () => {
    const user = userEvent.setup();
    show([light()]);
    const dialog = await openMenu(user);
    expect(within(dialog).queryByRole('slider')).toBeNull();
  });

  it('is reachable by keyboard: Enter opens the menu, arrows move, Enter chooses', async () => {
    const user = userEvent.setup();
    const { modeCalls } = show([light()]);
    await screen.findByRole('button', { name: 'Light: Frame camera' });
    // The button comes in the tab order after the camera name; tab until it has focus.
    for (
      let i = 0;
      i < 6 && document.activeElement?.getAttribute('aria-label') !== 'Light: Frame camera';
      i++
    ) {
      await user.tab();
    }
    expect(screen.getByRole('button', { name: 'Light: Frame camera' })).toHaveFocus();

    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: /^Auto/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitemradio', { name: /^On/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(menu).getByRole('menuitemradio', { name: /^Off/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    expect(modeCalls()[0]?.body).toEqual({ mode: 'off' });

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Light: Frame camera' })).toHaveFocus(),
    );
  });

  it('opens with Space too', async () => {
    const user = userEvent.setup();
    show([light()]);
    (await screen.findByRole('button', { name: 'Light: Frame camera' })).focus();
    await user.keyboard(' ');
    expect(await screen.findByRole('menu')).toBeInTheDocument();
  });

  it('sets a mode with the id of the light encoded, and shows the result', async () => {
    const user = userEvent.setup();
    const { modeCalls } = show([light()]);
    const dialog = await openMenu(user);
    await user.click(within(dialog).getByRole('menuitemradio', { name: /^On/ }));
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    expect(modeCalls()[0]).toMatchObject({
      method: 'PUT',
      path: `/api/lights/${MITTENS.id}%3AFrame%20light/mode`,
      body: { mode: 'on' },
    });
    expect(await screen.findByText('Light switched on by hand')).toBeInTheDocument();
    expect(within(dialog).getByRole('menuitemradio', { name: /^On/ })).toBeChecked();
    expect(await within(dialog).findByRole('slider', { name: 'Brightness' })).toBeInTheDocument();
  });

  it('sets brightness with the keyboard and keeps the colour', async () => {
    const user = userEvent.setup();
    const { modeCalls } = show([
      light({ mode: 'on', on: true, level: { brightnessPct: 80, colour: '#ffc98a' } }),
    ]);
    const dialog = await openMenu(user);
    const slider = within(dialog).getByRole('slider', { name: 'Brightness' });
    slider.focus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    await waitFor(() => expect(modeCalls().length).toBeGreaterThan(0));
    expect(modeCalls().at(-1)?.body).toEqual({
      mode: 'on',
      level: { brightnessPct: 78, colour: '#ffc98a' },
    });
  });

  it('shows the level a light burns at when it was switched on without one', async () => {
    const user = userEvent.setup();
    show([
      light({
        supportsColour: false,
        mode: 'on',
        on: true,
        level: null,
        actualLevel: { brightnessPct: 10, colour: null },
      }),
    ]);
    const dialog = await openMenu(user);
    expect(within(dialog).getByRole('slider', { name: 'Brightness' })).toHaveValue('10');
  });

  it('after "On" the slider shows the level the settings switched the light on at', async () => {
    const user = userEvent.setup();
    const { modeCalls } = show([light({ supportsColour: false })], {
      settingsLevel: { brightnessPct: 10, colour: null },
    });
    const dialog = await openMenu(user);
    await user.click(within(dialog).getByRole('menuitemradio', { name: /^On/ }));
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    expect(modeCalls()[0]?.body).toEqual({ mode: 'on' });
    const slider = await within(dialog).findByRole('slider', { name: 'Brightness' });
    await waitFor(() => expect(slider).toHaveValue('10'));
  });

  it('keeps the new brightness after the change, while the list of lights is still on its way', async () => {
    const user = userEvent.setup();
    const { modeCalls, lightReads, hold } = show([
      light({
        supportsColour: false,
        mode: 'on',
        on: true,
        level: { brightnessPct: 80, colour: null },
      }),
    ]);
    const dialog = await openMenu(user);
    const slider = within(dialog).getByRole('slider', { name: 'Brightness' });
    const reads = lightReads();
    const open = hold();
    slider.focus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    // The change has its answer and the list is asked again, but has not come back yet.
    await waitFor(() => expect(lightReads()).toBeGreaterThan(reads));
    expect(slider).toHaveValue('79');
    open();
    await waitFor(() => expect(slider).toHaveValue('79'));
  });

  it('a refetch while the thumb is dragged does not move it, and the drag sends once', async () => {
    const user = userEvent.setup();
    const { modeCalls, change, queryClient } = show([
      light({
        supportsColour: false,
        mode: 'on',
        on: true,
        level: { brightnessPct: 80, colour: null },
      }),
    ]);
    const dialog = await openMenu(user);
    const slider = within(dialog).getByRole('slider', { name: 'Brightness' });
    // The input sits hidden inside the thumb, and the thumb inside the track.
    const thumb = slider.parentElement?.parentElement as HTMLElement;
    const track = thumb.parentElement as HTMLElement;
    // jsdom lays nothing out: a track 100 px wide makes one pixel one per cent.
    track.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 100, height: 44 });
    await user.pointer({ keys: '[MouseLeft>]', target: thumb, coords: { pageX: 80, clientX: 80 } });
    await user.pointer({ target: thumb, coords: { pageX: 50, clientX: 50 } });
    expect(slider).toHaveValue('50');
    // Someone else sets 90 %, and the page hears of it mid-drag.
    change(`${MITTENS.id}:Frame light`, {
      level: { brightnessPct: 90, colour: null },
      actualLevel: { brightnessPct: 90, colour: null },
    });
    await queryClient.invalidateQueries();
    expect(slider).toHaveValue('50');
    expect(modeCalls()).toHaveLength(0);
    await user.pointer({ keys: '[/MouseLeft]', target: thumb, coords: { pageX: 50, clientX: 50 } });
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    expect(modeCalls()[0]?.body).toEqual({
      mode: 'on',
      level: { brightnessPct: 50, colour: null },
    });
  });

  it('sets the colour and keeps the brightness; white is no colour', async () => {
    const user = userEvent.setup();
    const { modeCalls } = show([
      light({ mode: 'on', on: true, level: { brightnessPct: 60, colour: '#ffc98a' } }),
    ]);
    const dialog = await openMenu(user);
    await user.click(within(dialog).getByRole('radio', { name: 'Blue' }));
    await waitFor(() => expect(modeCalls()).toHaveLength(1));
    expect(modeCalls()[0]?.body).toMatchObject({ mode: 'on', level: { brightnessPct: 60 } });
    await user.click(within(dialog).getByRole('radio', { name: 'White' }));
    await waitFor(() => expect(modeCalls()).toHaveLength(2));
    expect(modeCalls()[1]?.body).toEqual({
      mode: 'on',
      level: { brightnessPct: 60, colour: null },
    });
  });

  it('lists every light of a camera in one menu behind one button', async () => {
    const user = userEvent.setup();
    show([
      light(),
      light({ id: `${MITTENS.id}:Head light`, name: 'Head light', cameras: ['Frame camera'] }),
      light({ id: `${MITTENS.id}:Side light`, name: 'Side light', cameras: ['Toolhead camera'] }),
    ]);
    expect(await screen.findAllByRole('button', { name: /^Light:/ })).toHaveLength(1);
    const dialog = await openMenu(user);
    expect(within(dialog).getByText('Frame light')).toBeInTheDocument();
    expect(within(dialog).getByText('Head light')).toBeInTheDocument();
    expect(within(dialog).queryByText('Side light')).toBeNull();
    expect(within(dialog).getAllByRole('menu')).toHaveLength(2);
  });

  it('shows one button for each camera', async () => {
    show(
      [
        light(),
        light({ id: `${MITTENS.id}:Side light`, name: 'Side light', cameras: ['Toolhead camera'] }),
      ],
      {
        cameras: ['Frame camera', 'Toolhead camera'],
      },
    );
    expect(
      await screen.findByRole('button', { name: 'Light: Toolhead camera' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Light: Frame camera' })).toBeInTheDocument();
  });

  it('says which printers share a light', async () => {
    const user = userEvent.setup();
    show([
      light({
        id: 'a-shared-record',
        name: 'Table lamp',
        shared: true,
        printerIds: [MITTENS.id, SOCKS.id],
        kind: 'moonraker_power',
        supportsBrightness: false,
        supportsColour: false,
      }),
    ]);
    const dialog = await openMenu(user);
    await waitFor(() => expect(within(dialog).getByText('Shared with Socks')).toBeInTheDocument());
  });

  it('says what went wrong when the server refuses the change', async () => {
    const user = userEvent.setup();
    show([light()], { failMode: true });
    const dialog = await openMenu(user);
    await user.click(within(dialog).getByRole('menuitemradio', { name: /^Off/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'That light no longer exists',
    );
  });

  it('shows the texts in Ukrainian', async () => {
    activateLocale('uk');
    const user = userEvent.setup();
    show([light({ mode: 'on', on: true })]);
    expect(await screen.findByText('Світло увімкнено вручну')).toBeInTheDocument();
    const dialog = await openMenu(user, 'Світло: Frame camera');
    expect(within(dialog).getByRole('slider', { name: 'Яскравість' })).toBeInTheDocument();
    expect(within(dialog).getByRole('radiogroup', { name: 'Колір' })).toBeInTheDocument();
    expect(within(dialog).getByText('Стежить за тим, хто дивиться')).toBeInTheDocument();
  });
});

describe('the note by a camera', () => {
  it('says the light turned off because of inactivity, with no button to turn it on again', async () => {
    renderInApp(
      <LightNote
        light={{ state: 'idle', note: 'The light turned off because of inactivity', reason: null }}
      />,
      { clock },
    );
    expect(
      await screen.findByText('The light turned off because of inactivity'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Move the mouse or touch the screen/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says why the light does not respond, under the mark', async () => {
    renderInApp(
      <LightNote
        light={{
          state: 'not_responding',
          note: 'Light not responding',
          reason: 'case_light not found on this printer',
        }}
      />,
      { clock },
    );
    const status = await screen.findByRole('status');
    expect(within(status).getByText('Light not responding')).toBeInTheDocument();
    expect(within(status).getByText('case_light not found on this printer')).toHaveClass(
      'text-muted',
    );
  });

  it('says nothing when there is nothing to say', async () => {
    renderInApp(<LightNote light={{ state: 'on', note: null, reason: null }} />, { clock });
    expect(await screen.findByRole('status')).toBeEmptyDOMElement();
  });
});
