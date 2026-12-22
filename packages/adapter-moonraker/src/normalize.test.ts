import { describe, expect, it } from 'vitest';
import {
  bedMeshFrom,
  camerasFrom,
  capabilitiesFrom,
  configFilesFrom,
  diskFrom,
  farmWebcamsFrom,
  historyFrom,
  hostFrom,
  hostInfoFrom,
  mergeStatus,
  meshAreaFrom,
  procStatsFrom,
  ranOutSensors,
  screwsTiltConfigFrom,
  screwsTiltResultsFrom,
  sensorKinds,
  spoolFrom,
  startupGcodeSecondsFrom,
  systemFrom,
  thumbnailOf,
  toSnapshot,
} from './normalize.ts';

const meta = {
  connection: 'online' as const,
  klippy: 'ready' as const,
  stateMessage: null,
  heaterMaxPower: {},
  sensorKinds: {},
  estimatedTotalS: null,
  host: null,
  softwareWarnings: [],
  ranOut: new Set<string>(),
};

describe('mergeStatus', () => {
  it('keeps fields that a partial update does not mention', () => {
    const state = {
      heater_bed: { temperature: 22, target: 0, power: 0 },
      print_stats: { state: 'printing' },
    };
    expect(mergeStatus(state, { heater_bed: { target: 60 } })).toEqual({
      heater_bed: { temperature: 22, target: 60, power: 0 },
      print_stats: { state: 'printing' },
    });
  });

  it('does not mutate its input', () => {
    const state = { heater_bed: { target: 0 } };
    mergeStatus(state, { heater_bed: { target: 60 } });
    expect(state.heater_bed.target).toBe(0);
  });
});

