import { describe, expect, it } from 'vitest';
import { overriddenOptions } from './overrides.ts';
import { PRINTER_QUIRKS } from './quirks.ts';
import { parseKlipperConfig } from './text.ts';

const fix = PRINTER_QUIRKS[0];
const sections = fix?.sections ?? [];

/** Klipper's merged config on Mittens once the fix runs. */
const applied = {
  'multi_pin heater_fans': { pins: 'nozzle_mcu: PB5' },
  'temperature_fan soc_fan': { target_temp: '30', pin: 'PB2', max_delta: '2' },
  fan_feedback: { print_delay_time: '1', current_delay_time: '1.0' },
};

describe('overriddenOptions', () => {
  it('finds nothing when Klipper runs every value, the same text or the same number', () => {
    expect(overriddenOptions(sections, applied)).toEqual([]);
  });

  it('lists an option a later section set to another value', () => {
    const merged = {
      ...applied,
      'temperature_fan soc_fan': { target_temp: '45', pin: 'PB2' },
      'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
    };
    expect(overriddenOptions(sections, merged)).toEqual([
      { section: 'multi_pin heater_fans', option: 'pins' },
      { section: 'temperature_fan soc_fan', option: 'target_temp' },
    ]);
  });

  it('matches section names whatever their case', () => {
    const merged = { 'Multi_Pin Heater_Fans': { pins: 'nozzle_mcu:PB5' }, ...applied };
    delete (merged as Record<string, unknown>)['multi_pin heater_fans'];
    expect(overriddenOptions(sections, merged)).toEqual([]);
  });

  it('counts a section or an option Klipper lacks as overridden', () => {
    expect(overriddenOptions(sections, { fan_feedback: applied.fan_feedback })).toEqual([
      { section: 'multi_pin heater_fans', option: 'pins' },
      { section: 'temperature_fan soc_fan', option: 'target_temp' },
    ]);
  });

  it('does not compare multi-line values', () => {
    const parsed = parseKlipperConfig('[gcode_macro FEED_THE_CAT]\ngcode:\n  M117 Treats\n');
    const own = parsed.ok ? parsed.sections : [];
    expect(overriddenOptions(own, { 'gcode_macro FEED_THE_CAT': { gcode: 'M117 Other' } })).toEqual(
      [],
    );
  });
});
