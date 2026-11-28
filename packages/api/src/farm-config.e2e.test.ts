import { FARM_CONFIG_INCLUDE, type PrinterView, rectangleBed } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type PrintFarm, printFarm, until } from './print-test-support.ts';

let farm: PrintFarm;
let admin: string;

const FILE = 'cat-wand-handle.gcode';

/** The sections of a K1C with Helper Script that the board fan fix changes, as stock. */
const K1C = {
  'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' },
  'temperature_fan soc_fan': { pin: 'PB2', target_temp: '45' },
  fan_feedback: {},
};

const view = (id: string): PrinterView => {
  const found = farm.t.farm.view(id);
  if (found === null) throw new Error('No printer');
  return found;
};

function setModelSettings(modelId: string, payload: Record<string, unknown>) {
  return farm.t.app.inject({
    method: 'PUT',
    url: `/api/printer-models/${modelId}/settings`,
    cookies: { pb_session: admin },
    payload,
  });
}

function setLength(printerId: string, runoutExtraMm: number) {
  return farm.t.app.inject({
    method: 'PUT',
    url: `/api/printers/${printerId}/settings`,
    cookies: { pb_session: admin },
    payload: { runoutExtraMm },
  });
}

beforeAll(async () => {
  farm = await printFarm({ printWriteHosts: ['127.0.0.1'], farmConfig: true });
  await farm.t.createUser('mittens', 'mew-mew-mew', ['admin']);
  admin = await farm.t.login('mittens', 'mew-mew-mew');
}, 30_000);

afterAll(async () => {
  await farm?.close();
});

