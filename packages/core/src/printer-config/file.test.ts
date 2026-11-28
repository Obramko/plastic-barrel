import { describe, expect, it } from 'vitest';
import {
  FARM_CONFIG_INCLUDE,
  farmConfigFile,
  RUNOUT_MACRO,
  type SwitchSensorConfig,
} from './file.ts';
import { PRINTER_QUIRKS } from './quirks.ts';

/** Whiskers' sensor as stock Klipper loads it: pauses at once, no G-code of its own. */
const stock: SwitchSensorConfig = { name: 'runout', pauseOnRunout: true, runoutGcode: '' };

describe('farmConfigFile', () => {
  it('says the farm owns the file and stamps its version', () => {
    const file = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 0 });
    expect(file.text.startsWith('# Managed by plastic-barrel.')).toBe(true);
    expect(file.text).toContain('[gcode_macro _PB_CONFIG]');
    expect(file.text).toContain(`variable_version: "${file.version}"`);
    expect(FARM_CONFIG_INCLUDE).toBe('[include plastic-barrel.cfg]');
  });

  it('without a length holds the runout macro but leaves every sensor alone', () => {
    const file = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 0 });
    expect(file.text).toContain(`[gcode_macro ${RUNOUT_MACRO}]`);
    expect(file.text).toContain('variable_extra_mm: 0\n');
    expect(file.text).not.toContain('[filament_switch_sensor');
    expect(file.takenOver).toEqual([]);
    expect(file.leftAlone).toEqual([]);
    expect(file.live).toEqual([{ macro: RUNOUT_MACRO, variable: 'extra_mm', value: 0 }]);
  });

  it('with a length makes each stock sensor call the runout macro instead of pausing', () => {
    const file = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 550 });
    expect(file.text).toContain(
      '[filament_switch_sensor runout]\npause_on_runout: False\nrunout_gcode: _PB_RUNOUT\n',
    );
    expect(file.text).toContain('variable_extra_mm: 550\n');
    expect(file.takenOver).toEqual(['runout']);
    expect(file.live).toEqual([{ macro: RUNOUT_MACRO, variable: 'extra_mm', value: 550 }]);
  });

  it('leaves alone a sensor with G-code of its own or one that does not pause', () => {
    const file = farmConfigFile({
      switchSensors: [
        { name: 'tower', pauseOnRunout: true, runoutGcode: 'M117 Feed the cat' },
        { name: 'silent', pauseOnRunout: false, runoutGcode: '' },
        stock,
      ],
      runoutExtraMm: 550,
    });
    expect(file.leftAlone).toEqual(['tower', 'silent']);
    expect(file.takenOver).toEqual(['runout']);
    expect(file.text).not.toContain('[filament_switch_sensor tower]');
    expect(file.text).not.toContain('[filament_switch_sensor silent]');
  });

  it('keeps a sensor it took over before, as Klipper reports the farm’s own G-code', () => {
    const ours: SwitchSensorConfig = {
      name: 'runout',
      pauseOnRunout: false,
      runoutGcode: '_PB_RUNOUT',
    };
    const file = farmConfigFile({ switchSensors: [ours], runoutExtraMm: 550 });
    expect(file.takenOver).toEqual(['runout']);
    expect(file.text).toContain('[filament_switch_sensor runout]');
  });

  it('versions the file by its sections, not by the length it sets live', () => {
    const at550 = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 550 });
    const at500 = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 500 });
    const none = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 0 });
    expect(at500.version).toBe(at550.version);
    expect(at500.text).not.toBe(at550.text);
    expect(none.version).not.toBe(at550.version);
    expect(at550.version).toMatch(/^[0-9a-f]{12}$/);
  });

  it('writes the same text for the same facts, whatever order the sensors come in', () => {
    const second: SwitchSensorConfig = { ...stock, name: 'tool1' };
    const a = farmConfigFile({ switchSensors: [stock, second], runoutExtraMm: 550 });
    const b = farmConfigFile({ switchSensors: [second, stock], runoutExtraMm: 550 });
    expect(a.text).toBe(b.text);
  });

  it('writes the same text and version as before when it holds no quirk and no own text', () => {
    const file = farmConfigFile({ switchSensors: [stock], runoutExtraMm: 550 });
    const withNothing = farmConfigFile({
      switchSensors: [stock],
      runoutExtraMm: 550,
      quirks: [],
      ownText: null,
    });
    expect(withNothing).toEqual(file);
    // The version this file had before quirks existed: if it changed, every printer that carries the
    // file would wait for a restart for nothing.
    expect(file.version).toBe('6abcce4e5637');
  });

  it('puts the quirks after the sensor sections and the own text last', () => {
    const file = farmConfigFile({
      switchSensors: [stock],
      runoutExtraMm: 550,
      quirks: PRINTER_QUIRKS,
      ownText: { text: '[fan_feedback]\nprint_delay_time: 2', from: 'printer' },
    });
    const sensor = file.text.indexOf('[filament_switch_sensor runout]');
    const fix = file.text.indexOf(
      '# Quirk: boardFan\n[multi_pin heater_fans]\npins: nozzle_mcu:PB5\n',
    );
    const own = file.text.indexOf(
      '# Own Klipper config from the printer\n[fan_feedback]\nprint_delay_time: 2\n',
    );
    expect(sensor).toBeGreaterThan(0);
    expect(fix).toBeGreaterThan(sensor);
    expect(own).toBeGreaterThan(fix);
    expect(file.text.endsWith('print_delay_time: 2\n')).toBe(true);
  });

  it('changes the version with a quirk or the own text', () => {
    const plain = farmConfigFile({ switchSensors: [], runoutExtraMm: 0 });
    const fixed = farmConfigFile({ switchSensors: [], runoutExtraMm: 0, quirks: PRINTER_QUIRKS });
    const own = farmConfigFile({
      switchSensors: [],
      runoutExtraMm: 0,
      ownText: { text: '[fan_feedback]\nprint_delay_time: 2\n', from: 'model' },
    });
    expect(new Set([plain.version, fixed.version, own.version]).size).toBe(3);
  });

  it('leaves out an own text that is only blank', () => {
    const plain = farmConfigFile({ switchSensors: [], runoutExtraMm: 0 });
    const blank = farmConfigFile({
      switchSensors: [],
      runoutExtraMm: 0,
      ownText: { text: '  \n', from: 'model' },
    });
    expect(blank).toEqual(plain);
  });
});
