import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGcodeReader, type GcodeAnalysis } from './gcode-read.ts';
import {
  autoVersionFits,
  knownObjects,
  linkFits,
  matchPlate,
  matchProfile,
  type PlateCandidate,
  type ProfileCandidate,
  plateBaseName,
  proposeObjectMap,
  type UploadProposal,
  uploadReasons,
} from './upload-match.ts';

function read(fixture: string): GcodeAnalysis {
  const reader = createGcodeReader();
  const text = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8');
  for (const line of text.split('\n')) reader.line(line);
  return reader.finish();
}

const catTower: ProfileCandidate = {
  id: 'cat-tower-04',
  name: 'Cat Tower 0.4',
  modelName: 'Cat Tower',
  modelKeys: ['Cat Tower', 'whisker-works/cat-tower'],
  variant: '0.4',
  nozzleDiametersMm: [0.4],
};
const kittenMini: ProfileCandidate = {
  id: 'kitten-mini-06',
  name: 'Kitten Mini 0.6',
  modelName: 'Kitten Mini',
  modelKeys: ['Kitten Mini'],
  variant: '0.6',
  nozzleDiametersMm: [0.6],
};
const catTowerFast: ProfileCandidate = {
  ...catTower,
  id: 'cat-tower-fast',
  name: 'Cat Tower fast',
};
const profiles = [catTower, kittenMini];

const wandFile = read('orca-wand-handles-one-slot.gcode');
const kittenMiniFile = read('bambu-mouse-unit.gcode');
const unknownFile = read('unknown-slicer-post-base.gcode');

/** The newest version of "Wand handles x4" as the matching sees it. */
const newest = {
  objects: ['handle_1', 'handle_2', 'handle_3', 'handle_4'],
  slots: [{ profileName: 'Cat PLA Black', feed: 'tool' as const }],
};

function proposal(overrides: Partial<UploadProposal> = {}): UploadProposal {
  return {
    profileId: catTower.id,
    plateId: 'wand-handles',
    newPlateName: 'Wand handles x4',
    objectMap: [],
    mismatch: null,
    ...overrides,
  };
}

