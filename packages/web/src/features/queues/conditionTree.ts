/**
 * The tree of a queue's conditions as the queue dialog edits it (queue condition groups spec): the
 * API's tree with a key on every node for drag and drop and focus, dropped again on save. Every
 * change gives a new root.
 */
import type {
  ConditionGroupJson,
  ConditionKind,
  ConditionLeafJson,
  ConditionNodeJson,
} from '@plastic-barrel/core';

export type EditLeaf = ConditionLeafJson & { key: string };

export interface EditGroup {
  key: string;
  type: 'group';
  op: 'and' | 'or';
  not: boolean;
  children: EditNode[];
}

export type EditNode = EditGroup | EditLeaf;

let lastKey = 0;
const nextKey = () => {
  lastKey += 1;
  return `c${lastKey}`;
};

/** The tree with a fresh key on every node. */
export function keyed(node: ConditionGroupJson): EditGroup;
export function keyed(node: ConditionNodeJson): EditNode;
export function keyed(node: ConditionNodeJson): EditNode {
  if (node.type === 'group') {
    return { ...node, key: nextKey(), children: node.children.map((child) => keyed(child)) };
  }
  return { ...node, key: nextKey() };
}

/** The tree as the API takes it, without keys. */
export function plain(node: EditGroup): ConditionGroupJson;
export function plain(node: EditNode): ConditionNodeJson;
export function plain(node: EditNode): ConditionNodeJson {
  if (node.type === 'group') {
    const { key: _key, children, ...group } = node;
    return { ...group, children: children.map((child) => plain(child)) };
  }
  const { key: _key, ...leaf } = node;
  return leaf;
}

/** A new condition of a kind, with no value yet where it takes one. */
export function newLeaf(kind: ConditionKind): EditLeaf {
  const key = nextKey();
  switch (kind) {
    case 'days':
      return { key, type: 'days', not: false, days: [] };
    case 'window':
      return { key, type: 'window', not: false, from: null, to: null };
    case 'only':
    case 'notOnly':
    case 'someOf':
    case 'noneOf':
      return { key, type: kind, not: false, userIds: [] };
    default:
      return { key, type: kind, not: false };
  }
}

/** A new empty group joined by AND. */
export function newGroup(): EditGroup {
  return { key: nextKey(), type: 'group', op: 'and', not: false, children: [] };
}

/** Where a node sits: its parent group and its index there; null for the root or a key not found. */
function placeOf(root: EditGroup, key: string): { parent: EditGroup; index: number } | null {
  for (const [index, child] of root.children.entries()) {
    if (child.key === key) return { parent: root, index };
    if (child.type === 'group') {
      const found = placeOf(child, key);
      if (found !== null) return found;
    }
  }
  return null;
}

function nodeOf(node: EditNode, key: string): EditNode | null {
  if (node.key === key) return node;
  if (node.type !== 'group') return null;
  for (const child of node.children) {
    const found = nodeOf(child, key);
    if (found !== null) return found;
  }
  return null;
}

/** The group `key` with its children changed by `change`. */
function withChildren(
  root: EditGroup,
  key: string,
  change: (children: EditNode[]) => EditNode[],
): EditGroup {
  const visit = (node: EditNode): EditNode => {
    if (node.type !== 'group') return node;
    const children = node.children.map(visit);
    return node.key === key ? { ...node, children: change(children) } : { ...node, children };
  };
  return visit(root) as EditGroup;
}

/** The node `key` replaced by what `change` makes of it. */
export function update(
  root: EditGroup,
  key: string,
  change: (node: EditNode) => EditNode,
): EditGroup {
  const visit = (node: EditNode): EditNode => {
    if (node.key === key) return change(node);
    return node.type === 'group' ? { ...node, children: node.children.map(visit) } : node;
  };
  return visit(root) as EditGroup;
}

/** Adds a node at the end of the group `groupKey`. */
export function addTo(root: EditGroup, groupKey: string, node: EditNode): EditGroup {
  return withChildren(root, groupKey, (children) => [...children, node]);
}

export function remove(root: EditGroup, key: string): EditGroup {
  const place = placeOf(root, key);
  if (place === null) return root;
  return withChildren(root, place.parent.key, (children) =>
    children.filter((child) => child.key !== key),
  );
}

