import {
  type LightKind,
  LightMissingError,
  type LightParams,
  type PrinterAdapter,
  type ResolvedLight,
} from '@plastic-barrel/core';
import { MoonrakerSim, type SimLights } from '@plastic-barrel/moonraker-sim';
import { afterEach, describe, expect, it } from 'vitest';
import { createMoonrakerAdapter, lightObjectsFrom, READ_ONLY_METHODS } from './adapter.ts';

const FAST = {
  backoffInitialMs: 20,
  backoffMaxMs: 80,
  pollMs: 20,
  requestTimeoutMs: 2000,
  livenessMs: 1000,
};

const MITTENS: SimLights = {
  pins: {
    case_light: { pwm: true },
    chamber_relay: { pwm: false },
    toolhead_diode: { pwm: true, section: 'pwm_tool' },
  },
  leds: { toolhead: { section: 'neopixel' } },
  macros: ['LIGHTS_ON', 'LIGHTS_OFF'],
  devices: { frame_lamp: { type: 'gpio' }, psu_lamp: { lockedWhilePrinting: true } },
  strips: ['rack'],
};

let sim: MoonrakerSim | undefined;
let adapter: PrinterAdapter | undefined;

afterEach(async () => {
  await adapter?.stop();
  await sim?.stop();
  adapter = undefined;
  sim = undefined;
});

async function ready(lights: SimLights | undefined = MITTENS) {
  sim = await MoonrakerSim.start({
    apiKey: 'cat-key',
    ...(lights === undefined ? {} : { lights }),
  });
  const started = createMoonrakerAdapter(
    { baseUrl: sim.url, apiKey: 'cat-key' },
    { version: '0.0.0-test', ...FAST },
  );
  adapter = started;
  let online = false;
  started.subscribe((event) => {
    if (event.type === 'capabilities') online = true;
  });
  started.start();
  for (let i = 0; i < 500 && !online; i++) await new Promise((r) => setTimeout(r, 10));
  if (!online) throw new Error('The adapter did not get ready');
  return { sim, adapter: started };
}

function light(kind: LightKind, params: LightParams): ResolvedLight {
  return {
    id: 'mittens:Head',
    printerIds: ['mittens'],
    shared: false,
    name: 'Head',
    kind,
    params,
    cameras: [],
    tuning: {},
    drivingPrinterId: 'mittens',
  };
}

const WHITE = { brightnessPct: 100, colour: null };

describe('light candidates', () => {
  it('lists output_pin, pwm_tool, led, neopixel and dotstar sections and gcode macros', () => {
    const objects = lightObjectsFrom(
      [
        'output_pin case_light',
        'output_pin beeper',
        'pwm_tool toolhead_diode',
        'led status',
        'neopixel toolhead',
        'dotstar rack',
        'gcode_macro LIGHTS_ON',
        'heater_bed',
        'temperature_sensor mcu_temp',
      ],
      { 'output_pin case_light': { pwm: true }, 'output_pin beeper': { pwm: false } },
    );
    expect([...objects.pins]).toEqual([
      ['case_light', { object: 'output_pin case_light', pwm: true }],
      ['beeper', { object: 'output_pin beeper', pwm: false }],
      ['toolhead_diode', { object: 'pwm_tool toolhead_diode', pwm: true }],
    ]);
    expect([...objects.leds.keys()]).toEqual(['status', 'toolhead', 'rack']);
    expect(objects.macros).toEqual(['LIGHTS_ON']);
  });

  it('power devices carry type and locked_while_printing; the simulator serves devices and strips', async () => {
    const { adapter } = await ready();
    expect(await adapter.lightCandidates?.()).toEqual({
      pins: [
        { name: 'case_light', pwm: true },
        { name: 'chamber_relay', pwm: false },
        { name: 'toolhead_diode', pwm: true },
      ],
      leds: ['toolhead'],
      macros: ['LIGHTS_ON', 'LIGHTS_OFF'],
      devices: [
        { name: 'frame_lamp', type: 'gpio', lockedWhilePrinting: false },
        { name: 'psu_lamp', type: 'gpio', lockedWhilePrinting: true },
      ],
      strips: ['rack'],
    });
  });

  it('a Moonraker without the power component gives null lists, not an error', async () => {
    const { adapter, sim } = await ready({ pins: { case_light: { pwm: false } } });
    const candidates = await adapter.lightCandidates?.();
    expect(candidates).toMatchObject({ devices: null, strips: null, leds: [], macros: [] });
    expect(sim.received.map((r) => r.method)).not.toContain('machine.device_power.devices');
  });

  it('the new methods are in READ_ONLY_METHODS', () => {
    expect(READ_ONLY_METHODS).toContain('machine.device_power.devices');
    expect(READ_ONLY_METHODS).toContain('machine.wled.strips');
  });
});

