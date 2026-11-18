import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { LightCandidates, LightDescriptor } from '../../app/lightDescriptors.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { type LightDefaults, LightsBlock } from './LightsBlock.tsx';

const clock = new FakeClock(new Date('2026-10-31T10:00:00Z'));
const MITTENS = printer({ name: 'Mittens' });
const MODEL_ID = '00000000-0000-4000-8000-0000000000d1';
const PROFILE_ID = '00000000-0000-4000-8000-0000000000e1';

const FOLLOWS: LightDefaults = {
  onDelayS: 2,
  offGraceS: 10,
  control: 'manager',
  brightnessPct: 100,
  colour: '#ffffff',
};

const CANDIDATES: LightCandidates = {
  pins: [
    { name: 'case_light', pwm: true },
    { name: 'lamp_pwm', pwm: true },
    { name: 'exhaust_relay', pwm: false },
  ],
  leds: [
    { name: 'frame_strip', colour: true },
    { name: 'chamber', colour: false },
  ],
  macros: ['LIGHT_ON', 'LIGHT_OFF'],
  devices: [{ name: 'table_lamp', type: 'gpio', lockedWhilePrinting: true }],
  strips: ['rack'],
};

function descriptor(overrides: Partial<LightDescriptor> = {}): LightDescriptor {
  return {
    name: 'Frame',
    kind: 'klipper_led',
    params: { led: 'frame_strip' },
    cameras: ['Frame camera'],
    disabled: false,
    tuning: {},
    ...overrides,
  };
}

/** The lights a save sent. */
const sent = (call: { body: unknown } | undefined) => (call?.body ?? []) as LightDescriptor[];

const MANAGER = ['lights.manage', 'printers.view'];

interface Options {
  permissions?: string[];
  /** The lights described on the owner now. */
  lights?: LightDescriptor[];
  /** The lights described on a level above, by owner id. */
  above?: Record<string, LightDescriptor[]>;
  candidates?: LightCandidates | 'offline';
  /** Answers every save with this refusal. */
  refuse?: { status: number; body: unknown };
}

type Props = Partial<Parameters<typeof LightsBlock>[0]>;

function show(options: Options = {}, props: Props = {}) {
  let lights = options.lights ?? [];
  const fetch = fakeFetch((method, path, body) => {
    if (path === '/api/auth/me') {
      return { status: 200, body: me({ permissions: options.permissions ?? MANAGER }) };
    }
    const own =
      /^\/api\/(printers|printer-profiles|printer-models)\/([^/]+)\/light-descriptors$/.exec(path);
    if (own !== null) {
      const id = own[2] ?? '';
      const owned = id === (props.owner?.id ?? MITTENS.id);
      if (method === 'PUT') {
        if (options.refuse !== undefined) return options.refuse;
        lights = body as LightDescriptor[];
        return { status: 200, body: lights };
      }
      return { status: 200, body: owned ? lights : (options.above?.[id] ?? []) };
    }
    if (/light-candidates$/.test(path)) {
      if (options.candidates === 'offline') {
        return {
          status: 503,
          body: { error: 'The printer is offline', code: 'printer_unreachable' },
        };
      }
      return { status: 200, body: options.candidates ?? CANDIDATES };
    }
    return { status: 404 };
  });
  const view = renderInApp(
    <LightsBlock
      owner={{ kind: 'printer', id: MITTENS.id }}
      candidates={{ kind: 'printer', id: MITTENS.id }}
      cameras={['Frame camera', 'Toolhead camera']}
      follows={FOLLOWS}
      {...props}
    />,
    { clock, fetch },
  );
  const puts = () => fetch.calls.filter((call) => call.method === 'PUT');
  return { ...view, fetch, puts };
}

async function openForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Add a light' }));
}

async function chooseKind(user: ReturnType<typeof userEvent.setup>, kind: string) {
  await user.click(screen.getByRole('button', { name: /Kind/ }));
  await user.click(await screen.findByRole('option', { name: kind }));
}