/** A copy of the node with fresh keys, right after it (spec: Duplicate). */
export function duplicate(root: EditGroup, key: string): EditGroup {
  const place = placeOf(root, key);
  const node = nodeOf(root, key);
  if (place === null || node === null) return root;
  const copy = keyed(plain(node));
  return insertAt(root, place.parent.key, place.index + 1, copy);
}

function insertAt(root: EditGroup, groupKey: string, index: number, node: EditNode): EditGroup {
  return withChildren(root, groupKey, (children) => [
    ...children.slice(0, index),
    node,
    ...children.slice(index),
  ]);
}

/**
 * Up (spec "The queue dialog"): the first child of a group goes out of it, above it; a line right
 * under a group goes to the end of that group; otherwise it swaps with the line above. The root's
 * first child stays.
 */
export function moveUp(root: EditGroup, key: string): EditGroup {
  const place = placeOf(root, key);
  const node = nodeOf(root, key);
  if (place === null || node === null) return root;
  const { parent, index } = place;
  if (index === 0) {
    const outer = placeOf(root, parent.key);
    if (outer === null) return root;
    return insertAt(remove(root, key), outer.parent.key, outer.index, node);
  }
  const above = parent.children[index - 1];
  if (above?.type === 'group') return addTo(remove(root, key), above.key, node);
  return insertAt(remove(root, key), parent.key, index - 1, node);
}

/**
 * Down: the last child of a group goes out of it, below it; a line right above a group goes to the
 * start of that group; otherwise it swaps with the line below. The root's last child stays.
 */
export function moveDown(root: EditGroup, key: string): EditGroup {
  const place = placeOf(root, key);
  const node = nodeOf(root, key);
  if (place === null || node === null) return root;
  const { parent, index } = place;
  if (index === parent.children.length - 1) {
    const outer = placeOf(root, parent.key);
    if (outer === null) return root;
    return insertAt(remove(root, key), outer.parent.key, outer.index + 1, node);
  }
  const below = parent.children[index + 1];
  if (below?.type === 'group') return insertAt(remove(root, key), below.key, 0, node);
  return insertAt(remove(root, key), parent.key, index + 1, node);
}

/** Where a dragged node lands: before another node, or at the end of a group. */
export type DropPlace = { before: string } | { end: string };

/** Whether `key` is `inside` itself or one of its descendants. */
export function within(root: EditGroup, inside: string, key: string): boolean {
  const node = nodeOf(root, inside);
  return node !== null && nodeOf(node, key) !== null;
}

/** Moves a node to a place; a group never goes into itself, and the root never moves. */
export function move(root: EditGroup, key: string, place: DropPlace): EditGroup {
  const node = nodeOf(root, key);
  const target = 'before' in place ? place.before : place.end;
  if (node === null || key === root.key || within(root, key, target) || target === key) {
    return root;
  }
  const without = remove(root, key);
  if ('end' in place) return addTo(without, place.end, node);
  const at = placeOf(without, place.before);
  return at === null ? root : insertAt(without, at.parent.key, at.index, node);
}

/** Whether a condition has the value it needs (spec: a condition with no value cannot be saved). */
export function hasValue(leaf: ConditionLeafJson): boolean {
  switch (leaf.type) {
    case 'days':
      return leaf.days.length > 0;
    case 'window':
      return leaf.from !== null || leaf.to !== null;
    case 'only':
    case 'notOnly':
    case 'someOf':
    case 'noneOf':
      return leaf.userIds.length > 0 || (leaf.teamIds ?? []).length > 0;
    default:
      return true;
  }
}

/** The key of the first condition, in tree order, that has no value; null when all have. */
export function firstEmpty(node: EditNode): string | null {
  if (node.type !== 'group') return hasValue(node) ? null : node.key;
  for (const child of node.children) {
    const found = firstEmpty(child);
    if (found !== null) return found;
  }
  return null;
}

/** Whether a window ends before it starts somewhere in the tree. */
export function badWindow(node: EditNode): boolean {
  if (node.type === 'group') return node.children.some(badWindow);
  return node.type === 'window' && node.from !== null && node.to !== null && node.to <= node.from;
}
