import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

type Filament =
  | { kind: 'filaments'; filamentIds: string[] }
  | { kind: 'named'; namedColourId: string }
  | { kind: 'unknown' };

/**
 * The filaments in the one form lots are compared in, as `lotFilaments` of the core package writes
 * them today: roles sorted, no `unknown` entries, mixed ids sorted without repeats. A copy, so the
 * migration keeps doing what it did when the core changes.
 */
function canonical(filaments: Record<string, Filament>): Record<string, Filament> {
  const entries: Array<[string, Filament]> = [];
  for (const roleId of Object.keys(filaments).sort()) {
    const entry = filaments[roleId];
    if (entry === undefined || entry.kind === 'unknown') continue;
    entries.push([
      roleId,
      entry.kind === 'filaments'
        ? { kind: 'filaments', filamentIds: [...new Set(entry.filamentIds)].sort() }
        : entry,
    ]);
  }
  return Object.fromEntries(entries);
}

/**
 * One lot per part, filaments and holder (M2a spec 2.8, changed 2026-11-09): merges the lots of each
 * key into its oldest, moves their movements onto it and drops the production date, the order of
 * making and the link to the lot a lot was split from.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table stock_lots drop column origin_lot_id`.execute(db);
  const { rows } = await sql<{
    id: string;
    part_id: string;
    batch_id: string | null;
    count: number;
    filaments: Record<string, Filament>;
  }>`select id, part_id, batch_id, count, filaments from stock_lots order by seq`.execute(db);
  const groups = new Map<
    string,
    { keep: string; others: string[]; count: number; filaments: string }
  >();
  for (const row of rows) {
    const filaments = JSON.stringify(canonical(row.filaments));
    const key = `${row.part_id}|${row.batch_id ?? ''}|${filaments}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { keep: row.id, others: [], count: row.count, filaments });
    } else {
      group.others.push(row.id);
      group.count += row.count;
    }
  }
  for (const group of groups.values()) {
    if (group.others.length > 0) {
      await sql`update stock_movements set lot_id = ${group.keep}
        where lot_id in (${sql.join(group.others)})`.execute(db);
      await sql`delete from stock_lots where id in (${sql.join(group.others)})`.execute(db);
    }
    await sql`update stock_lots set count = ${group.count}, filaments = ${group.filaments}::jsonb
      where id = ${group.keep}`.execute(db);
  }
  await sql`alter table stock_lots drop column produced_at, drop column seq`.execute(db);
  await sql`create unique index stock_lots_key on stock_lots (part_id, batch_id, filaments)
    nulls not distinct`.execute(db);
  await describeTable(
    db,
    'stock_lots',
    'The parts of one part in one set of filaments, free or held by one batch (M2a spec 2.8): one row per part, filaments and holder, which prints, corrections and kits add to. Its count is the sum of its movements; a lot at 0 stays for the history.',
    {
      batch_id:
        'The batch that holds it; null for free stock. Before a batch is deleted, its lots join the free lots of the same filaments.',
      count: 'How many parts it holds, 0 or more; always the sum of its movements.',
      filaments:
        'The filament of each colour of the part, by role id: {"kind":"filaments","filamentIds":[…]} with the ids sorted, or {"kind":"named","namedColourId":…}; a colour left out is unknown. Part of the lot’s key.',
    },
  );
}

/** Puts the dropped columns back; lots stay merged and take the time they were made as their date. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index stock_lots_key`.execute(db);
  await sql`alter table stock_lots
    add column produced_at timestamptz,
    add column origin_lot_id uuid references stock_lots (id),
    add column seq bigint generated always as identity`.execute(db);
  await sql`update stock_lots set produced_at = created_at`.execute(db);
  await sql`alter table stock_lots alter column produced_at set not null`.execute(db);
}
