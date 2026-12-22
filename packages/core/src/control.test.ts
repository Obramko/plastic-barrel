import { describe, expect, it } from 'vitest';
import {
  babystepRefusal,
  CONTROL_ACTIONS,
  type ControlAction,
  type ControlView,
  controlRefusal,
  controlState,
  FORCE_MOVE_STEPS_MM,
  isBuiltInCommand,
  isForceMoveStep,
  isPrintAction,
  macroCandidates,
  offeredMacros,
  resolveBinding,
  stepManualReminder,
  takeForControl,
} from './control.ts';
import { initialRuntime, setMode } from './printer.ts';

function view(job: string, changes: Partial<ControlView> = {}): ControlView {
  return {
    snapshot: { connection: 'online', klippy: 'ready', job: { state: job } },
    needsCheck: null,
    startInProgress: false,
    ...changes,
  };
}

/** The table of spec 2.1: printing, paused, idle. */
const TABLE: Record<ControlAction, [boolean, boolean, boolean]> = {
  pause: [true, false, false],
  resume: [false, true, false],
  cancel: [true, true, false],
  set_heater: [true, true, true],
  set_fan: [true, true, true],
  cool_down: [false, true, true],
  babystep: [true, true, false],
  move: [false, true, true],
  force_move: [false, false, true],
  home: [false, false, true],
  motors_off: [false, false, true],
  load_filament: [false, true, true],
  unload_filament: [false, true, true],
  cold_pull: [false, true, true],
  level: [false, false, true],
  bed_mesh: [false, false, true],
  screws_tilt: [false, false, true],
  save_config: [false, false, true],
  macro: [false, false, true],
  exclude_object: [true, true, false],
  console: [true, true, true],
};

describe('the actions a printer takes now', () => {
  it('lists every action of the table', () => {
    expect([...CONTROL_ACTIONS].sort()).toEqual(Object.keys(TABLE).sort());
  });

  it.each(Object.entries(TABLE))('%s follows the job state', (action, allowed) => {
    const [printing, paused, idle] = allowed;
    const answer = (job: string) => controlRefusal(view(job), action as ControlAction);
    expect(answer('printing') === null).toBe(printing);
    expect(answer('paused') === null).toBe(paused);
    expect(answer('standby') === null).toBe(idle);
    for (const finished of ['complete', 'cancelled', 'error']) {
      expect(answer(finished) === null).toBe(idle);
    }
  });

  it('names the job state that refuses an action', () => {
    expect(controlRefusal(view('printing'), 'move')).toBe('printing');
    expect(controlRefusal(view('paused'), 'home')).toBe('paused');
    expect(controlRefusal(view('standby'), 'cancel')).toBe('no_print');
    expect(controlRefusal(view('paused'), 'pause')).toBe('paused');
    expect(controlRefusal(view('printing'), 'resume')).toBe('printing');
  });

  it('refuses everything while the printer is offline, not ready or held by a start', () => {
    for (const action of CONTROL_ACTIONS) {
      const offline = view('standby', {
        snapshot: { connection: 'unreachable', klippy: null, job: { state: 'standby' } },
      });
      expect(controlRefusal(offline, action)).toBe('offline');
      const shutdown = view('standby', {
        snapshot: { connection: 'online', klippy: 'shutdown', job: { state: 'standby' } },
      });
      expect(controlRefusal(shutdown, action)).toBe('not_ready');
      expect(controlRefusal(view('standby', { startInProgress: true }), action)).toBe(
        'start_in_progress',
      );
    }
  });

  it('a printer waiting for a check takes everything but macros, levelling, the mesh and saving', () => {
    const waiting = view('standby', { needsCheck: { reason: 'print_failed' } });
    const refused = CONTROL_ACTIONS.filter((action) => controlRefusal(waiting, action) !== null);
    expect(refused.sort()).toEqual(
      [
        'bed_mesh',
        'cancel',
        'level',
        'macro',
        'pause',
        'resume',
        'babystep',
        'save_config',
        'exclude_object',
      ].sort(),
    );
    expect(controlRefusal(waiting, 'macro')).toBe('needs_check');
    expect(controlRefusal(waiting, 'home')).toBeNull();
    // Turning the screws is work with hands at the printer, part of checking it (bed screws 4.2).
    expect(controlRefusal(waiting, 'screws_tilt')).toBeNull();
  });

  it('controlState answers every action at once', () => {
    const state = controlState(view('printing'));
    expect(Object.keys(state).sort()).toEqual([...CONTROL_ACTIONS].sort());
    expect(state.pause).toBeNull();
    expect(state.home).toBe('printing');
  });

  it('only pause, resume, cancel and excluding an object are print actions', () => {
    expect(CONTROL_ACTIONS.filter(isPrintAction).sort()).toEqual([
      'cancel',
      'exclude_object',
      'pause',
      'resume',
    ]);
  });
});

