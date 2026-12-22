import { describe, expect, it } from 'vitest';
import { filamentFit, type HeldFilament, type SlotProfile, sameMaterial } from './filament-fit.ts';

describe('whether two materials are the same', () => {
  it.each([
    ['PLA', 'PLA+', true],
    ['PLA', 'PLA-CF', true],
    ['Silk PLA', 'PLA', true],
    ['PLA Matte', 'PLA Silk', true],
    [' petg ', 'PETG', true],
    ['PETG', 'PET', false],
    ['PLA', 'PETG', false],
    ['PLA-CF', 'PETG-CF', false],
    ['ABS', 'ASA', false],
  ])('%s and %s: %s', (a, b, same) => {
    expect(sameMaterial(a, b)).toBe(same);
    expect(sameMaterial(b, a)).toBe(same);
  });
});

describe('a filament against the profile of a slot', () => {
  const MATERIALS: Record<string, string> = {
    black: 'PETG',
    orange: 'PETG',
    white: 'PETG',
    grey: 'PLA',
    odd: 'PLA',
    pctg: 'PCTG',
    pctgBlue: 'PCTG',
  };
  const materialOf = (id: string) => MATERIALS[id] ?? null;
  const slot = (compatibleFilamentIds: string[] | null, material = 'PETG'): SlotProfile => ({
    filamentProfileId: 'tabby',
    compatibleFilamentIds,
    material,
  });
  const spool = (id: string): HeldFilament => ({
    profileId: null,
    filamentIds: [id],
    materials: [MATERIALS[id] ?? ''],
  });
  const entry = (
    profileId: string,
    material: string,
    filamentIds: string[] = [],
  ): HeldFilament => ({ profileId, filamentIds, materials: [material] });
  const linked = slot(['black', 'orange']);

  it.each<[string, SlotProfile, HeldFilament, string]>([
    ['a linked one', linked, spool('black'), 'fits'],
    ['one of the same material', linked, spool('white'), 'confirm'],
    ['one of another material', linked, spool('grey'), 'other_material'],
    ['a linked one of another material', slot(['odd']), spool('odd'), 'fits'],
    ['one with the material of a linked one', slot(['pctg']), spool('pctgBlue'), 'confirm'],
    ['the same material, no links', slot(null), spool('white'), 'confirm'],
    ['another material, no links', slot(null), spool('grey'), 'other_material'],
    ['one without a material', linked, entry('x', ' '), 'confirm'],
    ['a profile without a material', slot(['black'], ''), spool('grey'), 'confirm'],
    ['a list with the profile', linked, entry('tabby', 'PETG', ['black']), 'fits'],
    ['a list with the profile, no links', slot(null), entry('tabby', 'PETG'), 'fits'],
    ['a list that shares a filament', linked, entry('other', 'PETG', ['orange']), 'fits'],
    ['a list with the same material', linked, entry('whiskers', 'PETG', ['white']), 'confirm'],
    ['a list with another material', linked, entry('cat', 'PLA', ['grey']), 'other_material'],
  ])('%s', (_name, wanted, held, fit) => {
    expect(filamentFit(wanted, held, materialOf)).toBe(fit);
  });
});
