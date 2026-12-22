import { describe, expect, it } from 'vitest';
import { cleanLogEnd, holdsStop } from './log-end.ts';

const STOP = "Transition to shutdown state: MCU 'mcu' shutdown: Timer too close";

/** A made-up end of `klippy.log` in Klipper's format. */
const log = (...lines: string[]) => lines.join('\n');

const CONFIG = [
  '===== Config file =====',
  '[gcode_macro FEED_LUNA]',
  'gcode =',
  '\tM117 dinner',
  '[printer]',
  'kinematics = corexy',
  '=======================',
];

describe('cleanLogEnd', () => {
  it('keeps the lines before the stop, not the configuration logged after the restart', () => {
    const text = log(
      'Heater extruder approaching new target of 215.000',
      STOP,
      'Restarting printer',
      'Starting Klippy...',
      ...CONFIG,
      "Configured MCU 'mcu' (1024 moves)",
    );
    expect(cleanLogEnd(text, [])).toBe(
      log('Heater extruder approaching new target of 215.000', STOP),
    );
  });

  it('drops a configuration that starts before the text and one that never ends', () => {
    expect(
      cleanLogEnd(log('gcode =', '\tM117 dinner', '=======================', 'mew', STOP), []),
    ).toBe(log('mew', STOP));
    expect(cleanLogEnd(log('mew', ...CONFIG.slice(0, 5)), [])).toBe('mew');
  });

  it('keeps the end of the log when Klipper did not stop', () => {
    expect(cleanLogEnd(log('purr', 'mew'), [])).toBe(log('purr', 'mew'));
  });

  it('keeps the error of a start that failed after an older stop', () => {
    const text = log(
      'old news',
      STOP,
      'Starting Klippy...',
      ...CONFIG,
      'Config error',
      'Traceback (most recent call last):',
      '  File "/home/cat/klipper/klippy/klippy.py", line 175, in _connect',
      "configparser.Error: Option 'tail' is not valid in section 'printer'",
    );
    expect(cleanLogEnd(text, [])).toBe(
      log(
        'Config error',
        'Traceback (most recent call last):',
        '  File "[path]", line 175, in _connect',
        "configparser.Error: Option 'tail' is not valid in section 'printer'",
      ),
    );
  });

  it('drops dumps of messages, commands and moves', () => {
    const text = log(
      'mew',
      "webhooks client 1: New connection {'client_info': 'cat'}",
      STOP,
      'clocksync state: mcu_freq=64000000',
      'Dumping serial stats: bytes_write=1',
      'Dumping send queue 100 messages',
      'Sent 0 1.1 1.0 6: seq: 11, get_clock',
      'Receive: 0 1.2 1.1 11: seq: 12, clock',
      'Dumping 20 requests for client 1',
      'Received 1.1: b\'{"id": 1}\'',
      'Dumping gcode input 50 blocks',
      "Read 1.3: 'M117 dinner\\n'",
      "Virtual sdcard (99): 'G1 X1'",
      "Upcoming (120): 'G1 X2'",
      "Dumping trapq 'toolhead' 20 moves:",
      'move 0: pt=1.0 mt=0.1',
      "Dumping stepper 'stepper_x' (mcu) 1 queue_step:",
      'queue_step 0: t=1 p=2',
      "MCU 'mcu' shutdown: Timer too close",
    );
    expect(cleanLogEnd(text, [])).toBe(log('mew', STOP, "MCU 'mcu' shutdown: Timer too close"));
  });

  it('keeps the last three lines of statistics before the stop', () => {
    const stats = (n: number) => `Stats ${n}.0: gcodein=0 mcu: mcu_awake=0.002`;
    const text = log(stats(1), stats(2), 'mew', stats(3), stats(4), STOP, stats(5));
    expect(cleanLogEnd(text, [])).toBe(log(stats(2), 'mew', stats(3), stats(4), STOP));
  });

  it('cuts the oldest lines past 80 and past 7000 characters', () => {
    const many = Array.from({ length: 200 }, (_, i) => `mew ${i}`);
    const kept = cleanLogEnd(log(...many, STOP), [])?.split('\n') ?? [];
    expect(kept).toHaveLength(80);
    expect(kept[0]).toBe('mew 121');
    expect(kept.at(-1)).toBe(STOP);

    const long = Array.from({ length: 60 }, (_, i) => `${i} ${'purr '.repeat(60)}`);
    const cut = cleanLogEnd(log(...long, STOP), []) ?? '';
    expect(cut.length).toBeLessThanOrEqual(7000);
    expect(cut.endsWith(STOP)).toBe(true);
  });

  it.each([
    ['Loading http://192.168.1.7/x now', 'Loading [address] now'],
    ['Lost 192.168.1.7:7125', 'Lost [address]'],
    ['Lost fe80::1', 'Lost [address]'],
    ['Lost luna.local', 'Lost [address]'],
    ['Lost aa:bb:cc:dd:ee:ff', 'Lost [address]'],
    ['By whiskers@example.com', 'By [email]'],
    [
      "Unable to open serial port '/dev/serial/by-id/usb-cat'",
      "Unable to open serial port '[path]'",
    ],
    ['In ~/printer_data/config/cat.cfg here', 'In [path] here'],
    ['File opened:wand handle.gcode Size:123', 'File opened:[file] Size:123'],
    ["Unable to open 'toys/wand handle.gcode'", "Unable to open '[file]'"],
    ['Key 0123456789abcdef0123456789abcdef', 'Key [key]'],
    ['api_key: whiskers', 'api_key: [key]'],
    ["{'api_key': 's3cr3t', 'tail': 1}", "{'api_key': [key], 'tail': 1}"],
    ['access_token=s3cr3t&x=1', 'access_token=[key]'],
    ['MOONRAKER_TOKEN=s3cr3t', 'MOONRAKER_TOKEN=[key]'],
    ['wifi_password=s3cr3t', 'wifi_password=[key]'],
    ['TOKEN: "purr purr" mew', 'TOKEN: [key] mew'],
    ['Authorization: Bearer s3cr3t', 'Authorization: Bearer [key]'],
    ['Lost ::ffff:192.168.1.7', 'Lost [address]'],
    ['Lost cat.example.com:7125', 'Lost [address]'],
    ['Printing wand handle.g', '[file]'],
    ['Printing wand handle.bgcode', '[file]'],
    ["Unable to open 'cat's wand.gcode'", "Unable to open '[file]'"],
    ['Heat up first, e.g. the bed', 'Heat up first, e.g. the bed'],
    ['  file "gcode.py", line 485, in run', '  file "gcode.py", line 485, in run'],
    ['At 12:34:56 it ran 0.5 mm/s on v0.12.0-272', 'At 12:34:56 it ran 0.5 mm/s on v0.12.0-272'],
  ])('hides what is private: %s', (line, expected) => {
    expect(cleanLogEnd(line, [])).toBe(expected);
  });

  it('hides the given names whatever their case, the longest first', () => {
    expect(
      cleanLogEnd('Saw Laser Mouse XL and laser mouse at barn, not barns', [
        'laser mouse',
        'laser mouse xl',
        'barn',
        '',
      ]),
    ).toBe('Saw [hidden] and [hidden] at [hidden], not barns');
  });

  it('takes a line of two megabytes in its stride', () => {
    expect(cleanLogEnd('purr '.repeat(400_000), ['a.b(c'])?.length).toBeLessThanOrEqual(600);
  });

  it('is null when nothing is left', () => {
    expect(cleanLogEnd(log(...CONFIG), [])).toBeNull();
    expect(cleanLogEnd('\n \n', [])).toBeNull();
  });
});

describe('holdsStop', () => {
  it('tells whether Klipper logged a stop in the text', () => {
    expect(holdsStop(log('mew', STOP, 'Starting Klippy...'))).toBe(true);
    expect(holdsStop(log('mew', 'Starting Klippy...'))).toBe(false);
  });
});