describe('babysteps', () => {
  it('takes a step of the list while the total stays within 1 mm', () => {
    expect(babystepRefusal(0, -0.05)).toBeNull();
    expect(babystepRefusal(0.96, 0.05)).toBe('too_far');
    expect(babystepRefusal(-0.99, -0.01)).toBeNull();
    expect(babystepRefusal(-1, -0.01)).toBe('too_far');
    expect(babystepRefusal(0, 0.03)).toBe('not_a_step');
  });
});

describe('moving an axis that is not homed', () => {
  it('goes 10 mm at most, and 1 mm towards the bed', () => {
    expect(isForceMoveStep('X', -10)).toBe(true);
    expect(isForceMoveStep('Z', 10)).toBe(true);
    expect(isForceMoveStep('Z', -1)).toBe(true);
    expect(isForceMoveStep('Z', -10)).toBe(false);
    expect(isForceMoveStep('X', 50)).toBe(false);
    expect(isForceMoveStep('Y', 0)).toBe(false);
    expect(Math.max(...Object.values(FORCE_MOVE_STEPS_MM).flat().map(Math.abs))).toBe(10);
  });

  it('a printer that waits for a check takes it', () => {
    const checked = view('error', { needsCheck: { reason: 'power_loss' } });
    expect(controlRefusal(checked, 'force_move')).toBeNull();
  });
});

describe('maintenance bindings', () => {
  const tiger = {
    macros: ['LOAD_FILAMENT', 'UNLOAD_FILAMENT', 'FILAMENT_IN'],
    levelling: 'Z_TILT_ADJUST' as const,
    bedMesh: true,
    screwsTilt: true,
  };
  const bare = { macros: [], levelling: null, bedMesh: false, screwsTilt: false };

  it('a binding set on the catalogue wins, with its parameters', () => {
    const binding = { command: 'FILAMENT_IN', tempParam: 'EXTRUDER_TEMP', toolParam: 'TOOL' };
    expect(resolveBinding('load_filament', binding, tiger)).toEqual({
      command: 'FILAMENT_IN',
      tempParam: 'EXTRUDER_TEMP',
      toolParam: 'TOOL',
      from: 'setting',
      present: true,
    });
  });

  it('a bound macro the printer does not list is not present', () => {
    expect(resolveBinding('load_filament', { command: 'HISS' }, tiger)?.present).toBe(false);
  });

  it('without a binding the printer’s own commands apply', () => {
    expect(resolveBinding('load_filament', null, tiger)).toEqual({
      command: 'LOAD_FILAMENT',
      tempParam: null,
      toolParam: null,
      from: 'printer',
      present: true,
    });
    expect(resolveBinding('unload_filament', null, tiger)?.command).toBe('UNLOAD_FILAMENT');
    expect(resolveBinding('level', null, tiger)?.command).toBe('Z_TILT_ADJUST');
    expect(resolveBinding('bed_mesh', null, tiger)?.command).toBe('BED_MESH_CALIBRATE');
    expect(resolveBinding('screws_tilt', null, tiger)?.command).toBe('SCREWS_TILT_CALCULATE');
  });

  it('measuring the screws runs the printer’s own command, or a macro bound to it', () => {
    const own = resolveBinding('screws_tilt', null, tiger);
    expect(own !== null && isBuiltInCommand(own)).toBe(true);
    expect(resolveBinding('screws_tilt', { command: 'SCREWS_TILT_CALCULATE' }, bare)?.present).toBe(
      false,
    );
    expect(resolveBinding('screws_tilt', { command: 'FILAMENT_IN' }, tiger)).toMatchObject({
      command: 'FILAMENT_IN',
      present: true,
    });
  });

  it('with no binding and nothing found there is no button', () => {
    for (const action of [
      'load_filament',
      'unload_filament',
      'level',
      'bed_mesh',
      'screws_tilt',
    ] as const) {
      expect(resolveBinding(action, null, bare)).toBeNull();
    }
    expect(resolveBinding('cold_pull', null, tiger)).toBeNull();
  });
});

describe('the macros a person may run', () => {
  const macros = [
    { name: 'PURR_CLEAN_NOZZLE', description: 'Wipes the nozzle on the brush' },
    { name: '_HIDDEN_HELPER', description: null },
    { name: 'PRINT_START', description: null },
    { name: 'pause', description: null },
    { name: 'SAVE_CONFIG', description: null },
    { name: 'LOAD_FILAMENT', description: null },
  ];

  it('the candidates leave out helpers and macros with their own buttons', () => {
    expect(macroCandidates(macros).map((macro) => macro.name)).toEqual([
      'PURR_CLEAN_NOZZLE',
      'LOAD_FILAMENT',
    ]);
  });

  it('offers the allowed macros, marking those the printer no longer has', () => {
    expect(offeredMacros(['PURR_CLEAN_NOZZLE', 'HISS', 'PRINT_START'], macros)).toEqual([
      { name: 'PURR_CLEAN_NOZZLE', description: 'Wipes the nozzle on the brush', present: true },
      { name: 'HISS', description: null, present: false },
    ]);
  });
});