describe('toSnapshot', () => {
  it('reports powered steppers when any stepper is enabled', () => {
    const status = { stepper_enable: { steppers: { stepper_x: false, extruder: true } } };
    expect(toSnapshot(status, meta).steppersEnabled).toBe(true);
  });

  it('reports no powered steppers when none is enabled', () => {
    const status = { stepper_enable: { steppers: { stepper_x: false, extruder: false } } };
    expect(toSnapshot(status, meta).steppersEnabled).toBe(false);
  });

  it('says nothing about the steppers when the printer does not report them', () => {
    expect(toSnapshot({}, meta).steppersEnabled).toBeNull();
    expect(toSnapshot({ stepper_enable: { steppers: null } }, meta).steppersEnabled).toBeNull();
    expect(toSnapshot({ stepper_enable: { steppers: [] } }, meta).steppersEnabled).toBeNull();
  });

  it('maps the job from print_stats and virtual_sdcard', () => {
    const snapshot = toSnapshot(
      {
        print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode', print_duration: 600 },
        virtual_sdcard: { progress: 0.25 },
      },
      { ...meta, estimatedTotalS: 3600 },
    );
    expect(snapshot.job).toEqual({
      state: 'printing',
      filename: 'cat-wand-handle.gcode',
      progress: 0.25,
      printDurationS: 600,
      estimatedTotalS: 3600,
      pauseCause: null,
      message: null,
      excludedObjects: null,
      filamentUsedMm: null,
      extrudeFactor: null,
      runoutLeftMm: null,
      thumbnail: null,
    });
  });

  it('says a file has a thumbnail only when its metadata lists one and its time', () => {
    const picture = { width: 300, height: 300, relative_path: '.thumbs/mouse-300x300.png' };
    expect(thumbnailOf({ modified: 1794700000, thumbnails: [picture] })).toEqual({
      modifiedS: 1794700000,
    });
    expect(thumbnailOf({ modified: 1794700000, thumbnails: [] })).toBeNull();
    expect(thumbnailOf({ modified: 1794700000 })).toBeNull();
    expect(thumbnailOf({ thumbnails: [picture] })).toBeNull();
  });

  it('reads the filament the file used so far and the flow multiplier', () => {
    const job = toSnapshot(
      {
        print_stats: { state: 'printing', filament_used: 1234.5 },
        gcode_move: { extrude_factor: 1.05 },
      },
      meta,
    ).job;
    expect(job.filamentUsedMm).toBe(1234.5);
    expect(job.extrudeFactor).toBe(1.05);
  });

  it('counts down the length the runout macro prints on before it pauses', () => {
    // Whiskers ran out at 1000 mm of filament with 550 mm to print on, at a flow multiplier of 1.1.
    const at = (used: number, state = 'printing', startMm = 1000) =>
      toSnapshot(
        {
          print_stats: { state, filament_used: used },
          gcode_move: { extrude_factor: 1.1 },
          'gcode_macro _PB_RUNOUT': { extra_mm: 550, start_mm: startMm },
        },
        meta,
      ).job.runoutLeftMm;
    expect(at(1000 / 1.1)).toBeCloseTo(550);
    expect(at(1300 / 1.1)).toBeCloseTo(250);
    expect(at(1300 / 1.1, 'paused')).toBeCloseTo(250);
    expect(at(1600 / 1.1)).toBe(0);
    expect(at(1300 / 1.1, 'printing', -1)).toBeNull();
    expect(at(1300 / 1.1, 'complete')).toBeNull();
    expect(toSnapshot({ print_stats: { state: 'printing' } }, meta).job.runoutLeftMm).toBeNull();
  });

  it('reports the objects the printer was told to skip', () => {
    const job = (exclude_object: Record<string, unknown>) =>
      toSnapshot({ exclude_object }, meta).job.excludedObjects;
    expect(job({ excluded_objects: ['feather clip A', 'HANDLE_2'] })).toEqual([
      'feather clip A',
      'HANDLE_2',
    ]);
    expect(job({ excluded_objects: [] })).toEqual([]);
  });

  it('says nothing about excluded objects when the printer does not report them', () => {
    expect(toSnapshot({}, meta).job.excludedObjects).toBeNull();
    expect(toSnapshot({ exclude_object: {} }, meta).job.excludedObjects).toBeNull();
    expect(
      toSnapshot({ exclude_object: { excluded_objects: 'handle' } }, meta).job.excludedObjects,
    ).toBeNull();
  });

  it('reports a runout as the pause cause only while the job is paused', () => {
    const ranOut = new Set(['runout']);
    const job = (state: string, marks: ReadonlySet<string>) =>
      toSnapshot(
        { print_stats: { state, filename: 'murka-wand-handle.gcode' } },
        {
          ...meta,
          ranOut: marks,
        },
      ).job;
    expect(job('paused', ranOut).pauseCause).toBe('runout');
    expect(job('printing', ranOut).pauseCause).toBeNull();
    expect(job('paused', new Set()).pauseCause).toBeNull();
    expect(job('paused', ranOut).ranOut).toEqual(['runout']);
    expect(job('printing', ranOut).ranOut).toBeUndefined();
  });

  it('a pause from a motion sensor alone is a jam; a switch sensor that ran out makes it a runout', () => {
    const status = {
      print_stats: { state: 'paused', filename: 'murka-wand-handle.gcode' },
      'filament_switch_sensor runout': { filament_detected: true, enabled: true },
      'filament_motion_sensor encoder': { filament_detected: false, enabled: true },
    };
    const job = (marks: string[]) => toSnapshot(status, { ...meta, ranOut: new Set(marks) }).job;
    expect(job(['encoder']).pauseCause).toBe('jam');
    expect(job(['encoder', 'runout']).pauseCause).toBe('runout');
    expect(toSnapshot(status, meta).filamentSensors).toEqual([
      { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true },
      { name: 'encoder', kind: 'motion', enabled: true, filamentDetected: false },
    ]);
  });

  it('treats an empty filename and unknown states as idle', () => {
    const snapshot = toSnapshot({ print_stats: { state: 'purring', filename: '' } }, meta);
    expect(snapshot.job.state).toBe('standby');
    expect(snapshot.job.filename).toBeNull();
  });

  it('finds both zones of a two-zone bed and normalises power', () => {
    const snapshot = toSnapshot(
      {
        heater_bed: { temperature: 50, target: 60, power: 0.5 },
        'heater_generic heater_bed_outer': { temperature: 45, target: 60, power: 0.3 },
        extruder: { temperature: 25, target: 0, power: 0 },
        'heater_generic chamber': { temperature: 30, target: 0, power: 0 },
      },
      { ...meta, heaterMaxPower: { heater_bed: 0.5 } },
    );
    expect(snapshot.heaters).toEqual([
      { id: 'heater_bed', kind: 'bed', temperature: 50, target: 60, power: 1, maxPower: 0.5 },
      {
        id: 'heater_generic heater_bed_outer',
        kind: 'bed',
        temperature: 45,
        target: 60,
        power: 0.3,
        maxPower: null,
      },
      { id: 'extruder', kind: 'extruder', temperature: 25, target: 0, power: 0, maxPower: null },
      {
        id: 'heater_generic chamber',
        kind: 'other',
        temperature: 30,
        target: 0,
        power: 0,
        maxPower: null,
      },
    ]);
  });
});

describe('axis limits', () => {
  const toolhead = { axis_minimum: [-4, 0, -2, 0], axis_maximum: [230, 225, 250, 0] };

  it('reads the X and Y travel Klipper reports', () => {
    expect(toSnapshot({ toolhead }, meta).axisLimits).toEqual({
      minX: -4,
      minY: 0,
      maxX: 230,
      maxY: 225,
    });
  });

  it('is null without a toolhead, with odd limits, or an empty range', () => {
    expect(toSnapshot({}, meta).axisLimits).toBeNull();
    expect(toSnapshot({ toolhead: { extruder: 'extruder' } }, meta).activeTool).toBe(0);
    expect(toSnapshot({ toolhead: { extruder: 'extruder1' } }, meta).activeTool).toBe(1);
    expect(toSnapshot({ toolhead: { extruder: '' } }, meta).activeTool).toBeNull();
    expect(toSnapshot({ toolhead: { axis_minimum: 'x' } }, meta).axisLimits).toBeNull();
    const flat = { axis_minimum: [0, 0, 0], axis_maximum: [0, 220, 250] };
    expect(toSnapshot({ toolhead: flat }, meta).axisLimits).toBeNull();
  });

  it('says nothing of limits it remembers from before a connection or Klipper went away', () => {
    const gone = { ...meta, connection: 'unreachable' as const, klippy: null };
    expect(toSnapshot({ toolhead }, gone).axisLimits).toBeNull();
    expect(toSnapshot({ toolhead }, { ...meta, klippy: 'shutdown' }).axisLimits).toBeNull();
  });
});

