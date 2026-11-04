import { describe, expect, it } from 'vitest';
import { makerAndMaterial } from './bits.tsx';

describe('makerAndMaterial', () => {
  it('names the maker and the material of a filament', () => {
    expect(makerAndMaterial({ vendor: 'Furball', material: 'PLA' })).toBe('Furball · PLA');
  });

  it('gives the material alone when Spoolman knows no maker', () => {
    expect(makerAndMaterial({ vendor: null, material: 'PETG' })).toBe('PETG');
    expect(makerAndMaterial({ vendor: ' ', material: 'PETG' })).toBe('PETG');
  });
});
