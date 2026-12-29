import { describe, expect, it } from 'vitest';
import {
  matchProjectPlate,
  objectSettingsOf,
  type ProjectEntries,
  projectObjectKey,
  projectSettingsDifferences,
  readSlicerProject,
} from './slicer-project.ts';
import type { SlicerSettings } from './slicer-settings.ts';

/** An object of a test project: its name, the settings changed on it and its parts. */
interface TestObject {
  id: number;
  name: string;
  settings?: Record<string, string>;
  parts?: Array<{ name: string; settings?: Record<string, string> }>;
}

function metadata(values: Record<string, string>, indent: string): string {
  return Object.entries(values)
    .map(([key, value]) => `${indent}<metadata key="${key}" value="${value}"/>`)
    .join('\n');
}

/**
 * The entries of a project as OrcaSlicer writes them: objects with their bookkeeping metadata and
 * changed keys, plates with their instances, and the build with one item per instance.
 */
function project(input: {
  objects: TestObject[];
  plates: Array<Array<{ object: number; instance: number }>>;
  settings?: Record<string, string | string[]>;
  ranges?: string;
  application?: string;
}): ProjectEntries {
  const objects = input.objects
    .map((object) =>
      [
        `  <object id="${object.id}">`,
        metadata({ name: object.name, extruder: '1', ...object.settings }, '    '),
        ...(object.parts ?? [{ name: object.name }]).map((part, i) =>
          [
            `    <part id="${object.id * 10 + i}" subtype="normal_part">`,
            metadata(
              {
                name: part.name,
                matrix: '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1',
                source_file: 'cat wand.step',
                source_object_id: '0',
                source_volume_id: String(i),
                source_offset_x: '0',
                extruder: '1',
                ...part.settings,
              },
              '      ',
            ),
            '      <mesh_stat edges_fixed="0" degenerate_facets="0"/>',
            '    </part>',
          ].join('\n'),
        ),
        '  </object>',
      ].join('\n'),
    )
    .join('\n');
  const plates = input.plates
    .map((instances, i) =>
      [
        '  <plate>',
        metadata({ plater_id: String(i + 1), plater_name: '', locked: 'false' }, '    '),
        ...instances.map(
          ({ object, instance }) =>
            `    <model_instance>\n${metadata({ object_id: String(object), instance_id: String(instance) }, '      ')}\n    </model_instance>`,
        ),
        '  </plate>',
      ].join('\n'),
    )
    .join('\n');
  const items = input.plates
    .flat()
    .map(
      ({ object }) =>
        `  <item objectid="${object}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/>`,
    )
    .join('\n');
  return {
    model: [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
      ` <metadata name="Application">${input.application ?? 'BambuStudio-2.4.1'}</metadata>`,
      ' <resources/>',
      ` <build>\n${items}\n </build>`,
      '</model>',
    ].join('\n'),
    modelSettings: `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${objects}\n${plates}\n</config>`,
    projectSettings: JSON.stringify(
      input.settings ?? {
        brim_type: 'auto_brim',
        sparse_infill_density: '15%',
        wall_loops: '2',
        layer_height: '0.2',
        nozzle_temperature: ['220', '225'],
      },
    ),
    layerRanges: input.ranges ?? null,
    prusaConfig: false,
  };
}

/** The project "Cat wand": plate 1 with four handles, plate 2 with two feather clips. */
const catWand = project({
  objects: [
    { id: 2, name: 'Handle', settings: { brim_type: 'no_brim' } },
    {
      id: 4,
      name: 'Feather clip',
      parts: [{ name: 'Clip' }, { name: 'Hook', settings: { wall_loops: '4' } }],
    },
  ],
  plates: [
    [0, 1, 2, 3].map((instance) => ({ object: 2, instance })),
    [0, 1].map((instance) => ({ object: 4, instance })),
  ],
  ranges: [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<objects>',
    ' <object id="1">',
    '  <range min_z="0" max_z="2.4">',
    '   <option opt_key="extruder">0</option>',
    '   <option opt_key="sparse_infill_density">100%</option>',
    '  </range>',
    ' </object>',
    '</objects>',
  ].join('\n'),
});

function settings(values: Record<string, string>, cut: string[] = []): SlicerSettings {
  return { slicer: { name: 'OrcaSlicer', version: '2.4.1' }, values, cut };
}