describe('what the printer says', () => {
  it('keeps the words of print_stats and of M117 as the printer wrote them', () => {
    const snapshot = toSnapshot(
      {
        print_stats: { state: 'error', message: 'Probe samples exceed samples_tolerance' },
        display_status: { message: '  Purring: wait  ' },
      },
      meta,
    );
    expect(snapshot.job.message).toBe('Probe samples exceed samples_tolerance');
    expect(snapshot.displayMessage).toBe('  Purring: wait  ');
  });

  it('reads an empty message, and none at all, as nothing said', () => {
    const empty = toSnapshot(
      { print_stats: { message: '' }, display_status: { message: null } },
      meta,
    );
    expect(empty.job.message).toBeNull();
    expect(empty.displayMessage).toBeNull();
    expect(toSnapshot({}, meta).displayMessage).toBeNull();
  });
});

describe('temperature sensors', () => {
  it('tells MCU and host sensors from the config', () => {
    expect(
      sensorKinds(
        ['temperature_sensor mcu_temp', 'temperature_sensor Pi', 'temperature_fan chamber', 'fan'],
        {
          'temperature_sensor mcu_temp': { sensor_type: 'temperature_mcu' },
          'temperature_sensor pi': { sensor_type: 'temperature_host' },
          'temperature_fan chamber': { sensor_type: 'ATC Semitec 104GT-2' },
        },
      ),
    ).toEqual({
      'temperature_sensor mcu_temp': 'mcu',
      'temperature_sensor Pi': 'host',
      'temperature_fan chamber': 'other',
    });
  });

  it('reports sensors next to the heaters', () => {
    const snapshot = toSnapshot(
      {
        'temperature_sensor mcu_temp': { temperature: 41.5 },
        'temperature_fan chamber': { temperature: 30, target: 35, speed: 0.4 },
        'temperature_sensor broken': {},
      },
      { ...meta, sensorKinds: { 'temperature_sensor mcu_temp': 'mcu' } },
    );
    expect(snapshot.sensors).toEqual([
      { id: 'temperature_sensor mcu_temp', kind: 'mcu', temperature: 41.5 },
      { id: 'temperature_fan chamber', kind: 'other', temperature: 30 },
    ]);
  });
});

describe('ranOutSensors', () => {
  const SENSOR = 'filament_switch_sensor runout';
  const FILE = 'murka-wand-handle.gcode';
  const none: ReadonlySet<string> = new Set();
  const marked: ReadonlySet<string> = new Set(['runout']);
  function status(
    state: string,
    sensor: { enabled: boolean; filament_detected: boolean },
    filename = FILE,
  ) {
    return { print_stats: { state, filename }, [SENSOR]: sensor };
  }
  const onFull = { enabled: true, filament_detected: true };
  const onEmpty = { enabled: true, filament_detected: false };
  const offFull = { enabled: false, filament_detected: true };
  const offEmpty = { enabled: false, filament_detected: false };

  it('marks a sensor that sees no filament while it is on during a job', () => {
    expect(ranOutSensors(none, status('printing', onFull), status('printing', onEmpty))).toEqual(
      new Set(['runout']),
    );
    expect(ranOutSensors(none, status('printing', onEmpty), status('paused', onEmpty))).toEqual(
      new Set(['runout']),
    );
  });

  it('marks a sensor that is turned off in the same update as the runout', () => {
    expect(ranOutSensors(none, status('printing', onFull), status('paused', offEmpty))).toEqual(
      new Set(['runout']),
    );
  });

  it('keeps the mark after a PAUSE macro turns the sensor off', () => {
    expect(ranOutSensors(marked, status('paused', onEmpty), status('paused', offEmpty))).toEqual(
      new Set(['runout']),
    );
  });

  it('does not mark a sensor that was already off', () => {
    expect(ranOutSensors(none, status('printing', offFull), status('paused', offEmpty))).toEqual(
      new Set(),
    );
    expect(ranOutSensors(none, status('paused', offFull), status('paused', offEmpty))).toEqual(
      new Set(),
    );
  });

  it('keeps the mark when the sensor sees filament again while paused', () => {
    expect(ranOutSensors(marked, status('paused', offEmpty), status('paused', offFull))).toEqual(
      new Set(['runout']),
    );
    expect(ranOutSensors(marked, status('paused', onEmpty), status('paused', onFull))).toEqual(
      new Set(['runout']),
    );
  });

  it('drops the mark when the job goes from paused back to printing', () => {
    expect(ranOutSensors(marked, status('paused', offFull), status('printing', onFull))).toEqual(
      new Set(),
    );
    expect(ranOutSensors(none, status('paused', onFull), status('printing', onEmpty))).toEqual(
      new Set(['runout']),
    );
  });

  it('drops the mark of a sensor that sees filament again while the print runs on', () => {
    const flickered = ranOutSensors(none, status('printing', onFull), status('printing', onEmpty));
    expect(flickered).toEqual(new Set(['runout']));
    const runsOn = ranOutSensors(
      flickered,
      status('printing', onEmpty),
      status('printing', onFull),
    );
    expect(runsOn).toEqual(new Set());
    // A pause by hand later on is a plain pause.
    expect(ranOutSensors(runsOn, status('printing', onFull), status('paused', offFull))).toEqual(
      new Set(),
    );
  });

  it('forgets every mark when no job runs or another file starts', () => {
    for (const state of ['standby', 'complete', 'cancelled', 'error']) {
      expect(ranOutSensors(marked, status('paused', offEmpty), status(state, offEmpty))).toEqual(
        new Set(),
      );
    }
    expect(
      ranOutSensors(
        marked,
        status('paused', offEmpty),
        status('printing', offEmpty, 'barsik-laser-mouse.gcode'),
      ),
    ).toEqual(new Set());
  });

  it('does not mark a new file from a sensor that was on in an older job', () => {
    expect(
      ranOutSensors(
        none,
        status('printing', onFull),
        status('paused', offEmpty, 'barsik-laser-mouse.gcode'),
      ),
    ).toEqual(new Set());
  });

  it('drops the mark when the print ran on between two paused states, as after a reconnect', () => {
    const before = mergeStatus(status('paused', offFull), { print_stats: { print_duration: 600 } });
    const after = mergeStatus(status('paused', offEmpty), { print_stats: { print_duration: 900 } });
    expect(ranOutSensors(marked, before, after)).toEqual(new Set());
    // A pause keeps the print time still, so the mark stays without a resume in between.
    expect(ranOutSensors(marked, before, { ...before, [SENSOR]: offEmpty })).toEqual(marked);
  });

  it('does not take an earlier print of the same file for this one', () => {
    const before = mergeStatus(status('printing', onFull), {
      print_stats: { print_duration: 3000 },
    });
    const after = mergeStatus(status('paused', offEmpty), { print_stats: { print_duration: 60 } });
    expect(ranOutSensors(none, before, after)).toEqual(new Set());
    expect(ranOutSensors(marked, before, after)).toEqual(new Set());
  });

  it('marks nothing outside a job', () => {
    expect(ranOutSensors(none, status('standby', onFull), status('standby', onEmpty))).toEqual(
      new Set(),
    );
  });
});

