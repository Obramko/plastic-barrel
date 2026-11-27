import { describe, expect, it } from 'vitest';
import { emptySnapshot } from '../adapter.ts';
import { createFarmHooks, type PrinterView } from '../hooks.ts';
import type { LiveVariable, SwitchSensorConfig } from './file.ts';
import type { FarmConfigFacts } from './state.ts';
import { type FarmConfigPrinter, FarmConfigSync, type FarmConfigView } from './sync.ts';

const stock: SwitchSensorConfig = { name: 'runout', pauseOnRunout: true, runoutGcode: '' };

/** Whiskers' Klipper as the farm reaches it; records what the farm sends. */
class FakeWhiskers implements FarmConfigPrinter {
  facts: FarmConfigFacts = {
    switchSensors: [stock],
    loadedVersion: null,
    loadedLive: {},
    includeLine: false,
    fileText: null,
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

function view(klippy: 'ready' | 'disconnected'): PrinterView {
  const snapshot = { ...emptySnapshot('online'), klippy };
  return { id: 'whiskers', snapshot } as unknown as PrinterView;
}

function setup(options: { length?: number; writes?: boolean } = {}) {
  const hooks = createFarmHooks();
  const printer = new FakeWhiskers();
  const notes: Array<FarmConfigView | null> = [];
  const errors: unknown[] = [];
  let length = options.length ?? 550;
  const sync = new FarmConfigSync({
    hooks,
    printer: () => printer,
    runoutExtraMm: () => length,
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
  };
}

describe('FarmConfigSync', () => {
  it('writes the file when Klipper becomes ready and says the include is missing', async () => {
    const { hooks, printer, notes, sync } = setup();
    await hooks.printerUpdated.promise(view('ready'));
    await sync.whenIdle();
    expect(printer.written).toHaveLength(1);
    expect(notes.at(-1)).toEqual({ state: 'not_included', leftAlone: [], needed: true });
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
    expect(notes.at(-1)).toEqual({ state: 'not_included', leftAlone: [], needed: false });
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
    expect(notes.at(-1)).toEqual({ state: 'up_to_date', leftAlone: [], needed: true });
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
    expect(notes.at(-1)).toEqual({ state: 'not_included', leftAlone: [], needed: true });
  });
});