describe('the Klipper and Moonraker light driver', () => {
  it('a pin set on writes SET_PIN VALUE=1 and nothing else', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_pin', { pin: 'chamber_relay' }));
    await driver?.set({ on: true, level: { brightnessPct: 40, colour: null } });
    await driver?.set({ on: false, level: null });
    expect(sim.sentScripts).toEqual([
      'SET_PIN PIN=chamber_relay VALUE=1',
      'SET_PIN PIN=chamber_relay VALUE=0',
    ]);
  });

  it('a light command waits its turn behind a long G-code, such as heating the bed, and does not time out', async () => {
    // Klipper runs G-code one command at a time: SET_PIN sent while M190 waits for the bed is
    // answered only when the bed is hot, long after an ordinary request would give up.
    sim = await MoonrakerSim.start({ apiKey: 'cat-key', lights: MITTENS });
    const started = createMoonrakerAdapter(
      { baseUrl: sim.url, apiKey: 'cat-key' },
      { version: '0.0.0-test', ...FAST, requestTimeoutMs: 100 },
    );
    adapter = started;
    let online = false;
    started.subscribe((event) => {
      if (event.type === 'capabilities') online = true;
    });
    started.start();
    for (let i = 0; i < 500 && !online; i++) await new Promise((r) => setTimeout(r, 10));
    sim.delay('printer.gcode.script', 400);
    const driver = started.lightDriver?.(light('klipper_pin', { pin: 'chamber_relay' }));
    await expect(driver?.set({ on: false, level: null })).resolves.toBeUndefined();
    expect(sim.sentScripts).toEqual(['SET_PIN PIN=chamber_relay VALUE=0']);
  });

  it('a PWM pin at 40 % writes VALUE=0.4', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_pin', { pin: 'case_light' }));
    await driver?.set({ on: true, level: { brightnessPct: 40, colour: null } });
    expect(sim.sentScripts).toEqual(['SET_PIN PIN=case_light VALUE=0.4']);
    expect(sim.light('case_light')).toBe(0.4);
  });

  it('read returns on for a pin with value above 0', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_pin', { pin: 'case_light' }));
    expect(await driver?.read()).toEqual({ on: false, level: null });
    sim.setPin('case_light', 0.5);
    expect(await driver?.read()).toEqual({ on: true, level: { brightnessPct: 50, colour: null } });
  });

  it('an LED at 60 % white writes RED=0.6 GREEN=0.6 BLUE=0.6 SYNC=0', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_led', { led: 'toolhead' }));
    await driver?.set({ on: true, level: { brightnessPct: 60, colour: null } });
    expect(sim.sentScripts).toEqual(['SET_LED LED=toolhead RED=0.6 GREEN=0.6 BLUE=0.6 SYNC=0']);
    expect(await driver?.read()).toEqual({ on: true, level: { brightnessPct: 60, colour: null } });
  });

  it('an LED takes a colour', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_led', { led: 'toolhead' }));
    await driver?.set({ on: true, level: { brightnessPct: 100, colour: '#ff8000' } });
    expect(sim.sentScripts).toEqual(['SET_LED LED=toolhead RED=1 GREEN=0.502 BLUE=0 SYNC=0']);
  });

  it('a macro light calls the on macro and the off macro; read is null', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(
      light('klipper_macro', { onMacro: 'LIGHTS_ON', offMacro: 'LIGHTS_OFF' }),
    );
    await driver?.set({ on: true, level: WHITE });
    await driver?.set({ on: false, level: null });
    expect(sim.sentScripts).toEqual(['LIGHTS_ON', 'LIGHTS_OFF']);
    expect(await driver?.read()).toBeNull();
  });

  it('a power device uses on and off, never toggle', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('moonraker_power', { device: 'frame_lamp' }));
    await driver?.set({ on: true, level: WHITE });
    expect(sim.light('frame_lamp')).toBe('on');
    expect(await driver?.read()).toEqual({ on: true, level: null });
    await driver?.set({ on: false, level: null });
    const posts = sim.received.filter((r) => r.method === 'machine.device_power.post_device');
    expect(posts.map((r) => r.params)).toEqual([
      { device: 'frame_lamp', action: 'on' },
      { device: 'frame_lamp', action: 'off' },
    ]);
  });

  it('Moonraker refusing a locked device rejects with its message', async () => {
    const { adapter, sim } = await ready();
    sim.setStatus({ print_stats: { state: 'printing', filename: 'laser-mouse.gcode' } });
    const driver = adapter.lightDriver?.(light('moonraker_power', { device: 'psu_lamp' }));
    await expect(driver?.set({ on: true, level: WHITE })).rejects.toThrow('while printing');
  });

  it('a strip at 50 % sends brightness 128 with on', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('moonraker_wled', { strip: 'rack' }));
    await driver?.set({ on: true, level: { brightnessPct: 50, colour: '#00ff00' } });
    await driver?.set({ on: false, level: null });
    const posts = sim.received.filter((r) => r.method === 'machine.wled.post_strip');
    expect(posts.map((r) => r.params)).toEqual([
      { strip: 'rack', action: 'on', brightness: 128 },
      { strip: 'rack', action: 'off' },
    ]);
    expect(await driver?.read()).toEqual({ on: false, level: null });
  });

  it("sends the printer's own spelling of a name matched without regard to case", async () => {
    const { adapter, sim } = await ready();
    await adapter
      .lightDriver?.(light('klipper_pin', { pin: 'CASE_LIGHT' }))
      ?.set({ on: true, level: WHITE });
    await adapter
      .lightDriver?.(light('klipper_led', { led: 'Toolhead' }))
      ?.set({ on: false, level: null });
    await adapter
      .lightDriver?.(light('klipper_macro', { onMacro: 'lights_on', offMacro: 'lights_off' }))
      ?.set({ on: true, level: WHITE });
    expect(sim.sentScripts).toEqual([
      'SET_PIN PIN=case_light VALUE=1',
      'SET_LED LED=toolhead RED=0 GREEN=0 BLUE=0 SYNC=0',
      'LIGHTS_ON',
    ]);
  });

  it('a power device on a Moonraker without the power component is "not found", and nothing is requested', async () => {
    const { adapter, sim } = await ready({ pins: { case_light: { pwm: false } } });
    const driver = adapter.lightDriver?.(light('moonraker_power', { device: 'frame_lamp' }));
    const failure = await driver?.set({ on: true, level: WHITE }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LightMissingError);
    expect(failure).toHaveProperty('message', 'frame_lamp not found on this printer');
    expect(failure).toHaveProperty('target', 'frame_lamp');
    await expect(driver?.read()).rejects.toBeInstanceOf(LightMissingError);
    await expect(driver?.read()).rejects.toHaveProperty('target', 'frame_lamp');
    expect(sim.received.map((r) => r.method)).not.toContain('machine.device_power.devices');
  });

  it('a strip on a Moonraker without the wled component is "not found", and nothing is requested', async () => {
    const { adapter, sim } = await ready({ pins: { case_light: { pwm: false } } });
    const driver = adapter.lightDriver?.(light('moonraker_wled', { strip: 'rack' }));
    const failure = await driver?.set({ on: true, level: WHITE }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LightMissingError);
    expect(failure).toHaveProperty('message', 'rack not found on this printer');
    expect(failure).toHaveProperty('target', 'rack');
    await expect(driver?.read()).rejects.toBeInstanceOf(LightMissingError);
    await expect(driver?.read()).rejects.toHaveProperty('target', 'rack');
    expect(sim.received.map((r) => r.method)).not.toContain('machine.wled.strips');
  });

  it('before the adapter knows its components the failure is a plain one', async () => {
    const started = createMoonrakerAdapter(
      { baseUrl: 'http://127.0.0.1:9', apiKey: 'cat-key' },
      { version: '0.0.0-test', ...FAST },
    );
    for (const lit of [
      light('moonraker_power', { device: 'frame_lamp' }),
      light('moonraker_wled', { strip: 'rack' }),
    ]) {
      const driver = started.lightDriver?.(lit);
      const failure = await driver
        ?.set({ on: true, level: WHITE })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(LightMissingError);
      await expect(driver?.read()).rejects.not.toBeInstanceOf(LightMissingError);
    }
  });

  it('before Klipper was ready a pin, an LED or a macro is not called missing either', async () => {
    const started = createMoonrakerAdapter(
      { baseUrl: 'http://127.0.0.1:9', apiKey: 'cat-key' },
      { version: '0.0.0-test', ...FAST },
    );
    for (const lit of [
      light('klipper_pin', { pin: 'case_light' }),
      light('klipper_led', { led: 'toolhead' }),
      light('klipper_macro', { onMacro: 'LIGHTS_ON', offMacro: 'LIGHTS_OFF' }),
    ]) {
      const failure = await started
        .lightDriver?.(lit)
        ?.set({ on: false, level: null })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(LightMissingError);
    }
  });

  it('a pin the printer lacks rejects with "not found on this printer"', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_pin', { pin: 'whisker_lamp' }));
    const failure = await driver?.set({ on: true, level: WHITE }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LightMissingError);
    expect(failure).toHaveProperty('message', 'whisker_lamp not found on this printer');
    expect(failure).toHaveProperty('target', 'whisker_lamp');
    await expect(driver?.read()).rejects.toThrow('not found on this printer');
    await expect(driver?.read()).rejects.toHaveProperty('target', 'whisker_lamp');
    const device = adapter.lightDriver?.(light('moonraker_power', { device: 'whisker_lamp' }));
    await expect(device?.set({ on: true, level: WHITE })).rejects.toThrow(LightMissingError);
    await expect(device?.set({ on: true, level: WHITE })).rejects.toHaveProperty(
      'target',
      'whisker_lamp',
    );
    expect(sim.sentScripts).toEqual([]);
  });

  it('WLED over HTTP is not a printer light', async () => {
    const { adapter } = await ready();
    expect(adapter.lightDriver?.(light('wled_http', { address: '192.168.1.20' }))).toBeNull();
  });

  it('sim.sentScripts shows no other line and only light writes reach the printer', async () => {
    const { adapter, sim } = await ready();
    for (const [kind, params] of [
      ['klipper_pin', { pin: 'case_light' }],
      ['klipper_led', { led: 'toolhead' }],
      ['klipper_macro', { onMacro: 'LIGHTS_ON', offMacro: 'LIGHTS_OFF' }],
      ['moonraker_power', { device: 'frame_lamp' }],
      ['moonraker_wled', { strip: 'rack' }],
    ] as const) {
      const driver = adapter.lightDriver?.(light(kind, params));
      await driver?.set({ on: true, level: WHITE });
      await driver?.read();
      await driver?.set({ on: false, level: null });
    }
    expect(sim.sentScripts).toEqual([
      'SET_PIN PIN=case_light VALUE=1',
      'SET_PIN PIN=case_light VALUE=0',
      'SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1 SYNC=0',
      'SET_LED LED=toolhead RED=0 GREEN=0 BLUE=0 SYNC=0',
      'LIGHTS_ON',
      'LIGHTS_OFF',
    ]);
    const writes = new Set(
      sim.received
        .map((r) => r.method)
        .filter((method) => !(READ_ONLY_METHODS as readonly string[]).includes(method)),
    );
    expect(writes).toEqual(
      new Set([
        'printer.gcode.script',
        'machine.device_power.post_device',
        'machine.wled.post_strip',
      ]),
    );
  });

  it('a printer that is offline rejects the command', async () => {
    const { adapter, sim } = await ready();
    const driver = adapter.lightDriver?.(light('klipper_pin', { pin: 'case_light' }));
    await adapter.stop();
    await expect(driver?.set({ on: false, level: null })).rejects.toThrow('Not connected');
    expect(sim.sentScripts).toEqual([]);
  });
});
