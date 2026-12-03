import {
  type BomLine,
  type CountedRun,
  type Order,
  orderNeeds,
  runCounts,
} from '@plastic-barrel/core';
import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * Rows of one order share the order's counter (shared order counter spec 10). A row from an order
 * holds a cap per part, null for none; a row outside orders keeps its target above 0. Existing rows
 * of orders keep their count as a cap only where it is below what the order still needs of that
 * part, since a larger one could never limit them (spec 10.2).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queue_row_targets alter column count drop not null`.execute(db);
  await sql`alter table queue_row_targets drop constraint if exists queue_row_targets_count_check`.execute(
    db,
  );
  await sql`alter table queue_row_targets
    add constraint queue_row_targets_count_check check (count is null or count > 0)`.execute(db);
  await describeTable(
    db,
    'queue_row_targets',
    'The parts a row makes (scheduler rethink spec 8.1): the target of a row outside orders, or the cap of a row from an order (shared order counter spec 10.1).',
    {
      count:
        'On a row outside orders the target in parts, more than 0. On a row from an order the cap, "not more than N from this queue", more than 0; null for no cap.',
    },
  );
  await moveOrderRows(db);
}

interface TargetRow {
  row_id: string;
  order_id: string;
  part_id: string;
  count: number;
}

interface RunLine {
  key: string;
  run_id: string;
  state: string;
  outcome: string | null;
  rejects: unknown;
  part_id: string;
  count: number;
}

function counted(lines: RunLine[]): Map<string, CountedRun[]> {
  const runs = new Map<string, CountedRun & { key: string }>();
  for (const line of lines) {
    const id = `${line.key} ${line.run_id}`;
    const run = runs.get(id) ?? {
      key: line.key,
      state: line.state as CountedRun['state'],
      outcome: line.outcome as CountedRun['outcome'],
      made: {},
      rejects: (line.rejects ?? {}) as Record<string, number>,
    };
    run.made[line.part_id] = (run.made[line.part_id] ?? 0) + line.count;
    runs.set(id, run);
  }
  const byKey = new Map<string, CountedRun[]>();
  for (const run of runs.values()) byKey.set(run.key, [...(byKey.get(run.key) ?? []), run]);
  return byKey;
}

async function moveOrderRows(db: Kysely<unknown>): Promise<void> {
  const targets = (
    await sql<TargetRow>`select t.row_id, r.order_id, t.part_id, t.count
      from queue_row_targets t join queue_rows r on r.id = t.row_id
      where r.order_id is not null`.execute(db)
  ).rows;
  if (targets.length === 0) return;
  const rowIds = [...new Set(targets.map((t) => t.row_id))];
  const orderIds = [...new Set(targets.map((t) => t.order_id))];
  const [orders, parts, frozen, bom, rowRuns, orderRuns] = await Promise.all([
    sql<{ id: string; product_id: string | null; part_id: string | null; quantity: number }>`
      select id, product_id, part_id, quantity from orders where id = any(${orderIds})`.execute(db),
    sql<{
      order_id: string;
      part_id: string;
      margin_kind: string | null;
      margin_value: number | null;
    }>`
      select order_id, part_id, margin_kind, margin_value from order_parts
      where order_id = any(${orderIds})`.execute(db),
    sql<{ order_id: string; part_id: string; count: number }>`
      select order_id, part_id, count from order_made_parts where order_id = any(${orderIds})`.execute(
      db,
    ),
    sql<{
      product_id: string;
      part_id: string;
      quantity: number;
      margin_kind: string | null;
      margin_value: number | null;
    }>`
      select b.product_id, b.part_id, b.quantity, b.margin_kind, b.margin_value from bom_lines b
      where b.product_id in (select product_id from orders where id = any(${orderIds}))
      order by b.part_id`.execute(db),
    sql<RunLine>`
      select print_runs.row_id as key, print_runs.id as run_id, print_runs.state,
        print_runs.outcome, print_runs.rejects, lines.part_id, sum(lines.count)::int as count
      from print_runs join print_run_allocations as lines on lines.run_id = print_runs.id
      where print_runs.row_id = any(${rowIds})
      group by print_runs.row_id, print_runs.id, lines.part_id`.execute(db),
    sql<RunLine>`
      select lines.order_id as key, print_runs.id as run_id, print_runs.state,
        print_runs.outcome, print_runs.rejects, lines.part_id, sum(lines.count)::int as count
      from print_run_allocations as lines join print_runs on print_runs.id = lines.run_id
      where lines.order_id = any(${orderIds}) and print_runs.version_id is not null
        and print_runs.credits_orders
      group by lines.order_id, print_runs.id, lines.part_id`.execute(db),
  ]);
  const margin = (kind: string | null, value: number | null) =>
    kind === null || value === null ? null : ({ kind, value } as BomLine['margin']);
  const runsOfRow = counted(rowRuns.rows);
  const runsOfOrder = counted(orderRuns.rows);
  const orderLeft = new Map<string, number>();
  for (const row of orders.rows) {
    const { made, printing } = runCounts(runsOfOrder.get(row.id) ?? []);
    for (const entry of frozen.rows.filter((f) => f.order_id === row.id)) {
      made[entry.part_id] = (made[entry.part_id] ?? 0) + entry.count;
    }
    const order: Pick<Order, 'target' | 'parts' | 'made' | 'printing'> = {
      target:
        row.product_id !== null
          ? { kind: 'product', productId: row.product_id, kits: row.quantity }
          : { kind: 'part', partId: row.part_id ?? '', count: row.quantity },
      parts: parts.rows
        .filter((p) => p.order_id === row.id)
        .map((p) => ({
          partId: p.part_id,
          margin: margin(p.margin_kind, p.margin_value),
          rules: [],
        })),
      made,
      printing,
    };
    const lines: BomLine[] = bom.rows
      .filter((line) => line.product_id === row.product_id)
      .map((line) => ({
        partId: line.part_id,
        quantity: line.quantity,
        margin: margin(line.margin_kind, line.margin_value),
      }));
    for (const need of orderNeeds(order, lines))
      orderLeft.set(`${row.id} ${need.partId}`, need.left);
  }
  for (const target of targets) {
    const { made, printing } = runCounts(runsOfRow.get(target.row_id) ?? []);
    const own = target.count - (made[target.part_id] ?? 0) - (printing[target.part_id] ?? 0);
    const needed = orderLeft.get(`${target.order_id} ${target.part_id}`) ?? 0;
    if (own < needed) continue;
    await sql`update queue_row_targets set count = null
      where row_id = ${target.row_id} and part_id = ${target.part_id}`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update queue_row_targets set count = coalesce(count, 1) where count is null`.execute(
    db,
  );
  await sql`alter table queue_row_targets alter column count set not null`.execute(db);
}
