import { type Kysely, sql } from 'kysely';
import { describeTable } from './comments.ts';

/**
 * A queue's conditions as a tree of AND, OR and NOT (queue condition groups spec, "Migration"):
 * every queue gets one root AND group with one condition per condition it had, in the queue
 * dialog's order, so it decides exactly as before. The old columns and the on-shift people go.
 */

const LINES = [
  ['only', 'only'],
  ['not_only', 'notOnly'],
  ['some_of', 'someOf'],
  ['none_of', 'noneOf'],
] as const;

interface OldQueue {
  id: string;
  ends: 'any' | 'here' | 'away';
  spool_lasts: boolean;
  days: number[] | null;
  window_from: Date | null;
  window_to: Date | null;
}

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues add column conditions jsonb not null
    default '{"type":"group","op":"and","not":false,"children":[]}'::jsonb`.execute(db);
  const queues = await sql<OldQueue>`
    select id, ends, spool_lasts, days, window_from, window_to from queues`.execute(db);
  const people = await sql<{ queue_id: string; kind: string; user_id: string }>`
    select queue_id, kind, user_id from queue_shift_people order by user_id`.execute(db);
  for (const queue of queues.rows) {
    const children: unknown[] = [];
    if (queue.ends !== 'any') children.push({ type: queue.ends, not: false });
    if (queue.spool_lasts) children.push({ type: 'spoolLasts', not: false });
    if (queue.days !== null && queue.days.length > 0) {
      children.push({ type: 'days', not: false, days: [...queue.days].sort((a, b) => a - b) });
    }
    if (queue.window_from !== null || queue.window_to !== null) {
      children.push({
        type: 'window',
        not: false,
        from: queue.window_from?.toISOString() ?? null,
        to: queue.window_to?.toISOString() ?? null,
      });
    }
    for (const [kind, type] of LINES) {
      const userIds = people.rows
        .filter((row) => row.queue_id === queue.id && row.kind === kind)
        .map((row) => row.user_id);
      if (userIds.length > 0) children.push({ type, not: false, userIds });
    }
    if (children.length === 0) continue;
    const tree = { type: 'group', op: 'and', not: false, children };
    await sql`update queues set conditions = ${JSON.stringify(tree)}::jsonb
      where id = ${queue.id}`.execute(db);
  }
  await sql`drop table queue_shift_people`.execute(db);
  await sql`alter table queues
    drop constraint queues_manual_plain,
    drop column ends, drop column spool_lasts, drop column days,
    drop column window_from, drop column window_to`.execute(db);
  await sql`alter table queues add constraint queues_manual_plain check (
    preset is distinct from 'manual'
    or (position = 0 and conditions = '{"type":"group","op":"and","not":false,"children":[]}'::jsonb)
  )`.execute(db);
  const table = await sql<{ text: string | null }>`
    select obj_description('queues'::regclass, 'pg_class') as text`.execute(db);
  await describeTable(db, 'queues', table.rows[0]?.text ?? 'Queues of plates to print.', {
    conditions:
      'The queue\'s conditions as a tree (queue condition groups spec): a root group `{"type":"group","op":"and"|"or","not":bool,"children":[...]}` of groups and conditions `{"type":"here"|"away"|"spoolLasts"|"days"|"window"|"only"|"notOnly"|"someOf"|"noneOf","not":bool,...}` with their values (`days`, `from` and `to` as ISO time or null, `userIds`). An empty root passes every plate. User ids have no reference: a removed account stays and is never there.',
  });
}

/**
 * Puts the old columns and the on-shift people back. A root AND of conditions without NOT, each
 * kind once, goes back as it came; any other tree has no old form and the queue loses its
 * conditions.
 */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table queues
    add column ends text not null default 'any' check (ends in ('any', 'here', 'away')),
    add column spool_lasts boolean not null default false,
    add column days smallint[],
    add column window_from timestamptz,
    add column window_to timestamptz,
    add constraint queues_days check (days is null or days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
    add constraint queues_window
      check (window_from is null or window_to is null or window_from < window_to)`.execute(db);
  await sql`
    create table queue_shift_people (
      queue_id uuid not null references queues(id) on delete cascade,
      kind text not null check (kind in ('only', 'not_only', 'some_of', 'none_of')),
      user_id uuid not null,
      primary key (queue_id, kind, user_id)
    )`.execute(db);
  const queues = await sql<{ id: string; conditions: Tree }>`
    select id, conditions from queues`.execute(db);
  for (const { id, conditions } of queues.rows) {
    const leaves = conditions.children;
    const kinds = leaves.map((leaf) => leaf.type);
    if (
      conditions.op !== 'and' ||
      conditions.not ||
      leaves.some((leaf) => leaf.type === 'group' || leaf.not) ||
      new Set(kinds).size !== kinds.length ||
      (kinds.includes('here') && kinds.includes('away'))
    ) {
      continue;
    }
    const leaf = (type: string) => leaves.find((each) => each.type === type);
    const window = leaf('window');
    await sql`update queues set
      ends = ${leaf('here') ? 'here' : leaf('away') ? 'away' : 'any'},
      spool_lasts = ${leaf('spoolLasts') !== undefined},
      days = ${leaf('days')?.days ?? null}::smallint[],
      window_from = ${window?.from ?? null}::timestamptz,
      window_to = ${window?.to ?? null}::timestamptz
      where id = ${id}`.execute(db);
    for (const [kind, type] of LINES) {
      for (const userId of leaf(type)?.userIds ?? []) {
        await sql`insert into queue_shift_people (queue_id, kind, user_id)
          values (${id}, ${kind}, ${userId})`.execute(db);
      }
    }
  }
  await sql`alter table queues drop constraint queues_manual_plain, drop column conditions`.execute(
    db,
  );
  await sql`alter table queues add constraint queues_manual_plain check (
    preset is distinct from 'manual' or (position = 0 and ends = 'any' and not spool_lasts)
  )`.execute(db);
}

interface Tree {
  op: 'and' | 'or';
  not: boolean;
  children: Array<{
    type: string;
    not: boolean;
    days?: number[];
    from?: string | null;
    to?: string | null;
    userIds?: string[];
  }>;
}