describe('taking a printer from the scheduler for control', () => {
  const at = new Date('2026-11-15T14:10:00Z');
  const bob = { userId: 'u-bob', name: 'Bob', via: 'web' as const };
  const auto = { ...initialRuntime, mode: 'auto' as const };

  it('an auto printer with no job turns manual and keeps who did it', () => {
    const next = takeForControl(auto, 'standby', bob, 'home', at);
    expect(next.mode).toBe('manual');
    expect(next.manualBy).toEqual({ ...bob, action: 'home', since: at, reminded: false });
    expect(next.lastControlAt).toEqual(at);
  });

  it('a printer waiting for a check turns manual too', () => {
    const waiting = { ...auto, needsCheck: { reason: 'print_failed' as const } };
    expect(takeForControl(waiting, 'error', bob, 'set_heater', at).mode).toBe('manual');
  });

  it('a print action or a print that runs or is paused leaves the mode alone', () => {
    expect(takeForControl(auto, 'standby', bob, 'cancel', at)).toBe(auto);
    expect(takeForControl(auto, 'printing', bob, 'babystep', at)).toBe(auto);
    expect(takeForControl(auto, 'paused', bob, 'load_filament', at)).toBe(auto);
  });

  it('out of service and a manual printer keep their mode', () => {
    const away = { ...initialRuntime, mode: 'out_of_service' as const };
    expect(takeForControl(away, 'standby', bob, 'home', at)).toBe(away);
    const manual = { ...initialRuntime, mode: 'manual' as const };
    expect(takeForControl(manual, 'standby', bob, 'home', at)).toBe(manual);
  });

  it('a printer switched by control remembers the last action', () => {
    const switched = takeForControl(auto, 'standby', bob, 'home', at);
    const later = new Date('2026-11-15T14:25:00Z');
    const next = takeForControl(switched, 'standby', { ...bob, name: 'Alice' }, 'move', later);
    expect(next.manualBy?.name).toBe('Bob');
    expect(next.lastControlAt).toEqual(later);
  });

  it("a person's mode change forgets the switch", () => {
    const switched = takeForControl(auto, 'standby', bob, 'home', at);
    const back = setMode(switched, 'auto');
    expect(back.manualBy).toBeNull();
    expect(back.lastControlAt).toBeNull();
  });
});

describe('the reminder of a printer left in manual', () => {
  const since = new Date('2026-11-15T14:10:00Z');
  const manualBy = {
    userId: 'u-bob',
    name: 'Bob',
    via: 'web' as const,
    action: 'home' as const,
    since,
    reminded: false,
  };
  const base = {
    mode: 'manual' as const,
    manualBy,
    lastControlAt: since,
    jobActive: false,
    open: false,
    now: new Date('2026-11-15T14:40:00Z'),
    thresholdMin: 30,
  };

  it('opens once the last action is older than the threshold', () => {
    expect(stepManualReminder(base)).toEqual({ action: 'open', remind: true });
    const early = { ...base, now: new Date('2026-11-15T14:39:59Z') };
    expect(stepManualReminder(early)).toEqual({ action: null, remind: false });
  });

  it('counts from the last action', () => {
    const later = { ...base, lastControlAt: new Date('2026-11-15T14:20:00Z') };
    expect(stepManualReminder(later).action).toBeNull();
  });

  it('never twice for one switch', () => {
    const reminded = { ...base, manualBy: { ...manualBy, reminded: true } };
    expect(stepManualReminder(reminded)).toEqual({ action: null, remind: false });
  });

  it('closes when the mode changes, and a print start ends it for this switch', () => {
    expect(stepManualReminder({ ...base, mode: 'auto', manualBy: null, open: true })).toEqual({
      action: 'close',
      remind: false,
    });
    expect(stepManualReminder({ ...base, jobActive: true, open: true })).toEqual({
      action: 'close',
      remind: true,
    });
  });

  it('0 turns it off', () => {
    expect(stepManualReminder({ ...base, thresholdMin: 0 }).action).toBeNull();
    expect(stepManualReminder({ ...base, thresholdMin: 0, open: true }).action).toBe('close');
  });

  it('a printer in manual by a person has no reminder', () => {
    expect(stepManualReminder({ ...base, manualBy: null }).action).toBeNull();
  });
});