describe('the lights block', () => {
  it('is not shown without lights.manage', async () => {
    const { fetch } = show({ permissions: ['printers.view'] });
    await waitFor(() =>
      expect(fetch.calls.some((call) => call.path === '/api/auth/me')).toBe(true),
    );
    expect(screen.queryByRole('heading', { name: 'Lights' })).toBeNull();
    expect(fetch.calls.some((call) => call.path.endsWith('/light-descriptors'))).toBe(false);
  });

  it('lists the lights of the owner with their kind and what they light', async () => {
    show({
      lights: [
        descriptor(),
        descriptor({
          name: 'Head',
          kind: 'klipper_pin',
          params: { pin: 'case_light' },
          cameras: [],
        }),
      ],
    });
    const list = await screen.findByRole('list', { name: 'Lights' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Frame');
    expect(rows[0]).toHaveTextContent('Klipper LED');
    expect(rows[0]).toHaveTextContent('frame_strip');
    expect(rows[0]).toHaveTextContent('Lights Frame camera');
    expect(rows[1]).toHaveTextContent('Lights every camera');
  });

  it("the drop-down lists the printer's candidates and accepts a typed name", async () => {
    const { puts } = show();
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Head');

    const pin = screen.getByRole('combobox', { name: 'Pin' });
    await user.click(pin);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'case_light',
      'lamp_pwm',
      'exhaust_relay',
    ]);
    expect(
      screen.getByText('Not listed, or the printer is offline? Type the name.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'lamp_pwm' }));
    expect(pin).toHaveValue('lamp_pwm');

    // A name the printer does not report, because it is offline or has not been set up yet.
    await user.clear(pin);
    await user.type(pin, 'offline_lamp');
    await user.click(screen.getByRole('button', { name: 'Save light' }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({
      method: 'PUT',
      path: `/api/printers/${MITTENS.id}/light-descriptors`,
      body: [
        {
          name: 'Head',
          kind: 'klipper_pin',
          params: { pin: 'offline_lamp' },
          cameras: [],
          disabled: false,
          tuning: {},
        },
      ],
    });
  });

  it('still takes a typed name when the printer reports nothing', async () => {
    const { puts } = show({ candidates: 'offline' });
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Head');
    await user.type(screen.getByRole('combobox', { name: 'Pin' }), 'case_light');
    expect(
      await screen.findByText(/The printer did not report its lights\. Type the name\./),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
  });

  it('choosing a kind shows only the fields it has', async () => {
    show();
    const user = userEvent.setup();
    await openForm(user);
    expect(screen.getByRole('combobox', { name: 'Pin' })).toBeInTheDocument();

    await chooseKind(user, 'Klipper macros');
    expect(screen.getByRole('combobox', { name: 'Macro that turns it on' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Macro that turns it off' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Pin' })).toBeNull();

    await chooseKind(user, 'WLED over HTTP');
    expect(screen.getByRole('textbox', { name: 'Address' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Macro that turns it on' })).toBeNull();
    expect(
      screen.getByText('Only addresses in private networks: 10.x, 172.16-31.x, 192.168.x.'),
    ).toBeInTheDocument();

    await chooseKind(user, 'Moonraker WLED strip');
    expect(screen.getByRole('combobox', { name: 'WLED strip' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull();

    await chooseKind(user, 'Klipper LED');
    expect(screen.getByRole('combobox', { name: 'LED' })).toBeInTheDocument();
    // An LED can have a colour; a macro pair cannot.
    expect(screen.getByRole('button', { name: /Colour/ })).toBeInTheDocument();
    await chooseKind(user, 'Klipper macros');
    expect(screen.queryByRole('button', { name: /Colour/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Brightness/ })).toBeNull();
  });

  it('an LED the printer reports with white light alone has no colour to choose', async () => {
    show({ lights: [descriptor({ name: 'Chamber', params: { led: 'chamber' } })] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit Chamber' }));
    expect(
      await screen.findByText('This LED has only white light, so it has no colour.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Colour/ })).toBeNull();

    const led = screen.getByRole('combobox', { name: 'LED' });
    await user.clear(led);
    await user.type(led, 'frame_strip');
    // The list of reported LEDs opens while typing; closing it leaves the typed name.
    await user.keyboard('{Escape}');
    expect(led).toHaveValue('frame_strip');
    expect(screen.getByRole('button', { name: /Colour/ })).toBeInTheDocument();
    expect(screen.queryByText('This LED has only white light, so it has no colour.')).toBeNull();
  });

  it('a macro light shows the warning', async () => {
    show();
    const user = userEvent.setup();
    await openForm(user);
    expect(screen.queryByText(/A macro can do anything the printer can do\./)).toBeNull();
    await chooseKind(user, 'Klipper macros');
    const warning = screen.getByText(/A macro can do anything the printer can do\./);
    expect(warning).toHaveTextContent(
      'A macro can do anything the printer can do. What it does is the administrator’s responsibility. It runs during a print too. The manager cannot tell whether it is on.',
    );
  });

  it('a power device that is locked while printing shows its note', async () => {
    show();
    const user = userEvent.setup();
    await openForm(user);
    await chooseKind(user, 'Moonraker power device');
    const device = screen.getByRole('combobox', { name: 'Power device' });
    await user.click(device);
    await user.click(await screen.findByRole('option', { name: 'table_lamp' }));
    expect(
      screen.getByText(
        'This device is locked while printing. Moonraker refuses to switch it during a print.',
      ),
    ).toBeInTheDocument();
  });

  it('puts the cursor in the name when the form opens and takes focus back when it closes', async () => {
    show();
    const user = userEvent.setup();
    await openForm(user);
    expect(screen.getByRole('textbox', { name: 'Light name' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a light' })).toHaveFocus());
  });

  it('refuses a light without a name or a pin before it asks the server', async () => {
    const { puts } = show();
    const user = userEvent.setup();
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    expect(await screen.findByText('Give the light a name.')).toBeInTheDocument();
    expect(screen.getByText('Say which pin it is.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Light name' })).toHaveFocus();
    expect(puts()).toHaveLength(0);
  });

  it('a refused address shows its message by the field', async () => {
    show({
      refuse: {
        status: 400,
        body: {
          error: '8.8.8.8 is 8.8.8.8, outside the private networks',
          code: 'light_address_refused',
        },
      },
    });
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Bed glow');
    await chooseKind(user, 'WLED over HTTP');
    const address = screen.getByRole('textbox', { name: 'Address' });
    await user.type(address, '8.8.8.8');
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    expect(
      await screen.findByText('8.8.8.8 is 8.8.8.8, outside the private networks'),
    ).toBeInTheDocument();
    expect(address).toBeInvalid();
    expect(address).toHaveAccessibleDescription(/outside the private networks/);
  });

  it('descriptors save as a whole ordered list with PUT', async () => {
    const frame = descriptor();
    const head = descriptor({
      name: 'Head',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
    });
    const { puts } = show({ lights: [frame, head] });
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Bed glow');
    await chooseKind(user, 'Klipper LED');
    await user.type(screen.getByRole('combobox', { name: 'LED' }), 'bed_strip');
    await user.click(screen.getByRole('checkbox', { name: 'Toolhead camera' }));
    await user.click(screen.getByRole('button', { name: 'Save light' }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.path).toBe(`/api/printers/${MITTENS.id}/light-descriptors`);
    expect(puts()[0]?.body).toEqual([
      frame,
      head,
      {
        name: 'Bed glow',
        kind: 'klipper_led',
        params: { led: 'bed_strip' },
        cameras: ['Toolhead camera'],
        disabled: false,
        tuning: {},
      },
    ]);

    // Deleting one sends the rest in the same order.
    await user.click(await screen.findByRole('button', { name: 'Delete Frame' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete light' }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(sent(puts()[1]).map((light) => light.name)).toEqual(['Head', 'Bed glow']);
  });

  it('keeps a light in its place when it is edited, with its own values', async () => {
    const frame = descriptor();
    const head = descriptor({
      name: 'Head',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
    });
    const { puts } = show({ lights: [frame, head] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit Frame' }));
    expect(screen.getByRole('textbox', { name: 'Light name' })).toHaveValue('Frame');
    expect(screen.getByRole('combobox', { name: 'LED' })).toHaveValue('frame_strip');
    expect(screen.getByRole('checkbox', { name: 'Frame camera' })).toBeChecked();

    const delay = screen.getByRole('textbox', { name: 'Turn-on delay, s' });
    expect(delay).toHaveValue('');
    expect(delay).toHaveAttribute('placeholder', '2');
    await user.type(delay, '4');
    await user.click(screen.getByRole('button', { name: 'Save light' }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual([{ ...frame, tuning: { onDelayS: 4 } }, head]);
  });

  it('sends brightness with the printer’s colour when only brightness is set', async () => {
    const { puts } = show(
      { lights: [descriptor()] },
      { follows: { ...FOLLOWS, colour: '#ff4d4d' } },
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit Frame' }));
    await user.type(screen.getByRole('textbox', { name: 'Brightness, %' }), '40');
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(sent(puts()[0])[0]?.tuning).toEqual({
      level: { brightnessPct: 40, colour: '#ff4d4d' },
    });
  });

  it('a model describes cameras as a list of names, since they differ per printer', async () => {
    const { puts } = show(
      {},
      {
        owner: { kind: 'model', id: MODEL_ID },
        candidates: { kind: 'model', id: MODEL_ID },
        cameras: undefined,
      },
    );
    const user = userEvent.setup();
    await openForm(user);
    await user.type(screen.getByRole('textbox', { name: 'Light name' }), 'Head');
    await user.type(screen.getByRole('combobox', { name: 'Pin' }), 'case_light');
    // The open list hides the rest of the page from assistive technology.
    await user.keyboard('{Escape}');
    await user.type(
      screen.getByRole('textbox', { name: 'Cameras it lights' }),
      'Frame camera, Toolhead camera',
    );
    await user.click(screen.getByRole('button', { name: 'Save light' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.path).toBe(`/api/printer-models/${MODEL_ID}/light-descriptors`);
    expect(sent(puts()[0])[0]?.cameras).toEqual(['Frame camera', 'Toolhead camera']);
  });

  it("a profile can switch off the model's light", async () => {
    const head = descriptor({
      name: 'Head',
      kind: 'klipper_pin',
      params: { pin: 'case_light' },
      cameras: [],
    });
    const { puts } = show(
      { above: { [MODEL_ID]: [head] } },
      {
        owner: { kind: 'profile', id: PROFILE_ID },
        candidates: { kind: 'model', id: MODEL_ID },
        cameras: undefined,
        above: [{ kind: 'model', id: MODEL_ID }],
      },
    );
    const user = userEvent.setup();
    const inherited = await screen.findByRole('list', { name: 'Lights from the model' });
    expect(within(inherited).getByText('Head')).toBeInTheDocument();
    await user.click(within(inherited).getByRole('button', { name: 'Switch off Head' }));

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({
      method: 'PUT',
      path: `/api/printer-profiles/${PROFILE_ID}/light-descriptors`,
      body: [{ ...head, disabled: true }],
    });
    // The light shows as switched off here, with a way back.
    expect(await within(inherited).findByText('Switched off here')).toBeInTheDocument();
    await user.click(within(inherited).getByRole('button', { name: 'Switch on Head' }));
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]?.body).toEqual([]);
  });
});
