import assert from 'node:assert/strict';
import { test } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { areaOf, boundsOf, heightOf, outlineOf, place } from '../src/outline.ts';
import { bedOf, brimOf, obstacle, openProject, ProjectError, writeProject } from '../src/project.ts';
import type { Outline, Placement } from '../src/types.ts';
import { SETTINGS, type Saved, save } from './project-file.ts';
import { box, bracket } from './shapes.ts';

const handle = bracket(60, 40, 10);
const clip = box(20, 10);
const textOf = (file: Uint8Array, name: string) => strFromU8(unzipSync(file)[name]!);
const near = (a: readonly number[], b: readonly number[]) =>
  assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < 1e-3), `${a} is not ${b}`);
const at = (x: number, y: number, angle = 0, item = 0): Placement => ({ item, x, y, angle });
/** Writes the first plate's parts and reads the result back. */
const rewrite = (saved: Saved, beds: Placement[][], settings?: Saved) => {
  const source = openProject(save(saved));
  const plate = source.plates[0]!;
  const named = beds.map((placements, i) => ({ name: `Bed ${i + 1}`, placements }));
  return writeProject(source, plate, plate.parts, named, settings && openProject(save(settings)));
};

test('a plate and its part are read', () => {
  const { plates } = openProject(save({ meshes: { handle } }));
  assert.equal(plates.length, 1);
  assert.deepEqual([plates[0]!.name, plates[0]!.number, plates[0]!.parts.length], ['Toys', 1, 1]);
  const [part] = plates[0]!.parts;
  assert.deepEqual([part!.name, part!.copies, part!.filaments], ['handle & 100', 1, [1]]);
  near(boundsOf(outlineOf(part!.mesh)), [0, 0, 60, 40]);
  assert.equal(heightOf(part!.mesh), 5);
});

test('the mesh carries the turn, tilt and scale of the bed but not the place', () => {
  // turned a quarter and twice as high; then stood on its end
  const turned = openProject(save({ meshes: { clip }, objects: [{ id: 7, at: '0 1 0 -1 0 0 0 0 2 90 90 0' }] }));
  near(boundsOf(outlineOf(turned.plates[0]!.parts[0]!.mesh)), [-10, 0, 0, 20]);
  assert.equal(heightOf(turned.plates[0]!.parts[0]!.mesh), 10);
  const stood = openProject(save({ meshes: { clip }, objects: [{ id: 7, at: '0 0 1 0 1 0 -1 0 0 90 90 0' }] }));
  assert.equal(heightOf(stood.plates[0]!.parts[0]!.mesh), 20);
});

test('copies are one part: instances, and objects with the same mesh, settings and tilt', () => {
  const meshes = { clip };
  const count = (objects: Saved['objects']) => openProject(save({ meshes, objects })).plates[0]!.parts.map((p) => p.copies);
  assert.deepEqual(count([{ id: 1 }, { id: 2, at: '0 1 0 -1 0 0 0 0 1 9 9 0' }]), [2]);
  assert.deepEqual(count([{ id: 1 }, { id: 2, settings: { wall_loops: '6' } }]), [1, 1]);
  assert.deepEqual(count([{ id: 1 }, { id: 2, at: '0 0 1 0 1 0 -1 0 0 9 9 0' }]), [1, 1], 'one stands on its end');
  assert.deepEqual(count([{ id: 1 }, { id: 2, at: '-1 0 0 0 1 0 0 0 1 9 9 0' }]), [1, 1], 'one is mirrored');
  const twice = save({ meshes, objects: [{ id: 1 }, { id: 1 }], plates: [{ name: '', holds: [[1, 0], [1, 1]] }] });
  assert.equal(openProject(twice).plates[0]!.parts[0]!.copies, 2);
});

test('equal meshes under other names are one part, other heights of a layer make two', () => {
  const meshes = { clip, twin: clip };
  const objects = [{ id: 1 }, { id: 2, file: 'twin' }];
  assert.deepEqual(openProject(save({ meshes, objects })).plates[0]!.parts.map((p) => p.copies), [2]);
  const files = { 'Metadata/layer_heights_profile.txt': 'object_id=2|0;0.2;5;0.1\n' };
  assert.equal(openProject(save({ meshes, objects, files })).plates[0]!.parts.length, 2);
});

