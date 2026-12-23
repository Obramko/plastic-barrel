import type { CheckedDeletePath, CheckedUploadPath } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { type ForceMotion, forceMotionFrom, forceMoveSteps } from './force-move.ts';
import {
  createWriteGuard,
  type GuardedPrinter,
  stepLine,
  WriteRefusedError,
} from './write-guard.ts';

const guard = createWriteGuard();
const tiger = {
  heaters: [
    { id: 'heater_bed', maxTempC: 120 },
    { id: 'extruder', maxTempC: 300 },
  ],
};

describe('the write guard', () => {
  it('lets the lines of typed steps through', () => {
    const lines = [
      stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 60 }),
      stepLine({ kind: 'heaters_off' }),
      stepLine({ kind: 'motors_off' }),
      stepLine({ kind: 'home' }),
    ];
    expect(lines).toEqual([
      'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60',
      'TURN_OFF_HEATERS',
      'M84',
      'G28',
    ]);
    expect(() => guard.gcode(lines, tiger)).not.toThrow();
  });

  it.each([
    ['SAVE_CONFIG'],
    ['M112'],
    ['RESTART'],
    ['FIRMWARE_RESTART'],
    ['SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=60\nSAVE_CONFIG'],
    ['G28 Z'],
    ['G1 Z5'],
    ['set_heater_temperature heater=heater_bed target=60'],
  ])('the guard refuses %j inside printer.gcode.script', (line) => {
    expect(() => guard.gcode([line], tiger)).toThrow(WriteRefusedError);
  });

  it('a heater the printer never listed is refused', () => {
    expect(() =>
      guard.gcode([stepLine({ kind: 'set_heater', heater: 'chamber', targetC: 40 })], tiger),
    ).toThrow('no heater chamber');
  });

  it('a target above the heater limit is refused', () => {
    expect(() =>
      guard.gcode([stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 121 })], tiger),
    ).toThrow(WriteRefusedError);
  });

  it('refuses printer.gcode.script outside the typed steps and unknown methods', () => {
    expect(() => guard.rpc('printer.gcode.script', { script: 'M84' })).toThrow(WriteRefusedError);
    expect(() => guard.rpc('machine.reboot', {})).toThrow(WriteRefusedError);
    expect(() => guard.rpc('printer.objects.query', { objects: {} })).not.toThrow();
  });

  it('takes a spool id only as a number', () => {
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: 7 })).not.toThrow();
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: '7' })).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: 0 })).toThrow(
      WriteRefusedError,
    );
  });

  it('the write guard lets post_spool_id clear a spool and nothing else', () => {
    expect(() => guard.rpc('server.spoolman.post_spool_id', {})).not.toThrow();
    expect(() => guard.rpc('server.spoolman.post_spool_id', undefined)).not.toThrow();
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: null })).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.spoolman.post_spool_id', { spool_id: 7, extra: true })).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.spoolman.post_spool_id', { action: 'delete' })).toThrow(
      WriteRefusedError,
    );
  });

  it('a DELETE through the proxy is refused', () => {
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/spool/7' }),
    ).not.toThrow();
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        use_v2_response: true,
        request_method: 'GET',
        path: '/v1/spool',
        query: 'filament.id=3&allow_archived=false',
      }),
    ).not.toThrow();
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool/7',
        body: { remaining_weight: 1000 },
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool',
        query: 'filament.id=3#/v1/vendor',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', {
        request_method: 'GET',
        path: '/v1/spool?filament.id=3',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'DELETE', path: '/v1/spool/7' }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/vendor' }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.spoolman.proxy', { request_method: 'GET', path: '/v1/spool/../vendor' }),
    ).toThrow(WriteRefusedError);
  });

  const checked = (path: string) => path as CheckedUploadPath;

  it('an upload outside gcodes is refused', () => {
    const path = 'Cat Café/wand-handles-x4.gcode';
    expect(() => guard.upload(path, 'gcodes', checked(path))).not.toThrow();
    expect(() => guard.upload(path, 'config', checked(path))).toThrow(WriteRefusedError);
  });

  it('an upload to a path nobody checked is refused', () => {
    expect(() => guard.upload('printer.gcode', 'gcodes', checked('wand.gcode'))).toThrow(
      WriteRefusedError,
    );
  });

  it('an upload with .. or an empty segment is refused', () => {
    for (const path of ['../printer.cfg', 'farm//wand.gcode', 'farm/./wand.gcode', '/wand.gcode']) {
      expect(() => guard.upload(path, 'gcodes', checked(path))).toThrow(WriteRefusedError);
    }
    expect(() => guard.upload('farm\\wand.gcode', 'gcodes', checked('farm\\wand.gcode'))).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.upload('', 'gcodes', checked(''))).toThrow(WriteRefusedError);
  });

  it('a move goes from a recorded path to a checked one under gcodes', () => {
    const recorded = new Set(['wand.gcode']);
    expect(() => guard.move('wand.gcode', checked('farm/wand.gcode'), recorded)).not.toThrow();
  });

  it('the guard refuses a move of a path the manager never recorded', () => {
    expect(() => guard.move('printer.gcode', checked('a.gcode'), new Set(['wand.gcode']))).toThrow(
      WriteRefusedError,
    );
  });

  it('a move to .. or an empty segment is refused', () => {
    const recorded = new Set(['wand.gcode']);
    expect(() => guard.move('wand.gcode', checked('../printer.cfg'), recorded)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.move('wand.gcode', checked('farm//a.gcode'), recorded)).toThrow(
      WriteRefusedError,
    );
  });

  it('server.files.move is refused as a plain call', () => {
    expect(() => guard.rpc('server.files.move', { source: 'a', dest: 'b' })).toThrow(
      WriteRefusedError,
    );
  });
});

