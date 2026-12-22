import { describe, expect, it } from 'vitest';
import { consoleCommand, isConsoleQuestion, isEmergencyStop } from './console.ts';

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

describe('isEmergencyStop', () => {
  it.each(['M112', ' m112 ', 'M112 ; stop', 'N5 M112', 'G28\nM112', 'M112\nG28'])(
    'finds M112 in %j',
    (text) => {
      expect(isEmergencyStop(text)).toBe(true);
    },
  );

  it.each(['M117 M112', '; M112', 'M1120', 'G28\nM105'])('finds none in %j', (text) => {
    expect(isEmergencyStop(text)).toBe(false);
  });
});

describe('isConsoleQuestion', () => {
  it('knows what changes nothing on the printer, line by line', () => {
    expect(isConsoleQuestion('M105')).toBe(true);
    expect(isConsoleQuestion('m114')).toBe(true);
    expect(isConsoleQuestion('M105\n\n; how warm is the cat\nSTATUS')).toBe(true);
    expect(isConsoleQuestion('M106 S0')).toBe(false);
    expect(isConsoleQuestion('M105\nG28')).toBe(false);
  });
});