test('only what prints on the plate is read', () => {
  const objects = [{ id: 1 }, { id: 2, printable: 0 as const }, { id: 3 }];
  const { plates } = openProject(save({
    meshes: { clip },
    objects,
    plates: [{ name: 'one', holds: [[1, 0], [2, 0]] }, { name: 'two', holds: [[3, 0]] }],
  }));
  assert.deepEqual(plates.map((p) => [p.name, p.parts.map((q) => q.copies)]), [['one', [1]], ['two', [1]]]);
});

test('a modifier does not widen the outline', () => {
  const { plates } = openProject(save({ meshes: { clip, big: box(90, 90) }, extra: [['modifier_part', 'big']] }));
  near(boundsOf(outlineOf(plates[0]!.parts[0]!.mesh)), [0, 0, 20, 10]);
});

test('placements land on the bed as the layout says', () => {
  const saved = { meshes: { handle }, objects: [{ id: 7, at: '0 1 0 -1 0 0 0 0 1 90 90 3' }] };
  const part = openProject(save(saved)).plates[0]!.parts[0]!;
  const placements = [at(50, 5), at(100, 80, 90), at(150, 150, 180)];
  const model = textOf(rewrite(saved, [placements]), '3D/3dmodel.model');
  const written = [...model.matchAll(/<item [^>]*transform="([^"]*)"/g)].map((m) => m[1]!.split(' ').map(Number));
  const expected: Outline[] = placements.map((p) => place(outlineOf(part.mesh), p));
  written.forEach((m, i) => {
    const vertices = Array.from({ length: handle.vertices.length / 3 }, (_, v) => {
      const [x, y, z] = [0, 1, 2].map((k) => handle.vertices[3 * v + k]!) as [number, number, number];
      return [0, 1, 2].map((k) => x * m[k]! + y * m[3 + k]! + z * m[6 + k]! + m[9 + k]!);
    }).flat();
    const outline = outlineOf({ vertices, triangles: handle.triangles });
    near(boundsOf(outline), boundsOf(expected[i]!));
    assert.ok(Math.abs(areaOf(outline) - areaOf(expected[i]!)) < 1e-2);
    assert.equal(m[11], 3, 'the height over the bed stays');
  });
});

