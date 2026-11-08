import { describeBed } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  defaultVariant,
  ORCA_DEFAULT_AREA,
  OrcaFormatError,
  type OrcaJson,
  parseJson,
  parseModel,
  parsePoints,
  parseVendorIndex,
  presetFrom,
  resolveChain,
  sameBed,
} from './parse.ts';
import { FIXTURE, orcaFixture } from './testing.ts';

const files = orcaFixture();

function read(path: string): OrcaJson {
  const bytes = files.get(path);
  if (bytes === undefined) throw new Error(`no fixture ${path}`);
  return parseJson(bytes, path);
}

/** Resolves a preset of a fixture vendor the way the source does: by name through the index. */
async function preset(vendor: string, name: string) {
  const index = parseVendorIndex(read(`${vendor}.json`));
  const load = async (presetName: string) => {
    const entry = index.presets.find((candidate) => candidate.name === presetName);
    return entry === undefined ? null : read(`${vendor}/${entry.subPath}`);
  };
  const { values, chain } = await resolveChain(name, load);
  return presetFrom(values, chain);
}

describe('vendor index and model files', () => {
  it('reads the model and preset lists of a vendor', () => {
    const index = parseVendorIndex(read(`${FIXTURE.VENDOR}.json`));
    expect(index.name).toBe(FIXTURE.VENDOR);
    expect(index.version).toBe('01.02.00.03');
    expect(index.models.map((model) => model.name)).toEqual([
      FIXTURE.MITTENS,
      FIXTURE.TABBY,
      FIXTURE.HAIRBALL,
    ]);
    expect(index.presets[0]).toEqual({
      name: 'fdm_machine_common',
      subPath: 'machine/fdm_machine_common.json',
    });
  });

  it('reads nozzle variants separated by semicolons, with spaces', () => {
    const model = parseModel(read(`${FIXTURE.VENDOR}/machine/${FIXTURE.MITTENS}.json`), 'x');
    expect(model).toEqual({
      name: FIXTURE.MITTENS,
      technology: 'fff',
      variants: ['0.4', '0.6', '0.8'],
      modelId: 'Whiskers-Mittens-220',
    });
  });

  it('tells a pellet printer apart', () => {
    const model = parseModel(read(`${FIXTURE.VENDOR}/machine/${FIXTURE.HAIRBALL}.json`), 'x');
    expect(model.technology).toBe('fgf');
    expect(model.modelId).toBeNull();
  });

  it('refuses a file that is not a JSON object', () => {
    expect(() => parseJson(new TextEncoder().encode('[1]'), 'list.json')).toThrow(OrcaFormatError);
    expect(() => parseJson(new TextEncoder().encode('{'), 'broken.json')).toThrow(OrcaFormatError);
  });
});

describe('presets', () => {
  it('takes the bed from a base the preset inherits', async () => {
    const mittens = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.4 nozzle`);
    expect(mittens).toMatchObject({
      model: FIXTURE.MITTENS,
      variant: '0.4',
      nozzleDiameters: [0.4],
      nozzleType: 'brass',
      gcodeFlavor: 'klipper',
      settingId: 'WWM220-04',
      chain: [`${FIXTURE.MITTENS} 0.4 nozzle`, 'fdm_whiskers_common', 'fdm_machine_common'],
    });
    expect(mittens.bed).toEqual({
      polygon: [
        [0, 0],
        [220, 0],
        [220, 220],
        [0, 220],
      ],
      exclude: [],
      maxHeight: 250,
    });
  });

  it('reads an area written as one comma string like an array', async () => {
    const four = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.4 nozzle`);
    const six = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.6 nozzle`);
    expect(sameBed(four.bed, six.bed)).toBe(true);
  });

  it('keeps what a nozzle variant changes about the bed', async () => {
    const eight = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.8 nozzle`);
    expect(eight).toMatchObject({
      model: FIXTURE.MITTENS,
      variant: '0.8',
      nozzleType: 'hardened_steel',
    });
    expect(eight.bed.maxHeight).toBe(240);
    expect(eight.bed.exclude).toHaveLength(4);
  });

  it('reads the thumbnails of a preset in Orca’s form', async () => {
    const four = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.4 nozzle`);
    expect(four.thumbnails).toBe('380x380/COLPIC,210x210/COLPIC');
    // A list written as one string, with a space after the comma, is cleaned up.
    const six = await preset(FIXTURE.VENDOR, `${FIXTURE.MITTENS} 0.6 nozzle`);
    expect(six.thumbnails).toBe('300x300/PNG,32x32/PNG');
  });

  it('leaves the thumbnails out when a preset has none or they are unusable', async () => {
    const tabby = await preset(FIXTURE.VENDOR, `${FIXTURE.TABBY} 0.4 nozzle`);
    expect(tabby.thumbnails).toBeNull();
    const hairball = await preset(FIXTURE.VENDOR, `${FIXTURE.HAIRBALL} 1.0 nozzle`);
    expect(hairball.thumbnails).toBeNull();
  });

  it('reads a round delta bed and drops the "0x0" that means no excluded area', async () => {
    const tabby = await preset(FIXTURE.VENDOR, `${FIXTURE.TABBY} 0.4 nozzle`);
    expect(tabby.bed.exclude).toEqual([]);
    expect(tabby.bed.maxHeight).toBe(300);
    const bed = describeBed(tabby.bed.polygon);
    expect(bed.shape).toBe('circle');
    expect(bed.originX).toBeCloseTo(-90);
    expect(tabby.gcodeFlavor).toBe('marlin');
  });

  it('falls back to Orca’s defaults when no file in the chain sets the bed', async () => {
    const hairball = await preset(FIXTURE.VENDOR, `${FIXTURE.HAIRBALL} 1.0 nozzle`);
    expect(hairball.bed).toEqual({ polygon: ORCA_DEFAULT_AREA, exclude: [], maxHeight: 100 });
  });

  it('refuses a chain with a cycle or a missing parent', async () => {
    await expect(preset(FIXTURE.OTHER, `${FIXTURE.BISCUIT} 0.4 nozzle`)).rejects.toThrow(/cycle/);
    await expect(preset(FIXTURE.OTHER, `${FIXTURE.BISCUIT} 0.6 nozzle`)).rejects.toThrow(
      /missing "a base nobody wrote"/,
    );
    await expect(preset(FIXTURE.OTHER, 'nobody')).rejects.toThrow(/no preset/);
  });
});

describe('small readers', () => {
  it('reads points with negative and decimal coordinates', () => {
    expect(parsePoints(['-90.5x-90', '90x0.25'], 'area')).toEqual([
      [-90.5, -90],
      [90, 0.25],
    ]);
    expect(parsePoints(undefined, 'area')).toEqual([]);
    // Round beds computed by a script carry floating-point noise in exponent form.
    expect(parsePoints(['1.1328e-14x185', '-3E+2x0'], 'area')).toEqual([
      [1.1328e-14, 185],
      [-300, 0],
    ]);
    expect(() => parsePoints(['20 by 0'], 'area')).toThrow(OrcaFormatError);
  });

  it('picks the 0.4 nozzle as the model’s default variant, else the first', () => {
    expect(defaultVariant(['0.2', '0.4', '0.6'])).toBe('0.4');
    expect(defaultVariant(['0.6', '0.8HF'])).toBe('0.6');
    expect(defaultVariant([])).toBeNull();
  });
});
