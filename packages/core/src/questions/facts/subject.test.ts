import { describe, expect, it } from 'vitest';
import type { FactContext } from './common.ts';
import {
  type PrintDetails,
  type PrinterLogFacts,
  printDetailsText,
  printerLogText,
} from './subject.ts';

const ctx: FactContext = { now: new Date('2026-12-22T12:00:00Z'), timeZone: 'UTC', search: '' };

describe('printerLogText', () => {
  const entry = (over: Partial<PrinterLogFacts> = {}): PrinterLogFacts => ({
    condition: 'klipper_shutdown',
    subject: null,
    message: "MCU 'mcu' shutdown: Timer too close\nOnce the underlying issue is corrected, …",
    raisedAt: '2026-12-22T10:20:00Z',
    clearedAt: '2026-12-22T10:25:00Z',
    failed: false,
    ...over,
  });

  it('tells what happened, when and for how long, newest first', () => {
    const text = printerLogText(
      [
        entry({ clearedAt: null }),
        entry({ raisedAt: '2026-12-22T09:00:00Z', clearedAt: '2026-12-22T09:05:00Z' }),
        entry({
          condition: 'fan_set',
          subject: 'part_fan',
          message: '80%',
          raisedAt: '2026-12-22T08:00:00Z',
          clearedAt: '2026-12-22T08:00:00Z',
        }),
      ],
      ctx,
      [],
    );
    expect(text.split('\n')).toEqual([
      "- since today 10:20: klipper shutdown: MCU 'mcu' shutdown: Timer too close Once the underlying issue is corrected, …",
      "- today 09:00, for 5 min: klipper shutdown: MCU 'mcu' shutdown: Timer too close Once the underlying issue is corrected, …",
      '- today 08:00: fan set, part_fan: 80%',
    ]);
  });

  it('leaves out light commands and hides files, addresses and people', () => {
    const text = printerLogText(
      [
        entry({ condition: 'light_command', message: 'wled at the sofa' }),
        entry({ condition: 'file_deleted', subject: 'toys/laser mouse.gcode', message: null }),
        entry({ message: 'whiskers lost 192.168.1.7', failed: true }),
      ],
      ctx,
      ['whiskers'],
    );
    expect(text).not.toMatch(/sofa|laser|whiskers|192/);
    expect(text).toContain('file deleted, [file]');
    expect(text).toContain('klipper shutdown: [hidden] lost [address] (the printer refused it)');
  });

  it('names nobody without people, however the login is written, but still what else it is about', () => {
    const entries = [
      entry({ condition: 'emergency_stop', subject: 'bo', message: null }),
      entry({ condition: 'fan_set', subject: 'the cat before it was renamed', message: 'Fan 80%' }),
      entry({ condition: 'needs_check', subject: 'print_failed', message: null }),
      entry({
        condition: 'driver_overheating',
        subject: 'stepper_x',
        severity: 'warning',
        message: null,
      }),
      entry({ condition: 'a_later_one', subject: 'mittens', message: null }),
    ];
    const text = printerLogText(entries, { ...ctx, hides: new Set(['people']) }, []);
    expect(text).not.toMatch(/\bbo\b|renamed|mittens/);
    expect(text).toContain('emergency stop\n');
    expect(text).toContain('fan set: Fan 80%');
    expect(text).toContain('needs check, print_failed');
    expect(text).toContain('driver overheating, stepper_x');
    expect(printerLogText(entries, ctx, [])).toContain('emergency stop, bo');
  });

  it('hides an address at the place where a long message is cut', () => {
    const text = printerLogText([entry({ message: `${'purr '.repeat(38)}192.168.1.77` })], ctx, []);
    expect(text).toContain('purr [address]');
    expect(text).not.toContain('192');
  });

  it('says so when there is nothing, and stays short on a printer that logs all the time', () => {
    expect(printerLogText([], ctx, [])).toBe('Nothing was logged.');
    const many = Array.from({ length: 200 }, () => entry());
    expect(printerLogText(many, ctx, []).length).toBeLessThanOrEqual(3000);
  });
});

describe('printDetailsText', () => {
  const print = (over: Partial<PrintDetails> = {}): PrintDetails => ({
    run: {
      plate: { name: 'Wand handles', versionNumber: 3 },
      path: 'wand handles.gcode',
      state: 'ended',
      outcome: 'error',
      reason: 'the printer reported an error',
      reachedAt: { printing: '2026-12-22T08:00:00Z', ended: '2026-12-22T10:00:00Z' },
      createdAt: '2026-12-22T07:55:00Z',
      yields: { handle: 4 },
      rejects: { handle: 1 },
      spoolChanges: [{}],
      slots: [{ manual: { material: 'PLA', colour: 'black' } }],
    },
    printedS: 6600,
    nozzleTargets: { '0': { '215': 600, '230': 6000, '0': 30 } },
    settings: {
      slicer: { name: 'OrcaSlicer', version: '2.4.0' },
      profiles: { print: { name: '0.20 Cat' }, filaments: [{ name: 'Cat PLA' }] },
      settings: [
        { key: 'filament_type', value: 'PLA' },
        { key: 'layer_height', value: '0.2' },
        { key: 'machine_start_gcode', value: 'M117 dinner' },
        { key: 'outer_wall_speed', value: '120' },
        { key: 'printhost_apikey', value: 'whiskers' },
      ],
    },
    partNames: new Map([['handle', 'Wand handle']]),
    ...over,
  });

  it('tells the plate, the end, the heat, the rejects and the settings that matter', () => {
    expect(printDetailsText(print(), ctx, []).split('\n')).toEqual([
      'Plate "Wand handles", version 3.',
      'Started today 08:00, failed today 10:00 after 2 h: the printer reported an error',
      'It printed for 1 h 50 min, pauses left out.',
      'Filament loaded by hand: PLA, black. The spool was changed 1 time.',
      'The nozzle was set to 230 °C for 1 h 40 min, 215 °C for 10 min.',
      'Rejected: 1 of 4 × Wand handle.',
      'Sliced with OrcaSlicer 2.4.0, print profile "0.20 Cat", filament profile "Cat PLA".',
      'Slicer settings: filament_type PLA; layer_height 0.2; outer_wall_speed 120',
    ]);
  });

  it('names each nozzle of a printer that has several', () => {
    const text = printDetailsText(
      print({ nozzleTargets: { '0': { '215': 600 }, '1': { '240': 60 } } }),
      ctx,
      [],
    );
    expect(text).toContain('Nozzle 1 was set to 215 °C for 10 min.');
    expect(text).toContain('Nozzle 2 was set to 240 °C for 1 min.');
  });

  it('leaves out what the farm does not know', () => {
    const { run } = print();
    const text = printDetailsText(
      print({
        run: {
          ...run,
          plate: null,
          state: 'printing',
          outcome: null,
          reason: null,
          reachedAt: { printing: '2026-12-22T11:00:00Z' },
          rejects: {},
          spoolChanges: [],
          slots: [{ manual: null }],
        },
        printedS: null,
        nozzleTargets: {},
        settings: null,
      }),
      ctx,
      [],
    );
    expect(text).toBe('A file without a plate.\nStarted today 11:00, it has not ended yet.');
  });
});
