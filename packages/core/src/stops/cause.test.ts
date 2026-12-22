import { describe, expect, it } from 'vitest';
import { recogniseStop, sharedCause } from './cause.ts';

const HINT =
  'Once the underlying issue is corrected, use the\n"FIRMWARE_RESTART" command to reset the firmware, reload the\nconfig, and restart the host software.\nPrinter is shutdown\n';

describe('recogniseStop', () => {
  it.each([
    ["Lost communication with MCU 'mcu'", 'board_lost', 'mcu'],
    ["mcu 'mcu': Unable to connect", 'board_unreachable', 'mcu'],
    ["Failed automated reset of MCU 'mcu'", 'board_unreachable', 'mcu'],
    ["Can not update MCU 'mcu' config as it is shutdown", 'board_waiting', 'mcu'],
    ['Shutdown due to webhooks request', 'emergency_stop', null],
    ['Shutdown due to M112 command', 'emergency_stop', null],
    ["MCU 'mcu' shutdown: Command request", 'emergency_stop', null],
    ['Heater extruder not heating at expected rate', 'heater_slow', 'extruder'],
    ["MCU 'mcu' shutdown: ADC out of range", 'sensor_out_of_range', null],
    ["Unable to read tmc uart 'stepper_y' register DRV_STATUS", 'driver_silent', 'stepper_y'],
    ["Unable to write tmc uart 'stepper_y' register IHOLD_IRUN", 'driver_silent', 'stepper_y'],
    ["TMC 'stepper_x' reports error: DRV_STATUS: 00000001", 'driver_error', 'stepper_x'],
    ["MCU 'mcu' shutdown: Timer too close", 'host_too_slow', null],
    ["Previous MCU 'mcu' shutdown: Timer too close", 'host_too_slow', null],
    ["MCU 'mcu' shutdown: Missed scheduling of next digital out event", 'host_too_slow', null],
    ['No trigger on z after full movement', 'no_trigger', 'z'],
    ['Probe samples exceed samples_tolerance', 'probe_uneven', null],
    ['Move out of range: 512.000 10.000 5.000 [0.000]', 'move_out_of_range', null],
    ['Extrude below minimum temp', 'cold_extrude', null],
  ])('knows %s', (line, cause, subject) => {
    expect(recogniseStop(`${line}\n${HINT}`)).toEqual({ cause, subject, line });
  });

  it('looks inside a message some printers wrap, line breaks and all', () => {
    const wrapped = `{"code":"key1", "msg":"Shutdown due to webhooks request\n${HINT.replaceAll('"', "'")}"}`;
    expect(recogniseStop(wrapped)).toEqual({
      cause: 'emergency_stop',
      subject: null,
      line: 'Shutdown due to webhooks request',
    });
  });

  it.each([
    [
      `{"code":"key90", "msg":"MCU 'mcu' shutdown: Timer too close", "values": []}`,
      'host_too_slow',
      "MCU 'mcu' shutdown: Timer too close",
    ],
    [
      `{"code":"key22", "msg":"No trigger on z after full movement", "values": ["z"]}`,
      'no_trigger',
      'No trigger on z after full movement',
    ],
    [
      `{"code":"key84", "msg":"Can not update MCU mcu config as it is shutdown\n${HINT}", "values": ["mcu"]}`,
      'board_waiting',
      'Can not update MCU mcu config as it is shutdown',
    ],
    [
      String.raw`{"code": "key83", "msg": "mcu 'mcu': Unable to connect\nOnce the underlying issue is corrected"}`,
      'board_unreachable',
      "mcu 'mcu': Unable to connect",
    ],
  ])('looks inside %s', (message, cause, line) => {
    expect(recogniseStop(message)).toMatchObject({ cause, line });
  });

  it.each([
    null,
    '',
    '  \n',
    'Unhandled exception during run',
    'Cat wand check: Move out of range is fine',
  ])('does not guess at %j', (message) => {
    expect(recogniseStop(message)).toBeNull();
  });
});

describe('sharedCause', () => {
  it('is what a power cut does to several printers at once', () => {
    expect(
      ['board_lost', 'board_unreachable', 'driver_silent'].map((c) => sharedCause(c as never)),
    ).toEqual([true, true, true]);
    expect(sharedCause('emergency_stop')).toBe(false);
    expect(sharedCause('heater_slow')).toBe(false);
  });
});