describe('matching an upload', () => {
  it('an endpoint and a file that disagree', () => {
    expect(matchProfile(kittenMiniFile, profiles, catTower.id)).toEqual({
      profileId: catTower.id,
      mismatch: { slicedFor: 'Kitten Mini 0.6 mm', sentThrough: 'Cat Tower 0.4' },
    });
    expect(matchProfile(wandFile, profiles, catTower.id)).toEqual({
      profileId: catTower.id,
      mismatch: null,
    });
  });

  it('a printer preset of its own name with no model is no mismatch at an endpoint', () => {
    const custom = {
      ...wandFile,
      printer: {
        settingsId: 'My Klipper Cat',
        model: null,
        variant: null,
        nozzleDiametersMm: [0.4],
      },
    };
    expect(matchProfile(custom, profiles, catTower.id)).toEqual({
      profileId: catTower.id,
      mismatch: null,
    });
    const wideNozzle = { ...custom, printer: { ...custom.printer, nozzleDiametersMm: [0.6] } };
    expect(matchProfile(wideNozzle, profiles, catTower.id).mismatch).toEqual({
      slicedFor: 'My Klipper Cat',
      sentThrough: 'Cat Tower 0.4',
    });
  });

  it('a preset of its own name keeps the base variant; the nozzle it prints with decides', () => {
    // A slicer preset made from the 0.4 one keeps "0.4" as its variant after its nozzle is set
    // to 0.6, so the nozzle, not the variant, says which profile the file is for.
    const catTowerWide: ProfileCandidate = {
      ...catTower,
      id: 'cat-tower-06',
      name: 'Cat Tower 0.6',
      variant: '0.6',
      nozzleDiametersMm: [0.6],
    };
    const tabbyPreset = {
      ...wandFile,
      printer: {
        settingsId: 'Tabby PB',
        model: 'Cat Tower',
        variant: '0.4',
        nozzleDiametersMm: [0.6],
      },
    };
    expect(matchProfile(tabbyPreset, [catTower, catTowerWide], catTowerWide.id)).toEqual({
      profileId: catTowerWide.id,
      mismatch: null,
    });
    expect(matchProfile(tabbyPreset, [catTower, catTowerWide], null).profileId).toBe(
      catTowerWide.id,
    );
    expect(matchProfile(tabbyPreset, [catTower, catTowerWide], catTower.id).mismatch).toEqual({
      slicedFor: 'Cat Tower 0.6 mm',
      sentThrough: 'Cat Tower 0.4',
    });
  });

  it('a file that names no printer takes the endpoint’s profile without a mismatch', () => {
    expect(matchProfile(unknownFile, profiles, catTower.id)).toEqual({
      profileId: catTower.id,
      mismatch: null,
    });
  });

  it('one profile that fits is picked; two that fit one file leave the choice to the person', () => {
    expect(matchProfile(wandFile, profiles, null)).toEqual({
      profileId: catTower.id,
      mismatch: null,
    });
    expect(matchProfile(kittenMiniFile, profiles, null).profileId).toBe(kittenMini.id);
    expect(matchProfile(wandFile, [...profiles, catTowerFast], null)).toEqual({
      profileId: null,
      mismatch: null,
    });
    expect(matchProfile(unknownFile, profiles, null).profileId).toBeNull();
  });

  it('the model is matched by its name or its source key, in any case, and the nozzle must fit', () => {
    const byKey = {
      ...wandFile,
      printer: { ...wandFile.printer, settingsId: null, model: 'WHISKER-WORKS/CAT-TOWER' },
    };
    expect(matchProfile(byKey, profiles, null).profileId).toBe(catTower.id);
    const wideNozzle = { ...byKey, printer: { ...byKey.printer, nozzleDiametersMm: [0.6] } };
    expect(matchProfile(wideNozzle, profiles, null).profileId).toBeNull();
    expect(matchProfile(wideNozzle, profiles, catTower.id).mismatch).toEqual({
      slicedFor: 'WHISKER-WORKS/CAT-TOWER 0.6 mm',
      sentThrough: 'Cat Tower 0.4',
    });
  });

  it('a version suffix is no part of the plate’s name', () => {
    expect(plateBaseName('Wand handles x4 v3.gcode')).toBe('Wand handles x4');
    expect(plateBaseName('Wand handles x4_v12.GCODE')).toBe('Wand handles x4');
    expect(plateBaseName('Wand handles x4-v2')).toBe('Wand handles x4');
    expect(plateBaseName('Laser mouse #2 "ears" 50%.gcode')).toBe('Laser mouse #2 "ears" 50%');
  });

  it('a re-slice with a renamed object waits with changed_objects', () => {
    const renamed = {
      ...wandFile,
      objects: [...wandFile.objects.slice(0, 3), { name: 'wand_grip_4', outline: null }],
    };
    expect(autoVersionFits(renamed, newest)).toBe(false);
    expect(uploadReasons({ analysis: renamed, proposal: proposal(), newest })).toEqual([
      'changed_objects',
    ]);
    expect(autoVersionFits(wandFile, newest)).toBe(true);
    expect(uploadReasons({ analysis: wandFile, proposal: proposal(), newest })).toEqual([]);
  });

  it('a re-slice with another filament profile in slot 0 waits with changed_slots', () => {
    const silk = {
      ...wandFile,
      slots: wandFile.slots.map((slot) => ({ ...slot, profileName: 'Cat PLA Silk' })),
    };
    expect(autoVersionFits(silk, newest)).toBe(false);
    expect(uploadReasons({ analysis: silk, proposal: proposal(), newest })).toEqual([
      'changed_slots',
    ]);
    const paused = {
      ...wandFile,
      slots: wandFile.slots.map((slot) => ({ ...slot, feed: 'pause' as const })),
    };
    expect(autoVersionFits(paused, newest)).toBe(false);
  });

  it('an unknown slicer waits with unknown_slicer', () => {
    expect(
      uploadReasons({ analysis: unknownFile, proposal: proposal({ plateId: null }), newest: null }),
    ).toEqual(['new_plate', 'unknown_slicer']);
    expect(autoVersionFits(unknownFile, null)).toBe(false);
  });

  it('a mismatch and a new plate give their reasons; a new plate has nothing to compare', () => {
    expect(
      uploadReasons({
        analysis: kittenMiniFile,
        proposal: proposal({
          plateId: null,
          mismatch: { slicedFor: 'Kitten Mini 0.6', sentThrough: 'Cat Tower 0.4' },
        }),
        newest: null,
      }),
    ).toEqual(['new_plate', 'profile_mismatch']);
    expect(autoVersionFits(wandFile, null)).toBe(false);
  });

  it('handle_1 to handle_4 map to the handle; a purge tower maps to nothing', () => {
    const parts = [
      { id: 'handle', name: 'Handle' },
      { id: 'clip-a', name: 'Feather clip A' },
    ];
    expect(
      proposeObjectMap(
        [
          'handle_1',
          'handle-2',
          'handle 3',
          'feather_clip_A_id_0_copy_0',
          'purge_tower',
          'cat_bell_1',
        ],
        parts,
        null,
      ),
    ).toEqual([
      { object: 'handle_1', partId: 'handle', newPartName: null },
      { object: 'handle-2', partId: 'handle', newPartName: null },
      { object: 'handle 3', partId: 'handle', newPartName: null },
      { object: 'feather_clip_A_id_0_copy_0', partId: 'clip-a', newPartName: null },
      { object: 'purge_tower', partId: null, newPartName: null },
      { object: 'cat_bell_1', partId: null, newPartName: 'Cat bell' },
    ]);
  });

  it('the previous version map wins over the name', () => {
    const parts = [
      { id: 'handle', name: 'Handle' },
      { id: 'grip', name: 'Wand grip' },
    ];
    const previous = [
      { name: 'handle_1', partId: 'grip' },
      { name: 'handle_2', partId: null },
    ];
    expect(proposeObjectMap(['handle_1', 'handle_2', 'handle_3'], parts, previous)).toEqual([
      { object: 'handle_1', partId: 'grip', newPartName: null },
      { object: 'handle_2', partId: null, newPartName: null },
      { object: 'handle_3', partId: 'handle', newPartName: null },
    ]);
  });
});

