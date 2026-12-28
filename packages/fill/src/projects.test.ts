import { boundsOf, openProject } from '@plastic-barrel/nest';
import { save } from '@plastic-barrel/nest/test/project-file';
import { box } from '@plastic-barrel/nest/test/shapes';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { archiveOf, Projects } from './projects.ts';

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
    expect(projects.openSettings('v2', other)).toMatchObject({
      ok: true,
      value: { layer_height: '0.3' },
    });
    const [file] = projects.write([
      {
        file: 'Bracket Mittens 180.3mf',
        versionId: 'v2',
        parts: [0],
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
