import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGcodeReader, type GcodeAnalysis } from './gcode-read.ts';

function readLines(lines: string[]): GcodeAnalysis {
  const reader = createGcodeReader();
  for (const line of lines) reader.line(line);
  return reader.finish();
}

function read(fixture: string): GcodeAnalysis {
  const text = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8');
  return readLines(text.split('\n'));
}

const PNG = [0x89, 0x50, 0x4e, 0x47];

describe('the gcode reader', () => {
  it('an OrcaSlicer file with one slot', () => {
    const a = read('orca-wand-handles-one-slot.gcode');
    expect(a.slicer).toEqual({ family: 'prusa', name: 'OrcaSlicer', version: '2.2.0' });
    expect(a.printTimeS).toBe(2 * 3600 + 14 * 60 + 5);
    expect(a.printer).toEqual({
      settingsId: 'Cat Tower 0.4',
      model: 'Cat Tower',
      variant: '0.4',
      nozzleDiametersMm: [0.4],
    });
    expect(a.slots).toEqual([
      {
        slot: 0,
        profileName: 'Cat PLA Black',
        material: 'PLA',
        grams: 41.3,
        firstLayerBedC: 60,
        nozzleC: null,
        density: null,
        feed: 'tool',
      },
    ]);
    expect(a.objects.map((o) => o.name)).toEqual(['handle_1', 'handle_2', 'handle_3', 'handle_4']);
    expect(a.objects[0]?.outline).toEqual([
      [60, 70],
      [80, 70],
      [80, 90],
      [60, 90],
    ]);
    expect(a.pauseChanges).toEqual([]);
    expect(a.idexMode).toBeNull();
    // The larger of the two thumbnails, decoded.
    expect(a.thumbnail).toMatchObject({ width: 300, height: 300, mediaType: 'image/png' });
    expect([...(a.thumbnail?.bytes.subarray(0, 4) ?? [])]).toEqual(PNG);
  });

  it('lists the sizes and formats of every thumbnail the file carries', () => {
    expect(read('orca-wand-handles-one-slot.gcode').thumbnailSizes).toEqual([
      { width: 48, height: 48, format: 'PNG' },
      { width: 300, height: 300, format: 'PNG' },
    ]);
    // The QOI one is listed although its picture is not read.
    expect(read('prusa-laser-mouse-pause-change.gcode').thumbnailSizes).toEqual([
      { width: 16, height: 16, format: 'QOI' },
      { width: 220, height: 124, format: 'PNG' },
    ]);
    expect(read('superslicer-twins-two-tools.gcode').thumbnailSizes).toEqual([
      { width: 240, height: 240, format: 'JPG' },
    ]);
  });

  it('a pause change: two slots fed by pause, two changes with their shares', () => {
    const a = read('prusa-laser-mouse-pause-change.gcode');
    expect(a.slicer).toEqual({ family: 'prusa', name: 'PrusaSlicer', version: '2.8.1' });
    expect(a.printTimeS).toBe(3600 + 2 * 60 + 30);
    expect(a.slots.map((s) => [s.profileName, s.feed])).toEqual([
      ['Cat PLA Grey', 'pause'],
      ['Cat PLA Pink', 'pause'],
    ]);
    expect(a.pauseChanges).toEqual([
      { toSlot: 1, share: 0.42, position: expect.any(Number) },
      { toSlot: 0, share: 0.77, position: expect.any(Number) },
    ]);
    expect(a.objects).toHaveLength(8);
    // The QOI thumbnail is skipped; the PNG is taken.
    expect(a.thumbnail).toMatchObject({ width: 220, height: 124, mediaType: 'image/png' });
  });

  it('two tools: feed tool per slot, two nozzles', () => {
    const a = read('superslicer-twins-two-tools.gcode');
    expect(a.slicer).toEqual({ family: 'prusa', name: 'SuperSlicer', version: '2.5.59.13' });
    expect(a.printer.nozzleDiametersMm).toEqual([0.4, 0.4]);
    expect(a.slots).toEqual([
      {
        slot: 0,
        profileName: 'Cat PETG White',
        material: 'PETG',
        grams: 20.5,
        firstLayerBedC: 75,
        nozzleC: null,
        density: null,
        feed: 'tool',
      },
      {
        slot: 1,
        profileName: 'Cat TPU Black',
        material: 'FLEX',
        grams: 6.25,
        firstLayerBedC: 50,
        nozzleC: null,
        density: null,
        feed: 'tool',
      },
    ]);
    expect(a.pauseChanges).toEqual([]);
    expect(a.thumbnail).toMatchObject({ width: 240, height: 240, mediaType: 'image/jpeg' });
  });

  it('a multi-material unit: feed unit', () => {
    const a = read('bambu-mouse-unit.gcode');
    expect(a.slicer).toEqual({ family: 'prusa', name: 'BambuStudio', version: '01.09.00.70' });
    expect(a.printTimeS).toBe(3600 + 38 * 60 + 12);
    expect(a.printer).toEqual({
      settingsId: 'Kitten Mini 0.6',
      model: 'Kitten Mini',
      variant: '0.6',
      nozzleDiametersMm: [0.6],
    });
    expect(a.slots.map((s) => [s.profileName, s.grams, s.firstLayerBedC, s.feed])).toEqual([
      ['Cat PLA Matte Grey', 8.2, 55, 'unit'],
      ['Cat PLA Matte Pink', 2.1, 55, 'unit'],
    ]);
    // A change macro of several lines is no pause change.
    expect(a.pauseChanges).toEqual([]);
  });

  it('copy mode is found', () => {
    const a = read('orca-twins-copy-mode.gcode');
    expect(a.idexMode).toBe('copy');
    expect(a.slots.map((s) => s.feed)).toEqual(['tool']);
    expect(readLines(['SET_DUAL_CARRIAGE CARRIAGE=1 MODE=mirror']).idexMode).toBe('mirror');
  });

  it('the mode macros of the slicer’s copy and mirror presets set the mode too', () => {
    const start = ['G28', 'START_PRINT EXTRUDER_TEMP=215 BED_TEMP=60'];
    expect(readLines(['IDEX_COPY', ...start]).idexMode).toBe('copy');
    expect(readLines(['idex_mirror', ...start]).idexMode).toBe('mirror');
    expect(readLines(start).idexMode).toBeNull();
  });

  it('objects without outlines have outline null', () => {
    const a = read('orca-objects-no-outline.gcode');
    expect(a.objects).toEqual([
      { name: 'handle_1', outline: null },
      { name: 'handle_2', outline: null },
    ]);
  });

  it('an unknown slicer gives objects and the thumbnail and nothing else', () => {
    const a = read('unknown-slicer-post-base.gcode');
    expect(a).toEqual({
      slicer: { family: 'unknown', name: null, version: null },
      printTimeS: null,
      printer: { settingsId: null, model: null, variant: null, nozzleDiametersMm: [] },
      slots: [],
      pauseChanges: [],
      objects: [
        {
          name: 'post_base',
          outline: [
            [100, 100],
            [120, 100],
            [120, 120],
            [100, 120],
          ],
        },
      ],
      idexMode: null,
      repeat: null,
      thumbnail: expect.objectContaining({ width: 200, height: 200, mediaType: 'image/png' }),
      thumbnailSizes: [{ width: 200, height: 200, format: 'PNG' }],
      settings: null,
    });
  });

  it('an OrcaSlicer bed temperature comes from the plate type the file was sliced for', () => {
    const orca = (bedType: string) =>
      readLines([
        '; generated by OrcaSlicer 2.2.0',
        `; curr_bed_type = ${bedType}`,
        '; cool_plate_temp_initial_layer = 35',
        '; eng_plate_temp_initial_layer = 55',
        '; hot_plate_temp_initial_layer = 60',
        '; textured_plate_temp_initial_layer = 65,70',
        '; filament_settings_id = "Cat PLA Black";"Cat PLA Pink"',
        '; filament_type = PLA;PLA',
        '; printer_settings_id = Cat Tower 0.4',
      ]).slots.map((slot) => slot.firstLayerBedC);
    expect(orca('Textured PEI Plate')).toEqual([65, 70]);
    expect(orca('Cool Plate')).toEqual([35, 35]);
    expect(orca('Engineering Plate')).toEqual([55, 55]);
    expect(orca('High Temp Plate')).toEqual([60, 60]);
  });

  it('reads the density the slicer counts each filament with, and none it does not give', () => {
    const density = (value: string) =>
      readLines([
        '; generated by OrcaSlicer 2.2.0',
        '; filament_settings_id = "Cat PLA Black";"Cat PETG Pink"',
        '; filament_type = PLA;PETG',
        `; filament_density = ${value}`,
      ]).slots.map((slot) => slot.density);
    expect(density('1.24,1.27')).toEqual([1.24, 1.27]);
    expect(density('0,purr')).toEqual([null, null]);
    expect(density('1.24')).toEqual([1.24, null]);
  });

  describe('the nozzle temperature of each filament', () => {
    const header = [
      '; printer_settings_id = Cat Tower 0.4',
      '; filament_settings_id = "Cat PLA Black";"Cat PETG Pink"',
      '; filament_type = PLA;PETG',
    ];

    it('an Orca file with nozzle_temperature 220,230 gives 220 for slot 1 and 230 for slot 2', () => {
      const a = readLines([
        '; generated by OrcaSlicer 2.2.0',
        ...header,
        '; nozzle_temperature_initial_layer = 225,235',
        '; nozzle_temperature = 220,230',
      ]);
      expect(a.slots.map((slot) => slot.nozzleC)).toEqual([220, 230]);
    });

    it('a PrusaSlicer file reads temperature', () => {
      const a = readLines([
        '; generated by PrusaSlicer 2.8.1 on 2026-11-05',
        ...header,
        '; first_layer_temperature = 215,240',
        '; temperature = 210,235',
      ]);
      expect(a.slots.map((slot) => slot.nozzleC)).toEqual([210, 235]);
    });

    it('the first layer value is not used', () => {
      const a = readLines([
        '; generated by OrcaSlicer 2.2.0',
        ...header,
        '; nozzle_temperature_initial_layer = 225,235',
        '; first_layer_temperature = 225,235',
      ]);
      expect(a.slots.map((slot) => slot.nozzleC)).toEqual([null, null]);
    });

    it('a file without it gives null', () => {
      expect(read('prusa-laser-mouse-pause-change.gcode').slots.map((s) => s.nozzleC)).toEqual([
        null,
        null,
      ]);
    });

    it('one value for several filaments counts for each', () => {
      const a = readLines([
        '; generated by OrcaSlicer 2.2.0',
        ...header,
        '; nozzle_temperature = 220',
      ]);
      expect(a.slots.map((slot) => slot.nozzleC)).toEqual([220, 220]);
    });
  });

  it('grams per slot read "filament used [g] = 12.1, 3.4"', () => {
    expect(read('prusa-laser-mouse-pause-change.gcode').slots.map((s) => s.grams)).toEqual([
      12.1, 3.4,
    ]);
  });

  it('a settings value with " = " inside it is read whole', () => {
    const a = readLines([
      '; generated by OrcaSlicer 2.2.0 on 2026-11-05 at 09:12:44',
      '; printer_settings_id = Cat Tower 0.4',
      '; filament_settings_id = "Cat PLA = black";"Ears, pink; matte"',
      '; filament_type = PLA;PLA',
      '; nozzle_diameter = 0.4,0.4',
      '; single_extruder_multi_material = 0',
    ]);
    expect(a.slots.map((s) => s.profileName)).toEqual(['Cat PLA = black', 'Ears, pink; matte']);
  });

  it('a settings key found twice takes the last value', () => {
    const a = readLines([
      '; generated by PrusaSlicer 2.8.1 on 2026-11-05',
      '; printer_settings_id = Old Cat Tower',
      '; printer_settings_id = Cat Tower 0.4',
      '; filament_settings_id = "Cat PLA Black"',
    ]);
    expect(a.printer.settingsId).toBe('Cat Tower 0.4');
  });

  it('a change with the slicer’s own single change command counts as a pause change', () => {
    const a = readLines([
      '; generated by OrcaSlicer 2.2.0 on 2026-11-05 at 09:12:44',
      'M73 P10 R50',
      'PAUSE_FOR_EARS',
      'T1',
      'M73 P20 R40',
      '; change_filament_gcode = PAUSE_FOR_EARS',
      '; filament_settings_id = "Cat PLA Grey";"Cat PLA Pink"',
      '; single_extruder_multi_material = 1',
      '; manual_filament_change = 1',
    ]);
    expect(a.pauseChanges).toEqual([{ toSlot: 1, share: 0.1, position: expect.any(Number) }]);
  });

  it('M600 and the slicer’s change command keep their order in the file', () => {
    const a = readLines([
      '; generated by OrcaSlicer 2.2.0',
      'M73 P10',
      'PAUSE_FOR_EARS',
      'M400',
      'T1',
      'M73 P30',
      'M600',
      'T0',
      'M73 P60',
      'PAUSE_FOR_EARS',
      'T1',
      '; change_filament_gcode = PAUSE_FOR_EARS',
      '; filament_settings_id = "Grey";"Pink"',
    ]);
    expect(a.pauseChanges).toEqual([
      { toSlot: 1, share: 0.1, position: expect.any(Number) },
      { toSlot: 0, share: 0.3, position: expect.any(Number) },
      { toSlot: 1, share: 0.6, position: expect.any(Number) },
    ]);
  });

  it('a pause change knows where it stands in the file', () => {
    const lines = ['; generated by OrcaSlicer 2.1.1', 'G1 X1', 'M600', 'G1 X2'];
    const reader = createGcodeReader();
    for (const line of lines) reader.line(line);
    reader.line('; filament_settings_id = "Grey";"Pink"');
    const { pauseChanges } = reader.finish();
    const total = [...lines, '; filament_settings_id = "Grey";"Pink"'].join('\n').length + 1;
    expect(pauseChanges[0]?.position).toBeCloseTo(
      '; generated by OrcaSlicer 2.1.1\nG1 X1\nM600\n'.length / total,
    );
  });

  it('a pause change without M73 has no share, and one without a tool change no slot', () => {
    const a = readLines(['; generated by PrusaSlicer 2.8.1', 'G28', 'M600', 'G1 X10 E1']);
    expect(a.pauseChanges).toEqual([{ toSlot: null, share: null, position: expect.any(Number) }]);
  });

  it('reads days, a quoted object name and a print time in minutes only', () => {
    const a = readLines([
      '; generated by OrcaSlicer 2.2.0',
      "EXCLUDE_OBJECT_DEFINE NAME='feather clip A' CENTER=10,10 POLYGON=[[5,5],[15,5],[15,15]]",
      '; estimated printing time (normal mode) = 1d 2h 3m 4s',
    ]);
    expect(a.printTimeS).toBe(86400 + 2 * 3600 + 3 * 60 + 4);
    expect(a.objects[0]?.name).toBe('feather clip A');
    const minutes = [
      '; generated by OrcaSlicer 2.2.0',
      '; estimated printing time (normal mode) = 45m',
    ];
    expect(readLines(minutes).printTimeS).toBe(45 * 60);
  });
});

