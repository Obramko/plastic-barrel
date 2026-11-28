import { describe, expect, it } from 'vitest';
import {
  K1_PREPARATION_MACROS,
  PRINTER_QUIRKS,
  type PrinterQuirk,
  quirkConfigText,
  quirkOf,
  quirksFor,
} from './quirks.ts';
import { parseKlipperConfig } from './text.ts';

const boardFan = quirkOf('quirkBoardFan');
/** The sections Klipper reports for Mittens, a K1C with Helper Script. */
const MITTENS = {
  'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
  'Temperature_Fan soc_fan': { pin: 'PB2' },
  fan_feedback: {},
  extruder: {},
};

describe('printer quirks', () => {
  it('keeps the mainboard fan running with three sections, in the Creality K1 group', () => {
    expect(boardFan?.group).toBe('creality-k1');
    expect(boardFan?.needs).toEqual([
      'multi_pin heater_fans',
      'temperature_fan soc_fan',
      'fan_feedback',
    ]);
    expect(boardFan && quirkConfigText(boardFan)).toBe(`[multi_pin heater_fans]
pins: nozzle_mcu:PB5

[temperature_fan soc_fan]
target_temp: 30.0

[fan_feedback]
print_delay_time: 1
current_delay_time: 1
`);
  });

  it('gives every quirk its own setting', () => {
    const settings = PRINTER_QUIRKS.map((quirk) => quirk.setting);
    expect(new Set(settings).size).toBe(settings.length);
  });

  it('applies a ticked quirk whose sections the printer has', () => {
    const result = quirksFor((setting) => setting === 'quirkBoardFan', MITTENS);
    expect(result.applied.map((quirk) => quirk.id)).toEqual(['boardFan']);
    expect(result.heldBack).toEqual([]);
  });

  it('holds back a ticked quirk whose sections the printer lacks', () => {
    const result = quirksFor((setting) => setting === 'quirkBoardFan', {
      'multi_pin heater_fans': {},
      extruder: {},
    });
    expect(result.applied).toEqual([]);
    expect(result.heldBack).toEqual([
      { quirk: boardFan, missing: ['temperature_fan soc_fan', 'fan_feedback'], differs: [] },
    ]);
  });

  it('leaves out a quirk nobody ticked, whatever the printer has', () => {
    expect(quirksFor(() => false, MITTENS)).toEqual({ applied: [], heldBack: [] });
  });

  it('writes a multi-line value on indented lines', () => {
    const macro: PrinterQuirk = {
      id: 'treats',
      setting: 'quirkBoardFan',
      group: 'creality-k1',
      needs: [],
      stock: [],
      sections: [
        {
          name: 'gcode_macro FEED_THE_CAT',
          options: [{ name: 'gcode', value: '\nM117 Treats\nG4 P1000', multiline: true }],
        },
      ],
    };
    expect(quirkConfigText(macro)).toBe(
      '[gcode_macro FEED_THE_CAT]\ngcode:\n  M117 Treats\n  G4 P1000\n',
    );
  });

  it('holds back a quirk whose stock macro reads otherwise, and takes its own override', () => {
    const override: PrinterQuirk = {
      id: 'prepared',
      setting: 'quirkBoardFan',
      group: 'creality-k1',
      needs: ['gcode_macro PRINT_PREPARED'],
      stock: [
        {
          section: 'gcode_macro PRINT_PREPARED',
          option: 'gcode',
          values: ['SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=1', 'OURS'],
        },
      ],
      sections: [{ name: 'gcode_macro PRINT_PREPARED', options: [] }],
    };
    const config = (gcode: string) => ({ 'gcode_macro PRINT_PREPARED': { gcode } });
    const run = (gcode: string) => quirksFor(() => true, config(gcode), [override]);
    expect(
      run('\n  SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=1\n').applied,
    ).toEqual([override]);
    expect(run('OURS').applied).toEqual([override]);
    expect(
      run('SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=1\nM117 New').heldBack,
    ).toEqual([{ quirk: override, missing: [], differs: ['gcode_macro PRINT_PREPARED'] }]);
  });

  it('forgets a preparation of the screen after three minutes, in the stock macro’s place', () => {
    const quirk = quirkOf('quirkScreenPrepares');
    expect(quirk?.group).toBe('creality-k1');
    expect(quirk && quirkConfigText(quirk)).toBe(`[gcode_macro PRINT_PREPARED]
gcode:
  SET_GCODE_VARIABLE MACRO=START_PRINT VARIABLE=prepare VALUE=1
  {action_respond_info("print prepared")}
  UPDATE_DELAYED_GCODE ID=_PB_FORGET_PREPARATION DURATION=180

[delayed_gcode _PB_FORGET_PREPARATION]
gcode:
  PRINT_PREPARE_CLEAR
`);
  });

  it('overrides PRINT_PREPARED only where the stock macros read as on a K1', () => {
    const stock = {
      'gcode_macro START_PRINT': { variable_prepare: '0', gcode: 'G28' },
      'gcode_macro PRINT_PREPARED': { gcode: `\n${K1_PREPARATION_MACROS.printPrepared}` },
      'gcode_macro PRINT_PREPARE_CLEAR': { gcode: `\n${K1_PREPARATION_MACROS.printPrepareClear}` },
    };
    const on = (setting: string) => setting === 'quirkScreenPrepares';
    expect(quirksFor(on, stock).applied.map((quirk) => quirk.id)).toEqual(['screenPrepares']);
    // Another firmware's macro of the same name stays untouched.
    const other = {
      ...stock,
      'gcode_macro PRINT_PREPARED': { gcode: 'M117 Prepared\nSET_LED RED=1' },
    };
    expect(quirksFor(on, other).heldBack).toEqual([
      {
        quirk: quirkOf('quirkScreenPrepares'),
        missing: [],
        differs: ['gcode_macro PRINT_PREPARED'],
      },
    ]);
    // A printer that runs the farm's file reports the farm's own override.
    const text = quirkConfigText(quirkOf('quirkScreenPrepares') as PrinterQuirk);
    const parsed = parseKlipperConfig(text, { farmMacros: true });
    const ours = parsed.ok ? parsed.sections[0]?.options[0]?.value : '';
    expect(
      quirksFor(on, { ...stock, 'gcode_macro PRINT_PREPARED': { gcode: ours ?? '' } }).applied,
    ).toHaveLength(1);
  });
});
