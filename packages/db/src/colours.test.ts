import { rectangleBed, type SpoolmanFilament } from '@plastic-barrel/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CatalogRuleError } from './catalog-errors.ts';
import { ColourRepository, FilamentProfileInUseError } from './colours.ts';
import { PartRepository } from './parts.ts';
import { PlateRepository } from './plates.ts';
import { PrinterModelRepository } from './printer-models.ts';
import {
  createTestDatabase,
  createTestFiles,
  type TestDatabase,
  type TestFiles,
} from './test-db.ts';

let test: TestDatabase;
let storage: TestFiles;
let colours: ColourRepository;
let luna: string;
let mittens: string;

const single = (id: string): SpoolmanFilament => ({
  id,
  name: `Cat PLA ${id}`,
  vendor: 'Whisker Works',
  material: 'PLA',
  colourHex: '#111111',
  multiColourHexes: null,
  multiColourKind: null,
});
const coextruded = (id: string): SpoolmanFilament => ({
  ...single(id),
  colourHex: null,
  multiColourHexes: ['#000000', '#ff8800'],
  multiColourKind: 'coaxial',
});
const FILAMENTS = new Map(
  [single('1'), single('2'), single('3'), coextruded('9')].map((f) => [f.id, f]),
);

beforeAll(async () => {
  test = await createTestDatabase();
  storage = await createTestFiles(test.db);
  colours = new ColourRepository(test.db);
  const models = new PrinterModelRepository(test.db, storage.files);
  const bed = { polygon: rectangleBed(220, 220), exclude: [], maxHeight: 250 };
  const model = await models.createModel({ vendor: 'Whisker Works', name: 'Cat 220', bed });
  luna = (await models.createProfile({ modelId: model.id, name: 'Luna 0.4' })).id;
  mittens = (await models.createProfile({ modelId: model.id, name: 'Mittens 0.6' })).id;
});

afterAll(async () => {
  await storage?.remove();
  await test?.drop();
});

async function codeOf(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CatalogRuleError) return error.code;
    throw error;
  }
  return undefined;
}

describe('named colours', () => {
  it('keeps other names trimmed, without empty entries or repeats', async () => {
    const soot = await colours.createNamed({
      name: 'Soot',
      hex: null,
      otherNames: [' сажа ', '', 'Сажа', 'suie', 'soot'],
    });
    expect(soot.otherNames).toEqual(['сажа', 'suie']);
    expect((await colours.listNamed()).find((c) => c.id === soot.id)?.otherNames).toEqual([
      'сажа',
      'suie',
    ]);
  });

  it('lets a word point at one colour only, as a name or another name', async () => {
    const ink = await colours.createNamed({ name: 'Ink', hex: null, otherNames: ['чорнило'] });
    const ginger = await colours.createNamed({ name: 'Ginger', hex: null });
    expect(await codeOf(colours.createNamed({ name: 'ЧОРНИЛО', hex: null }))).toBe('name_taken');
    expect(await codeOf(colours.renameNamed(ginger.id, { otherNames: ['ink'] }))).toBe(
      'name_taken',
    );
    expect(await codeOf(colours.renameNamed(ginger.id, { name: 'Чорнило' }))).toBe('name_taken');
    expect(
      await codeOf(colours.createNamed({ name: 'Marmalade', hex: null, otherNames: ['GINGER'] })),
    ).toBe('name_taken');
    const kept = await colours.renameNamed(ink.id, { otherNames: ['чорнило', 'tinte'] });
    expect(kept.otherNames).toEqual(['чорнило', 'tinte']);
    const gingerWords = await colours.renameNamed(ginger.id, { otherNames: ['рудий'] });
    expect(gingerWords).toMatchObject({ name: 'Ginger', otherNames: ['рудий'] });
  });

  it('creates, renames and lists named colours, unique by name without regard to case', async () => {
    const black = await colours.createNamed({ name: 'black', hex: '#000000' });
    expect(black).toEqual({
      id: expect.any(String),
      name: 'black',
      hex: '#000000',
      otherNames: [],
      filamentIds: [],
      deleted: false,
    });
    expect(await codeOf(colours.createNamed({ name: 'Black', hex: null }))).toBe('name_taken');
    const renamed = await colours.renameNamed(black.id, { name: 'jet black', hex: null });
    expect(renamed).toMatchObject({ name: 'jet black', hex: null });
    expect((await colours.listNamed()).map((colour) => colour.name)).toContain('jet black');
  });

  it('a filament belongs to at most one named colour', async () => {
    const black = await colours.createNamed({ name: 'midnight', hex: '#000000' });
    const pink = await colours.createNamed({ name: 'pink', hex: '#ff88aa' });
    await colours.linkFilament('1', black.id, FILAMENTS);
    await colours.linkFilament('1', pink.id, FILAMENTS);
    const named = await colours.namedFilaments();
    expect(named.get(pink.id)).toEqual(['1']);
    expect(named.get(black.id) ?? []).toEqual([]);
    await colours.unlinkFilament('1', pink.id);
    expect((await colours.namedFilaments()).get(pink.id) ?? []).toEqual([]);
  });

  it('a named colour of single colours refuses a coextruded filament', async () => {
    const grey = await colours.createNamed({ name: 'grey', hex: '#888888' });
    await colours.linkFilament('2', grey.id, FILAMENTS);
    expect(await codeOf(colours.linkFilament('9', grey.id, FILAMENTS))).toBe('mixed_combination');
    const tabby = await colours.createNamed({ name: 'tabby', hex: null });
    await colours.linkFilament('9', tabby.id, FILAMENTS);
    expect(await codeOf(colours.linkFilament('3', tabby.id, FILAMENTS))).toBe('mixed_combination');
  });

  it('deletes a named colour and its links', async () => {
    const spare = await colours.createNamed({ name: 'spare', hex: null });
    await colours.linkFilament('3', spare.id, FILAMENTS);
    await colours.deleteNamed(spare.id);
    expect((await colours.listNamed()).map((colour) => colour.id)).not.toContain(spare.id);
    expect(await codeOf(colours.deleteNamed(spare.id))).toBe('not_found');
  });
});