describe('the write guard for lights', () => {
  const mittens = {
    heaters: tiger.heaters,
    lights: {
      pins: { case_light: { pwm: true }, chamber_relay: { pwm: false } },
      leds: ['toolhead'],
      macros: ['LIGHTS_ON', 'LIGHTS_OFF', 'PRINT_START', 'SAVE_CONFIG'],
      devices: ['frame_lamp'],
      strips: ['rack'],
    },
  };
  const pass = (line: string) => () => guard.gcode([line], mittens);

  it('builds the lines of the light steps', () => {
    expect(stepLine({ kind: 'set_pin', pin: 'case_light', value: 0.4 })).toBe(
      'SET_PIN PIN=case_light VALUE=0.4',
    );
    expect(stepLine({ kind: 'set_pin', pin: 'case_light', value: 1 / 3 })).toBe(
      'SET_PIN PIN=case_light VALUE=0.3333',
    );
    expect(stepLine({ kind: 'set_pin', pin: 'case_light', value: 1e-7 })).toBe(
      'SET_PIN PIN=case_light VALUE=0',
    );
    expect(stepLine({ kind: 'set_led', led: 'toolhead', red: 0.6, green: 0.6, blue: 1 })).toBe(
      'SET_LED LED=toolhead RED=0.6 GREEN=0.6 BLUE=1 SYNC=0',
    );
    expect(stepLine({ kind: 'set_led_white', led: 'chamber', white: 0.4 })).toBe(
      'SET_LED LED=chamber WHITE=0.4 SYNC=0',
    );
    expect(stepLine({ kind: 'run_macro', macro: 'LIGHTS_ON' })).toBe('LIGHTS_ON');
  });

  it('SET_PIN for a listed pin with 0.4 passes', () => {
    expect(pass('SET_PIN PIN=case_light VALUE=0.4')).not.toThrow();
    expect(pass('SET_PIN PIN=chamber_relay VALUE=1')).not.toThrow();
    expect(pass('SET_PIN PIN=chamber_relay VALUE=0')).not.toThrow();
  });

  it('a non-PWM pin refuses 0.4', () => {
    expect(pass('SET_PIN PIN=chamber_relay VALUE=0.4')).toThrow('no PWM');
  });

  it('a pin the printer never listed is refused', () => {
    expect(pass('SET_PIN PIN=beeper VALUE=1')).toThrow('no pin beeper');
    expect(() => guard.gcode(['SET_PIN PIN=case_light VALUE=1'], tiger)).toThrow(WriteRefusedError);
  });

  it.each([
    'SET_PIN PIN=case light VALUE=1',
    'SET_PIN PIN=case_light;M112 VALUE=1',
    'SET_PIN PIN=case_light VALUE=1 CYCLE_TIME=0.01',
    'SET_PIN PIN=case_light VALUE=1\nSAVE_CONFIG',
    'LIGHTS_ON;RESTART',
    'LIGHTS ON',
  ])('a name with a space or a semicolon is refused: %j', (line) => {
    expect(pass(line)).toThrow(WriteRefusedError);
  });

  it.each(['NaN', '-0.1', '1.1', '1e-3', 'Infinity'])('value %s is refused', (value) => {
    expect(pass(`SET_PIN PIN=case_light VALUE=${value}`)).toThrow(WriteRefusedError);
  });

  it('SET_LED must end with SYNC=0', () => {
    expect(pass('SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1 SYNC=0')).not.toThrow();
    expect(pass('SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1')).toThrow(WriteRefusedError);
    expect(pass('SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1 SYNC=1')).toThrow(WriteRefusedError);
    expect(pass('SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1 WHITE=1 SYNC=0')).toThrow(
      WriteRefusedError,
    );
  });

  it('SET_LED with WHITE alone passes for a listed LED; any other mix of channels is refused', () => {
    expect(pass('SET_LED LED=toolhead WHITE=0.4 SYNC=0')).not.toThrow();
    expect(pass('SET_LED LED=toolhead WHITE=0 SYNC=0')).not.toThrow();
    expect(pass('SET_LED LED=toolhead WHITE=1')).toThrow(WriteRefusedError);
    expect(pass('SET_LED LED=toolhead SYNC=0')).toThrow(WriteRefusedError);
    expect(pass('SET_LED LED=toolhead RED=1 WHITE=1 SYNC=0')).toThrow(WriteRefusedError);
    expect(pass('SET_LED LED=toolhead WHITE=1 RED=1 GREEN=1 BLUE=1 SYNC=0')).toThrow(
      WriteRefusedError,
    );
    expect(pass('SET_LED LED=toolhead WHITE=1.5 SYNC=0')).toThrow('outside 0 to 1');
    expect(pass('SET_LED LED=frame WHITE=1 SYNC=0')).toThrow('no LED frame');
  });

  it('an LED value above 1 is refused, and an LED the printer lacks', () => {
    expect(pass('SET_LED LED=toolhead RED=1.5 GREEN=1 BLUE=1 SYNC=0')).toThrow('outside 0 to 1');
    expect(pass('SET_LED LED=frame RED=1 GREEN=1 BLUE=1 SYNC=0')).toThrow('no LED frame');
  });

  it('a macro not listed is refused; a listed macro with parameters is refused', () => {
    expect(pass('LIGHTS_ON')).not.toThrow();
    expect(pass('lights_off')).not.toThrow();
    expect(pass('PARTY_MODE')).toThrow(WriteRefusedError);
    expect(pass('PRINT_START BED=60')).toThrow(WriteRefusedError);
    expect(pass('LIGHTS_ON BRIGHTNESS=1')).toThrow(WriteRefusedError);
  });

  it('M112, SAVE_CONFIG and RESTART never pass, even when listed as a macro', () => {
    for (const line of ['M112', 'SAVE_CONFIG', 'RESTART', 'FIRMWARE_RESTART']) {
      expect(pass(line)).toThrow(WriteRefusedError);
    }
  });

  it('a power device takes on and off for a device the printer listed', () => {
    const post =
      (params: unknown, printer: GuardedPrinter | null = mittens) =>
      () =>
        guard.rpc('machine.device_power.post_device', params, printer ?? undefined);
    expect(post({ device: 'frame_lamp', action: 'on' })).not.toThrow();
    expect(post({ device: 'frame_lamp', action: 'off' })).not.toThrow();
    expect(post({ device: 'frame_lamp', action: 'toggle' })).toThrow(WriteRefusedError);
    expect(post({ device: 'printer_psu', action: 'off' })).toThrow('no power device');
    expect(post({ device: 'frame_lamp', action: 'on', extra: 1 })).toThrow(WriteRefusedError);
    expect(post({ device: 'frame_lamp', action: 'on' }, null)).toThrow(WriteRefusedError);
  });

  it('a WLED strip takes on and off and a brightness from 1 to 255', () => {
    const post =
      (params: unknown, printer: GuardedPrinter | null = mittens) =>
      () =>
        guard.rpc('machine.wled.post_strip', params, printer ?? undefined);
    expect(post({ strip: 'rack', action: 'on', brightness: 128 })).not.toThrow();
    expect(post({ strip: 'rack', action: 'off' })).not.toThrow();
    expect(post({ strip: 'rack', action: 'toggle' })).toThrow(WriteRefusedError);
    for (const brightness of [0, 256, 12.5, '128']) {
      expect(post({ strip: 'rack', action: 'on', brightness })).toThrow(WriteRefusedError);
    }
    expect(post({ strip: 'rack', action: 'on', preset: 3 })).toThrow(WriteRefusedError);
    expect(post({ strip: 'shelf', action: 'on' })).toThrow('no WLED strip');
    expect(post({ strip: 'rack', action: 'on' }, null)).toThrow(WriteRefusedError);
  });

  it('printer.gcode.script is still refused in rpc, with the printer too', () => {
    expect(() => guard.rpc('printer.gcode.script', { script: 'LIGHTS_ON' }, mittens)).toThrow(
      WriteRefusedError,
    );
  });
});

