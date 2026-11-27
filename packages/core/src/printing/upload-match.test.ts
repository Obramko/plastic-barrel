import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGcodeReader, type GcodeAnalysis } from './gcode-read.ts';
import {
  autoVersionFits,
  matchPlate,
  matchProfile,
  type ProfileCandidate,
  plateBaseName,
  proposeObjectMap,
  sameObjectBases,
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

  it('"Wand handles x4 v3" matches the plate "Wand handles x4"', () => {
    expect(plateBaseName('Wand handles x4 v3.gcode')).toBe('Wand handles x4');
    expect(plateBaseName('Wand handles x4_v12.GCODE')).toBe('Wand handles x4');
    expect(plateBaseName('Wand handles x4-v2')).toBe('Wand handles x4');
    expect(plateBaseName('Laser mouse #2 "ears" 50%.gcode')).toBe('Laser mouse #2 "ears" 50%');
    const plates = [
      {
        id: 'wand-handles',
        name: 'Wand handles x4',
        printerProfileId: catTower.id,
        archived: false,
      },
      { id: 'old-wand', name: 'wand handles x4 ', printerProfileId: catTower.id, archived: true },
      {
        id: 'mini-wand',
        name: 'Wand handles x4',
        printerProfileId: kittenMini.id,
        archived: false,
      },
    ];
    expect(matchPlate(plateBaseName('wand handles X4 v3.gcode'), plates, catTower.id)).toBe(
      'wand-handles',
    );
    expect(matchPlate('Wand handles x4', plates, kittenMini.id)).toBe('mini-wand');
    expect(matchPlate('Wand handles x4', plates, null)).toBeNull();
    expect(matchPlate('Feather clips', plates, catTower.id)).toBeNull();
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

describe('a plate found by the file of its newest version', () => {
  const plates = [
    { id: 'plate-1', name: 'Cat wand – Wand handle x4', printerProfileId: 'p', archived: false },
    { id: 'plate-2', name: 'handles-x4', printerProfileId: 'q', archived: false },
  ];
  const files = new Map([
    ['plate-1', 'wand-handles-x4.gcode'],
    ['plate-2', 'wand-handles-x4.gcode'],
  ]);

  it('matches within the profile', () => {
    expect(matchPlate('wand-handles-x4', plates, 'p', files)).toBe('plate-1');
    expect(matchPlate('wand-handles-x4', plates, 'q', files)).toBe('plate-2');
  });

  it('prefers a plate named like the file', () => {
    const named = [
      ...plates,
      { id: 'plate-3', name: 'wand-handles-x4', printerProfileId: 'p', archived: false },
    ];
    expect(matchPlate('wand-handles-x4', named, 'p', files)).toBe('plate-3');
  });

  it('finds nothing when two plates came from a file of this name', () => {
    const twins = [
      { id: 'one', name: 'Wand handles', printerProfileId: 'p', archived: false },
      { id: 'two', name: 'Spare handles', printerProfileId: 'p', archived: false },
    ];
    const same = new Map([
      ['one', 'handles.gcode'],
      ['two', 'handles.gcode'],
    ]);
    expect(matchPlate('handles', twins, 'p', same)).toBeNull();
  });

  it('finds nothing when two plates have this name', () => {
    const twins = [
      { id: 'one', name: 'handles', printerProfileId: 'p', archived: false },
      { id: 'two', name: 'Handles', printerProfileId: 'p', archived: false },
    ];
    expect(matchPlate('handles', twins, 'p')).toBeNull();
  });

  it('does not fall back on a file when the name is ambiguous', () => {
    const twins = [
      { id: 'one', name: 'handles', printerProfileId: 'p', archived: false },
      { id: 'two', name: 'Handles', printerProfileId: 'p', archived: false },
      { id: 'three', name: 'Wand handle x4', printerProfileId: 'p', archived: false },
    ];
    expect(matchPlate('handles', twins, 'p', new Map([['three', 'handles.gcode']]))).toBeNull();
  });

  it('leaves an archived plate out', () => {
    const archived = plates.map((plate) => ({ ...plate, archived: true }));
    expect(matchPlate('wand-handles-x4', archived, 'p', files)).toBeNull();
  });
});

describe('objects compared by their base names', () => {
  it('a slicer project’s names fit the gcode’s, in any order', () => {
    expect(
      sameObjectBases(['handle.stl', 'Handle.stl', 'bell.stl'], ['handle_1', 'bell_1', 'handle_2']),
    ).toBe(true);
  });

  it('another count or another object does not fit', () => {
    expect(sameObjectBases(['handle.stl'], ['handle_1', 'handle_2'])).toBe(false);
    expect(sameObjectBases(['handle.stl', 'tail.stl'], ['handle_1', 'bell_1'])).toBe(false);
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