describe('filament sensors', () => {
  it('reports switch and motion sensors by name, leaving out ones without a reading', () => {
    const snapshot = toSnapshot(
      {
        'filament_switch_sensor runout': { filament_detected: true, enabled: true },
        'filament_motion_sensor encoder': { filament_detected: false, enabled: false },
        'filament_switch_sensor broken': { enabled: true },
      },
      meta,
    );
    expect(snapshot.filamentSensors).toEqual([
      { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true },
      { name: 'encoder', kind: 'motion', enabled: false, filamentDetected: false },
    ]);
  });

  it('has none when the printer has no filament sensor', () => {
    expect(
      toSnapshot({ heater_bed: { temperature: 22, target: 0 } }, meta).filamentSensors,
    ).toEqual([]);
  });
});

describe('health', () => {
  it('reads stepper driver faults from TMC objects', () => {
    const snapshot = toSnapshot(
      {
        'tmc2209 stepper_x': { drv_status: { otpw: 1, cs_actual: 16 }, temperature: null },
        'tmc2240 stepper_y': {
          drv_status: { ot: 1, otpw: 1, s2ga: 1, s2vsb: 1 },
          temperature: 151.2,
        },
        'tmc5160 stepper_z': { drv_status: null },
        'tmc2130 extruder': {},
      },
      meta,
    );
    expect(snapshot.health.drivers).toEqual([
      { id: 'stepper_x', temperature: null, faults: ['overheating'] },
      {
        id: 'stepper_y',
        temperature: 151.2,
        faults: ['overheating', 'overheated', 'short_circuit'],
      },
      { id: 'stepper_z', temperature: null, faults: [] },
      { id: 'extruder', temperature: null, faults: [] },
    ]);
  });

  it('passes the host and the software warnings through', () => {
    const host = { cpuTemperature: 61.2, throttled: [], throttledSinceBoot: [], bootedAtS: null };
    const snapshot = toSnapshot({}, { ...meta, host, softwareWarnings: ['Purr'] });
    expect(snapshot.health).toEqual({ host, drivers: [], softwareWarnings: ['Purr'] });
  });

  it('reads the host temperature and throttle flags from proc_stats', () => {
    expect(
      hostFrom({
        moonraker_stats: [
          { time: 1_793_073_598.2, cpu_usage: 1 },
          { time: 1_793_073_599.4, cpu_usage: 1 },
        ],
        cpu_temp: 71.33,
        system_uptime: 3599.1,
        throttled_state: { bits: 0xd0005, flags: ['Under-Voltage Detected'] },
      }),
    ).toEqual({
      cpuTemperature: 71.3,
      throttled: ['under_voltage', 'throttled'],
      throttledSinceBoot: ['under_voltage', 'throttled', 'temperature_limited'],
      bootedAtS: 1_793_070_000,
    });
    expect(hostFrom({ cpu_temp: null, moonraker_stats: [], system_uptime: 12 })).toEqual({
      cpuTemperature: null,
      throttled: [],
      throttledSinceBoot: [],
      bootedAtS: null,
    });
    expect(hostFrom('nonsense')).toBeNull();
  });
});

