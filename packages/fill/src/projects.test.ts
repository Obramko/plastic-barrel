import { unzipSync } from 'fflate';
import { boundsOf, openProject } from 'platenest';
import { describe, expect, it } from 'vitest';
import { bareId } from './bare.ts';
import { type FarmBed, layouts } from './layouts.ts';
import type { PlacedAs } from './prepare.ts';
import { archiveOf, type ProjectFile, type ProjectRequest, Projects } from './projects.ts';
import { box, save } from './testing.ts';

const meshes = { bracket: box(40, 20) };
const source = save({ meshes, settings: { brim_type: 'outer_only', brim_object_gap: '0' } });

describe('Projects', () => {
  it('tells the parts of the plate the version was sliced from', () => {
    const projects = new Projects();
    const opened = projects.openSource('v1', source, 1);
    if (!opened.ok) throw new Error(opened.problem);
    const [part] = opened.value.parts;
    expect(opened.value.parts).toHaveLength(1);
    expect(part).toMatchObject({ copies: 1, height: 5, filaments: [1], automaticBrim: false });
    const width = ([left, , right]: readonly number[]) => (right as number) - (left as number);
    expect(width(boundsOf(part?.outline ?? []))).toBeCloseTo(40);
    // A brim of 5 mm on both sides.
    expect(width(boundsOf(part?.footprint ?? []))).toBeCloseTo(50, 1);
  });

  it('says when the slicer decides on the brim', () => {
    const opened = new Projects().openSource('v1', save({ meshes }), 1);
    expect(opened).toMatchObject({ ok: true, value: { parts: [{ automaticBrim: true }] } });
  });

  it('says what is wrong with a project it cannot use', () => {
    const projects = new Projects();
    expect(projects.openSource('v1', new Uint8Array([1, 2, 3]), 1)).toEqual({
      ok: false,
      problem: 'not_3mf',
    });
    expect(projects.openSource('v1', source, 4)).toEqual({ ok: false, problem: 'plate' });
  });

  it('writes beds with the settings of another version, where that bed is', () => {
    const projects = new Projects();
    projects.openSource('v1', source, 1);
    const other = save({ meshes, settings: { layer_height: '0.3' } });
    expect(projects.openSettings('v2', other, 1)).toMatchObject({
      ok: true,
      value: { settings: { layer_height: '0.3' } },
    });
    const [file] = projects.write([
      {
        file: 'Bracket Mittens 180.3mf',
        versionId: 'v2',
        parts: [0],
        as: 'copies',
        offset: [100, 0],
        beds: [
          { name: 'Bracket ×1', placements: [{ item: 0, x: 30, y: 30, angle: 0 }] },
          {
            name: 'Bracket ×2',
            placements: [
              { item: 0, x: 30, y: 30, angle: 0 },
              { item: 0, x: 30, y: 60, angle: 90 },
            ],
          },
        ],
      },
    ]);
    expect(file?.name).toBe('Bracket Mittens 180.3mf');
    const written = openProject(file?.bytes as Uint8Array);
    expect(written.settings.layer_height).toBe('0.3');
    expect(written.plates.map((plate) => plate.name)).toEqual(['Bracket ×1', 'Bracket ×2']);
    // The first bed of the slicer starts at 0,0, so the build item shows the offset.
    const model = new TextDecoder().decode(written.files['3D/3dmodel.model']);
    expect(model).toMatch(/transform="1 0 0 0 1 0 0 0 1 130 30 /);
  });

  it('puts several projects into one archive', () => {
    const files = [
      { name: 'Bracket A.3mf', bytes: new Uint8Array([1, 2]) },
      { name: 'Bracket B.3mf', bytes: new Uint8Array([3]) },
    ];
    expect(unzipSync(archiveOf(files))).toEqual({
      'Bracket A.3mf': new Uint8Array([1, 2]),
      'Bracket B.3mf': new Uint8Array([3]),
    });
  });
});

describe('the settings of a part', () => {
  /** What the objects of a written project are set to, and its global settings. */
  function written(
    from: Parameters<typeof save>[0],
    chosen: Parameters<typeof save>[0],
    as: ProjectRequest['as'] = 'instances',
  ) {
    const projects = new Projects();
    const opened = projects.openSource('v1', save(from), 1);
    if (!opened.ok) throw new Error(opened.problem);
    const settings = projects.openSettings('v2', save(chosen), 1);
    if (!settings.ok) throw new Error(settings.problem);
    const parts = opened.value.parts.map((_, part) => part);
    const placements = parts.map((item) => ({ item, x: 30 + 50 * item, y: 30, angle: 0 }));
    const [file] = projects.write([
      {
        file: 'Bracket.3mf',
        versionId: 'v2',
        parts,
        as,
        offset: [0, 0],
        beds: [{ name: 'Bracket ×1', placements }],
      },
    ]);
    const project = openProject(file?.bytes as Uint8Array);
    return {
      project,
      parts: settings.value.parts,
      objects: project.plates[0]?.parts.map(({ settings: own }) => own),
      text: (name: string) => new TextDecoder().decode(project.files[name]),
    };
  }
  const tuned = {
    wall_loops: '6',
    fuzzy_skin: 'none',
    top_shell_thickness: '0.8',
    different_settings_to_system: ['wall_loops;outer_wall_speed', '', ''],
  };
  const plain = {
    wall_loops: '2',
    fuzzy_skin: 'disabled_fuzzy',
    top_shell_thickness: '0',
    layer_height: '0.3',
  };

  it('come whole from the chosen plate when that has the same part', () => {
    const own = { extruder: '1', sparse_infill_density: '40%' };
    const { project, objects } = written(
      { meshes, objects: [{ id: 7, settings: { brim_width: '9' } }], settings: tuned },
      { meshes, objects: [{ id: 30, settings: own }], settings: plain },
    );
    expect(objects).toEqual([own]);
    expect(project.settings).toMatchObject(plain);
  });

  it('know the part by its shape under another name, and by its name in another shape', () => {
    const renamed = written(
      { meshes, settings: tuned },
      { meshes: { shelf: box(40, 20) }, settings: plain },
    );
    expect(renamed.objects).toEqual([{ extruder: '1' }]);
    const object = { id: 100, file: 'bracket' };
    const changed = written(
      { meshes, objects: [object], settings: tuned },
      { meshes: { bracket: box(41, 20) }, objects: [object], settings: plain },
    );
    expect(changed.objects).toEqual([{ extruder: '1' }]);
  });

  it('are those a person changed when the chosen plate has other parts', () => {
    const { objects } = written(
      { meshes, objects: [{ id: 7, settings: { brim_width: '9' } }], settings: tuned },
      { meshes: { mouse: box(30, 30) }, settings: plain },
    );
    expect(objects).toEqual([{ extruder: '1', brim_width: '9', wall_loops: '6' }]);
  });

  it('are told apart for the parts of one set', () => {
    const two = { bracket: box(40, 20), mouse: box(30, 30) };
    const { objects } = written(
      {
        meshes: two,
        objects: [
          { id: 7, file: 'bracket' },
          { id: 8, file: 'mouse' },
        ],
        settings: tuned,
      },
      { meshes: { mouse: box(30, 30) }, settings: plain },
    );
    expect(objects).toEqual([{ extruder: '1', wall_loops: '6' }, { extruder: '1' }]);
  });

  it('take the layer heights of the chosen plate along', () => {
    const heights = 'Metadata/layer_heights_profile.txt';
    const { text } = written(
      { meshes, settings: tuned, files: { [heights]: 'object_id=1|0;0.3;5;0.3\n' } },
      {
        meshes: { mouse: box(30, 30), ...meshes },
        objects: [
          { id: 1, file: 'mouse' },
          { id: 2, file: 'bracket' },
        ],
        settings: plain,
        files: { [heights]: 'object_id=1|0;0.1;5;0.1\nobject_id=2|0;0.2;5;0.2\n' },
      },
    );
    expect(text(heights).trim()).toBe('object_id=1|0;0.2;5;0.2');
  });

  it('decide how much room the brim takes', () => {
    const brim = { brim_type: 'outer_only', brim_width: '8', brim_object_gap: '0' };
    const none = { brim_type: 'no_brim' };
    const widthOf = (from: object, chosen: object, mesh = meshes) => {
      const { parts } = written(
        { meshes, settings: { ...tuned, ...from } },
        { meshes: mesh, settings: { ...plain, ...chosen } },
      );
      const [left, , right] = boundsOf(parts[0]?.footprint ?? []);
      return Math.round((right as number) - (left as number));
    };
    expect(widthOf(none, brim)).toBe(56);
    expect(widthOf(brim, none)).toBe(40);
    const mouse = { mouse: box(30, 30) } as never;
    expect(widthOf(brim, none, mouse)).toBe(40);
    const changed = { ...brim, different_settings_to_system: ['brim_type;brim_width', '', ''] };
    expect(widthOf(changed, { ...none, brim_object_gap: '0' }, mouse)).toBe(56);
  });
});

describe('a project without settings', () => {
  const bed: FarmBed = {
    shape: 'rectangle',
    width: 220,
    depth: 220,
    originX: 0,
    originY: 0,
    maxHeight: 250,
    polygon: [
      [0, 0],
      [220, 0],
      [220, 220],
      [0, 220],
    ],
    exclude: [],
  };
  const heights = 'Metadata/layer_heights_profile.txt';
  function bare(from: Parameters<typeof save>[0], nozzles = [0.4], as: PlacedAs = 'copies') {
    const projects = new Projects();
    projects.openSource('v1', save(from), 1);
    const own = projects.openBare({ bed, nozzles });
    const [file] = projects.write([
      {
        file: 'Bracket Cat Tower.3mf',
        versionId: bareId({ bed, nozzles }),
        parts: [0],
        as,
        offset: [0, 0],
        beds: [
          { name: 'Bracket ×1', placements: [{ item: 0, x: 30, y: 30, angle: 0 }] },
          { name: 'Bracket ×2', placements: [{ item: 0, x: 40, y: 50, angle: 0 }] },
        ],
      },
    ]);
    const project = openProject(file?.bytes as Uint8Array);
    const text = (name: string) => new TextDecoder().decode(project.files[name]);
    return { own, project, text };
  }
  const tuned = {
    brim_type: 'outer_only',
    different_settings_to_system: ['wall_loops;brim_type', '', ''],
  };

  it('has the bed and the nozzle of the printer and nothing of a preset', () => {
    const { project } = bare({ meshes, settings: tuned });
    expect(project.settings).toEqual({
      printable_area: ['0x0', '220x0', '220x220', '0x220'],
      printable_height: '250',
      nozzle_diameter: ['0.4'],
      printer_variant: '0.4',
      compatible_machine_expression_group: ['1==0', '1==0', ''],
      print_order: 'best_of',
      print_sequence: 'by layer',
      different_settings_to_system: ['print_order;print_sequence'],
    });
    expect(bare({ meshes }, []).project.settings).not.toHaveProperty('nozzle_diameter');
  });

  it('has its beds where a printer of that size has them', () => {
    const { project, text } = bare({ meshes });
    expect(project.plates.map(({ name }) => name)).toEqual(['Bracket ×1', 'Bracket ×2']);
    const places = [...text('3D/3dmodel.model').matchAll(/<item [^>]*transform="([^"]+)"/g)].map(
      ([, transform]) => transform?.split(' ').slice(9, 11).map(Number),
    );
    // The second stands 1.2 beds to the right.
    expect(places).toEqual([
      [30, 30],
      [304, 50],
    ]);
  });

  it('keeps what is set on the part itself', () => {
    const { project, text } = bare({
      meshes,
      objects: [{ id: 7, settings: { wall_loops: '9', extruder: '3' } }],
      settings: { ...tuned, filament_type: ['PLA', 'PLA', 'PLA'] },
      files: { [heights]: 'object_id=1|0;0.2;5;0.2\n' },
    });
    // Its only filament is the first of a project that has one.
    expect(project.plates[0]?.parts.map(({ settings }) => settings)).toEqual([
      { wall_loops: '9', extruder: '1' },
    ]);
    expect(text(heights)).toContain('object_id=1|0;0.2;5;0.2');
  });

  // For another bed the slicer moves what it finds on each one, and knows an object by its first instance.
  it.each(['copies', 'instances'] as const)('has separate copies when asked for %s', (as) => {
    const { text } = bare({ meshes }, [0.4], as);
    expect([...text('3D/3dmodel.model').matchAll(/<object /g)]).toHaveLength(2);
  });

  it('counts only a brim that is set on the part', () => {
    const room = (from: Parameters<typeof save>[0]) => {
      const [part] = bare(from).own.parts;
      const [left, , right] = boundsOf(part?.footprint ?? []);
      return [Math.round((right as number) - (left as number)), part?.automaticBrim];
    };
    expect(room({ meshes, settings: tuned })).toEqual([40, true]);
    const settings = { brim_type: 'outer_only', brim_width: '3', brim_object_gap: '0' };
    expect(room({ meshes, objects: [{ id: 7, settings }] })).toEqual([46, false]);
  });

  it('takes one filament, and refuses parts of several for want of the prime tower', () => {
    const refused = (extruders: string[]) => {
      const { own } = bare({
        meshes: { bracket: box(40, 20), mouse: box(30, 30) },
        objects: extruders.map((extruder, index) => ({
          id: 7 + index,
          file: index === 0 ? 'bracket' : 'mouse',
          settings: { extruder },
        })),
        settings: { filament_type: ['PLA', 'PLA'] },
      });
      const items = own.parts.map(({ footprint, filaments }) => ({
        outline: footprint,
        height: 5,
        filaments,
        count: 1,
      }));
      const task = { farmBed: bed, items, spacing: 2, counts: [1], upTo: 0, known: null, seed: 1 };
      const events = layouts({ ...task, settings: own.settings }, null, () => performance.now());
      return [...events].find(({ kind }) => kind === 'refused');
    };
    expect(refused(['2'])).toBeUndefined();
    expect(refused(['2', '2'])).toBeUndefined();
    expect(refused(['1', '2'])).toMatchObject({ reason: 'prime_tower' });
  });
});

