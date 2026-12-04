import { describe, expect, it } from 'vitest';
import { addPick, applyPicks, numbersText, proposalPicks, removePick } from './objectGroups.ts';

/** Six objects the slicer named by a number only: three wand handles, then three feather clips. */
const SIX = ['object_1', 'object_2', 'object_3', 'object_4', 'object_5', 'object_6'].map(
  (name) => ({ name }),
);

describe('rows of objects with picks', () => {
  it('without picks the rows are the name groups, each with its numbers on the bed', () => {
    const rows = applyPicks(
      [{ name: 'handle_1' }, { name: 'handle_2' }, { name: 'purge_tower' }],
      [],
    );
    expect(rows).toEqual([
      {
        key: 'handle',
        label: 'handle_1 … handle_2',
        names: ['handle_1', 'handle_2'],
        numbers: [1, 2],
        picked: false,
      },
      {
        key: 'purge tower',
        label: 'purge_tower',
        names: ['purge_tower'],
        numbers: [3],
        picked: false,
      },
    ]);
  });

  it('a pick takes its objects out of their name row, in file order', () => {
    const picks = addPick([], ['object_4', 'object_6', 'object_5']);
    expect(applyPicks(SIX, picks)).toEqual([
      {
        key: 'object',
        label: 'object_1 … object_3',
        names: ['object_1', 'object_2', 'object_3'],
        numbers: [1, 2, 3],
        picked: false,
      },
      {
        key: 'pick:object_4',
        label: 'object_4 … object_6',
        names: ['object_4', 'object_5', 'object_6'],
        numbers: [4, 5, 6],
        picked: true,
      },
    ]);
  });

  it('a name row left empty goes away', () => {
    const rows = applyPicks([{ name: 'handle_1' }, { name: 'clip_1' }], addPick([], ['clip_1']));
    expect(rows.map((row) => row.key)).toEqual(['handle', 'pick:clip_1']);
  });

  it('picking an object again moves it from its earlier pick', () => {
    const first = addPick([], ['object_4', 'object_5']);
    const second = addPick(first, ['object_5', 'object_6']);
    expect(second).toEqual([
      { key: 'pick:object_4', names: ['object_4'] },
      { key: 'pick:object_5', names: ['object_5', 'object_6'] },
    ]);
  });

  it('putting a pick back returns its objects to their name row', () => {
    const picks = removePick(addPick([], ['object_4', 'object_5']), 'pick:object_4');
    expect(picks).toEqual([]);
    expect(applyPicks(SIX, picks).map((row) => row.numbers)).toEqual([[1, 2, 3, 4, 5, 6]]);
  });
});

describe('picks from the proposal', () => {
  it('splits a name row whose objects the previous version gave to different parts', () => {
    const handle = '00000000-0000-4000-8000-0000000000a1';
    const clip = '00000000-0000-4000-8000-0000000000a2';
    const objectMap = SIX.map(({ name }, index) => ({
      object: name,
      partId: index < 3 ? handle : clip,
      newPartName: null,
    }));
    expect(proposalPicks(SIX, objectMap)).toEqual([
      { key: 'pick:object_4', names: ['object_4', 'object_5', 'object_6'] },
    ]);
  });

  it('keeps a row whose objects all go to one part, or to new parts by name', () => {
    const objectMap = SIX.map(({ name }, index) => ({
      object: name,
      partId: null,
      newPartName: index < 3 ? 'Wand handle' : 'wand handle',
    }));
    expect(proposalPicks(SIX, objectMap)).toEqual([]);
    expect(proposalPicks(SIX, [])).toEqual([]);
  });
});

describe('numbers as text', () => {
  it('joins runs into ranges', () => {
    expect(numbersText([1, 2, 3, 5, 7, 8])).toBe('1–3, 5, 7–8');
    expect(numbersText([4])).toBe('4');
  });
});