describe('the settings block', () => {
  it('keeps every key of an OrcaSlicer block and nothing from outside it', () => {
    const { settings } = read('orca-wand-handles-settings.gcode');
    expect(settings?.slicer).toEqual({ name: 'OrcaSlicer', version: '2.4.1' });
    expect(settings?.cut).toEqual([]);
    expect(Object.keys(settings?.values ?? {})).toHaveLength(18);
    expect(settings?.values).toMatchObject({
      brim_type: 'no_brim',
      sparse_infill_density: '20%',
      print_host: '',
      print_settings_id: '0.20mm Standard @Cat Tower - Whiskers',
      machine_start_gcode:
        'START_PRINT BED_TEMP=[bed_temperature_initial_layer_single] EXTRUDER_TEMP=[nozzle_temperature_initial_layer]\\nM117 Purring',
    });
    // The statistics before the block and the markers are not settings.
    for (const key of [
      'filament used [g]',
      'total filament used [g]',
      'estimated printing time (normal mode)',
      'total layer number',
      'CONFIG_BLOCK_START',
    ]) {
      expect(settings?.values).not.toHaveProperty(key);
    }
  });

  it('keeps the blocks of Bambu Studio, PrusaSlicer and SuperSlicer', () => {
    const bambu = read('bambu-mouse-unit.gcode').settings;
    expect(bambu?.slicer).toEqual({ name: 'BambuStudio', version: '01.09.00.70' });
    expect(bambu?.values.printer_settings_id).toBe('Kitten Mini 0.6');
    expect(bambu?.values).not.toHaveProperty('filament used [g]');

    const prusa = read('prusa-laser-mouse-pause-change.gcode').settings;
    expect(prusa?.values.filament_settings_id).toBe('"Cat PLA Grey";"Cat PLA Pink"');
    expect(prusa?.values).not.toHaveProperty('prusaslicer_config');
    expect(prusa?.values).not.toHaveProperty('total filament used [g]');
    expect(Object.keys(prusa?.values ?? {})).toHaveLength(11);

    const superslicer = read('superslicer-twins-two-tools.gcode').settings;
    expect(superslicer?.values.printer_settings_id).toBe('Twins 0.4');
    expect(superslicer?.values).not.toHaveProperty('SuperSlicer_config');
    expect(superslicer?.values).not.toHaveProperty('filament used [g]');
  });

  it('gives no settings for a file without a block or from another slicer', () => {
    expect(read('unknown-slicer-post-base.gcode').settings).toBeNull();
    expect(
      readLines([
        '; generated by OrcaSlicer 2.4.1',
        '; printer_settings_id = Cat Tower 0.4',
        '; filament_settings_id = "Cat PLA Black"',
      ]).settings,
    ).toBeNull();
  });

  it('cuts a value longer than 64 KiB and lists its key', () => {
    const long = 'M117 meow '.repeat(7000);
    const { settings } = readLines([
      '; generated by OrcaSlicer 2.4.1',
      '; CONFIG_BLOCK_START',
      `; machine_start_gcode = ${long}`,
      '; layer_height = 0.2',
      '; CONFIG_BLOCK_END',
    ]);
    expect(settings?.values.machine_start_gcode).toHaveLength(64 * 1024);
    expect(settings?.cut).toEqual(['machine_start_gcode']);
    expect(settings?.values.layer_height).toBe('0.2');
  });

  it('keeps at most 5000 keys of a block', () => {
    const lines = ['; generated by OrcaSlicer 2.4.1', '; CONFIG_BLOCK_START'];
    for (let i = 0; i < 5100; i++) lines.push(`; cat_key_${i} = ${i}`);
    lines.push('; CONFIG_BLOCK_END');
    expect(Object.keys(readLines(lines).settings?.values ?? {})).toHaveLength(5000);
  });
});