describe('historyFrom', () => {
  it('turns the temperature store into series with normalised power', () => {
    expect(
      historyFrom(
        {
          heater_bed: { temperatures: [20, 21], targets: [60, 60], powers: [0.5, 0.25] },
          'temperature_sensor mcu_temp': { temperatures: [40, 41] },
          'temperature_fan chamber': { temperatures: [30, 'x'], targets: [35, 35], speeds: [1, 1] },
          'heater_generic dryer': { temperatures: 'broken' },
          'filament_switch_sensor runout': { temperatures: [1] },
        },
        {
          heaterMaxPower: { heater_bed: 0.5 },
          sensorKinds: { 'temperature_sensor mcu_temp': 'mcu' },
        },
      ),
    ).toEqual([
      {
        id: 'heater_bed',
        kind: 'bed',
        temperatures: [20, 21],
        targets: [60, 60],
        powers: [1, 0.5],
      },
      {
        id: 'temperature_sensor mcu_temp',
        kind: 'mcu',
        temperatures: [40, 41],
        targets: null,
        powers: null,
      },
      {
        id: 'temperature_fan chamber',
        kind: 'sensor',
        temperatures: [30, null],
        targets: null,
        powers: null,
      },
    ]);
  });

  it('reads nothing from an unexpected answer', () => {
    expect(historyFrom(null, { heaterMaxPower: {}, sensorKinds: {} })).toEqual([]);
  });
});

describe('capabilitiesFrom', () => {
  it('maps objects, components and config sections', () => {
    const capabilities = capabilitiesFrom(
      [
        'heater_bed',
        'exclude_object',
        'filament_switch_sensor runout',
        'filament_motion_sensor tangle',
      ],
      ['webcam', 'spoolman', 'history'],
      ['respond'],
    );
    expect([...capabilities].sort()).toEqual([
      'console_respond',
      'exclude_object',
      'filament_motion_sensor',
      'filament_sensor',
      'heater_power',
      'job_history',
      'spoolman',
      'status',
      'webcams',
    ]);
  });

  it('reports only status for a bare printer', () => {
    expect([...capabilitiesFrom([], [], [])]).toEqual(['status']);
  });

  it('tells a bed mesh from a probe', () => {
    const has = (objects: string[]) => [...capabilitiesFrom(objects, [], [])].sort();
    expect(has(['bed_mesh', 'probe'])).toEqual(['bed_mesh', 'bed_probe', 'status']);
    expect(has(['bed_mesh'])).toEqual(['bed_mesh', 'status']);
    expect(has(['probe'])).toEqual(['bed_probe', 'status']);
    expect(has(['heater_bed', 'extruder'])).toEqual(['heater_power', 'status']);
  });

  it('finds bed screws by their section', () => {
    expect(capabilitiesFrom([], [], ['screws_tilt_adjust']).has('screws_tilt')).toBe(true);
    expect(capabilitiesFrom(['screws_tilt_adjust'], [], []).has('screws_tilt')).toBe(true);
    expect(capabilitiesFrom(['probe'], [], ['probe', 'bed_screws']).has('screws_tilt')).toBe(false);
  });

  it.each([
    'probe',
    'bltouch',
    'smart_effector',
    'probe_eddy_current cat_coil',
    'beacon',
    'cartographer',
    'scanner',
    'load_cell_probe',
    'load_cell_probe cat_scale',
  ])('counts %s as a bed probe', (name) => {
    expect(capabilitiesFrom([name], [], []).has('bed_probe')).toBe(true);
  });

  it('does not take look-alike objects for a probe', () => {
    expect(
      capabilitiesFrom(
        ['probe_eddy', 'bed_mesh_extra', 'temperature_sensor probe', 'beacon_extra', 'load_cell'],
        [],
        [],
      ),
    ).toEqual(new Set(['status']));
  });
});

describe('bedMeshFrom', () => {
  const matrix = [
    [0.01, 0.02],
    [0.03, 0.04],
  ];

  it('reads the matrix, the area, the active profile and the saved profiles', () => {
    expect(
      bedMeshFrom(matrix, {
        mesh_min: [20, 25],
        mesh_max: [220, 225],
        profile_name: 'plastic_barrel',
        profiles: {
          plastic_barrel: { points: matrix, mesh_params: {} },
          default: { points: [[0.1]] },
        },
      }),
    ).toEqual({
      matrix,
      min: [20, 25],
      max: [220, 225],
      profileName: 'plastic_barrel',
      savedProfiles: { plastic_barrel: matrix, default: [[0.1]] },
    });
  });

  it('keeps an empty matrix, which BED_MESH_CLEAR leaves, and an empty profile name as null', () => {
    expect(bedMeshFrom([], { profile_name: '' })).toEqual({
      matrix: [],
      min: null,
      max: null,
      profileName: null,
      savedProfiles: {},
    });
  });

  it('leaves out what is malformed instead of guessing', () => {
    const reading = bedMeshFrom(matrix, {
      mesh_min: [20],
      mesh_max: 'far',
      profile_name: 7,
      profiles: { odd: { points: 'none' }, cat: 3, fine: { points: [[0.5]] } },
    });
    expect(reading).toEqual({
      matrix,
      min: null,
      max: null,
      profileName: null,
      savedProfiles: { fine: [[0.5]] },
    });
  });

  it('refuses a matrix that is not rows of numbers', () => {
    expect(bedMeshFrom('flat', {})).toBeNull();
    expect(bedMeshFrom([[0.1, 'x']], {})).toBeNull();
    expect(bedMeshFrom([0.1], {})).toBeNull();
    expect(bedMeshFrom(undefined, {})).toBeNull();
  });
});