describe('an object named only by a number', () => {
  it('takes the new part of the object above it', () => {
    expect(proposeObjectMap(['handle', '2', '3'], [], null)).toEqual([
      { object: 'handle', partId: null, newPartName: 'Handle' },
      { object: '2', partId: null, newPartName: 'Handle' },
      { object: '3', partId: null, newPartName: 'Handle' },
    ]);
  });

  it('takes the known part of the object above it', () => {
    const parts = [{ id: 'part-1', name: 'Handle' }];
    expect(proposeObjectMap(['handle', '2'], parts, null)[1]).toEqual({
      object: '2',
      partId: 'part-1',
      newPartName: null,
    });
  });

  it('stays a part of its own at the top of the list', () => {
    expect(proposeObjectMap(['2', 'handle'], [], null)[0]).toEqual({
      object: '2',
      partId: null,
      newPartName: '2',
    });
  });

  it('keeps the previous version first', () => {
    const previous = [{ name: '2', partId: 'part-2' }];
    expect(proposeObjectMap(['handle', '2'], [], previous)[1]?.partId).toBe('part-2');
  });
});

describe('an object the farm confirmed before', () => {
  const parts = [
    { id: 'handle', name: 'Ручка' },
    { id: 'clip-8', name: 'Затискач 8' },
    { id: 'clip-10', name: 'Затискач 10' },
  ];

  it('is the same part on any plate, whatever the part is called', () => {
    const known = knownObjects(
      [[{ name: 'WAND_HANDLE.stl_id_0_copy_0', partId: 'handle' }]],
      parts,
    );
    expect(
      proposeObjectMap(['WAND_HANDLE.stl_id_0_copy_0', '2_id_1_copy_0'], parts, null, known),
    ).toEqual([
      { object: 'WAND_HANDLE.stl_id_0_copy_0', partId: 'handle', newPartName: null },
      { object: '2_id_1_copy_0', partId: 'handle', newPartName: null },
    ]);
    // The slicer's project names it without the copy number.
    expect(proposeObjectMap(['wand_handle.stl'], parts, null, known)[0]?.partId).toBe('handle');
  });

  it('keeps a number that belongs to the name: clip-10 is not clip-8', () => {
    const known = knownObjects([[{ name: 'clip-8_id_0_copy_0', partId: 'clip-8' }]], parts);
    expect(proposeObjectMap(['clip-8_id_3_copy_0'], parts, null, known)[0]?.partId).toBe('clip-8');
    expect(proposeObjectMap(['clip-10_id_0_copy_0'], parts, null, known)[0]?.partId).toBeNull();
  });

  it('takes a number after a plain name for a copy, when every copy was one part', () => {
    const one = knownObjects(
      [
        [
          { name: 'handle_1', partId: 'handle' },
          { name: 'handle_2', partId: 'handle' },
        ],
      ],
      parts,
    );
    expect(proposeObjectMap(['handle_7'], parts, null, one)[0]?.partId).toBe('handle');
    // Picked apart on the bed: the numbers mean nothing on another plate.
    const apart = knownObjects(
      [
        [
          { name: 'object_1', partId: 'handle' },
          { name: 'object_2', partId: 'clip-8' },
        ],
      ],
      parts,
    );
    expect(proposeObjectMap(['object_1'], parts, null, apart)[0]?.partId).toBeNull();
  });

  it('is unknown when plates disagree, and when its part is archived', () => {
    const disagree = knownObjects(
      [[{ name: 'Model', partId: 'handle' }], [{ name: 'Model', partId: 'clip-8' }]],
      parts,
    );
    expect(proposeObjectMap(['Model'], parts, null, disagree)[0]).toEqual({
      object: 'Model',
      partId: null,
      newPartName: 'Model',
    });
    const archived = knownObjects([[{ name: 'Model', partId: 'old-tail' }]], parts);
    expect(proposeObjectMap(['Model'], parts, null, archived)[0]?.newPartName).toBe('Model');
  });

  it('is no part when it never was one, copies included; a part confirmed anywhere wins', () => {
    const cube = [{ name: 'Cube_id_0_copy_0', partId: null }];
    expect(
      proposeObjectMap(
        ['Cube_id_0_copy_0', '2_id_1_copy_0'],
        parts,
        null,
        knownObjects([cube], parts),
      ),
    ).toEqual([
      { object: 'Cube_id_0_copy_0', partId: null, newPartName: null },
      { object: '2_id_1_copy_0', partId: null, newPartName: null },
    ]);
    const both = knownObjects([cube, [{ name: 'Cube', partId: 'handle' }]], parts);
    expect(proposeObjectMap(['Cube'], parts, null, both)[0]?.partId).toBe('handle');
  });

  it('never learns a bare copy number', () => {
    const known = knownObjects(
      [
        [
          { name: 'handle_id_0_copy_0', partId: 'handle' },
          { name: '2_id_1_copy_0', partId: 'handle' },
        ],
      ],
      parts,
    );
    expect(proposeObjectMap(['2_id_0_copy_0'], parts, null, known)[0]?.partId).toBeNull();
  });

  it('gives way to the plate’s own previous version', () => {
    const known = knownObjects([[{ name: 'grip', partId: 'clip-8' }]], parts);
    const previous = [{ name: 'grip', partId: 'handle' }];
    expect(proposeObjectMap(['grip'], parts, previous, known)[0]?.partId).toBe('handle');
  });
});

