import { describe, expect, it } from 'vitest';
import {
  type FillBed,
  fillBedName,
  fillBedObjects,
  fillFileName,
  fillParts,
  matchFillBed,
  sameSet,
} from './fill-beds.ts';

const HANDLE = 'part-handle';
const CLIP = 'part-clip';

const bed = (over: Partial<FillBed> = {}): FillBed => ({
  fileName: 'Bracket Cat Tower 0.4',
  name: 'Bracket',
  count: 3,
  objects: [{ name: 'Bracket.stl', count: 1, partId: 'part-bracket' }],
  ...over,
});

const copies = (name: string, count: number) =>
  Array.from({ length: count }, (_, copy) => `${name}_id_0_copy_${copy}`);

describe('the names of a filled bed', () => {
  it('counts the copies on the bed', () => {
    expect(fillBedName('Bracket', 5, 'Cat Tower 0.4')).toBe('Bracket ×5 – Cat Tower 0.4');
  });

  it('leaves out a slash, after which OrcaSlicer forgets the project', () => {
    expect(fillBedName('Bracket left/right', 5, 'Tom / Tim')).toBe(
      'Bracket left right ×5 – Tom Tim',
    );
  });

  it('names a file without what file systems refuse', () => {
    expect(fillFileName(['Cat: wand?', 'Cat Tower 0.4'])).toBe('Cat wand Cat Tower 0.4');
  });
});

describe('matchFillBed', () => {
  const sent = (over: Partial<Parameters<typeof matchFillBed>[0]> = {}) => ({
    projectName: 'Bracket Cat Tower 0.4_Bracket ×3',
    plateKey: 'Bracket ×3',
    objects: copies('Bracket.stl', 3),
    ...over,
  });

  it('knows a bed by the job, the bed and the objects', () => {
    const wanted = bed();
    expect(matchFillBed(sent(), [bed({ count: 5 }), wanted])).toBe(wanted);
  });

  it('knows a bed by its printer too, also after the profile was renamed', () => {
    const projectName = 'Bracket Cat Tower 0.4_Bracket ×3 – Cat Tower 0.4';
    const plateKey = 'Bracket ×3 – Cat Tower 0.4';
    expect(matchFillBed(sent({ projectName, plateKey }), [bed()])).not.toBeNull();
    const other = 'Bracket ×3 – Mittens 180';
    expect(matchFillBed(sent({ projectName, plateKey: other }), [bed()])).toBeNull();
  });

  it('knows a bed of separate copies, which are objects with one name', () => {
    const objects = [0, 1, 2].map((object) => `Bracket.stl_id_${object}_copy_0`);
    expect(matchFillBed(sent({ objects }), [bed()])).not.toBeNull();
    expect(matchFillBed(sent({ objects: objects.slice(1) }), [bed()])).toBeNull();
  });

  it('knows a second download of the project', () => {
    const projectName = 'Bracket Cat Tower 0.4 (1)_Bracket ×3';
    expect(matchFillBed(sent({ projectName }), [bed()])).not.toBeNull();
  });

  it('looks past the characters OrcaSlicer and the plugin drop', () => {
    const wanted = bed({ fileName: 'Bracket [v2] #1' });
    const projectName = 'Bracket v2 _1_Bracket ×3';
    expect(matchFillBed(sent({ projectName }), [wanted])).toBe(wanted);
  });

  it('refuses another project, another bed and another count of objects', () => {
    expect(matchFillBed(sent({ projectName: 'Mouse_Bracket ×3' }), [bed()])).toBeNull();
    expect(matchFillBed(sent({ plateKey: '#1' }), [bed()])).toBeNull();
    expect(matchFillBed(sent({ objects: copies('Bracket.stl', 4) }), [bed()])).toBeNull();
    expect(matchFillBed(sent({ objects: copies('Clip.stl', 3) }), [bed()])).toBeNull();
  });

  it('compares names as G-code spells them and leaves out a tower', () => {
    const wanted = bed({ objects: [{ name: 'Clip (left).stl', count: 1 }] });
    const objects = [...copies('Clip_left_.stl', 3), 'Wipe_tower'];
    expect(matchFillBed(sent({ objects }), [wanted])).toBe(wanted);
  });

  it('goes by the names alone when the file has no objects', () => {
    expect(matchFillBed(sent({ objects: [] }), [bed()])).not.toBeNull();
  });

  it('takes the longer of two project names the job begins with', () => {
    const short = bed({ fileName: 'Bracket' });
    const long = bed();
    expect(matchFillBed(sent(), [short, long])).toBe(long);
  });
});

describe('fillParts', () => {
  const source = {
    copies: [
      { name: 'Handle', copies: 1 },
      { name: 'Clip.stl', copies: 2 },
      { name: 'Test cube', copies: 1 },
    ],
    objects: [
      { name: 'Handle_id_0_copy_0', partId: HANDLE },
      { name: 'Clip.stl_id_1_copy_0', partId: CLIP },
      { name: 'Clip.stl_id_1_copy_1', partId: CLIP },
      { name: 'Test_cube_id_2_copy_0', partId: null },
    ],
    yields: { [HANDLE]: 1, [CLIP]: 2 },
  };

  it('gives every object the part it was confirmed as', () => {
    const set = source.copies.map(({ name }) => ({ name, count: 1 }));
    expect(fillParts(set, source)).toEqual([
      { name: 'Handle', count: 1, partId: HANDLE },
      { name: 'Clip.stl', count: 1, partId: CLIP },
      { name: 'Test cube', count: 1, partId: null },
    ]);
  });

  it('leaves a name open that was confirmed as two parts', () => {
    const objects = [
      { name: 'Clip.stl_id_0_copy_0', partId: CLIP },
      { name: 'Clip.stl_id_1_copy_0', partId: HANDLE },
    ];
    const [clip] = fillParts([{ name: 'Clip.stl', count: 1 }], { ...source, objects });
    expect(clip).toEqual({ name: 'Clip.stl', count: 1 });
  });

  it('reads the only part from the yields when the file named no objects', () => {
    const alone = { copies: [{ name: 'Clip.stl', copies: 4 }], objects: [], yields: { [CLIP]: 4 } };
    expect(fillParts([{ name: 'Clip.stl', count: 1 }], alone)[0]?.partId).toBe(CLIP);
    const more = { ...alone, yields: { [CLIP]: 8 } };
    expect(fillParts([{ name: 'Clip.stl', count: 1 }], more)[0]).not.toHaveProperty('partId');
  });
});

describe('sameSet', () => {
  it('compares names and counts in any order', () => {
    const set = [
      { name: 'Handle', count: 1 },
      { name: 'Clip.stl', count: 3 },
    ];
    expect(sameSet(set, [...set].reverse())).toBe(true);
    expect(sameSet(set, [{ name: 'Handle', count: 1 }])).toBe(false);
    expect(sameSet(set, [set[0], { name: 'Clip.stl', count: 2 }] as typeof set)).toBe(false);
  });
});

describe('fillBedObjects', () => {
  it('gives the objects of the file their parts', () => {
    expect(fillBedObjects(['Bracket.stl_id_0_copy_0', 'Wipe_tower'], bed())).toEqual([
      { name: 'Bracket.stl_id_0_copy_0', partId: 'part-bracket' },
      { name: 'Wipe_tower', partId: null },
    ]);
  });

  it('gives nothing when one part is unknown', () => {
    const unknown = bed({ objects: [{ name: 'Bracket.stl', count: 1 }] });
    expect(fillBedObjects(['Bracket.stl_id_0_copy_0'], unknown)).toBeNull();
    expect(fillBedObjects([], unknown)).toBeNull();
  });
});
