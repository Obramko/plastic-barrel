import { describe, expect, it } from 'vitest';
import { foldText, matchOf, otherLayout, searchWords } from './text.ts';

describe('foldText', () => {
  it('sets aside case, kinds of apostrophe, the multiplication sign and ґ', () => {
    expect(foldText('Вудочка з ПІР’ЯМ ×4')).toBe("вудочка з пір'ям x4");
    expect(foldText('Ґудзик')).toBe('гудзик');
    // The first "х" is Cyrillic, as a person writes "×4" without leaving the Ukrainian layout.
    expect(foldText('Кришка х4')).toBe(foldText('кришка x4'));
    expect(foldText('  Cat   wand ')).toBe('cat wand');
  });
});

describe('searchWords', () => {
  it('splits at spaces and keeps each word once', () => {
    expect(searchWords(' Mouse  lid mouse ')).toEqual(['mouse', 'lid']);
    expect(searchWords('   ')).toEqual([]);
  });
});

describe('otherLayout', () => {
  it('reads the same keys on the other layout', () => {
    expect(otherLayout('ьщгіу')).toBe('mouse');
    expect(otherLayout('rsn')).toBe('кіт');
    expect(otherLayout('Vbirf 220')).toBe('мишка 220');
  });

  it('has nothing to offer without letters or with letters of both', () => {
    expect(otherLayout('кіт cat')).toBeNull();
    expect(otherLayout('220')).toBeNull();
  });
});

describe('matchOf', () => {
  it('takes words in any order and case', () => {
    expect(matchOf('lid mouse', 'Laser mouse: lid ×9')).toBe('word');
    expect(matchOf('las', 'Laser mouse')).toBe('start');
    expect(matchOf('МИШ', 'Лазерна мишка')).toBe('word');
    expect(matchOf('ouse', 'Laser mouse')).toBe('inside');
    expect(matchOf('dog', 'Laser mouse')).toBeNull();
    expect(matchOf('mouse dog', 'Laser mouse')).toBeNull();
    expect(matchOf(' ', 'Laser mouse')).toBeNull();
  });

  it('starts a word after anything that is not a letter or a digit', () => {
    expect(matchOf('lid', 'Mouse-lid')).toBe('word');
    expect(matchOf('lid', 'Mouselid')).toBe('inside');
  });

  it('lets a second text help, never match alone', () => {
    expect(matchOf('manual mouse', 'Manual', 'Mouse')).toBe('word');
    expect(matchOf('mouse', 'Manual', 'Mouse')).toBeNull();
  });
});