describe('filament profiles', () => {
  it('creating the same profile twice returns one', async () => {
    const first = await colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: 'PLA',
    });
    expect(first).toEqual({
      id: expect.any(String),
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: 'PLA',
      filamentIds: [],
    });
    const again = await colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: luna,
      material: ' pla ',
    });
    expect(again.id).toBe(first.id);
  });

  it('the same preset name on two printer profiles makes two profiles', async () => {
    const onMittens = await colours.createProfile({
      name: 'Cat PLA Basic',
      printerProfileId: mittens,
      material: 'PLA',
    });
    const onLuna = (await colours.listProfiles({ printerProfileId: luna }))[0];
    expect(onMittens.id).not.toBe(onLuna?.id);
  });

  it('a known profile with another material is refused material_mismatch', async () => {
    expect(
      await codeOf(
        colours.createProfile({ name: 'Cat PLA Basic', printerProfileId: luna, material: 'PETG' }),
      ),
    ).toBe('material_mismatch');
  });

  it('refuses a printer profile that does not exist', async () => {
    expect(
      await codeOf(
        colours.createProfile({
          name: 'Ghost PLA',
          printerProfileId: '00000000-0000-4000-8000-000000000000',
          material: 'PLA',
        }),
      ),
    ).toBe('unknown_printer_profile');
  });

  it('the profile list filters by printer profile', async () => {
    await colours.createProfile({
      name: 'Cat PETG Tough',
      printerProfileId: luna,
      material: 'PETG',
    });
    const onLuna = await colours.listProfiles({ printerProfileId: luna });
    expect(onLuna.map((profile) => profile.name)).toEqual(['Cat PETG Tough', 'Cat PLA Basic']);
    expect((await colours.listProfiles({ printerProfileId: mittens })).map((p) => p.name)).toEqual([
      'Cat PLA Basic',
    ]);
    expect(
      (await colours.listProfiles({ printerProfileId: luna, material: 'petg' })).map((p) => p.name),
    ).toEqual(['Cat PETG Tough']);
    expect(
      (await colours.listProfiles({ search: 'tough' })).map((profile) => profile.name),
    ).toEqual(['Cat PETG Tough']);
  });

  it('three filaments link in one call', async () => {
    const profile = await colours.createProfile({
      name: 'Cat PLA Matte',
      printerProfileId: luna,
      material: 'PLA',
    });
    const linked = await colours.linkProfile(profile.id, ['1', '2', '3']);
    expect(linked.filamentIds).toEqual(['1', '2', '3']);
    expect((await colours.linkProfile(profile.id, ['2'])).filamentIds).toEqual(['1', '2', '3']);
    const unlinked = await colours.unlinkProfile(profile.id, '2');
    expect(unlinked.filamentIds).toEqual(['1', '3']);
    expect((await colours.profileLinks()).get(profile.id)).toEqual(['1', '3']);
  });

  it('proposes the links of the closest profile until one filament is linked', async () => {
    const add = (name: string) =>
      colours.createProfile({ name, printerProfileId: luna, material: 'TPU' });
    const september = await add('Tabby TPU 18 September');
    const december = await add('Tabby TPU 15 December');
    expect((await colours.linkSuggestions()).has(december.id)).toBe(false);
    await colours.linkProfile(september.id, ['7', '9']);
    const suggestions = await colours.linkSuggestions();
    expect(suggestions.get(december.id)).toEqual({
      from: { id: september.id, name: 'Tabby TPU 18 September' },
      filamentIds: ['7', '9'],
    });
    expect(suggestions.has(september.id)).toBe(false);
    await colours.linkProfile(december.id, ['7']);
    expect((await colours.linkSuggestions()).has(december.id)).toBe(false);
    await colours.deleteProfile(september.id);
    await colours.deleteProfile(december.id);
  });

  it('deletes a profile nothing uses, with its filament links', async () => {
    const spare = await colours.createProfile({
      name: 'Cat PLA Spare',
      printerProfileId: luna,
      material: 'PLA',
    });
    await colours.linkProfile(spare.id, ['1', '2']);
    await colours.deleteProfile(spare.id);
    expect(await colours.getProfile(spare.id)).toBeNull();
    expect((await colours.profileLinks()).has(spare.id)).toBe(false);
    expect(await codeOf(colours.deleteProfile(spare.id))).toBe('not_found');
  });

  it('refuses a profile that plate versions use, and says which plates', async () => {
    const parts = new PartRepository(test.db, storage.files);
    const plates = new PlateRepository(test.db);
    const handle = await parts.create('Delete test handle');
    const used = await colours.createProfile({
      name: 'Cat PLA Black',
      printerProfileId: luna,
      material: 'PLA',
    });
    const plate = await plates.create({
      name: 'Wand handles x2',
      printerProfileId: luna,
      requiredTags: [],
    });
    for (let i = 0; i < 2; i += 1) {
      await plates.addVersion(plate.id, {
        yields: { [handle.id]: 2 },
        slots: [{ slot: 0, filamentProfileId: used.id, grams: 10 }],
      });
    }
    const error = await colours.deleteProfile(used.id).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FilamentProfileInUseError);
    expect(error).toMatchObject({
      code: 'in_use',
      usage: { plateVersions: 2, plates: [{ id: plate.id, name: 'Wand handles x2' }] },
    });
    expect(await colours.getProfile(used.id)).not.toBeNull();
  });
});
