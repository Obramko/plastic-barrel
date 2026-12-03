import type { CountedRun, RunOutcome, RunState } from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** A run as the counts of one row or one order see it; `key` is the row's or the order's id. */
export interface KeyedRun extends CountedRun {
  key: string;
  runId: string;
}

/**
 * The runs that count for rows (by `print_runs.row_id`) or for orders (by the order on their
 * allocation lines, of runs that credit orders), each with the parts its lines make and its rejects
 * (scheduler rethink spec 8.2, 8.5). A run's lines for one order make its parts for that order; its
 * rejects apply to them. Runs from before queues and rows credit no order: the frozen count of
 * `order_made_parts` holds their parts.
 */
export async function runPartCounts(
  db: Db,
  by: { rowIds: string[] } | { orderIds: string[] },
): Promise<KeyedRun[]> {
  const ids = 'rowIds' in by ? by.rowIds : by.orderIds;
  if (ids.length === 0) return [];
  const keyed =
    'rowIds' in by
      ? sql<KeyRow>`
          select print_runs.row_id as key, print_runs.id as run_id, print_runs.state,
            print_runs.outcome, print_runs.rejects, lines.part_id, sum(lines.count)::int as count
          from print_runs
          join print_run_allocations as lines on lines.run_id = print_runs.id
          where print_runs.row_id = any(${ids})
            and lines.order_id is not distinct from
              (select order_id from queue_rows where queue_rows.id = print_runs.row_id)
          group by print_runs.row_id, print_runs.id, lines.part_id`
      : sql<KeyRow>`
          select lines.order_id as key, print_runs.id as run_id, print_runs.state,
            print_runs.outcome, print_runs.rejects, lines.part_id, sum(lines.count)::int as count
          from print_run_allocations as lines
          join print_runs on print_runs.id = lines.run_id
          where lines.order_id = any(${ids}) and print_runs.version_id is not null
            and print_runs.credits_orders
          group by lines.order_id, print_runs.id, lines.part_id`;
  const rows = (await keyed.execute(db)).rows;
  const runs = new Map<string, KeyedRun>();
  for (const row of rows) {
    const id = `${row.key} ${row.run_id}`;
    const run = runs.get(id) ?? {
      key: row.key,
      runId: row.run_id,
      state: row.state as RunState,
      outcome: row.outcome as RunOutcome | null,
      made: {},
      rejects: (row.rejects ?? {}) as Record<string, number>,
    };
    run.made[row.part_id] = (run.made[row.part_id] ?? 0) + row.count;
    runs.set(id, run);
  }
  return [...runs.values()];
}

interface KeyRow {
  key: string;
  run_id: string;
  state: string;
  outcome: string | null;
  rejects: unknown;
  part_id: string;
  count: number;
}
