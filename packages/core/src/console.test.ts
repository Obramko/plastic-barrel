import { describe, expect, it } from 'vitest';
import {
  CONSOLE_LINE_MAX,
  consoleCommand,
  consoleRefusal,
  isConsoleQuestion,
  worksDuringPrint,
} from './console.ts';

const idle = { job: 'standby', macros: [] } as const;
const printing = { job: 'printing', macros: [] } as const;

describe('consoleCommand', () => {
  it.each([
    ['G28', 'G28'],
    ['  g28 x y ', 'G28'],
    ['M104 S200', 'M104'],
    // Klipper cuts the name where the next letter starts, with or without a space.
    ['M104S200', 'M104'],
    ['M117 Hello cats', 'M117'],
    ['M117 5 cats', 'M117'],
    ['SET_FAN_SPEED FAN=exhaust SPEED=1', 'SET_FAN_SPEED'],
    ['set_fan_speed fan=exhaust', 'SET_FAN_SPEED'],
    ['T0', 'T0'],
    ['G1.5 X1', 'G1.5'],
    // A line number is not the command.
    ['N10 G28', 'G28'],
    ['N10 M104 S200', 'M104'],
    ['G28 ; home it', 'G28'],
  ])('reads %j as Klipper does', (line, name) => {
    expect(consoleCommand(line)).toBe(name);
  });

  it.each(['', '   ', '; only a comment', '123'])('finds no command in %j', (line) => {
    expect(consoleCommand(line)).toBeNull();
  });
});

describe('consoleRefusal', () => {
  it('takes one line with a command, of a limited length', () => {
    expect(consoleRefusal('G28', idle)).toBeNull();
    expect(consoleRefusal('; meow', idle)).toBe('not_a_command');
    expect(consoleRefusal('M117 cats\nG28', idle)).toBe('not_a_command');
    expect(consoleRefusal('M117 cats\rG28', idle)).toBe('not_a_command');
    expect(consoleRefusal('M117 \u0000', idle)).toBe('not_a_command');
    expect(consoleRefusal(`M117 ${'m'.repeat(CONSOLE_LINE_MAX)}`, idle)).toBe('not_a_command');
    expect(consoleRefusal('M117 Мурчик', idle)).toBeNull();
  });

  it('never starts a print', () => {
    for (const line of ['SDCARD_PRINT_FILE FILENAME=wand.gcode', 'M23 wand.gcode', 'M24', 'N1 M24'])
      expect(consoleRefusal(line, idle)).toBe('print_from_farm');
  });

  it.each(['printing', 'paused', null] as const)(
    'passes only what neither moves nor heats while the job is %s',
    (job) => {
      const view = { job, macros: ['PURGE'] };
      for (const line of ['M105', 'M117 cats', 'M106 S128', 'SET_VELOCITY_LIMIT ACCEL=2000'])
        expect(consoleRefusal(line, view)).toBeNull();
      for (const line of [
        'G28',
        'M104 S0',
        'M104S200',
        'PURGE',
        'MEOW',
        'SAVE_CONFIG',
        'RESTART',
        'PAUSE',
        'QUERY_ENDSTOPS',
        'SET_PIN PIN=caselight VALUE=1',
        'SET_GCODE_OFFSET Z=1',
      ])
        expect(consoleRefusal(line, view)).toBe('not_during_print');
    },
  );

  it('refuses a safe command that a macro of the printer replaces during a print', () => {
    expect(consoleRefusal('M117 cats', { job: 'printing', macros: ['m117'] })).toBe(
      'not_during_print',
    );
    expect(consoleRefusal('M117 cats', { job: 'standby', macros: ['m117'] })).toBeNull();
    expect(worksDuringPrint('M117', ['M117'])).toBe(false);
    expect(worksDuringPrint('M117', [])).toBe(true);
  });

  it('knows the questions, which change nothing on the printer', () => {
    expect(isConsoleQuestion('M105', [])).toBe(true);
    expect(isConsoleQuestion('m114', [])).toBe(true);
    expect(isConsoleQuestion('M106 S0', [])).toBe(false);
    expect(isConsoleQuestion('G28', [])).toBe(false);
    expect(isConsoleQuestion('M105', ['M105'])).toBe(false);
    expect(consoleRefusal('M105', printing)).toBeNull();
  });
});
