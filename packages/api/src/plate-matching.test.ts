import { proposeObjectMap } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { namedParts } from './plate-matching.ts';

describe('namedParts', () => {
  const wand = { id: 'wand', name: 'Wand plug', mergedNames: ['Post plug', 'Cap'] };
  const bell = { id: 'bell', name: 'Bell', mergedNames: ['Jingle'] };

  it('knows an object by the name of a part that was merged', () => {
    const map = proposeObjectMap(['Post plug.stl', 'Bell.stl'], namedParts([wand, bell]), null);
    expect(map.map(({ partId }) => partId)).toEqual(['wand', 'bell']);
  });

  it('leaves a name to the part that has it now, and one of two parts to a person', () => {
    const cap = { id: 'cap', name: 'cap', mergedNames: ['Jingle'] };
    expect(namedParts([wand, bell, cap])).toEqual([
      { id: 'wand', name: 'Wand plug' },
      { id: 'bell', name: 'Bell' },
      { id: 'cap', name: 'cap' },
      { id: 'wand', name: 'Post plug' },
    ]);
  });
});