describe('host details', () => {
  const system = systemFrom({
    system_info: {
      cpu_info: { cpu_count: 4, model: 'Cat board 4 Rev 1.0', total_memory: 3_884_836 },
      distribution: { name: 'Debian GNU/Linux 12 (bookworm)' },
      network: {
        wlan0: {
          ip_addresses: [
            { family: 'ipv6', address: 'fe80::31', is_link_local: true },
            { family: 'ipv6', address: '2001:db8::31', is_link_local: false },
            { family: 'ipv4', address: '192.0.2.31', is_link_local: false },
          ],
        },
      },
    },
  });

  it('reads the system, the live stats and the disk, and puts them together', () => {
    const stats = procStatsFrom({
      moonraker_stats: { time: 1_793_073_600.6 },
      network: {
        lo: { rx_bytes: 1, tx_bytes: 1, bandwidth: 0 },
        wlan0: { rx_bytes: 123_456, tx_bytes: 654_321, bandwidth: 2048.5 },
        eth0: { rx_bytes: 0, tx_bytes: 0, bandwidth: 0 },
      },
      system_cpu_usage: { cpu: 37.52, cpu0: 50, cpu1: 25.04 },
      system_memory: { total: 3_884_836, available: 3_000_000, used: 884_836 },
    });
    const disk = diskFrom({ disk_usage: { total: 31e9, used: 6.2e9, free: 24.8e9 } });
    expect(
      hostInfoFrom({
        system,
        stats,
        disk,
        hostname: 'mittens',
        klipperVersion: 'v0.12.0-sim',
        moonrakerVersion: 'v0.9.3-sim',
        host: {
          cpuTemperature: 45.2,
          throttled: [],
          throttledSinceBoot: [],
          bootedAtS: 1_793_070_000,
        },
      }),
    ).toEqual({
      hostname: 'mittens',
      distribution: 'Debian GNU/Linux 12 (bookworm)',
      versions: { klipper: 'v0.12.0-sim', moonraker: 'v0.9.3-sim' },
      cpu: {
        model: 'Cat board 4 Rev 1.0',
        cores: 4,
        usagePercent: 37.5,
        coreUsagePercent: [50, 25],
        temperature: 45.2,
      },
      memory: { totalKb: 3_884_836, usedKb: 884_836, availableKb: 3_000_000 },
      disk: { totalBytes: 31e9, usedBytes: 6.2e9, freeBytes: 24.8e9 },
      network: [
        {
          name: 'wlan0',
          addresses: ['192.0.2.31', '2001:db8::31'],
          rxBytes: 123_456,
          txBytes: 654_321,
          bytesPerSecond: 2048.5,
        },
        { name: 'eth0', addresses: [], rxBytes: 0, txBytes: 0, bytesPerSecond: 0 },
      ],
      uptimeS: 3601,
    });
  });

  it('knows nothing from nothing', () => {
    expect(
      hostInfoFrom({
        system: systemFrom('nonsense'),
        stats: procStatsFrom(null),
        disk: diskFrom({}),
        hostname: null,
        klipperVersion: null,
        moonrakerVersion: null,
        host: null,
      }),
    ).toEqual({
      hostname: null,
      distribution: null,
      versions: { klipper: null, moonraker: null },
      cpu: {
        model: null,
        cores: null,
        usagePercent: null,
        coreUsagePercent: [],
        temperature: null,
      },
      memory: null,
      disk: null,
      network: [],
      uptimeS: null,
    });
  });

  it('lists config files by path and leaves out nonsense', () => {
    expect(
      configFilesFrom([
        { path: 'printer.cfg', modified: 1_793_000_000.5, size: 29, permissions: 'rw' },
        { path: 'macros/purr.cfg', modified: 1_793_000_000, size: 0 },
        { path: 7 },
      ]),
    ).toEqual([
      { path: 'macros/purr.cfg', sizeBytes: 0, modifiedAt: new Date(1_793_000_000_000) },
      { path: 'printer.cfg', sizeBytes: 29, modifiedAt: new Date(1_793_000_000_500) },
    ]);
    expect(configFilesFrom({ nope: true })).toEqual([]);
  });
});

