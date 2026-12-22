import { describe, expect, it } from 'vitest';
import { type LinkCandidate, linksToSave, nameLikeness, suggestLinks } from './profile-links.ts';

function profile(id: string, name: string, extra: Partial<LinkCandidate> = {}): LinkCandidate {
  return {
    id,
    name,
    printerProfileId: 'luna-0.6',
    material: 'PETG',
    filamentIds: ['7', '9'],
    createdAt: new Date('2026-09-18T10:00:00Z'),
    ...extra,
  };
}

const fresh = profile('new', 'Tabby PETG 15 December', {
  filamentIds: [],
  createdAt: new Date('2026-12-15T10:00:00Z'),
});

describe('how alike two profile names are', () => {
  it.each([
    ['Tabby PETG 15 December', 'Tabby PETG 18 September', 1],
    ['Tabby PETG 0.6 1 липня 2026', '0.6 Tabby PETG 9 червня 2026', 1],
    ['Tabby Matte PETG', 'Tabby PETG', 2 / 3],
    ['Tabby Matte PETG', 'Tabby Silk PETG', 0.5],
    ['Whiskers PETG December', 'Tabby PETG December', 0],
    ['PETG 15.12', 'petg 0.6 nozzle', 1],
    ['PETG 15.12', 'Tabby PETG', 0],
  ])('%s and %s: %d', (a, b, likeness) => {
    expect(nameLikeness(a, b, 'PETG')).toBeCloseTo(likeness);
  });
});

describe('the links proposed for a new profile', () => {
  it('are those of the closest name', () => {
    const matte = profile('matte', 'Tabby Matte PETG', { filamentIds: ['3'] });
    const tabby = profile('tabby', 'Tabby PETG 18 September');
    expect(suggestLinks(fresh, [matte, tabby])).toEqual({
      from: { id: 'tabby', name: 'Tabby PETG 18 September' },
      filamentIds: ['7', '9'],
    });
  });

  it('are the newest profile’s when two are as close', () => {
    const older = profile('older', 'Tabby PETG 18 September');
    const newer = profile('newer', 'Tabby PETG 2 October', {
      createdAt: new Date('2026-10-02T10:00:00Z'),
    });
    expect(suggestLinks(fresh, [older, newer])?.from.id).toBe('newer');
    expect(suggestLinks(fresh, [newer, older])?.from.id).toBe('newer');
  });

  it('come only from linked profiles of the same printer profile and material', () => {
    expect(
      suggestLinks(fresh, [
        fresh,
        profile('unlinked', 'Tabby PETG', { filamentIds: [] }),
        profile('other-printer', 'Tabby PETG', { printerProfileId: 'mittens-0.4' }),
        profile('other-material', 'Tabby PETG', { material: 'PLA' }),
        profile('other-maker', 'Whiskers PETG'),
      ]),
    ).toBeNull();
    expect(suggestLinks(fresh, [profile('case', 'tabby', { material: ' petg ' })])?.from.id).toBe(
      'case',
    );
  });
});

describe('what saving the link of a new profile links', () => {
  it.each([
    ['1', ['1', '2'], ['1', '2']],
    ['3', ['1', '2'], ['3']],
    ['1', null, ['1']],
    [null, ['1', '2'], []],
  ])('%s loaded, %j proposed: %j', (loaded, proposed, linked) => {
    expect(linksToSave(loaded, proposed === null ? null : { filamentIds: proposed })).toEqual(
      linked,
    );
  });
});
