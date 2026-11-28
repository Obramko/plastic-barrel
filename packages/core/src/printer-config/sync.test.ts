import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '../adapter.ts';
import { createFarmHooks, type PrinterView } from '../hooks.ts';
import type { LiveVariable, SwitchSensorConfig } from './file.ts';
import type { FarmConfigFacts } from './state.ts';
import {
  type FarmConfigItem,
  type FarmConfigPrinter,
  type FarmConfigSettings,
  FarmConfigSync,
  type FarmConfigView,
} from './sync.ts';

const stock: SwitchSensorConfig = { name: 'runout', pauseOnRunout: true, runoutGcode: '' };

/** Whiskers' Klipper as the farm reaches it; records what the farm sends. */
class FakeWhiskers implements FarmConfigPrinter {
  facts: FarmConfigFacts = {
    switchSensors: [stock],
    loadedVersion: null,
    loadedLive: {},
    includeLine: false,
    fileText: null,
    config: {},
  };
  written: string[] = [];
  set: LiveVariable[] = [];
  refuse = false;
  async farmConfigFacts() {
    return structuredClone(this.facts);
  }
  async writeFarmConfig(text: string) {
    if (this.refuse) throw new Error('The printer said no');
    this.written.push(text);
    this.facts.fileText = text;
  }
  async setFarmVariable(variable: LiveVariable) {
    this.set.push(variable);
  }
}

const RUNOUT_PENDING: FarmConfigItem = {
  kind: 'runout',
  id: '',
  from: 'model',
  state: 'pending',
  overridden: [],
  missing: [],
  differs: [],
};

function view(klippy: 'ready' | 'disconnected'): PrinterView {
  const snapshot = { ...emptySnapshot('online'), klippy };
  return { id: 'whiskers', snapshot } as unknown as PrinterView;
}

/** The sections Klipper reports for a K1C with Helper Script, such as Mittens. */
const K1C_CONFIG = {
  'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
  'temperature_fan soc_fan': { pin: 'PB2', target_temp: '45' },
  fan_feedback: {},
};

function setup(options: { length?: number; writes?: boolean } = {}) {
  const hooks = createFarmHooks();
  const printer = new FakeWhiskers();
  const notes: Array<FarmConfigView | null> = [];
  const errors: unknown[] = [];
  let length = options.length ?? 550;
  let boardFan: 'on' | 'off' = 'off';
  let text = '';
  const settings = (): FarmConfigSettings => ({
    runoutExtraMm: { value: length, from: 'model' },
    quirkBoardFan: { value: boardFan, from: 'model' },
    quirkScreenPrepares: { value: 'off', from: 'farm' },
    klipperConfigText: { value: text, from: 'printer' },
  });
  const sync = new FarmConfigSync({
    hooks,
    printer: () => printer,
    settings,
    writesAllowed: async () => options.writes ?? true,
    note: async (_id, note) => {
      notes.push(note);
    },
    onError: (error) => errors.push(error),
  });
  sync.start();
  return {
    hooks,
    printer,
    notes,
    errors,
    sync,
    setLength: (mm: number) => {
      length = mm;
    },
    setBoardFan: (value: 'on' | 'off') => {
      boardFan = value;
    },
    setText: (value: string) => {
      text = value;
    },
  };
}