describe('an object that was renamed in a project the farm laid out', () => {
  const parts = [
    { id: 'part-bell', name: 'Bell' },
    { id: 'part-clip', name: 'Clip' },
    { id: 'part-ball', name: 'Ball (small) 2' },
  ];
  const nothing = knownObjects([], parts);
  const propose = (object: string, ...rest: [Parameters<typeof proposeObjectMap>[4]?]) =>
    proposeObjectMap([object], parts, null, nothing, ...rest)[0];

  it('is the part the bed says, unless the plate says otherwise of the very object', () => {
    const object = 'Paw_id_0_copy_0';
    const given = new Map([[object, { partId: 'part-clip' }]]);
    expect(propose(object, given)?.partId).toBe('part-clip');
    const previous = [{ name: object, partId: 'part-bell' }];
    const [own] = proposeObjectMap([object], parts, previous, nothing, given);
    expect(own?.partId).toBe('part-bell');
  });

  it('is a new part of the given name, or the part that has it by now', () => {
    const object = 'Bell_2_id_0_copy_0';
    const given = new Map([[object, { newPartName: 'Bell 2' }]]);
    expect(propose(object, given)).toEqual({ object, partId: null, newPartName: 'Bell 2' });
    const now = [...parts, { id: 'part-bell-2', name: 'bell 2' }];
    expect(proposeObjectMap([object], now, null, nothing, given)[0]?.partId).toBe('part-bell-2');
  });

  it('is the part with its whole name, as G-code spells it', () => {
    expect(propose('Ball_small_2_id_0_copy_0')?.partId).toBe('part-ball');
    expect(propose('Bell_7_id_0_copy_0')?.partId).toBe('part-bell');
  });

  it('is known by the names it had on a bed, after those the plates have now', () => {
    const aliases = [
      { name: 'Paw (left)', partId: 'part-clip' },
      { name: 'clip_v3.stl', partId: 'part-clip' },
      { name: 'Tail', partId: 'part-clip' },
    ];
    const versions = [[{ name: 'Tail_id_0_copy_0', partId: 'part-bell' }]];
    const known = knownObjects(versions, parts, aliases);
    const partOf = (object: string) =>
      proposeObjectMap([object], parts, null, known)[0]?.partId ?? null;
    expect(partOf('Paw_left_id_3_copy_0')).toBe('part-clip');
    expect(partOf('clip_v3.stl_id_0_copy_0')).toBe('part-clip');
    expect(partOf('Tail_id_0_copy_0')).toBe('part-bell');
  });
});

