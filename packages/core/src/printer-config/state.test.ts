import { describe, expect, it } from 'vitest';
import { type FarmConfigFile, farmConfigFile, type SwitchSensorConfig } from './file.ts';
import { type FarmConfigFacts, farmConfigPlan } from './state.ts';

const stock: SwitchSensorConfig = { name: 'runout', pauseOnRunout: true, runoutGcode: '' };
const file: FarmConfigFile = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 550 });

/** Whiskers as the farm finds it before the owner did anything. */
const fresh: FarmConfigFacts = {
  switchSensors: [stock],
  loadedVersion: null,
  loadedLive: {},
  includeLine: false,
  fileText: null,
  config: {},
};

describe('farmConfigPlan', () => {
  it('writes the file to a printer that has none and asks for the include line', () => {
    expect(farmConfigPlan(fresh, file)).toEqual({ write: true, set: [], state: 'not_included' });
  });

  it('writes nothing when the printer has the file already', () => {
    expect(farmConfigPlan({ ...fresh, fileText: file.text }, file).write).toBe(false);
  });

  it('needs a restart once printer.cfg has the line but Klipper has not loaded the file', () => {
    const facts = { ...fresh, includeLine: true, fileText: file.text };
    expect(farmConfigPlan(facts, file).state).toBe('restart_needed');
  });

  it('needs a restart when Klipper loaded an older file, wherever the include line sits', () => {
    const facts = { ...fresh, loadedVersion: 'aaaaaaaaaaaa', fileText: file.text };
    expect(farmConfigPlan(facts, file).state).toBe('restart_needed');
  });

  it('is up to date once Klipper loaded this version', () => {
    const facts = {
      ...fresh,
      loadedVersion: file.version,
      loadedLive: { '_PB_RUNOUT.extra_mm': 550 },
      fileText: file.text,
    };
    expect(farmConfigPlan(facts, file)).toEqual({ write: false, set: [], state: 'up_to_date' });
  });

  it('sets a new length live on the macro Klipper holds, and writes it into the file too', () => {
    const at500 = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 500 });
    const facts = {
      ...fresh,
      loadedVersion: file.version,
      loadedLive: { '_PB_RUNOUT.extra_mm': 550 },
      fileText: file.text,
    };
    expect(farmConfigPlan(facts, at500)).toEqual({
      write: true,
      set: [{ macro: '_PB_RUNOUT', variable: 'extra_mm', value: 500 }],
      state: 'up_to_date',
    });
  });

  it('sets nothing live on a printer whose Klipper does not hold the macro', () => {
    expect(farmConfigPlan({ ...fresh, fileText: file.text }, file).set).toEqual([]);
  });
});
