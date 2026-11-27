import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';
import type { PrinterView } from './hooks.ts';
import type { HeaterReading, TechnicalState } from './printer.ts';
import { heatBack, nozzleHeat, nozzleTarget, prepPrinters } from './visit-prep.ts';

const now = new Date('2026-11-17T18:00:00Z');

function nozzle(id: string, target: number, temperature = target): HeaterReading {
  return { id, kind: 'extruder', target, temperature, power: null, maxPower: null };
}

function view(name: string, state: TechnicalState, extra: Partial<PrinterView> = {}): PrinterView {
  return {
    id: name,
    name,
    tags: [],
    place: null,
    location: { id: 'farm', name: 'Farm' },
    power: null,
    spool: null,
    profileId: null,
    photo: null,
    hiddenTemperatureSeries: [],
    hiddenCameras: [],
    filesFromPrinterId: null,
    mode: 'auto',
    needsCheck: null,
    state,
    snapshot: { ...emptySnapshot('online'), heaters: [nozzle('extruder', 0, 30)], activeTool: 0 },
    capabilities: [],
    cameras: [],
    cameraAccess: 'server',
    remainingS: null,
    endsAt: null,
    waitingSince: null,
    coolingUntil: null,
    coolingS: 0,
    warnings: [],
    bedLevel: {
      enabled: false,
      availability: 'unknown',
      limitMm: 0.5,
      quickLimitMm: 1,
      latest: { quick: null, controlled: null },
      running: null,
      overdueDays: null,
    },
    ...extra,
  };
}

describe('prepPrinters', () => {
  it('takes the printers that wait for a person and leaves printing printers dark', () => {
    const views = [
      view('Mittens', 'awaiting_clear'),
      view('Socks', 'idle', { needsCheck: { reason: 'restart' } }),
      view('Tiger', 'paused', { pauseCause: 'runout' }),
      view('Luna', 'printing', { remainingS: 60 }),
      view('Ginger', 'idle'),
    ];
    expect(prepPrinters(views, now, {})).toEqual(['Mittens', 'Socks', 'Tiger']);
  });

  it('leaves out a printer out of service', () => {
    const views = [view('Mittens', 'awaiting_clear', { mode: 'out_of_service' })];
    expect(prepPrinters(views, now, {})).toEqual([]);
  });

  it('leaves out a blocked plate but not a blocked pause, as the call does', () => {
    const views = [view('Mittens', 'awaiting_clear'), view('Tiger', 'paused')];
    const blocks = { Mittens: { until: null }, Tiger: { until: null } };
    expect(prepPrinters(views, now, { blocks })).toEqual(['Tiger']);
    expect(prepPrinters(views, now, { blocks, blockedPrintsCall: true })).toEqual([
      'Mittens',
      'Tiger',
    ]);
  });
});

describe('nozzleTarget', () => {
  it('takes the file when the two are close', () => {
    expect(nozzleTarget(230, 225)).toBe(230);
  });

  it('takes the lower one when they are more than 15 °C apart', () => {
    expect(nozzleTarget(220, 240)).toBe(220);
    expect(nozzleTarget(250, 220)).toBe(220);
  });

  it('takes the one that is known', () => {
    expect(nozzleTarget(null, 225)).toBe(225);
    expect(nozzleTarget(215, null)).toBe(215);
  });

  it('gives nothing when neither is known', () => {
    expect(nozzleTarget(null, null)).toBeNull();
  });
});

describe('nozzleHeat', () => {
  const run = { changesPassed: 0, nozzleTargets: { '0': { '225': 3600 } } };
  const version = {
    slots: [
      { slot: 0, nozzleC: 220 },
      { slot: 1, nozzleC: 240 },
    ],
    pauseChanges: [{ toSlot: 1, share: null }],
  };

  it('heats a runout to the printing slot of the file', () => {
    const tiger = view('Tiger', 'paused', { pauseCause: 'runout' });
    expect(nozzleHeat(tiger, run, version)).toEqual({ heater: 'extruder', targetC: 220 });
  });

  it('heats a jam (R28)', () => {
    const tiger = view('Tiger', 'paused', { pauseCause: 'jam' });
    expect(nozzleHeat(tiger, run, version)).toEqual({ heater: 'extruder', targetC: 220 });
  });

  it('heats the active tool to the next slot for a filament change', () => {
    const tiger = view('Tiger', 'paused', { pauseCause: 'filament_change' });
    // The file says 240 for the next slot, the job held 225: 15 °C apart is not more than 15.
    expect(nozzleHeat(tiger, run, version)).toEqual({ heater: 'extruder', targetC: 240 });
  });

  it('heats the tool the printer names on several tools', () => {
    const tiger = view('Tiger', 'paused', {
      pauseCause: 'runout',
      snapshot: {
        ...emptySnapshot('online'),
        heaters: [nozzle('extruder', 0), nozzle('extruder1', 0)],
        activeTool: 1,
      },
    });
    const held = { changesPassed: 0, nozzleTargets: { '1': { '235': 600 } } };
    expect(nozzleHeat(tiger, held, null)).toEqual({ heater: 'extruder1', targetC: 235 });
  });

  it('heats nothing on several tools when the printer names none', () => {
    const tiger = view('Tiger', 'paused', {
      pauseCause: 'runout',
      snapshot: {
        ...emptySnapshot('online'),
        heaters: [nozzle('extruder', 0), nozzle('extruder1', 0)],
        activeTool: null,
      },
    });
    expect(nozzleHeat(tiger, run, version)).toBeNull();
  });

  it('never heats a pause without a cause', () => {
    const tiger = view('Tiger', 'paused', { pauseCause: null });
    expect(nozzleHeat(tiger, run, version)).toBeNull();
  });

  it('never heats a printer that prints', () => {
    const tiger = view('Tiger', 'printing', { pauseCause: 'runout' });
    expect(nozzleHeat(tiger, run, version)).toBeNull();
  });

  it('leaves alone a nozzle already at the printing temperature', () => {
    const tiger = view('Tiger', 'paused', {
      pauseCause: 'runout',
      snapshot: { ...emptySnapshot('online'), heaters: [nozzle('extruder', 220)], activeTool: 0 },
    });
    expect(nozzleHeat(tiger, run, version)).toBeNull();
  });

  it('gives nothing when neither the file nor the job knows a temperature', () => {
    const tiger = view('Tiger', 'paused', { pauseCause: 'runout' });
    expect(nozzleHeat(tiger, { changesPassed: 0, nozzleTargets: {} }, null)).toBeNull();
    expect(nozzleHeat(tiger, null, null)).toBeNull();
  });
});

describe('heatBack', () => {
  const heated = { samePause: true, targetNow: 220, setC: 220, foundC: 0, spoolReplaced: false };

  it('sets the target found when the person did not come or left the spool', () => {
    expect(heatBack(heated)).toBe(0);
  });

  it('does nothing once the print resumed', () => {
    expect(heatBack({ ...heated, samePause: false })).toBeNull();
  });

  it('does nothing once the spool was replaced: the heat is the person’s', () => {
    expect(heatBack({ ...heated, spoolReplaced: true })).toBeNull();
  });

  it('leaves alone a target someone changed', () => {
    expect(heatBack({ ...heated, targetNow: 235 })).toBeNull();
    expect(heatBack({ ...heated, targetNow: 0 })).toBeNull();
  });
});