describe('the plate a file belongs to', () => {
  const parts = [
    { id: 'handle', name: 'Ручка' },
    { id: 'clip', name: 'Затискач' },
    { id: 'bell', name: 'Дзвіночок' },
  ];
  const HANDLE = 'WAND_HANDLE.stl_id_0_copy_0';
  const clips = (count: number) =>
    Array.from({ length: count }, (_, i) => `FEATHER_CLIP.stl_id_${i}_copy_0`);
  const plate = (
    id: string,
    objects: PlateCandidate['objects'],
    overrides: Partial<PlateCandidate> = {},
  ): PlateCandidate => ({
    id,
    name: id,
    lastFile: 'print.gcode',
    objects,
    yields: {},
    ...overrides,
  });
  const housing = plate('handle-x1', [{ name: HANDLE, partId: 'handle' }]);
  const oneClip = plate('clip-x1', [{ name: 'FEATHER_CLIP.stl_id_0_copy_0', partId: 'clip' }]);
  const fiveClips = plate(
    'clip-x5',
    clips(5).map((name) => ({ name, partId: 'clip' })),
  );
  const match = (
    objects: string[],
    plates: PlateCandidate[],
    { fileName = 'print', confirmed = plates.map((p) => p.objects) } = {},
  ) => matchPlate({ baseName: fileName, objects }, plates, parts, knownObjects(confirmed, parts));

  it('five clips in print.gcode are no version of the handle that came from print.gcode', () => {
    expect(match(clips(5), [housing])).toBeNull();
    expect(
      match(clips(5), [housing], { confirmed: [housing.objects, oneClip.objects] }),
    ).toBeNull();
    expect(match(clips(1), [housing])).toBeNull();
    expect(match([...clips(1), 'BELL.stl_id_1_copy_0'], [housing])).toBeNull();
    expect(match(['Assembly_id_0_copy_0'], [housing])).toBeNull();
  });

  it('one clip and five clips are two plates', () => {
    expect(match(clips(5), [oneClip])).toBeNull();
    expect(match(clips(1), [fiveClips])).toBeNull();
    expect(match(clips(5), [housing, oneClip, fiveClips])).toEqual({
      plateId: 'clip-x5',
      named: true,
    });
  });

  it('the same parts in the same counts are the plate, whatever the file is called', () => {
    expect(match(clips(5), [housing, fiveClips], { fileName: 'clips 1h PETG' })).toEqual({
      plateId: 'clip-x5',
      named: false,
    });
    // A slicer project's names, and an object under another name that was confirmed as the clip.
    expect(match(Array(5).fill('FEATHER_CLIP.stl'), [fiveClips])?.plateId).toBe('clip-x5');
    expect(
      match(['clip_mirrored'], [oneClip], {
        confirmed: [oneClip.objects, [{ name: 'clip_mirrored', partId: 'clip' }]],
      })?.plateId,
    ).toBe('clip-x1');
  });

  it('two plates with the same parts are told apart by the file name, or not at all', () => {
    const fine = { ...oneClip, id: 'fine', name: 'Clip fine', lastFile: 'clip-fine.gcode' };
    const fast = { ...oneClip, id: 'fast', name: 'Clip fast', lastFile: 'clip-fast.gcode' };
    expect(match(clips(1), [fine, fast], { fileName: 'clip-fast' })?.plateId).toBe('fast');
    expect(match(clips(1), [fine, fast], { fileName: 'Clip fine' })?.plateId).toBe('fine');
    expect(match(clips(1), [fine, fast])).toBeNull();
  });

  it('two plates whose objects share a generic name are told apart by the file name', () => {
    const body = plate('body', [{ name: 'Model_id_0_copy_0', partId: 'handle' }], {
      lastFile: 'toy_plate_1.gcode',
    });
    const lid = plate('lid', [{ name: 'Model_id_0_copy_0', partId: 'clip' }], {
      lastFile: 'toy_plate_2.gcode',
    });
    expect(match(['Model_id_0_copy_0'], [body, lid], { fileName: 'toy_plate_2' })?.plateId).toBe(
      'lid',
    );
    expect(match(['Model_id_0_copy_0'], [body, lid])).toBeNull();
  });

  it('a file of the plate’s name with one object renamed is still the plate', () => {
    const wand = plate('wand', [
      { name: HANDLE, partId: 'handle' },
      { name: 'FEATHER_CLIP.stl_id_1_copy_0', partId: 'clip' },
    ]);
    const renamed = [HANDLE, 'clip_v2_id_1_copy_0'];
    expect(match(renamed, [wand])).toEqual({ plateId: 'wand', named: true });
    expect(match(renamed, [wand], { fileName: 'other' })).toBeNull();
    // An object known as another part makes another plate.
    expect(
      match([HANDLE, 'BELL.stl_id_1_copy_0'], [wand], {
        confirmed: [wand.objects, [{ name: 'BELL.stl', partId: 'bell' }]],
      }),
    ).toBeNull();
  });

  it('a purge tower that comes or goes changes nothing', () => {
    expect(match([...clips(1), 'purge_tower'], [oneClip])?.plateId).toBe('clip-x1');
  });

  it('objects that are no part are compared by name', () => {
    const cube = plate('cube', [{ name: 'Cube_id_0_copy_0', partId: null }]);
    const tower = plate('tower', [{ name: 'Tower_id_0_copy_0', partId: null }]);
    expect(match(['Cube_id_0_copy_0'], [cube, tower])?.plateId).toBe('cube');
  });

  it('a plate whose file had no objects is compared by the parts it yields', () => {
    const plain = plate('plain', [], { yields: { clip: 5 }, lastFile: 'clips.gcode' });
    const confirmed = [oneClip.objects];
    expect(match(clips(5), [plain], { confirmed })?.plateId).toBe('plain');
    expect(match(clips(1), [plain], { confirmed, fileName: 'clips' })).toBeNull();
    // Objects the farm knows nothing about cannot contradict the name.
    expect(match(clips(5), [plain], { fileName: 'clips' })?.plateId).toBe('plain');
  });

  describe('of a file without objects goes by the names alone', () => {
    const wand = { ...housing, id: 'wand', name: 'Wand handles x4', lastFile: 'handles.gcode' };

    it('the plate’s name, in any case, before the file of its newest version', () => {
      expect(match([], [wand], { fileName: 'wand handles X4' })?.plateId).toBe('wand');
      expect(match([], [wand], { fileName: 'handles' })?.plateId).toBe('wand');
      expect(
        match([], [wand, { ...wand, id: 'two', name: 'handles' }], { fileName: 'handles' }),
      ).toEqual({ plateId: 'two', named: true });
      expect(match([], [wand], { fileName: 'Feather clips' })).toBeNull();
    });

    it('and finds nothing when two plates fit', () => {
      const twin = { ...wand, id: 'twin' };
      expect(match([], [wand, twin], { fileName: 'Wand handles x4' })).toBeNull();
      expect(match([], [wand, twin], { fileName: 'handles' })).toBeNull();
      const other = { ...wand, id: 'three', name: 'Three', lastFile: 'Wand handles x4.gcode' };
      expect(match([], [wand, twin, other], { fileName: 'Wand handles x4' })).toBeNull();
    });
  });

  it('a remembered link gives way only to objects known as parts its plate does not have', () => {
    const known = knownObjects([housing.objects, oneClip.objects], parts);
    const fits = (objects: string[], linked = housing) => linkFits(objects, linked, parts, known);
    expect(fits(clips(1))).toBe(false);
    expect(fits([HANDLE])).toBe(true);
    expect(fits([HANDLE, ...clips(2)])).toBe(true);
    expect(fits(clips(5), oneClip)).toBe(true);
    // Nothing is known about it, so the person's link stands.
    expect(fits(['Assembly_id_0_copy_0'])).toBe(true);
    expect(fits([])).toBe(true);
  });
});

