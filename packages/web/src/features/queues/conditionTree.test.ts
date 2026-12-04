import type { ConditionGroupJson } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import {
  addTo,
  duplicate,
  type EditGroup,
  firstEmpty,
  keyed,
  move,
  moveDown,
  moveUp,
  newLeaf,
  plain,
  remove,
  update,
} from './conditionTree.ts';

// (Sat, Sun and while someone is here) or (Mon–Fri and only Murka).
const WEEKEND: ConditionGroupJson = {
  type: 'group',
  op: 'or',
  not: false,
  children: [
    {
      type: 'group',
      op: 'and',
      not: false,
      children: [
        { type: 'days', not: false, days: [6, 7] },
        { type: 'here', not: false },
      ],
    },
    {
      type: 'group',
      op: 'and',
      not: false,
      children: [
        { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
        { type: 'only', not: false, userIds: ['murka'] },
      ],
    },
  ],
};

/** The tree as short words: groups as `and(…)`/`or(…)`, conditions by kind, `!` for NOT. */
function words(node: EditGroup | EditGroup['children'][number]): string {
  if (node.type !== 'group') return `${node.not ? '!' : ''}${node.type}`;
  return `${node.not ? '!' : ''}${node.op}(${node.children.map(words).join(' ')})`;
}

function keyOf(root: EditGroup, path: number[]): string {
  let node: EditGroup | EditGroup['children'][number] = root;
  for (const index of path) {
    if (node.type !== 'group') throw new Error('not a group');
    const child: EditGroup['children'][number] | undefined = node.children[index];
    if (child === undefined) throw new Error('no such child');
    node = child;
  }
  return node.key;
}

describe('the tree the queue dialog edits (queue condition groups spec)', () => {
  it('gives every node a key and drops the keys on save', () => {
    const root = keyed(WEEKEND);
    expect(new Set([root.key, keyOf(root, [0]), keyOf(root, [0, 1])]).size).toBe(3);
    expect(plain(root)).toEqual(WEEKEND);
  });

  it('adds, changes, duplicates and removes conditions and groups', () => {
    let root = keyed(WEEKEND);
    const second = keyOf(root, [1]);
    root = addTo(root, second, newLeaf('spoolLasts'));
    root = addTo(root, root.key, { ...keyed({ ...WEEKEND, children: [] }), op: 'and' });
    expect(words(root)).toBe('or(and(days here) and(days only spoolLasts) and())');
    root = update(root, keyOf(root, [0, 1]), (node) => ({ ...node, not: true }));
    root = duplicate(root, keyOf(root, [0]));
    expect(words(root)).toBe('or(and(days !here) and(days !here) and(days only spoolLasts) and())');
    expect(keyOf(root, [0])).not.toBe(keyOf(root, [1]));
    expect(keyOf(root, [0, 0])).not.toBe(keyOf(root, [1, 0]));
    root = remove(root, keyOf(root, [1]));
    root = remove(root, keyOf(root, [1, 2]));
    expect(words(root)).toBe('or(and(days !here) and(days only) and())');
  });

  it('up and down move in and out of groups (spec, the four rules)', () => {
    let root = keyed(WEEKEND);
    const here = keyOf(root, [0, 1]);
    // Up on the first child of a group takes it out, above the group.
    root = moveUp(root, keyOf(root, [1, 0]));
    expect(words(root)).toBe('or(and(days here) days and(only))');
    // Up on a line right under a group puts it at the end of that group.
    root = moveUp(root, keyOf(root, [1]));
    expect(words(root)).toBe('or(and(days here days) and(only))');
    // Down on the last child takes it out, below the group.
    root = moveDown(root, keyOf(root, [0, 2]));
    expect(words(root)).toBe('or(and(days here) days and(only))');
    // Down on a line right above a group puts it at the start of that group.
    root = moveDown(root, keyOf(root, [1]));
    expect(words(root)).toBe('or(and(days here) and(days only))');
    // Between two conditions, up and down swap them.
    root = moveUp(root, here);
    expect(words(root)).toBe('or(and(here days) and(days only))');
    // The root's first child stays where it is.
    expect(words(moveUp(root, keyOf(root, [0])))).toBe(words(root));
  });

  it('drags a node before another or to the end of a group, never into itself', () => {
    let root = keyed(WEEKEND);
    const first = keyOf(root, [0]);
    root = move(root, keyOf(root, [1, 1]), { before: keyOf(root, [0, 0]) });
    expect(words(root)).toBe('or(and(only days here) and(days))');
    root = move(root, keyOf(root, [0, 0]), { end: keyOf(root, [1]) });
    expect(words(root)).toBe('or(and(days here) and(days only))');
    expect(words(move(root, first, { end: first }))).toBe(words(root));
    expect(words(move(root, root.key, { before: first }))).toBe(words(root));
  });

  it('finds a condition without a value, so the dialog can mark it', () => {
    let root = keyed(WEEKEND);
    expect(firstEmpty(root)).toBeNull();
    const nobody = newLeaf('someOf');
    root = addTo(root, root.key, nobody);
    expect(firstEmpty(root)).toBe(nobody.key);
    root = addTo(
      update(root, nobody.key, () => ({ ...nobody, userIds: ['barsik'] })),
      root.key,
      newLeaf('window'),
    );
    expect(firstEmpty(root)).not.toBeNull();
  });
});