test('several beds become plates with names and their own copies', () => {
  const file = rewrite({ meshes: { handle, clip }, objects: [{ id: 5 }, { id: 9, file: 'clip' }] }, [
    [at(5, 5), at(100, 5, 0, 1)],
    [at(5, 5), at(5, 100), at(100, 5, 0, 1), at(100, 50, 0, 1)],
    [at(7, 9)],
  ]);
  const { plates } = openProject(file);
  assert.deepEqual(plates.map((p) => [p.name, p.number, p.parts.map((q) => q.copies)]), [
    ['Bed 1', 1, [1, 1]], ['Bed 2', 2, [2, 2]], ['Bed 3', 3, [1]],
  ]);
  const model = textOf(file, '3D/3dmodel.model');
  assert.equal(model.match(/<object /g)!.length, 2, 'copies are instances, not objects');
  // three plates stand in two columns, 1.2 beds apart
  assert.match(model, / 245 5 0"/);
  assert.match(model, / 7 -231 0"/);
});

test('everything of the object is kept, everything of the old plate is not', () => {
  const file = rewrite({
    meshes: { clip, blocker: box(3, 3) },
    objects: [{ id: 4, settings: { seam_position: 'back' } }],
    extra: [['support_blocker', 'blocker']],
    paint: ' paint_supports="4"',
  }, [[at(5, 5)]]);
  const names = Object.keys(unzipSync(file));
  assert.ok(!names.some((name) => /plate_1|slice_info/.test(name)), names.join());
  assert.match(textOf(file, '3D/Objects/clip.model'), /paint_supports="4"/);
  const config = textOf(file, 'Metadata/model_settings.config');
  assert.match(config, /subtype="support_blocker"/);
  // without the slicer's own name OrcaSlicer takes the settings of an object from all its copies but the first
  assert.match(textOf(file, '3D/3dmodel.model'), /<metadata name="Application">BambuStudio-/);
  assert.match(config, /key="seam_position" value="back"/);
  assert.match(config, /key="locked" value="true"/);
  assert.doesNotMatch(config, /gcode_file|plate_1\.png|assemble_item|by object/);
  assert.doesNotMatch(textOf(file, '_rels/.rels'), /plate_1/);
});

test('objects and meshes of other plates are left out', () => {
  const file = rewrite({
    meshes: { clip, handle },
    objects: [{ id: 1, file: 'handle' }, { id: 2 }],
    plates: [{ name: 'a', holds: [[2, 0]] }, { name: 'b', holds: [[1, 0]] }],
    files: {
      'Metadata/layer_heights_profile.txt': 'object_id=1|0;0.3\nobject_id=2|0;0.1;5;0.1\n',
      'Metadata/layer_config_ranges.xml': '<objects>\n <object id="1"><range min_z="1" max_z="2"/></object>\n <object id="2"><range min_z="3" max_z="4"/></object>\n</objects>',
    },
  }, [[at(5, 5)]]);
  assert.ok(!('3D/Objects/handle.model' in unzipSync(file)));
  assert.doesNotMatch(textOf(file, '3D/_rels/3dmodel.model.rels'), /handle/);
  assert.equal(textOf(file, 'Metadata/layer_heights_profile.txt'), 'object_id=1|0;0.1;5;0.1\n');
  const ranges = textOf(file, 'Metadata/layer_config_ranges.xml');
  assert.match(ranges, /<object id="1"><range min_z="3"/);
  assert.doesNotMatch(ranges, /min_z="1"/);
});

test('pauses of the plate are on every bed', () => {
  const layer = (z: number) => `<layer top_z="${z}" type="1" extruder="1" color="" extra="" gcode="PAUSE"/>`;
  const files = { 'Metadata/custom_gcode_per_layer.xml': `<custom_gcodes_per_layer>
<plate>
<plate_info id="1"/>
${layer(2)}
</plate>
<plate>
<plate_info id="2"/>
${layer(4)}
</plate>
</custom_gcodes_per_layer>` };
  const out = textOf(rewrite({ meshes: { clip }, files }, [[at(5, 5)], [at(6, 6)]]), 'Metadata/custom_gcode_per_layer.xml');
  assert.deepEqual([...out.matchAll(/plate_info id="(\d)"|top_z="(\d)"/g)].map((m) => m[1] ?? `z${m[2]}`), ['1', 'z2', '2', 'z2']);
});

test('the settings print by layer, and say that this was changed', () => {
  const settings = JSON.parse(textOf(rewrite({ meshes: { clip } }, [[at(5, 5)]]), 'Metadata/project_settings.config'));
  assert.deepEqual([settings.print_order, settings.print_sequence], ['best_of', 'by layer']);
  assert.deepEqual(settings.different_settings_to_system, ['wall_loops;print_order;print_sequence', '', '']);
  assert.equal(settings.layer_height, '0.2');
});

test('settings of another project keep what describes the part', () => {
  const other: Saved = {
    meshes: { clip },
    settings: { wall_loops: '2', sparse_infill_density: '20%', enable_support: '1', layer_height: '0.3', print_order: 'default' },
    files: { 'Metadata/filament_settings_1.config': 'theirs' },
  };
  const files = { 'Metadata/filament_settings_1.config': 'ours', 'Metadata/machine_settings_1.config': 'ours' };
  const file = rewrite({ meshes: { clip }, files, objects: [{ id: 1, settings: { enable_support: '1' } }] }, [[at(5, 5)]], other);
  const config = textOf(file, 'Metadata/model_settings.config');
  assert.match(config, /key="wall_loops" value="4"/);
  assert.equal(config.match(/key="enable_support"/g)!.length, 1, 'a setting already on the object wins');
  assert.doesNotMatch(config, /sparse_infill_density|layer_height|key="locked"/);
  const settings = JSON.parse(textOf(file, 'Metadata/project_settings.config'));
  assert.deepEqual([settings.wall_loops, settings.layer_height], ['2', '0.3']);
  assert.equal(textOf(file, 'Metadata/filament_settings_1.config'), 'theirs');
  assert.ok(!('Metadata/machine_settings_1.config' in unzipSync(file)));
});

test('placements count from the corner of a bed that begins elsewhere', () => {
  const settings = { printable_area: ['-100x-50', '100x-50', '100x50', '-100x50'] };
  assert.match(textOf(rewrite({ meshes: { clip }, settings }, [[at(5, 6)]]), '3D/3dmodel.model'), / -95 -44 0"/);
});

test('the bed of the settings', () => {
  assert.deepEqual(bedOf(SETTINGS), {
    width: 200, depth: 200, height: 180, allowed: [], excluded: [],
  });
  const bed = bedOf({
    printable_area: ['-90x-90', '90x-90', '90x90', '-90x90'],
    bed_exclude_area: ['-90x-90', '-70x-90', '-70x-60', '-90x-60', '80x80', '90x80', '90x90', '80x90'],
  });
  assert.deepEqual([bed.width, bed.height], [180, undefined]);
  assert.deepEqual(bed.excluded, [[[0, 0], [20, 0], [20, 30], [0, 30]], [[170, 170], [180, 170], [180, 180], [170, 180]]]);
  const round = Array.from({ length: 60 }, (_, i) => `${90 * Math.cos((i * Math.PI) / 30)}x${90 * Math.sin((i * Math.PI) / 30)}`);
  const plate = bedOf({ printable_area: round });
  assert.deepEqual([plate.width, plate.allowed.length, plate.allowed[0]!.length], [180, 1, 60]);
  near(plate.allowed[0]![0]!, [180, 90]);
  assert.throws(() => bedOf({}), ProjectError);
});

test('what cannot be filled', () => {
  const read = (saved: Partial<Saved>) => {
    const project = openProject(save({ meshes: { clip }, ...saved }));
    return obstacle(project.settings, project.plates[0]!.parts);
  };
  const filament_type = ['PLA', 'PLA'];
  assert.equal(read({}), null);
  assert.equal(read({ settings: { spiral_mode: '1' } }), 'spiral');
  assert.equal(read({ objects: [{ id: 1, settings: { extruder: '2' } }] }), 'filaments');
  assert.equal(read({ objects: [{ id: 1, settings: { extruder: '2' } }], settings: { filament_type } }), null, 'one of two');
  const two = [{ id: 1 }, { id: 2, settings: { extruder: '2' } }];
  assert.equal(read({ objects: two, settings: { filament_type } }), 'prime_tower');
  assert.equal(read({ objects: two, settings: { filament_type, enable_prime_tower: '0' } }), null);
  assert.equal(read({ paint: ' paint_color="8"', settings: { filament_type } }), 'prime_tower');
});

test('the brim that is known before slicing', () => {
  const brim = (own: Record<string, string>) => {
    const project = openProject(save({ meshes: { clip }, objects: [{ id: 1, settings: own }] }));
    return brimOf(project.settings, project.plates[0]!.parts[0]!);
  };
  assert.equal(brim({}), null, 'automatic');
  assert.equal(brim({ brim_type: 'no_brim' }), 0);
  assert.equal(brim({ brim_type: 'outer_only', brim_width: '8' }), 8.1);
});

test('files that are not projects are refused with a reason', () => {
  const code = (file: Uint8Array, limit?: number) => {
    try {
      openProject(file, limit);
    } catch (error) {
      assert.ok(error instanceof ProjectError, String(error));
      return error.code;
    }
    return null;
  };
  const good = save({ meshes: { clip } });
  assert.equal(code(strToU8('G28')), 'not_3mf');
  assert.equal(code(zipSync({ 'a.txt': strToU8('a') })), 'not_3mf');
  assert.equal(code(good.slice(0, good.length / 2)), 'not_3mf');
  assert.equal(code(good, 500), 'too_large');
  const files = unzipSync(good);
  assert.equal(code(zipSync({ ...files, 'Metadata/project_settings.config': strToU8('{') })), 'damaged');
  assert.equal(code(zipSync({ ...files, 'Metadata/model_settings.config': strToU8('<config/>') })), 'no_plates');
  const { '3D/Objects/clip.model': _, ...rest } = files;
  assert.equal(code(zipSync(rest)), 'damaged');
});

test('the same input gives the same file', () => {
  const once = () => rewrite({ meshes: { clip } }, [[at(5, 5)]]);
  assert.deepEqual(once(), once());
});