describe('matchProfile with printer modes', () => {
  const tower: ProfileCandidate = {
    id: 'cat-tower-500-04',
    name: 'Cat Tower 500 0.4 nozzle',
    modelName: 'Cat Tower 500',
    modelKeys: ['Cat Tower 500'],
    variant: '0.4',
    nozzleDiametersMm: [0.4, 0.4],
  };
  const towerCopy: ProfileCandidate = {
    ...tower,
    id: 'cat-tower-500-copy-04',
    name: 'Cat Tower 500 COPY MODE 0.4 nozzle',
    modelKeys: ['Cat Tower 500', 'Cat Tower 500 COPY MODE'],
    mode: 'copy',
  };
  const file = (model: string, idexMode: GcodeAnalysis['idexMode']) => ({
    printer: { ...wandFile.printer, settingsId: null, model, nozzleDiametersMm: [0.4, 0.4] },
    idexMode,
  });

  it('a copy file naming the copy model fits the copy profile of the folded model', () => {
    const copyFile = file('Cat Tower 500 COPY MODE', 'copy');
    expect(matchProfile(copyFile, [tower, towerCopy], null).profileId).toBe(towerCopy.id);
    expect(matchProfile(file('Cat Tower 500', null), [tower, towerCopy], null).profileId).toBe(
      tower.id,
    );
  });

  it('a file of another mode than the profile it came through is a mismatch', () => {
    expect(
      matchProfile(file('Cat Tower 500', 'copy'), [tower, towerCopy], tower.id).mismatch,
    ).not.toBeNull();
    expect(
      matchProfile(file('Cat Tower 500', null), [tower, towerCopy], towerCopy.id).mismatch,
    ).not.toBeNull();
    expect(
      matchProfile(file('Cat Tower 500 COPY MODE', 'copy'), [tower, towerCopy], towerCopy.id)
        .mismatch,
    ).toBeNull();
  });
});
