import { describe, expect, it } from 'vitest';
import { klipperConfigProblem, parseKlipperConfig } from './text.ts';

const MITTENS = `# Mittens runs her board fan on its own
[temperature_fan soc_fan]
target_temp: 30.0  # cool enough
max_delta = 2

[gcode_macro FEED_THE_CAT]
gcode:
  M117 Treats
  G4 P1000 ; wait
`;

describe('own Klipper text', () => {
  it('parses sections, single-line options and multi-line values', () => {
    const parsed = parseKlipperConfig(MITTENS);
    expect(parsed).toEqual({
      ok: true,
      sections: [
        {
          name: 'temperature_fan soc_fan',
          options: [
            { name: 'target_temp', value: '30.0', multiline: false },
            { name: 'max_delta', value: '2', multiline: false },
          ],
        },
        {
          name: 'gcode_macro FEED_THE_CAT',
          options: [{ name: 'gcode', value: '\nM117 Treats\nG4 P1000', multiline: true }],
        },
      ],
    });
    expect(klipperConfigProblem(MITTENS)).toBeNull();
  });

  it('accepts an empty text', () => {
    expect(klipperConfigProblem('')).toBeNull();
    expect(klipperConfigProblem('\n# only a comment\n')).toBeNull();
  });

  it('lowercases option names, as Klipper does', () => {
    const parsed = parseKlipperConfig('[fan_feedback]\nPrint_Delay_Time: 1\n');
    expect(parsed.ok && parsed.sections[0]?.options[0]?.name).toBe('print_delay_time');
  });

  it('refuses text before the first section', () => {
    expect(klipperConfigProblem('target_temp: 30\n[fan]\n')).toEqual({
      reason: 'outside_section',
      line: 1,
    });
  });

  it('refuses a line that is no option, comment or continuation', () => {
    expect(klipperConfigProblem('[fan]\npin PB2\n')).toEqual({ reason: 'not_an_option', line: 2 });
    expect(klipperConfigProblem('[fan\npin: PB2\n')).toEqual({ reason: 'not_an_option', line: 1 });
  });

  it('refuses an include, the SAVE_CONFIG block and the farm’s own macros', () => {
    expect(klipperConfigProblem('[include laser-mouse.cfg]\n')).toEqual({
      reason: 'include',
      line: 1,
    });
    expect(klipperConfigProblem('[fan]\npin: PB2\n#*# [probe]\n')).toEqual({
      reason: 'save_config',
      line: 3,
    });
    expect(klipperConfigProblem('[gcode_macro _PB_RUNOUT]\ngcode:\n')).toEqual({
      reason: 'farm_macro',
      line: 1,
    });
    expect(klipperConfigProblem('[delayed_gcode _pb_watch]\ngcode:\n')).toEqual({
      reason: 'farm_macro',
      line: 1,
    });
  });

  it('reads the farm’s own file with its macros when asked', () => {
    const parsed = parseKlipperConfig('[gcode_macro _PB_CONFIG]\nvariable_version: "1"\ngcode:\n', {
      farmMacros: true,
    });
    expect(parsed.ok && parsed.sections.map((section) => section.name)).toEqual([
      'gcode_macro _PB_CONFIG',
    ]);
  });
});