describe('readSlicerProject', () => {
  it('reads the objects, plates, settings and slicer of a project', () => {
    const read = readSlicerProject(catWand);
    if (read.kind !== 'project') throw new Error(read.kind);
    expect(read.slicer).toEqual({ name: 'BambuStudio', version: '2.4.1' });
    expect(read.plates).toEqual([
      { index: 1, objectIds: ['2', '2', '2', '2'] },
      { index: 2, objectIds: ['4', '4'] },
    ]);
    expect(read.objects.map((object) => object.name)).toEqual(['Handle', 'Feather clip']);
    expect(read.settings?.sparse_infill_density).toBe('15%');
  });

  it('keeps only setting keys on objects, parts and layer ranges', () => {
    const read = readSlicerProject(catWand);
    if (read.kind !== 'project') throw new Error(read.kind);
    const [handle, clip] = read.objects;
    expect(handle?.settings).toEqual([{ key: 'brim_type', value: 'no_brim' }]);
    expect(handle?.layerRanges).toEqual([
      { minZ: 0, maxZ: 2.4, settings: [{ key: 'sparse_infill_density', value: '100%' }] },
    ]);
    expect(clip?.settings).toEqual([]);
    expect(clip?.parts).toEqual([
      { name: 'Clip', settings: [] },
      { name: 'Hook', settings: [{ key: 'wall_loops', value: '4' }] },
    ]);
  });

  it('decodes XML entities in names', () => {
    const read = readSlicerProject(
      project({
        objects: [{ id: 2, name: 'Mouse &amp; tail' }],
        plates: [[{ object: 2, instance: 0 }]],
      }),
    );
    if (read.kind !== 'project') throw new Error(read.kind);
    expect(read.objects[0]?.name).toBe('Mouse & tail');
  });

  it('refuses a 3MF without a model and a sliced file without objects in its build', () => {
    expect(readSlicerProject({ ...catWand, model: null })).toEqual({
      kind: 'refused',
      reason: 'not_3mf',
    });
    const sliced = project({ objects: [], plates: [[]] });
    expect(readSlicerProject(sliced)).toEqual({ kind: 'refused', reason: 'sliced_file' });
  });

  it('keeps a PrusaSlicer project unchecked', () => {
    const read = readSlicerProject({
      ...catWand,
      modelSettings: null,
      projectSettings: null,
      prusaConfig: true,
      model: catWand.model?.replace('BambuStudio-2.4.1', 'PrusaSlicer-2.9.0') ?? null,
    });
    expect(read).toEqual({ kind: 'unchecked', slicer: { name: 'PrusaSlicer', version: '2.9.0' } });
  });
});

describe('projectObjectKey', () => {
  it('drops the copy suffix and reads spaces and dashes alike', () => {
    expect(projectObjectKey('Feather_clip_id_1_copy_0')).toBe('feather_clip');
    expect(projectObjectKey('Feather clip')).toBe('feather_clip');
    expect(projectObjectKey('Feather-clip.stl_id_0_copy_3')).toBe('feather_clip_stl');
    expect(projectObjectKey('Feather clip.stl')).toBe('feather_clip_stl');
    expect(projectObjectKey('handle_1')).toBe('handle');
    expect(projectObjectKey('Handle 2_id_0_copy_0')).toBe('handle');
  });
});

describe('matchProjectPlate', () => {
  const read = readSlicerProject(catWand);
  if (read.kind !== 'project') throw new Error(read.kind);

  it('finds the plate with the same objects and copies', () => {
    const handles = [0, 1, 2, 3].map((copy) => `Handle_id_0_copy_${copy}`);
    expect(matchProjectPlate(read, handles)).toEqual({ kind: 'matched', plate: 1 });
    expect(
      matchProjectPlate(read, ['Feather_clip_id_1_copy_0', 'Feather_clip_id_1_copy_1']),
    ).toEqual({ kind: 'matched', plate: 2 });
  });

  it('finds no plate when the copies differ', () => {
    expect(matchProjectPlate(read, ['Handle_id_0_copy_0', 'Handle_id_0_copy_1'])).toEqual({
      kind: 'none',
    });
  });

  it('takes a one-plate project for a gcode without object names and asks otherwise', () => {
    expect(matchProjectPlate(read, [])).toEqual({ kind: 'pick' });
    const one = readSlicerProject(
      project({ objects: [{ id: 2, name: 'Handle' }], plates: [[{ object: 2, instance: 0 }]] }),
    );
    if (one.kind !== 'project') throw new Error(one.kind);
    expect(matchProjectPlate(one, [])).toEqual({ kind: 'matched', plate: 1 });
  });

  it('leaves out a wipe tower', () => {
    expect(
      matchProjectPlate(read, [
        ...[0, 1, 2, 3].map((copy) => `Handle_id_0_copy_${copy}`),
        'wipe_tower',
      ]),
    ).toEqual({ kind: 'matched', plate: 1 });
  });
});