describe('FarmConfigSync', () => {
  it('writes the file when Klipper becomes ready and says the include is missing', async () => {
    const { hooks, printer, notes, sync } = setup();
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(1);
    expect(notes.at(-1)).toEqual({
      state: 'not_included',
      leftAlone: [],
      needed: true,
      items: [RUNOUT_PENDING],
    });
  });

  it('writes nothing to a printer whose length is 0 and that has no file', async () => {
    const { hooks, printer, notes, sync } = setup({ length: 0 });
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toEqual([]);
    expect(notes).toEqual([null]);
  });

  it('writes the file once the printer gets a length above 0', async () => {
    const { hooks, printer, sync, setLength } = setup({ length: 0 });
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    setLength(600);
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(1);
    expect(printer.written[0]).toContain('variable_extra_mm: 600');
  });

  it('rewrites a file it put there when the length goes back to 0, and never deletes it', async () => {
    const { hooks, printer, notes, sync, setLength } = setup({ length: 600 });
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    setLength(0);
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(2);
    expect(printer.written[1]).toContain('variable_extra_mm: 0');
    expect(printer.facts.fileText).toBe(printer.written[1]);
    expect(notes.at(-1)).toEqual({
      state: 'not_included',
      leftAlone: [],
      needed: false,
      items: [],
    });
  });

  it('syncs once per time Klipper becomes ready, not at every update', async () => {
    const { hooks, printer, sync } = setup();
    await hooks.printerUpdated.promise(view('ready'));
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    await hooks.printerUpdated.promise(view('disconnected'));
    printer.facts.fileText = 'an old file';
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(2);
  });

  it('writes nothing to a printer the farm may not write to, and says nothing of its file', async () => {
    const { hooks, printer, notes, sync } = setup({ writes: false });
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toEqual([]);
    expect(notes).toEqual([null]);
  });

  it('sets a changed length live and rewrites the file', async () => {
    const { hooks, printer, notes, sync, setLength } = setup();
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    printer.facts.loadedVersion =
      /variable_version: "(\w+)"/.exec(printer.written[0] ?? '')?.[1] ?? null;
    printer.facts.loadedLive = { '_PB_RUNOUT.extra_mm': 550 };
    setLength(500);
    await sync.resync('whiskers');
    expect(printer.set).toEqual([{ macro: '_PB_RUNOUT', variable: 'extra_mm', value: 500 }]);
    expect(printer.written).toHaveLength(2);
    expect(notes.at(-1)).toEqual({
      state: 'up_to_date',
      leftAlone: [],
      needed: true,
      items: [{ ...RUNOUT_PENDING, state: 'applied' }],
    });
  });

  it('syncs again when the printer’s length changed, at its next update', async () => {
    const { hooks, printer, sync, setLength } = setup();
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    setLength(0);
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(2);
    expect(printer.written[1]).not.toContain('[filament_switch_sensor runout]');
  });

  it('reports a refused write and keeps going', async () => {
    const { hooks, printer, errors, notes, sync } = setup();
    printer.refuse = true;
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(errors).toHaveLength(1);
    expect(notes.at(-1)).toEqual({
      state: 'not_included',
      leftAlone: [],
      needed: true,
      items: [RUNOUT_PENDING],
    });
  });

  it('writes the board fan fix to a K1C that has nothing else for the file', async () => {
    const { hooks, printer, notes, sync, setBoardFan } = setup({ length: 0 });
    printer.facts.config = K1C_CONFIG;
    setBoardFan('on');
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(1);
    expect(printer.written[0]).toContain('# Quirk: boardFan\n[multi_pin heater_fans]');
    expect(notes.at(-1)).toEqual({
      state: 'not_included',
      leftAlone: [],
      needed: true,
      items: [
        {
          kind: 'quirk',
          id: 'boardFan',
          from: 'model',
          state: 'pending',
          overridden: [],
          missing: [],
          differs: [],
        },
      ],
    });
  });

  it('holds back the fix on a printer without its sections and writes no file for it', async () => {
    const { hooks, printer, notes, sync, setBoardFan } = setup({ length: 0 });
    printer.facts.config = { 'multi_pin heater_fans': { pins: 'PB5' } };
    setBoardFan('on');
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toEqual([]);
    expect(notes.at(-1)?.items).toEqual([
      {
        kind: 'quirk',
        id: 'boardFan',
        from: 'model',
        state: 'held_back',
        overridden: [],
        missing: ['temperature_fan soc_fan', 'fan_feedback'],
        differs: [],
      },
    ]);
  });

  it('says which options a later section overrides once Klipper runs the file', async () => {
    const { hooks, printer, notes, sync, setBoardFan, setText } = setup({ length: 0 });
    printer.facts.config = K1C_CONFIG;
    setBoardFan('on');
    setText('[fan_feedback]\nprint_delay_time: 2\n');
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    const version = /variable_version: "(\w+)"/.exec(printer.written[0] ?? '')?.[1] ?? null;
    printer.facts.loadedVersion = version;
    // The stock multi_pin comes after the include, as on 18 November; the rest took the file.
    printer.facts.config = {
      'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
      'temperature_fan soc_fan': { pin: 'PB2', target_temp: '30.0' },
      fan_feedback: { print_delay_time: '2', current_delay_time: '1' },
    };
    await sync.resync('whiskers');
    expect(notes.at(-1)?.state).toBe('up_to_date');
    expect(notes.at(-1)?.items).toEqual([
      {
        kind: 'quirk',
        id: 'boardFan',
        from: 'model',
        state: 'overridden',
        // The own text's 2 wins over the fix's 1, as the text comes later.
        overridden: [
          { section: 'multi_pin heater_fans', option: 'pins' },
          { section: 'fan_feedback', option: 'print_delay_time' },
        ],
        missing: [],
        differs: [],
      },
      {
        kind: 'text',
        id: '',
        from: 'printer',
        state: 'applied',
        overridden: [],
        missing: [],
        differs: [],
      },
    ]);
  });

  it('syncs again when a fix or the own text changes', async () => {
    const { hooks, printer, sync, setBoardFan, setText } = setup({ length: 0 });
    printer.facts.config = K1C_CONFIG;
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    setBoardFan('on');
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    setText('[fan_feedback]\nprint_delay_time: 2\n');
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(2);
    expect(printer.written[1]).toContain('# Own Klipper config from the printer');
  });
});