describe('camerasFrom', () => {
  const whisker = {
    name: 'Whisker cam',
    location: 'printer',
    service: 'mjpegstreamer',
    enabled: true,
    stream_url: '/webcam/?action=stream',
    snapshot_url: '/webcam/?action=snapshot',
    flip_horizontal: false,
    flip_vertical: true,
    rotation: 90,
    aspect_ratio: '16:9',
  };

  it('takes the webcams in a neutral shape, with relative URLs on the printer’s host', () => {
    expect(camerasFrom({ webcams: [whisker] }, 'http://mittens.local:8080')).toEqual([
      {
        name: 'Whisker cam',
        enabled: true,
        service: 'mjpegstreamer',
        streamFormat: 'mjpeg',
        streamUrl: 'http://mittens.local:8080/webcam/?action=stream',
        snapshotUrl: 'http://mittens.local:8080/webcam/?action=snapshot',
        rotation: 90,
        flipHorizontal: false,
        flipVertical: true,
        aspectRatio: 16 / 9,
      },
    ]);
  });

  it('leaves Moonraker’s own port out of relative URLs, as the camera is on the web server', () => {
    const [camera] = camerasFrom({ webcams: [whisker] }, 'http://mittens.local:7125');
    expect(camera?.streamUrl).toBe('http://mittens.local/webcam/?action=stream');
  });

  it('keeps absolute URLs and drops what a browser cannot load', () => {
    const [camera] = camerasFrom(
      {
        webcams: [
          {
            ...whisker,
            stream_url: 'https://cams.local:8443/nozzle/stream',
            snapshot_url: 'rtsp://cams.local/nozzle',
          },
        ],
      },
      'http://mittens.local',
    );
    expect(camera).toMatchObject({
      streamUrl: 'https://cams.local:8443/nozzle/stream',
      snapshotUrl: null,
    });
    const [empty] = camerasFrom(
      { webcams: [{ ...whisker, snapshot_url: '', stream_url: '  ' }] },
      'http://mittens.local',
    );
    expect(empty).toMatchObject({ streamUrl: null, snapshotUrl: null });
  });

  it('knows which services send MJPEG and which need another player', () => {
    const format = (service: unknown) =>
      camerasFrom({ webcams: [{ ...whisker, service }] }, 'http://mittens.local')[0]?.streamFormat;
    for (const service of ['mjpegstreamer', 'mjpegstreamer-adaptive', 'uv4l-mjpeg', 'ipstream'])
      expect(format(service)).toBe('mjpeg');
    for (const service of ['webrtc-camerastreamer', 'webrtc-go2rtc', 'hlsstream', 'iframe'])
      expect(format(service)).toBe('other');
    // Moonraker's own default when a camera names no service.
    expect(format(undefined)).toBe('mjpeg');
  });

  it('keeps disabled cameras marked as such and falls back on odd values', () => {
    const cameras = camerasFrom(
      {
        webcams: [
          { ...whisker, enabled: false, rotation: 45, aspect_ratio: 'wide' },
          { stream_url: '/nameless' },
          'laser mouse',
        ],
      },
      'http://mittens.local',
    );
    expect(cameras).toHaveLength(1);
    expect(cameras[0]).toMatchObject({ enabled: false, rotation: 0, aspectRatio: null });
    expect(camerasFrom(null, 'http://mittens.local')).toEqual([]);
  });
});

describe('spoolFrom', () => {
  it('the spool reading carries its filament id', () => {
    const answer = {
      response: {
        id: 7,
        remaining_weight: 640,
        initial_weight: 1000,
        filament: { id: 42, material: 'PLA', color_hex: 'FF8800' },
      },
      error: null,
    };
    expect(spoolFrom(answer, false)).toEqual({
      id: '7',
      filamentId: '42',
      material: 'PLA',
      colour: 'FF8800',
      remainingG: 640,
      initialG: 1000,
      filamentName: null,
      vendor: null,
      multiColourHexes: null,
      multiColourKind: null,
      comment: null,
    });
    const noFilament = { response: { id: 8, remaining_weight: 10 }, error: null };
    expect(spoolFrom(noFilament, false)?.filamentId).toBeNull();
  });

  it('reads what a spool label shows: the filament name, the maker, the colours and the comment', () => {
    const answer = {
      response: {
        id: 1378,
        remaining_weight: 728,
        comment: ' dried 12.12 ',
        filament: {
          id: 42,
          name: 'Whiskers Red',
          material: 'PETG',
          vendor: { id: 3, name: 'Meow Filaments' },
          multi_color_hexes: 'FF0000,00ff00',
          multi_color_direction: 'longitudinal',
        },
      },
      error: null,
    };
    expect(spoolFrom(answer, false)).toMatchObject({
      filamentName: 'Whiskers Red',
      vendor: 'Meow Filaments',
      multiColourHexes: ['#ff0000', '#00ff00'],
      multiColourKind: 'longitudinal',
      comment: 'dried 12.12',
    });
    const blank = { response: { id: 9, comment: '', filament: { id: 1, name: ' ' } }, error: null };
    expect(spoolFrom(blank, false)).toMatchObject({ filamentName: null, comment: null });
  });
});

describe('startupGcodeSecondsFrom', () => {
  it('is the longest delay of the G-code that runs by itself after a start', () => {
    expect(
      startupGcodeSecondsFrom({
        heater_bed: { max_temp: 110 },
        'delayed_gcode fan_at_idle': { initial_duration: 5, gcode: '' },
        'delayed_gcode bed_reset': { initial_duration: 42.5, gcode: '' },
        'delayed_gcode on_demand': { initial_duration: 0, gcode: '' },
      }),
    ).toBe(42.5);
  });

  it('is 0 when nothing runs by itself, and null when the config is not known', () => {
    expect(startupGcodeSecondsFrom({ heater_bed: { max_temp: 110 } })).toBe(0);
    expect(startupGcodeSecondsFrom({})).toBeNull();
  });
});

