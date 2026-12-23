import { describe, expect, it } from 'vitest';
import { matchNames, numberWritten } from './names.ts';

const match = (words: string, items: string[], names: string[] = []) =>
  matchNames({ words, names }, items, (name) => name);

describe('matchNames', () => {
  it('takes the exact name before longer ones that hold it', () => {
    expect(match('tiger', ['Tiger two', 'Tiger', 'Luna'])).toEqual({ kind: 'one', item: 'Tiger' });
  });

  it('finds a name by a word in another form', () => {
    expect(match('handles', ['Handle', 'Feather clip'])).toEqual({ kind: 'one', item: 'Handle' });
    expect(match('держаків', ['Держак', 'Кліпса'])).toEqual({ kind: 'one', item: 'Держак' });
    expect(match('ручок', ['Ручка', 'Рушник'])).toEqual({ kind: 'one', item: 'Ручка' });
  });

  it('does not take a word that only starts the same', () => {
    expect(match('tiger', ['Tight fit']).kind).toBe('none');
    expect(match('кіт', ['Кішка']).kind).toBe('none');
  });

  it('prefers a name the words cover whole', () => {
    expect(match('handles', ['Handle small', 'Handle'])).toEqual({ kind: 'one', item: 'Handle' });
  });

  it('asks when several names fit, whatever the model picked, its pick first', () => {
    expect(match('clip', ['Clip left', 'Clip right'], ['Clip right'])).toEqual({
      kind: 'several',
      items: ['Clip right', 'Clip left'],
    });
  });

  it('asks about two things of the same name', () => {
    expect(match('Luna', ['Luna', 'luna'])).toEqual({ kind: 'several', items: ['Luna', 'luna'] });
  });

  it('takes the name a model offers when the words fit none', () => {
    expect(match('тигр', ['Tiger', 'Luna'], ['Tiger'])).toEqual({ kind: 'one', item: 'Tiger' });
    expect(match('cats', ['Tiger', 'Luna', 'Mia'], ['Luna', 'Tiger'])).toEqual({
      kind: 'several',
      items: ['Luna', 'Tiger'],
    });
  });

  it('never takes a name the farm does not have, and offers the closest six', () => {
    const items = ['Clip 1', 'Clip 2', 'Clip 3', 'Clip 4', 'Clip 5', 'Clip 6', 'Clip 7', 'Ball'];
    expect(match('clip 9', items, ['Clip 9'])).toEqual({
      kind: 'none',
      closest: items.slice(0, 6),
    });
    expect(match('spaceship', items)).toEqual({ kind: 'none', closest: [] });
  });

  it('finds nothing in no words', () => {
    expect(match(' ', ['Tiger'])).toEqual({ kind: 'none', closest: [] });
  });
});

describe('numberWritten', () => {
  it('says whether a person wrote the number in digits', () => {
    expect(numberWritten('30 handles', 30)).toBe(true);
    expect(numberWritten('1 200 handles', 1200)).toBe(true);
    expect(numberWritten('a couple dozen handles', 24)).toBe(false);
    expect(numberWritten('130 handles', 30)).toBe(false);
    expect(numberWritten('x4 handles', 4)).toBe(true);
  });
});