describe('the emergency stop', () => {
  it('printer.print.resume passes with no parameters, and with one is refused', () => {
    expect(() => guard.rpc('printer.print.resume', {})).not.toThrow();
    expect(() => guard.rpc('printer.print.resume', { script: 'SAVE_CONFIG' })).toThrow(
      WriteRefusedError,
    );
  });

  it('printer.emergency_stop passes with no parameters', () => {
    expect(() => guard.rpc('printer.emergency_stop', {})).not.toThrow();
  });

  it('printer.emergency_stop with a parameter is refused', () => {
    expect(() => guard.rpc('printer.emergency_stop', { script: 'SAVE_CONFIG' })).toThrow(
      WriteRefusedError,
    );
  });
});

describe('restarting Klipper', () => {
  const stopped = { ...tiger, klippy: 'shutdown' } as const;

  it.each(['printer.restart', 'printer.firmware_restart'])(
    '%s passes on a printer in shutdown or error',
    (method) => {
      expect(() => guard.rpc(method, {}, stopped)).not.toThrow();
      expect(() => guard.rpc(method, {}, { ...tiger, klippy: 'error' })).not.toThrow();
    },
  );

  it.each(['printer.restart', 'printer.firmware_restart'])(
    '%s is refused on a Klipper that runs, since it would end a print',
    (method) => {
      expect(() => guard.rpc(method, {}, { ...tiger, klippy: 'ready' })).toThrow(WriteRefusedError);
      expect(() => guard.rpc(method, {}, { ...tiger, klippy: 'startup' })).toThrow(
        WriteRefusedError,
      );
      expect(() => guard.rpc(method, {}, tiger)).toThrow(WriteRefusedError);
      expect(() => guard.rpc(method, {})).toThrow(WriteRefusedError);
    },
  );

  it('a firmware restart may interrupt a Klipper that runs when a person said so', () => {
    for (const klippy of ['ready', 'startup'] as const) {
      expect(() =>
        guard.rpc('printer.firmware_restart', {}, { ...tiger, klippy, interrupt: true }),
      ).not.toThrow();
    }
    expect(() =>
      guard.rpc(
        'printer.firmware_restart',
        {},
        { ...tiger, klippy: 'disconnected', interrupt: true },
      ),
    ).toThrow(WriteRefusedError);
  });

  it('a Klipper restart never interrupts a Klipper that runs', () => {
    expect(() =>
      guard.rpc('printer.restart', {}, { ...tiger, klippy: 'ready', interrupt: true }),
    ).toThrow(WriteRefusedError);
  });

  it.each(['printer.restart', 'printer.firmware_restart'])(
    '%s goes to a free Klipper that runs when a person asked for it once the printer is free',
    (method) => {
      for (const job of ['standby', 'complete', 'cancelled', 'error'] as const) {
        expect(() =>
          guard.rpc(method, {}, { ...tiger, klippy: 'ready', job, free: true }),
        ).not.toThrow();
      }
    },
  );

  it.each(['printer.restart', 'printer.firmware_restart'])(
    '%s never goes to a printer that prints, is paused or whose job is unknown, even when asked for once it is free',
    (method) => {
      for (const job of ['printing', 'paused', null] as const) {
        expect(() => guard.rpc(method, {}, { ...tiger, klippy: 'ready', job, free: true })).toThrow(
          WriteRefusedError,
        );
      }
      expect(() =>
        guard.rpc(method, {}, { ...tiger, klippy: 'startup', job: 'standby', free: true }),
      ).toThrow(WriteRefusedError);
      expect(() => guard.rpc(method, {}, { ...tiger, klippy: 'ready', job: 'standby' })).toThrow(
        WriteRefusedError,
      );
    },
  );

  it('a restart with a parameter is refused', () => {
    expect(() => guard.rpc('printer.restart', { script: 'SAVE_CONFIG' }, stopped)).toThrow(
      WriteRefusedError,
    );
  });

  it('the G-code lines stay refused', () => {
    expect(() => guard.gcode(['FIRMWARE_RESTART'], tiger)).toThrow(WriteRefusedError);
    expect(() => guard.gcode(['RESTART'], tiger)).toThrow(WriteRefusedError);
  });
});

describe('starting a print', () => {
  const recorded = { ...tiger, recordedPaths: new Set(['Cat Café/Wand handles x4 v1.gcode']) };

  it('passes a path the manager recorded on the printer', () => {
    expect(() =>
      guard.rpc('printer.print.start', { filename: 'Cat Café/Wand handles x4 v1.gcode' }, recorded),
    ).not.toThrow();
  });

  it('a start for a path the manager did not record on the printer is refused', () => {
    expect(() => guard.rpc('printer.print.start', { filename: 'other.gcode' }, recorded)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('printer.print.start', { filename: 'other.gcode' }, tiger)).toThrow(
      WriteRefusedError,
    );
  });

  it('printer.print.start with extra parameters is refused', () => {
    expect(() =>
      guard.rpc(
        'printer.print.start',
        { filename: 'Cat Café/Wand handles x4 v1.gcode', delay: 1 },
        recorded,
      ),
    ).toThrow(WriteRefusedError);
  });

  it('a bed target is clamped by the caller and refused above max_temp by the guard', () => {
    const line = stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 121 });
    expect(() => guard.gcode([line], tiger)).toThrow(WriteRefusedError);
  });

  it('a delete takes a recorded path under gcodes and nothing else', () => {
    const recorded = new Set(['Cleared.gcode']);
    expect(() => guard.remove('Cleared.gcode', recorded)).not.toThrow();
    expect(() => guard.remove('wand.gcode', recorded)).toThrow(WriteRefusedError);
    expect(() => guard.remove('../printer.cfg', new Set(['../printer.cfg']))).toThrow(
      WriteRefusedError,
    );
  });

  it('a clean-up takes the checked path of a print file under gcodes and nothing else', () => {
    const checked = (path: string) => path as CheckedDeletePath;
    const mouse = 'Shared/Laser mouse shell v5.gcode';
    expect(() => guard.cleanUp(mouse, checked(mouse))).not.toThrow();
    expect(() => guard.cleanUp(mouse, checked('other.gcode'))).toThrow(WriteRefusedError);
    for (const path of [
      '../printer.cfg',
      'notes.txt',
      '.thumbs/a.gcode',
      'a//b.gcode',
      'a\\b.gcode',
    ]) {
      expect(() => guard.cleanUp(path, checked(path)), path).toThrow(WriteRefusedError);
    }
  });

  it('server.files.delete_file is refused as a plain call', () => {
    expect(() => guard.rpc('server.files.delete_file', { path: 'gcodes/a.gcode' })).toThrow(
      WriteRefusedError,
    );
  });
});