describe('separate copies', () => {
  const heights = 'Metadata/layer_heights_profile.txt';
  const wand = {
    meshes: { handle: box(40, 20), clip: box(10, 10) },
    objects: [
      { id: 7, file: 'handle', settings: { wall_loops: '5' } },
      { id: 9, file: 'clip' },
    ],
  };
  function write(as: ProjectRequest['as'], files = {}) {
    const projects = new Projects();
    projects.openSource('v1', save({ ...wand, files }), 1);
    const at = (item: number, x: number) => ({ item, x, y: 50, angle: 90 });
    const beds = [
      { name: 'Wand ×1', placements: [at(0, 40), at(1, 80)] },
      { name: 'Wand ×2', placements: [at(0, 40), at(1, 80), at(0, 120), at(1, 160)] },
    ];
    const request = { file: 'Wand.3mf', versionId: 'v1', parts: [0, 1], as, beds };
    const [file] = projects.write([{ ...request, offset: [0, 0] }]);
    const project = openProject(file?.bytes as Uint8Array);
    const text = (name: string) => new TextDecoder().decode(project.files[name]);
    const count = (name: string, what: RegExp) => [...text(name).matchAll(what)].length;
    return { file: file as ProjectFile, project, text, count };
  }

  it.each(['copies', 'instances'] as const)('hold the same beds as %s', (as) => {
    const { project } = write(as);
    expect(
      project.plates.map(({ name, parts }) => [name, parts.map((part) => part.copies)]),
    ).toEqual([
      ['Wand ×1', [1, 1]],
      ['Wand ×2', [2, 2]],
    ]);
    expect(project.plates[1]?.parts.map(({ settings }) => settings.wall_loops)).toEqual([
      '5',
      undefined,
    ]);
  });

  it('are objects of their own that share the mesh', () => {
    const copies = write('copies');
    const instances = write('instances');
    const model = '3D/3dmodel.model';
    const config = 'Metadata/model_settings.config';
    expect(instances.count(model, /<object /g)).toBe(2);
    expect(copies.count(model, /<object /g)).toBe(6);
    expect(copies.count(config, /<object /g)).toBe(6);
    expect(copies.count(config, /key="instance_id" value="0"/g)).toBe(6);
    const ids = [...copies.text(model).matchAll(/<object id="(\d+)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(6);
    const numbers = [...copies.text(model).matchAll(/p:UUID="([^"]+)"/g)].map(([, id]) => id);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(Object.keys(copies.project.files).filter((name) => name.includes('Objects'))).toEqual(
      Object.keys(instances.project.files).filter((name) => name.includes('Objects')),
    );
  });

  it('keep the layer heights of their part', () => {
    const { text } = write('copies', { [heights]: 'object_id=2|0;0.2;5;0.2\n' });
    // The clips come after the three handles.
    expect(text(heights).match(/object_id=\d+/g)).toEqual([4, 5, 6].map((n) => `object_id=${n}`));
  });
});

describe('the names of the objects', () => {
  const wand = {
    meshes: { handle: box(40, 20), clip: box(10, 10) },
    objects: [
      { id: 7, file: 'handle' },
      { id: 9, file: 'clip' },
    ],
  };
  const NAMES = ['Grip "long" <&>', 'Paw\n clip'];
  function write(from: Parameters<typeof save>[0], over: Partial<ProjectRequest>) {
    const projects = new Projects();
    projects.openSource('v1', save(from), 1);
    projects.openSettings('v2', save({ ...wand, settings: { layer_height: '0.3' } }), 1);
    const printer = { bed: null, nozzles: [0.4] };
    if (over.versionId === 'bare') {
      const bed = {
        polygon: [
          [0, 0],
          [200, 0],
          [200, 200],
          [0, 200],
        ],
        exclude: [],
      };
      const known = { ...bed, shape: 'rectangle', width: 200, depth: 200, originX: 0, originY: 0 };
      const bare = { ...printer, bed: { ...known, maxHeight: 250 } as unknown as FarmBed };
      projects.openBare(bare);
      over.versionId = bareId(bare);
    }
    const placements = [0, 1].map((item) => ({ item, x: 40 + 60 * item, y: 50, angle: 0 }));
    const [file] = projects.write([
      {
        file: 'Wand.3mf',
        versionId: 'v1',
        parts: [0, 1],
        as: 'copies',
        offset: [0, 0],
        beds: [{ name: 'Wand ×1', placements }],
        ...over,
      },
    ]);
    const project = openProject(file?.bytes as Uint8Array);
    const config = new TextDecoder().decode(project.files['Metadata/model_settings.config']);
    return { names: project.plates[0]?.parts.map(({ name }) => name), config, project };
  }

  it.each([
    ['v1', 'copies'],
    ['v1', 'instances'],
    ['v2', 'copies'],
    ['v2', 'instances'],
    ['bare', 'copies'],
  ] as const)('are those asked for, with the settings of %s and as %s', (versionId, as) => {
    const { names, config } = write(wand, { versionId, as, names: NAMES });
    expect(names).toEqual(['Grip "long" <&>', 'Paw clip']);
    // The slicer calls the only volume of an object like the object.
    expect(config.match(/key="name" value="[^"]*"/g)).toEqual([
      ...Array(2).fill('key="name" value="Grip &quot;long&quot; &lt;&amp;&gt;"'),
      ...Array(2).fill('key="name" value="Paw clip"'),
    ]);
  });

  it('stay those of the source where none is given', () => {
    const { names } = write(wand, { names: [null, 'Paw clip'], as: 'instances' });
    expect(names).toEqual(['handle & 7', 'Paw clip']);
    expect(write(wand, {}).names).toEqual(['handle & 7', 'clip & 9']);
  });

  it('do not decide which part of the chosen version is the same', () => {
    const { names, project } = write(
      { ...wand, meshes: { handle: box(40, 20), clip: box(12, 12) } },
      { versionId: 'v2', names: ['clip & 9', 'handle & 7'] },
    );
    expect(names).toEqual(['clip & 9', 'handle & 7']);
    expect(project.settings.layer_height).toBe('0.3');
  });

  it('are two for one object that lies in two ways, which makes it copies', () => {
    const { config } = write(tilted(), { as: 'instances', names: ['Flat', 'Upright'] });
    expect([...config.matchAll(/<object /g)]).toHaveLength(2);
    expect(config).toContain('value="Flat"');
    expect(config).toContain('value="Upright"');
  });
});

/** A clip that lies on its plate and stands on it, as two instances of one object. */
function tilted(): Parameters<typeof save>[0] {
  const saved = { meshes: { clip: box(10, 10) }, objects: [{ id: 7 }] };
  const model = new TextDecoder().decode(unzipSync(save(saved))['3D/3dmodel.model']);
  const [item = ''] = model.match(/<item [^>]*>/) ?? [];
  const upright = item.replace(/transform="[^"]*"/, 'transform="1 0 0 0 0 1 0 -1 0 90 60 0"');
  return {
    ...saved,
    plates: [
      {
        name: 'Toys',
        holds: [
          [7, 0],
          [7, 1],
        ],
      },
    ],
    files: { '3D/3dmodel.model': model.replace(item, `${item}\n${upright}`) },
  };
}
