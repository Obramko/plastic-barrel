import type { GroupChoice, Queue, QueueRow } from '../queries.ts';

/**
 * A move of a row for `PUT /api/queue-rows/{id}/place`. Group numbers name the groups as they stand
 * before the move, as the server reads them.
 */
export interface Move {
  rowId: string;
  place: { group: GroupChoice; index?: number };
}

function find(queues: readonly Queue[], rowId: string): { queue: Queue; row: QueueRow } | null {
  for (const queue of queues) {
    const row = queue.rows.find((candidate) => candidate.id === rowId);
    if (row !== undefined) return { queue, row };
  }
  return null;
}

const mates = (queue: Queue, row: QueueRow) =>
  queue.rows.filter((other) => other.group === row.group && other.id !== row.id);

const lastGroup = (queue: Queue) => Math.max(0, ...queue.rows.map((row) => row.group));

/**
 * A plate dropped on another plate (time bars, owner 24 November): its row goes in front of the
 * target's row as a group of its own, never into the target's group, and only within its queue.
 * Null when nothing would change.
 */
export function dropMove(
  queues: readonly Queue[],
  draggedRowId: string,
  targetRowId: string,
): Move | { refused: 'other_queue' } | null {
  const dragged = find(queues, draggedRowId);
  const target = find(queues, targetRowId);
  if (dragged === null || target === null || draggedRowId === targetRowId) return null;
  if (dragged.queue.id !== target.queue.id) return { refused: 'other_queue' };
  const alone = mates(dragged.queue, dragged.row).length === 0;
  if (alone && dragged.row.group === target.row.group - 1) return null;
  return { rowId: draggedRowId, place: { group: { newAt: target.row.group } } };
}

/** One place earlier: in front of the group before it, or out in front of its own group. */
export function earlierMove(queues: readonly Queue[], rowId: string): Move | null {
  const found = find(queues, rowId);
  if (found === null) return null;
  const { queue, row } = found;
  if (mates(queue, row).length > 0) return { rowId, place: { group: { newAt: row.group } } };
  if (row.group <= 1) return null;
  return { rowId, place: { group: { newAt: row.group - 1 } } };
}

/** One place later: behind the group after it, or out behind its own group. */
export function laterMove(queues: readonly Queue[], rowId: string): Move | null {
  const found = find(queues, rowId);
  if (found === null) return null;
  const { queue, row } = found;
  if (mates(queue, row).length > 0) return { rowId, place: { group: { newAt: row.group + 1 } } };
  if (row.group >= lastGroup(queue)) return null;
  return { rowId, place: { group: { newAt: row.group + 2 } } };
}

/**
 * What puts a row back where it stood in `before`, worked out on the rows as they stand when it is
 * asked: into the group it shared, at its place; else in front of the row that followed it; else
 * last.
 */
export function undoMove(
  before: readonly Queue[],
  rowId: string,
): (after: readonly Queue[]) => Move | null {
  const found = find(before, rowId);
  if (found === null) return () => null;
  const { queue, row } = found;
  const mate = mates(queue, row)[0];
  const next = queue.rows.find((other) => other.group === row.group + 1);
  return (after) => {
    const now = find(after, rowId);
    if (now === null) return null;
    if (mate !== undefined) {
      const there = find(after, mate.id);
      if (there !== null) {
        return { rowId, place: { group: { join: there.row.group }, index: row.position } };
      }
    }
    if (next !== undefined) {
      const there = find(after, next.id);
      if (there !== null) return { rowId, place: { group: { newAt: there.row.group } } };
    }
    return { rowId, place: { group: { newAt: lastGroup(now.queue) + 1 } } };
  };
}