describe('plastic-barrel.cfg on a printer', { timeout: 30_000 }, () => {
  it('prints on for the length after a runout and then pauses for the runout', async () => {
    const { id, sim } = await farm.addPrinter('Whiskers');
    await until('Klipper ready', () => view(id).snapshot.klippy === 'ready');
    // With no length the farm has nothing for the file: it reads the config folder, writes nothing.
    await until('the config folder read', () =>
      sim.received.some(
        (r) =>
          r.method === 'server.files.list' && (r.params as { root?: string }).root === 'config',
      ),
    );
    expect(view(id).farmConfig ?? null).toBeNull();
    expect((await setLength(id, 550)).statusCode).toBe(200);
    await until('the length in the file', () => view(id).farmConfig?.needed === true);
    expect(sim.files.configUploads).toEqual(['plastic-barrel.cfg']);
    const written = await farm.t.farm.adapter(id)?.farmConfigFacts?.();
    expect(written?.fileText).toContain('[filament_switch_sensor runout]');

    // The owner includes the file once and restarts Klipper.
    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': written?.fileText ?? '',
    });
    sim.restartKlipper();
    await until('Klipper gone', () => view(id).snapshot.klippy !== 'ready');
    sim.tick(60);
    await until('up to date', () => view(id).farmConfig?.state === 'up_to_date');

    sim.files.put(FILE, new Uint8Array(1));
    sim.startPrint(FILE);
    await until('the print', () => view(id).snapshot.job.state === 'printing');
    sim.setStatus({ print_stats: { filament_used: 1000 } });
    sim.setFilament(false);
    await until('the countdown', () => view(id).snapshot.job.runoutLeftMm === 550);
    expect(view(id).snapshot.job.state).toBe('printing');
    sim.setStatus({ print_stats: { filament_used: 1600 } });
    await until('the pause', () => view(id).snapshot.job.state === 'paused');
    expect(view(id).pauseCause).toBe('runout');
  });

  it('keeps the board fan fix of a model on its printer and sees a later section override it', async () => {
    const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
    const model = await farm.t.models.createModel({ vendor: 'Whisker Works', name: 'Pounce', bed });
    const { id: profileId } = await farm.t.models.createProfile({
      modelId: model.id,
      name: 'Pounce 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    });
    // Tiger is a K1C with Helper Script: its printer.cfg has the sections the fix changes.
    const { id, sim } = await farm.addPrinter('Tiger', { profileId }, undefined, (sim) =>
      sim.setKlipperSections(K1C),
    );
    const modelId = model.id;
    expect((await setModelSettings(modelId, { quirkBoardFan: 'on' })).statusCode).toBe(200);
    await until('the fix in the file', () =>
      (view(id).farmConfig?.items ?? []).some((item) => item.kind === 'quirk'),
    );
    expect(view(id).farmConfig?.items).toEqual([
      {
        kind: 'quirk',
        id: 'boardFan',
        from: 'model',
        state: 'pending',
        overridden: [],
        missing: [],
        differs: [],
      },
    ]);
    const written = await farm.t.farm.adapter(id)?.farmConfigFacts?.();
    expect(written?.fileText).toContain('[temperature_fan soc_fan]\ntarget_temp: 30.0\n');

    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': written?.fileText ?? '',
    });
    sim.restartKlipper();
    await until('Klipper gone', () => view(id).snapshot.klippy !== 'ready');
    sim.tick(60);
    await until('applied', () => view(id).farmConfig?.items?.[0]?.state === 'applied');

    // A stock section after the include, as on 18 November, wins at the next start.
    sim.setKlipperSections(K1C, { 'multi_pin heater_fans': { pins: 'nozzle_mcu:PB5,PB2' } });
    sim.restartKlipper();
    await until('Klipper gone again', () => view(id).snapshot.klippy !== 'ready');
    sim.tick(60);
    await until('overridden', () => view(id).farmConfig?.items?.[0]?.state === 'overridden');
    expect(view(id).farmConfig?.items?.[0]?.overridden).toEqual([
      { section: 'multi_pin heater_fans', option: 'pins' },
    ]);
  });

  it('makes Klipper forget a preparation of the screen that no print used', async () => {
    const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
    const model = await farm.t.models.createModel({ vendor: 'Whisker Works', name: 'Leap', bed });
    const { id: profileId } = await farm.t.models.createProfile({
      modelId: model.id,
      name: 'Leap 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    });
    // Ginger has the stock K1-series macros that prepare a print from its screen.
    const { id, sim } = await farm.addPrinter('Ginger', { profileId }, undefined, (sim) =>
      sim.addPrintPreparation(),
    );
    expect((await setModelSettings(model.id, { quirkScreenPrepares: 'on' })).statusCode).toBe(200);
    await until('the quirk in the file', () =>
      (view(id).farmConfig?.items ?? []).some((item) => item.id === 'screenPrepares'),
    );
    const written = await farm.t.farm.adapter(id)?.farmConfigFacts?.();
    expect(written?.fileText).toContain(
      'UPDATE_DELAYED_GCODE ID=_PB_FORGET_PREPARATION DURATION=180',
    );
    expect(written?.fileText).toContain(
      '[delayed_gcode _PB_FORGET_PREPARATION]\ngcode:\n  PRINT_PREPARE_CLEAR\n',
    );

    sim.setConfigFiles({
      'printer.cfg': `[printer]\nkinematics: corexy\n\n${FARM_CONFIG_INCLUDE}\n`,
      'plastic-barrel.cfg': written?.fileText ?? '',
    });
    sim.restartKlipper();
    await until('Klipper gone', () => view(id).snapshot.klippy !== 'ready');
    sim.tick(60);
    await until('applied', () =>
      (view(id).farmConfig?.items ?? []).some(
        (item) => item.id === 'screenPrepares' && item.state === 'applied',
      ),
    );

    // The screen prepares a print that never comes: three minutes later Klipper forgets it.
    sim.prepareAtScreen();
    expect(sim.prepared).toBe(true);
    sim.tick(179);
    expect(sim.prepared).toBe(true);
    sim.tick(2);
    expect(sim.prepared).toBe(false);
    sim.setStatus({ heater_bed: { target: 0 }, extruder: { target: 0 } });
    sim.files.put(FILE, new Uint8Array(1));
    sim.startPrint(FILE);
    expect(sim.startPrintPreparations.at(-1)).toBe('full');
  });

  it('leaves a PRINT_PREPARED of another kind alone and says so', async () => {
    const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
    const model = await farm.t.models.createModel({ vendor: 'Whisker Works', name: 'Prowl', bed });
    const { id: profileId } = await farm.t.models.createProfile({
      modelId: model.id,
      name: 'Prowl 0.4',
      variant: '0.4',
      nozzleDiameters: [0.4],
    });
    // Shadow's firmware has macros of the same names that do something else.
    const { id, sim } = await farm.addPrinter('Shadow', { profileId }, undefined, (sim) =>
      sim.setKlipperSections({
        'gcode_macro START_PRINT': { variable_prepare: '0', gcode: '\nG28' },
        'gcode_macro PRINT_PREPARED': { gcode: '\nM117 Ready, little mouse' },
        'gcode_macro PRINT_PREPARE_CLEAR': { gcode: '\nM117 Cleared' },
      }),
    );
    await setModelSettings(model.id, { quirkScreenPrepares: 'on' });
    await until('held back', () =>
      (view(id).farmConfig?.items ?? []).some((item) => item.state === 'held_back'),
    );
    expect(view(id).farmConfig?.items).toEqual([
      {
        kind: 'quirk',
        id: 'screenPrepares',
        from: 'model',
        state: 'held_back',
        overridden: [],
        missing: [],
        differs: ['gcode_macro PRINT_PREPARED', 'gcode_macro PRINT_PREPARE_CLEAR'],
      },
    ]);
    // Nothing else is set for Shadow, so the farm puts no file there at all.
    expect(sim.files.configUploads).toEqual([]);
  });
});