describe('the steps of printer control', () => {
  const simba: GuardedPrinter = {
    heaters: [
      { id: 'heater_bed', maxTempC: 110 },
      { id: 'extruder', maxTempC: 300 },
      { id: 'extruder1', maxTempC: 280 },
    ],
    macros: ['FILAMENT_IN', 'LOAD_FILAMENT', 'PURR_CLEAN_NOZZLE'],
    tools: 2,
    job: 'standby',
  };
  const loading = { macro: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', toolParam: 'TOOL' };

  it('a pause and a cancel take no parameters', () => {
    expect(() => guard.rpc('printer.print.pause', {})).not.toThrow();
    expect(() => guard.rpc('printer.print.cancel', {})).not.toThrow();
    expect(() => guard.rpc('printer.print.pause', { now: true })).toThrow(WriteRefusedError);
    expect(() => guard.rpc('printer.print.cancel', { reason: 'cat' })).toThrow(WriteRefusedError);
  });

  it('a move is one block that saves and restores the G-code state', () => {
    const line = stepLine({ kind: 'move', axis: 'X', distanceMm: 10, feedMmMin: 6000 });
    expect(line).toBe(
      'SAVE_GCODE_STATE NAME=pb_move\nG91\nG1 X10 F6000\nRESTORE_GCODE_STATE NAME=pb_move',
    );
    expect(() => guard.gcode([line], simba)).not.toThrow();
    const down = stepLine({ kind: 'move', axis: 'Z', distanceMm: -0.1, feedMmMin: 600 });
    expect(down).toContain('G1 Z-0.1 F600');
    expect(() => guard.gcode([down], simba)).not.toThrow();
  });

  it('waits for the end of a move, and nowhere else', () => {
    const move = stepLine({ kind: 'move', axis: 'X', distanceMm: 10, feedMmMin: 6000 });
    expect(stepLine({ kind: 'wait_moves' })).toBe('M400');
    expect(() => guard.gcode([move, 'M400'], simba)).not.toThrow();
    for (const sent of [['M400'], ['M400', move], ['G28', 'M400'], [move, 'M400', 'M400']]) {
      expect(() => guard.gcode(sent, simba)).toThrow(WriteRefusedError);
    }
    const tooFar = stepLine({ kind: 'move', axis: 'X', distanceMm: 7, feedMmMin: 6000 });
    expect(() => guard.gcode([tooFar, 'M400'], simba)).toThrow(WriteRefusedError);
  });

  it.each([
    ['a distance off the step list', { axis: 'X', distanceMm: 7, feedMmMin: 6000 }],
    ['50 mm on Z', { axis: 'Z', distanceMm: 50, feedMmMin: 600 }],
    ['a feed rate too fast', { axis: 'Y', distanceMm: 1, feedMmMin: 50_000 }],
    ['a feed rate of 0', { axis: 'Y', distanceMm: 1, feedMmMin: 0 }],
    ['the extruder', { axis: 'E', distanceMm: 10, feedMmMin: 300 }],
  ])('a move with %s is refused', (_, move) => {
    const line = stepLine({
      kind: 'move',
      ...(move as { axis: 'X'; distanceMm: number; feedMmMin: number }),
    });
    expect(() => guard.gcode([line], simba)).toThrow(WriteRefusedError);
  });

  describe('a forced move', () => {
    const motion = forceMotionFrom({
      printer: { kinematics: 'cartesian', max_accel: 3000, max_z_accel: 200 },
      stepper_x: {},
      stepper_y: {},
      stepper_z: {},
      stepper_z1: {},
      force_move: { enable_force_move: true },
    }) as ForceMotion;
    const free = { ...simba, forceMotion: motion };
    const lines = (axis: 'X' | 'Z', distanceMm: number) =>
      forceMoveSteps(motion, axis, distanceMm).map(stepLine);

    it('passes whole in every direction, and during a pause, but not while a print runs', () => {
      expect(() => guard.gcode(lines('Z', 10), free)).not.toThrow();
      expect(() => guard.gcode(lines('Z', -10), free)).not.toThrow();
      expect(() => guard.gcode(lines('X', -50), { ...free, job: 'paused' })).not.toThrow();
      for (const job of ['printing', null] as const) {
        expect(() => guard.gcode(lines('X', -1), { ...free, job })).toThrow(WriteRefusedError);
      }
      expect(() => guard.gcode(lines('X', -1), simba)).toThrow(WriteRefusedError);
    });

    it('waits for its end, and only there', () => {
      expect(() => guard.gcode([...lines('Z', 10), 'M400'], free)).not.toThrow();
      expect(() => guard.gcode(['M400', ...lines('X', 1)], free)).toThrow(WriteRefusedError);
      expect(() => guard.gcode([...lines('X', 1), 'M400'], { ...free, job: 'printing' })).toThrow(
        WriteRefusedError,
      );
    });

    it.each([
      ['one motor of two', ['FORCE_MOVE STEPPER=stepper_z DISTANCE=0.5 VELOCITY=10 ACCEL=200']],
      [
        'a distance off the list',
        ['FORCE_MOVE STEPPER=stepper_x DISTANCE=70 VELOCITY=100 ACCEL=3000'],
      ],
      ['another speed', ['FORCE_MOVE STEPPER=stepper_x DISTANCE=1 VELOCITY=900 ACCEL=3000']],
      ['another motor', ['FORCE_MOVE STEPPER=extruder DISTANCE=1 VELOCITY=100 ACCEL=3000']],
      ['another line with it', [...lines('X', 1), 'G28']],
      ['lower case', ['force_move STEPPER=stepper_x DISTANCE=1 VELOCITY=100 ACCEL=3000']],
    ])('is refused with %s', (_, sent) => {
      expect(() => guard.gcode(sent, free)).toThrow(WriteRefusedError);
    });
  });

  it.each([
    ['G91'],
    ['G1 X10 F6000'],
    ['SAVE_GCODE_STATE NAME=pb_move\nG91\nG1 X10 F6000'],
    ['SAVE_GCODE_STATE NAME=pb_move\nG91\nG1 X10 Y10 F6000\nRESTORE_GCODE_STATE NAME=pb_move'],
  ])('a move outside its block is refused: %j', (line) => {
    expect(() => guard.gcode([line], simba)).toThrow(WriteRefusedError);
  });

  it('excluding an object quotes its name, so a name with spaces stays whole', () => {
    expect(stepLine({ kind: 'exclude_object', name: 'HANDLE_1' })).toBe(
      'EXCLUDE_OBJECT NAME="HANDLE_1"',
    );
    expect(stepLine({ kind: 'exclude_object', name: 'FEATHER CLIP 2' })).toBe(
      'EXCLUDE_OBJECT NAME="FEATHER CLIP 2"',
    );
    for (const name of ['HANDLE_1', 'FEATHER CLIP 2', 'laser-mouse.stl_id_0_copy_1']) {
      expect(() => guard.gcode([stepLine({ kind: 'exclude_object', name })], simba)).not.toThrow();
    }
  });

  it.each([
    ['EXCLUDE_OBJECT NAME="A" RESET=1'],
    ['EXCLUDE_OBJECT RESET=1'],
    ['EXCLUDE_OBJECT NAME="A"B"'],
    ['EXCLUDE_OBJECT NAME="A;SAVE_CONFIG"'],
    ['EXCLUDE_OBJECT NAME="A\\"'],
    ['EXCLUDE_OBJECT NAME=""'],
    ['EXCLUDE_OBJECT NAME="A"\nSAVE_CONFIG'],
  ])('an exclusion other than of one plain name is refused: %j', (line) => {
    expect(() => guard.gcode([line], simba)).toThrow(WriteRefusedError);
  });

  it('the end of the repeats passes only while a job prints or is paused', () => {
    const line = stepLine({ kind: 'end_repeats' });
    expect(line).toBe('SDCARD_LOOP_DESIST');
    for (const job of ['printing', 'paused'] as const) {
      expect(() => guard.gcode([line], { ...simba, job })).not.toThrow();
    }
    for (const job of ['standby', 'complete', 'cancelled', 'error', null] as const) {
      expect(() => guard.gcode([line], { ...simba, job })).toThrow(WriteRefusedError);
    }
  });

  it.each(['SDCARD_LOOP_DESIST X=1', 'SDCARD_LOOP_BEGIN COUNT=0', 'SDCARD_LOOP_END', 'M808 K'])(
    'another line about repeats is refused: %s',
    (line) => {
      expect(() => guard.gcode([line], { ...simba, job: 'printing' })).toThrow(WriteRefusedError);
    },
  );

  it('a babystep passes only by the steps of the list', () => {
    expect(stepLine({ kind: 'babystep', adjustMm: -0.025 })).toBe(
      'SET_GCODE_OFFSET Z_ADJUST=-0.025 MOVE=1',
    );
    for (const adjustMm of [0.01, -0.01, 0.025, 0.05, -0.05]) {
      expect(() => guard.gcode([stepLine({ kind: 'babystep', adjustMm })], simba)).not.toThrow();
    }
    for (const adjustMm of [0.02, 0.5, 1, -0.1]) {
      expect(() => guard.gcode([stepLine({ kind: 'babystep', adjustMm })], simba)).toThrow(
        WriteRefusedError,
      );
    }
    expect(() => guard.gcode(['SET_GCODE_OFFSET Z=-5 MOVE=1'], simba)).toThrow(WriteRefusedError);
  });

  it('feeds filament by one fixed block, never while a print runs', () => {
    const feed = stepLine({ kind: 'feed_filament' });
    expect(feed).toBe(
      'SAVE_GCODE_STATE NAME=pb_feed\nM83\nG1 E50 F300\nRESTORE_GCODE_STATE NAME=pb_feed',
    );
    for (const job of ['standby', 'paused', 'complete'] as const) {
      expect(() => guard.gcode([feed], { ...simba, job })).not.toThrow();
    }
    expect(() => guard.gcode([feed], { ...simba, job: 'printing' })).toThrow(WriteRefusedError);
    expect(() => guard.gcode([feed], { ...simba, job: null })).toThrow(WriteRefusedError);
    for (const other of ['G1 E50 F300', feed.replace('E50', 'E500'), `${feed}\nSAVE_CONFIG`]) {
      expect(() => guard.gcode([other], { ...simba, job: 'standby' })).toThrow(WriteRefusedError);
    }
  });

  it('a Z offset is applied from the probe or the endstop', () => {
    expect(stepLine({ kind: 'apply_z_offset', source: 'probe' })).toBe('Z_OFFSET_APPLY_PROBE');
    expect(stepLine({ kind: 'apply_z_offset', source: 'endstop' })).toBe('Z_OFFSET_APPLY_ENDSTOP');
    expect(() =>
      guard.gcode(['Z_OFFSET_APPLY_PROBE', 'Z_OFFSET_APPLY_ENDSTOP'], simba),
    ).not.toThrow();
  });

  it('SAVE_CONFIG passes as its own step only while the job is idle', () => {
    const line = stepLine({ kind: 'save_config' });
    expect(line).toBe('SAVE_CONFIG');
    for (const job of ['standby', 'complete', 'cancelled', 'error'] as const) {
      expect(() => guard.gcode(['Z_OFFSET_APPLY_PROBE', line], { ...simba, job })).not.toThrow();
    }
    for (const job of ['printing', 'paused'] as const) {
      expect(() => guard.gcode([line], { ...simba, job })).toThrow(WriteRefusedError);
    }
    expect(() => guard.gcode([line], { ...simba, job: null })).toThrow(WriteRefusedError);
    expect(() => guard.gcode(['SAVE_CONFIG X=1'], simba)).toThrow(WriteRefusedError);
    expect(() => guard.gcode(['G28\nSAVE_CONFIG'], simba)).toThrow(WriteRefusedError);
  });

  it('levelling and the bed mesh pass by their fixed names', () => {
    const lines = [
      stepLine({ kind: 'level', command: 'Z_TILT_ADJUST' }),
      stepLine({ kind: 'level', command: 'QUAD_GANTRY_LEVEL' }),
      stepLine({ kind: 'bed_mesh' }),
    ];
    expect(lines).toEqual(['Z_TILT_ADJUST', 'QUAD_GANTRY_LEVEL', 'BED_MESH_CALIBRATE']);
    expect(() => guard.gcode(lines, simba)).not.toThrow();
    expect(() => guard.gcode(['BED_MESH_CALIBRATE PROFILE=cat'], simba)).toThrow(WriteRefusedError);
  });

  it('measuring the bed screws passes only without parameters', () => {
    const line = stepLine({ kind: 'screws_tilt' });
    expect(line).toBe('SCREWS_TILT_CALCULATE');
    expect(() => guard.gcode([line], simba)).not.toThrow();
    expect(() => guard.gcode(['SCREWS_TILT_CALCULATE DIRECTION=CW'], simba)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.gcode(['SCREWS_TILT_CALCULATE MAX_DEVIATION=0.1'], simba)).toThrow(
      WriteRefusedError,
    );
  });

  it('a bound macro takes its temperature and tool parameters', () => {
    const line = stepLine({
      kind: 'bound_macro',
      macro: 'FILAMENT_IN',
      temp: { param: 'EXTRUDER_TEMP', valueC: 220 },
      tool: { param: 'TOOL', index: 1 },
    });
    expect(line).toBe('FILAMENT_IN EXTRUDER_TEMP=220 TOOL=1');
    expect(() => guard.gcode([line], { ...simba, binding: loading })).not.toThrow();
    expect(() =>
      guard.gcode([stepLine({ kind: 'bound_macro', macro: 'LOAD_FILAMENT' })], simba),
    ).not.toThrow();
  });

  it.each([
    ['a macro the printer does not list', 'HISS EXTRUDER_TEMP=220'],
    ['a temperature above the tool limit', 'FILAMENT_IN EXTRUDER_TEMP=290 TOOL=1'],
    ['a tool the printer lacks', 'FILAMENT_IN EXTRUDER_TEMP=220 TOOL=2'],
    ['another parameter', 'FILAMENT_IN EXTRUDER_TEMP=220 SPEED=5'],
    ['a temperature that is not a number', 'FILAMENT_IN EXTRUDER_TEMP=hot'],
    ['a tool that is not a whole number', 'FILAMENT_IN TOOL=0.5'],
    ['a parameter given twice', 'FILAMENT_IN TOOL=0 TOOL=1'],
  ])('a bound macro with %s is refused', (_, line) => {
    expect(() => guard.gcode([line], { ...simba, binding: loading })).toThrow(WriteRefusedError);
  });

  it('a macro with parameters needs its binding', () => {
    expect(() => guard.gcode(['FILAMENT_IN EXTRUDER_TEMP=220'], simba)).toThrow(WriteRefusedError);
  });

  it('a macro of the farm runs by its bare name', () => {
    expect(() =>
      guard.gcode([stepLine({ kind: 'run_macro', macro: 'PURR_CLEAN_NOZZLE' })], simba),
    ).not.toThrow();
  });
});

describe('fan speeds', () => {
  const tabby: GuardedPrinter = {
    heaters: [{ id: 'extruder', maxTempC: 300 }],
    fans: { part: true, generic: ['exhaust'] },
  };

  it('sets the part cooling fan by M106 and a generic fan by SET_FAN_SPEED', () => {
    const part = stepLine({ kind: 'set_fan', fan: 'fan', speedPct: 40 });
    const exhaust = stepLine({ kind: 'set_fan', fan: 'fan_generic exhaust', speedPct: 100 });
    expect(part).toBe('M106 S102');
    expect(exhaust).toBe('SET_FAN_SPEED FAN=exhaust SPEED=1');
    expect(stepLine({ kind: 'set_fan', fan: 'fan', speedPct: 0 })).toBe('M106 S0');
    expect(() => guard.gcode([part, exhaust], tabby)).not.toThrow();
  });

  it.each([
    ['M106 S256'],
    ['M106 S-1'],
    ['M106 S100 P1'],
    ['SET_FAN_SPEED FAN=exhaust SPEED=1.5'],
    ['SET_FAN_SPEED FAN=hotend SPEED=1'],
    ['SET_FAN_SPEED FAN=exhaust SPEED=0.5 TEMPLATE=x'],
  ])('refuses %j', (line) => {
    expect(() => guard.gcode([line], tabby)).toThrow(WriteRefusedError);
  });

  it('refuses the part fan on a printer without one', () => {
    expect(() =>
      guard.gcode(['M106 S10'], { ...tabby, fans: { part: false, generic: [] } }),
    ).toThrow(WriteRefusedError);
  });
});

describe('a built-in command a printer overrides with a macro of the same name', () => {
  // Some firmware wraps a built-in command in a `gcode_macro` of its own name (`rename_existing`),
  // which still takes the built-in's parameters. Such a line is still the built-in step.
  const whiskers: GuardedPrinter = {
    heaters: [
      { id: 'heater_bed', maxTempC: 110 },
      { id: 'extruder', maxTempC: 300 },
      { id: 'extruder1', maxTempC: 300 },
    ],
    lights: {
      pins: { case_light: { pwm: true } },
      leds: ['toolhead'],
      macros: [],
      devices: [],
      strips: [],
    },
    macros: [
      'SET_HEATER_TEMPERATURE',
      'SET_LED',
      'SET_PIN',
      'M106',
      'SET_FAN_SPEED',
      'SET_GCODE_OFFSET',
      'G28',
      'TURN_OFF_HEATERS',
      'FILAMENT_IN',
    ],
    fans: { part: true, generic: ['exhaust'] },
    tools: 2,
  };

  it('lets the lines of the built-in steps through', () => {
    const lines = [
      stepLine({ kind: 'set_heater', heater: 'extruder1', targetC: 215 }),
      stepLine({ kind: 'set_heater', heater: 'heater_bed', targetC: 60 }),
      stepLine({ kind: 'set_heater', heater: 'extruder', targetC: 0 }),
      stepLine({ kind: 'set_led', led: 'toolhead', red: 1, green: 0.5, blue: 0 }),
      stepLine({ kind: 'set_led_white', led: 'toolhead', white: 0.4 }),
      stepLine({ kind: 'set_pin', pin: 'case_light', value: 0.5 }),
      stepLine({ kind: 'set_fan', fan: 'fan', speedPct: 40 }),
      stepLine({ kind: 'set_fan', fan: 'fan_generic exhaust', speedPct: 100 }),
      stepLine({ kind: 'babystep', adjustMm: 0.01 }),
      stepLine({ kind: 'home' }),
      stepLine({ kind: 'heaters_off' }),
    ];
    for (const line of lines) {
      expect(() => guard.gcode([line], whiskers), line).not.toThrow();
    }
  });

  it.each([
    ['a heater the printer lacks', 'SET_HEATER_TEMPERATURE HEATER=extruder2 TARGET=200'],
    ['a target above max_temp', 'SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=111'],
    ['another parameter', 'SET_HEATER_TEMPERATURE HEATER=extruder TARGET=200 WAIT=1'],
    ['an LED the printer lacks', 'SET_LED LED=chamber RED=1 GREEN=1 BLUE=1 SYNC=0'],
    ['a colour above 1', 'SET_LED LED=toolhead RED=2 GREEN=1 BLUE=1 SYNC=0'],
    ['an LED line in another form', 'SET_LED LED=toolhead RED=1 GREEN=1 BLUE=1 INDEX=2'],
    ['a pin the printer lacks', 'SET_PIN PIN=buzzer VALUE=1'],
    ['a pin value above 1', 'SET_PIN PIN=case_light VALUE=2'],
    ['a fan speed above 255', 'M106 S256'],
    ['a fan the printer lacks', 'SET_FAN_SPEED FAN=hotend SPEED=1'],
  ])('still refuses %s', (_, line) => {
    expect(() => guard.gcode([line], whiskers)).toThrow(WriteRefusedError);
  });

  it('a macro bound under a built-in name still checks its line as the built-in', () => {
    const binding = { macro: 'SET_HEATER_TEMPERATURE', tempParam: 'TARGET', toolParam: null };
    expect(() =>
      guard.gcode(['SET_HEATER_TEMPERATURE HEATER=extruder TARGET=200'], {
        ...whiskers,
        binding,
      }),
    ).not.toThrow();
    expect(() =>
      guard.gcode(['SET_HEATER_TEMPERATURE HEATER=extruder TARGET=310'], {
        ...whiskers,
        binding,
      }),
    ).toThrow(WriteRefusedError);
  });

  it('a line in no built-in form still goes by the macro rules', () => {
    const loading = { macro: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', toolParam: 'TOOL' };
    expect(() =>
      guard.gcode(['FILAMENT_IN EXTRUDER_TEMP=220 TOOL=1'], { ...whiskers, binding: loading }),
    ).not.toThrow();
    expect(() => guard.gcode(['FILAMENT_IN EXTRUDER_TEMP=220'], whiskers)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.gcode(['SET_HEATER_TEMPERATURE'], whiskers)).not.toThrow();
  });
});

describe('the farm’s config file and its macro variables', () => {
  const whiskers: GuardedPrinter = {
    heaters: [{ id: 'extruder', maxTempC: 300 }],
    macros: ['_PB_CONFIG', '_PB_RUNOUT', 'PURR_CLEAN_NOZZLE'],
    job: 'printing',
  };

  it('sets a number on a variable of the farm’s own macro, even while it prints', () => {
    const line = stepLine({
      kind: 'set_farm_variable',
      macro: '_PB_RUNOUT',
      variable: 'extra_mm',
      value: 550,
    });
    expect(line).toBe('SET_GCODE_VARIABLE MACRO=_PB_RUNOUT VARIABLE=extra_mm VALUE=550');
    expect(() => guard.gcode([line], whiskers)).not.toThrow();
  });

  it.each([
    ['another macro', 'SET_GCODE_VARIABLE MACRO=PURR_CLEAN_NOZZLE VARIABLE=extra_mm VALUE=1'],
    ['a macro the printer does not list', 'SET_GCODE_VARIABLE MACRO=_PB_HISS VARIABLE=x VALUE=1'],
    [
      'a value that is not a number',
      'SET_GCODE_VARIABLE MACRO=_PB_RUNOUT VARIABLE=extra_mm VALUE="M112"',
    ],
    [
      'something after the value',
      'SET_GCODE_VARIABLE MACRO=_PB_RUNOUT VARIABLE=extra_mm VALUE=1 X=2',
    ],
    ['an expression', 'SET_GCODE_VARIABLE MACRO=_PB_RUNOUT VARIABLE=extra_mm VALUE=1+1'],
  ])('refuses %s', (_, line) => {
    expect(() => guard.gcode([line], whiskers)).toThrow(WriteRefusedError);
  });

  it('writes only plastic-barrel.cfg into the config folder', () => {
    expect(() => guard.configUpload('plastic-barrel.cfg')).not.toThrow();
    expect(() => guard.configUpload('printer.cfg')).toThrow(WriteRefusedError);
    expect(() => guard.configUpload('../plastic-barrel.cfg')).toThrow(WriteRefusedError);
    expect(() => guard.configUpload('macros/plastic-barrel.cfg')).toThrow(WriteRefusedError);
  });
});

describe('the spool of a tool', () => {
  const idex: GuardedPrinter = {
    heaters: [{ id: 'extruder', maxTempC: 300 }],
    macros: ['T0', 'T1', 'PURR_CLEAN_NOZZLE'],
    job: 'printing',
  };

  it('sets and clears the spool of a listed tool macro, even while it prints', () => {
    const lines = [
      stepLine({ kind: 'save_tool_spool', tool: 0, spoolId: null }),
      stepLine({ kind: 'set_tool_spool', tool: 0, spoolId: null }),
      stepLine({ kind: 'save_tool_spool', tool: 1, spoolId: 57 }),
      stepLine({ kind: 'set_tool_spool', tool: 1, spoolId: 57 }),
    ];
    expect(lines).toEqual([
      'SAVE_VARIABLE VARIABLE=t0__spool_id VALUE=None',
      'SET_GCODE_VARIABLE MACRO=T0 VARIABLE=spool_id VALUE=None',
      'SAVE_VARIABLE VARIABLE=t1__spool_id VALUE=57',
      'SET_GCODE_VARIABLE MACRO=T1 VARIABLE=spool_id VALUE=57',
    ]);
    expect(() => guard.gcode(lines, idex)).not.toThrow();
  });

  it.each([
    ['a tool without a macro', 'SET_GCODE_VARIABLE MACRO=T2 VARIABLE=spool_id VALUE=57'],
    ['a saved tool without a macro', 'SAVE_VARIABLE VARIABLE=t2__spool_id VALUE=57'],
    ['another variable of the tool', 'SET_GCODE_VARIABLE MACRO=T0 VARIABLE=colour VALUE=57'],
    ['another saved variable', 'SAVE_VARIABLE VARIABLE=z_offset VALUE=57'],
    ['another macro', 'SET_GCODE_VARIABLE MACRO=PURR_CLEAN_NOZZLE VARIABLE=spool_id VALUE=57'],
    ['zero', 'SET_GCODE_VARIABLE MACRO=T0 VARIABLE=spool_id VALUE=0'],
    ['another literal', 'SAVE_VARIABLE VARIABLE=t0__spool_id VALUE=True'],
    ['something after the value', 'SAVE_VARIABLE VARIABLE=t0__spool_id VALUE=57 X=1'],
  ])('refuses %s', (_, line) => {
    expect(() => guard.gcode([line], idex)).toThrow(WriteRefusedError);
  });
});

describe('the bed measurement steps', () => {
  const mittens: GuardedPrinter = {
    ...tiger,
    axisLimits: { minX: 0, minY: 0, maxX: 220, maxY: 220 },
    meshProfiles: ['default', 'cat_bed'],
  };

  it('parks over a point inside the axis limits and leaves the G-code state as it was', () => {
    const line = stepLine({ kind: 'park', x: 110, y: 110, z: 10 });
    expect(line).toBe(
      'SAVE_GCODE_STATE NAME=pb_park\nG90\nG1 Z10 F600\nG1 X110 Y110 F6000\nRESTORE_GCODE_STATE NAME=pb_park',
    );
    expect(() => guard.gcode([line], mittens)).not.toThrow();
  });

  it.each([
    [{ x: 221, y: 110, z: 10 }],
    [{ x: 110, y: -1, z: 10 }],
    [{ x: 110, y: 110, z: 0 }],
    [{ x: 110, y: 110, z: 101 }],
    [{ x: Number.NaN, y: 110, z: 10 }],
  ])('refuses a park outside the limits: %o', (point) => {
    const line = stepLine({ kind: 'park', ...point });
    expect(() => guard.gcode([line], mittens)).toThrow(WriteRefusedError);
  });

  it('refuses a park on a printer whose axis limits are unknown', () => {
    const line = stepLine({ kind: 'park', x: 110, y: 110, z: 10 });
    expect(() => guard.gcode([line], tiger)).toThrow(WriteRefusedError);
  });

  it('sends the measurement command it is given once the command parses', () => {
    const lines = ['Z_TILT_ADJUST', 'BED_MESH_CALIBRATE PROFILE=plastic_barrel'];
    expect(stepLine({ kind: 'bed_measure', lines })).toBe(lines.join('\n'));
    expect(() => guard.gcode(lines, { ...mittens, measureCommand: lines })).not.toThrow();
    const wrapper = ['MEASURE_CAT_BED PROFILE=plastic_barrel'];
    expect(() => guard.gcode(wrapper, { ...mittens, measureCommand: wrapper })).not.toThrow();
  });

  it.each([
    [['BED_MESH_CALIBRATE']],
    [['BED_MESH_CALIBRATE PROFILE=default']],
    [['BED_MESH_PROFILE REMOVE=default']],
    [['G28']],
    [['MEASURE_CAT_BED; M112']],
    [['SAVE_CONFIG']],
  ])('refuses a measurement command that does not parse: %o', (lines) => {
    const idle = { ...mittens, job: 'standby' as const, measureCommand: lines };
    expect(() => guard.gcode(lines, idle)).toThrow(WriteRefusedError);
  });

  it('refuses a measurement line it was not given as the command', () => {
    const line = 'MEASURE_CAT_BED PROFILE=plastic_barrel';
    expect(() => guard.gcode([line], mittens)).toThrow(WriteRefusedError);
  });

  it('removes only the farm profile, loads only a listed profile and clears the mesh', () => {
    const lines = [
      stepLine({ kind: 'mesh_remove' }),
      stepLine({ kind: 'mesh_load', profile: 'cat_bed' }),
      stepLine({ kind: 'mesh_clear' }),
    ];
    expect(lines).toEqual([
      'BED_MESH_PROFILE REMOVE=plastic_barrel',
      'BED_MESH_PROFILE LOAD=cat_bed',
      'BED_MESH_CLEAR',
    ]);
    expect(() => guard.gcode(lines, mittens)).not.toThrow();
    expect(() => guard.gcode(['BED_MESH_PROFILE REMOVE=default'], mittens)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.gcode(['BED_MESH_PROFILE LOAD=whiskers'], mittens)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.gcode(['BED_MESH_PROFILE SAVE=cat_bed'], mittens)).toThrow(
      WriteRefusedError,
    );
  });

  it('defines the mesh area as an object and forgets the objects only while nothing prints', () => {
    const area = { min: [20, 15.5] as const, max: [220, 200] as const };
    const lines = [
      stepLine({ kind: 'objects_reset' }),
      stepLine({ kind: 'mesh_area', min: [20, 15.5], max: [220, 200] }),
    ];
    expect(lines).toEqual([
      'EXCLUDE_OBJECT_DEFINE RESET=1',
      'EXCLUDE_OBJECT_DEFINE NAME=PLASTIC_BARREL_BED POLYGON=[[20,15.5],[220,15.5],[220,200],[20,200]]',
    ]);
    const idle = { ...mittens, job: 'complete' as const, meshArea: area };
    expect(() => guard.gcode(lines, idle)).not.toThrow();
    // Forgetting the objects of a print under way would bring back what a person skipped.
    expect(() => guard.gcode([lines[0] ?? ''], { ...idle, job: 'printing' })).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.gcode([lines[0] ?? ''], { ...idle, job: null })).toThrow(WriteRefusedError);
    // The area is the one the printer's bed_mesh probes, nothing else.
    expect(() => guard.gcode([lines[1] ?? ''], { ...idle, meshArea: null })).toThrow(
      WriteRefusedError,
    );
    expect(() =>
      guard.gcode([stepLine({ kind: 'mesh_area', min: [0, 0], max: [220, 200] })], idle),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.gcode(['EXCLUDE_OBJECT_DEFINE NAME=CAT POLYGON=[[20,15.5],[220,200]]'], idle),
    ).toThrow(WriteRefusedError);
  });
});

describe('the farm webcam entries and Fluidd camera', () => {
  const stream = 'https://farm.catfarm.example/api/camera-feeds/k/stream';
  const snapshot = 'https://farm.catfarm.example/api/camera-feeds/k/snapshot';
  const entry = {
    name: 'Cam (farm)',
    service: 'mjpegstreamer',
    enabled: true,
    stream_url: stream,
    snapshot_url: snapshot,
    rotation: 90,
    flip_horizontal: false,
    flip_vertical: true,
    aspect_ratio: '16:9',
  };
  const printer: GuardedPrinter = { heaters: [], farmWebcamUids: new Set(['f1']) };

  it('lets a new entry through whose URLs are both farm feeds', () => {
    expect(() => guard.rpc('server.webcams.post_item', entry, printer)).not.toThrow();
  });

  it('lets a farm entry it knows be changed, its URLs only', () => {
    const change = { uid: 'f1', name: 'Cam (farm)', stream_url: stream, snapshot_url: snapshot };
    expect(() => guard.rpc('server.webcams.post_item', change, printer)).not.toThrow();
  });

  it('refuses an entry that points anywhere but the farm', () => {
    const direct = { ...entry, stream_url: '/webcam/?action=stream' };
    expect(() => guard.rpc('server.webcams.post_item', direct, printer)).toThrow(WriteRefusedError);
    const half = { ...entry, snapshot_url: undefined };
    expect(() => guard.rpc('server.webcams.post_item', half, printer)).toThrow(WriteRefusedError);
  });

  it('refuses to change or remove an entry the farm did not write', () => {
    expect(() => guard.rpc('server.webcams.post_item', { ...entry, uid: 'u1' }, printer)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.webcams.delete_item', { uid: 'u1' }, printer)).toThrow(
      WriteRefusedError,
    );
    expect(() => guard.rpc('server.webcams.delete_item', { uid: 'f1' }, printer)).not.toThrow();
    expect(() => guard.rpc('server.webcams.delete_item', { uid: 'f1' })).toThrow(WriteRefusedError);
  });

  it('refuses fields it does not know', () => {
    expect(() =>
      guard.rpc('server.webcams.post_item', { ...entry, extra_data: { a: 1 } }, printer),
    ).toThrow(WriteRefusedError);
  });

  it('reads and writes only the camera Fluidd shows', () => {
    const key = { namespace: 'fluidd', key: 'webcams.activeWebcam' };
    expect(() => guard.rpc('server.database.get_item', key)).not.toThrow();
    expect(() => guard.rpc('server.database.post_item', { ...key, value: 'f1' })).not.toThrow();
    expect(() => guard.rpc('server.database.post_item', { ...key, value: 3 })).toThrow(
      WriteRefusedError,
    );
    expect(() =>
      guard.rpc('server.database.post_item', {
        namespace: 'fluidd',
        key: 'uiSettings',
        value: 'x',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.database.post_item', {
        namespace: 'mainsail',
        key: 'webcams.activeWebcam',
        value: 'f1',
      }),
    ).toThrow(WriteRefusedError);
    expect(() =>
      guard.rpc('server.database.get_item', { namespace: 'moonraker', key: 'x' }),
    ).toThrow(WriteRefusedError);
  });
});