describe('projectSettingsDifferences', () => {
  const read = readSlicerProject(catWand);
  if (read.kind !== 'project') throw new Error(read.kind);

  it('lists the keys both have with other values', () => {
    expect(
      projectSettingsDifferences(
        read.settings,
        settings({
          brim_type: 'auto_brim',
          sparse_infill_density: '20%',
          wall_loops: '2',
          nozzle_temperature: '220,225',
          only_in_the_file: 'yes',
        }),
      ),
    ).toEqual([{ key: 'sparse_infill_density', project: '15%', file: '20%' }]);
  });

  it('compares lists joined by commas or semicolons, newlines and skips cut values', () => {
    const differences = projectSettingsDifferences(
      {
        filament_settings_id: ['Cat PLA Black', 'Cat PLA Pink @Cat Tower'],
        machine_start_gcode: 'START_PRINT\nM117 Purring',
        nozzle_temperature: ['220', '230'],
        filament_retraction_length: ['nil', 'nil'],
        layer_height: '0.2',
      },
      settings(
        {
          filament_settings_id: '"Cat PLA Black";"Cat PLA Pink @Cat Tower"',
          machine_start_gcode: 'START_PRINT\\nM117 Purring',
          nozzle_temperature: '220,225',
          filament_retraction_length: '0.8,0.8',
          layer_height: '0.1',
        },
        ['layer_height'],
      ),
    );
    expect(differences).toEqual([
      { key: 'nozzle_temperature', project: '220,230', file: '220,225' },
    ]);
  });

  it('takes a list whose items hold semicolons and are not quoted in the file as the same', () => {
    // OrcaSlicer before 2.5 writes the groups of this key into the gcode without quotes.
    expect(
      projectSettingsDifferences(
        { different_settings_to_system: ['brim_type;sparse_infill_density', '', 'print_host'] },
        settings({ different_settings_to_system: 'brim_type;sparse_infill_density;;print_host' }),
      ),
    ).toEqual([]);
  });

  it('has nothing to compare without settings on either side', () => {
    expect(projectSettingsDifferences(null, settings({ a: '1' }))).toEqual([]);
    expect(projectSettingsDifferences({ a: '1' }, null)).toEqual([]);
  });
});

describe('objectSettingsOf', () => {
  const read = readSlicerProject(catWand);
  if (read.kind !== 'project') throw new Error(read.kind);

  it('lists the objects of the plate with something changed on them', () => {
    expect(objectSettingsOf(read, 1)).toEqual([
      {
        name: 'Handle',
        copies: 4,
        settings: [{ key: 'brim_type', value: 'no_brim' }],
        parts: [],
        layerRanges: [
          { minZ: 0, maxZ: 2.4, settings: [{ key: 'sparse_infill_density', value: '100%' }] },
        ],
      },
    ]);
    expect(objectSettingsOf(read, 2)).toEqual([
      {
        name: 'Feather clip',
        copies: 2,
        settings: [],
        parts: [{ name: 'Hook', settings: [{ key: 'wall_loops', value: '4' }] }],
        layerRanges: [],
      },
    ]);
  });

  it('lists every object without a plate', () => {
    expect(objectSettingsOf(read, null).map((object) => object.name)).toEqual([
      'Handle',
      'Feather clip',
    ]);
  });

  it('counts separate copies with the same settings as one object', () => {
    const settings = { brim_type: 'no_brim' };
    const copies = readSlicerProject(
      project({
        objects: [
          { id: 2, name: 'Handle', settings },
          { id: 3, name: 'Handle', settings },
          { id: 4, name: 'Handle', settings: { brim_type: 'outer_only' } },
        ],
        plates: [[2, 3, 4].map((object) => ({ object, instance: 0 }))],
      }),
    );
    if (copies.kind !== 'project') throw new Error(copies.kind);
    expect(
      objectSettingsOf(copies, 1).map((object) => [object.copies, object.settings[0]?.value]),
    ).toEqual([
      [2, 'no_brim'],
      [1, 'outer_only'],
    ]);
  });
});