describe('meshAreaFrom', () => {
  it('reads the rectangle a bed mesh probes', () => {
    expect(
      meshAreaFrom({ mesh_min: [30, 25.5], mesh_max: [200, 210], probe_count: [5, 5] }),
    ).toEqual({ min: [30, 25.5], max: [200, 210] });
  });

  it.each([
    [undefined],
    [{}],
    [{ mesh_radius: 100, mesh_origin: [0, 0] }],
    [{ mesh_min: [30, 30], mesh_max: [200] }],
    [{ mesh_min: [30, 'cat'], mesh_max: [200, 200] }],
    [{ mesh_min: [200, 30], mesh_max: [30, 200] }],
  ])('has no rectangle for %o', (section) => {
    expect(meshAreaFrom(section)).toBeNull();
  });
});

describe('screwsTiltConfigFrom', () => {
  it('reads the screws in order with their positions, and the thread', () => {
    expect(
      screwsTiltConfigFrom({
        screw1: [30, 30],
        screw1_name: 'front left screw',
        screw2: '190, 30',
        screw3: [190.5, 190],
        screw_thread: 'CCW-M4',
      }),
    ).toEqual({
      screws: [
        { id: 'screw1', x: 30, y: 30 },
        { id: 'screw2', x: 190, y: 30 },
        { id: 'screw3', x: 190.5, y: 190 },
      ],
      thread: 'CCW-M4',
    });
  });

  it('takes CW-M3 when the thread is not given or not known', () => {
    const screws = { screw1: [1, 1], screw2: [2, 2], screw3: [3, 3] };
    expect(screwsTiltConfigFrom(screws)?.thread).toBe('CW-M3');
    expect(screwsTiltConfigFrom({ ...screws, screw_thread: 'cw-m5' })?.thread).toBe('CW-M5');
    expect(screwsTiltConfigFrom({ ...screws, screw_thread: 'M7' })?.thread).toBe('CW-M3');
  });

  it('is null without the section or with fewer than three screws', () => {
    expect(screwsTiltConfigFrom(undefined)).toBeNull();
    expect(screwsTiltConfigFrom({ screw1: [1, 1], screw2: [2, 2] })).toBeNull();
    expect(screwsTiltConfigFrom({ screw1: [1, 1], screw2: 'cat', screw3: [3, 3] })).toBeNull();
  });
});

describe('screwsTiltResultsFrom', () => {
  it('reads each screw of the result in order', () => {
    expect(
      screwsTiltResultsFrom({
        error: false,
        max_deviation: null,
        results: {
          screw2: { z: 2.43, sign: 'CCW', adjust: '00:08', is_base: false },
          screw1: { z: 2.36, sign: 'CW', adjust: '00:00', is_base: true },
          screw10: { z: 2.3, sign: 'CW', adjust: '00:07', is_base: false },
        },
      }),
    ).toEqual([
      { id: 'screw1', z: 2.36, sign: 'CW', adjust: '00:00', base: true },
      { id: 'screw2', z: 2.43, sign: 'CCW', adjust: '00:08', base: false },
      { id: 'screw10', z: 2.3, sign: 'CW', adjust: '00:07', base: false },
    ]);
  });

  it('is empty when Klipper holds no result, and skips a screw it cannot read', () => {
    expect(screwsTiltResultsFrom(undefined)).toEqual([]);
    expect(screwsTiltResultsFrom({ results: {} })).toEqual([]);
    expect(
      screwsTiltResultsFrom({
        results: {
          screw1: { z: 2.36, sign: 'CW', adjust: '00:00', is_base: true },
          screw2: { z: 'cat', sign: 'CW', adjust: '00:00', is_base: false },
        },
      }),
    ).toEqual([{ id: 'screw1', z: 2.36, sign: 'CW', adjust: '00:00', base: true }]);
  });
});

describe("the farm's own webcam entries", () => {
  const direct = {
    name: 'Cam',
    uid: 'u1',
    service: 'mjpegstreamer',
    stream_url: '/webcam/?action=stream',
    snapshot_url: '/webcam/?action=snapshot',
  };
  const farm = {
    name: 'Cam (farm)',
    uid: 'u2',
    service: 'mjpegstreamer',
    stream_url: 'https://farm.catfarm.example/api/camera-feeds/k/stream',
    snapshot_url: 'https://farm.catfarm.example/api/camera-feeds/k/snapshot',
  };
  const snapshotOnly = {
    name: 'Toolhead (farm)',
    service: 'mjpegstreamer',
    stream_url: '/webcam2/?action=stream',
    snapshot_url: 'http://10.0.0.5:18080/api/camera-feeds/j/snapshot',
  };
  const answer = { webcams: [direct, farm, snapshotOnly] };

  it('leaves them out of the cameras, so the farm never relays itself', () => {
    const cameras = camerasFrom(answer, 'http://mittens.local');
    expect(cameras.map((camera) => camera.name)).toEqual(['Cam']);
    expect(cameras[0]?.uid).toBe('u1');
  });

  it('lists them apart with their uid, name and key', () => {
    expect(farmWebcamsFrom(answer)).toEqual([
      { uid: 'u2', name: 'Cam (farm)', key: 'k' },
      { uid: null, name: 'Toolhead (farm)', key: 'j' },
    ]);
  });
});
