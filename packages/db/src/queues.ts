import {
  type ColourRule,
  type ConditionGroup,
  type ConditionGroupJson,
  type CountedRun,
  conditionsFromJson,
  conditionsToJson,
  emptyConditions,
  type GroupChoice,
  isQueueColour,
  nextQueueColour,
  orderRowProgress,
  type Queue,
  type QueueOwner,
  type QueueRow,
  QueueRuleError,
  rowDone,
  rowProgress,
  runCounts,
  type Team,
  teamIdsOf,
  validateConditions,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction } from 'kysely';
import {
  MISSING_NAMES,
  missingName,
  type RuleInput,
  ruleColumns,
  ruleOf,
  settledRules,
} from './colour-rule-rows.ts';
import type { Database, QueuesTable } from './database.ts';
import { readOrders } from './orders.ts';
import { runPartCounts } from './run-counts.ts';
import { readTeams } from './teams.ts';

type Db = Kysely<Database> | Transaction<Database>;

/** What a row is made of (scheduler rethink spec 5.1). */
export interface RowInput {
  /** The order the row prints for; null or left out for a row by hand. */
  orderId?: string | null;
  /** The plates, the preferred first; at least one, all making the same parts. */
  plateIds: string[];
  /**
   * The parts the plates make, by part id: on a row outside orders the target, more than 0; on a row
   * from an order the cap, more than 0, or null for none (shared order counter spec 10.1).
   */
  targets: Record<string, number | null>;
  /** Colour rules by part id; a part without rules accepts any filament of the plate's material. */
  rules: Record<string, RuleInput[]>;
}

/** A new queue a person adds; it goes last among the queues of its owner. */
export interface NewQueue {
  name: string;
  /** The tree of conditions; an empty root AND when left out. */
  conditions?: ConditionGroup;
  /** A palette name or `#rrggbb`; the first colour the owner's other queues lack when left out. */
  colour?: string;
}

export interface QueueChanges {
  /** A new name; null puts back the preset's name of a queue the farm made. */
  name?: string | null;
  colour?: string;
  /** The whole tree of conditions in place of the old one (queue condition groups spec). */
  conditions?: ConditionGroup;
}

/** Where a row goes: a queue (its own when left out), a group, and a place in the group. */
export interface RowPlace {
  queueId?: string;
  group: GroupChoice;
  /** The place among the rows of the group, 0 first; last when left out. */
  index?: number;
}

/** A row that prints a plate, with the queue it stands in (see `QueueRepository.plateRows`). */
export interface PlateRow {
  row: QueueRow;
  queue: Pick<Queue, 'id' | 'owner' | 'preset' | 'name'>;
  /** The name of the queue's location or printer. */
  ownerName: string;
}

/** A printer's queues and its location's, as it walks them (spec 4.5). */
export interface PrinterQueues {
  locationId: string;
  ownOnly: boolean;
  own: Queue[];
  location: Queue[];
}

/** A row of an order with where it stands, for the order's page. */
export interface OrderRowPlace {
  rowId: string;
  queueId: string;
  owner: QueueOwner;
  preset: Queue['preset'];
  name: string | null;
  partIds: string[];
  /** The row's cap by part, null for none (shared order counter spec 8.1). */
  caps: Record<string, number | null>;
}

const FIRST: Record<QueueOwner['kind'], 'location_id' | 'printer_id'> = {
  location: 'location_id',
  printer: 'printer_id',
};

function ownerOf(row: Selectable<QueuesTable>): QueueOwner {
  return row.location_id !== null
    ? { kind: 'location', id: row.location_id }
    : { kind: 'printer', id: row.printer_id ?? '' };
}

/** Reads queues with their rows, variants, targets, rules and counts from runs. */
async function readQueues(db: Db, queues: Selectable<QueuesTable>[]): Promise<Queue[]> {
  const ids = queues.map((queue) => queue.id);
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom('queue_rows')
    .selectAll()
    .where('queue_id', 'in', ids)
    .orderBy('group_no')
    .orderBy('position')
    .execute();
  const rowsByQueue = await readRows(db, rows);
  const trees = new Map(queues.map((queue) => [queue.id, conditionsFromJson(queue.conditions)]));
  const teams = await readTeams(db, [...new Set([...trees.values()].flatMap(teamIdsOf))]);
  const treeOf = (id: string) => trees.get(id) ?? emptyConditions();
  return queues.map((queue) => ({
    id: queue.id,
    owner: ownerOf(queue),
    preset: queue.preset,
    name: queue.name,
    position: queue.position,
    conditions: treeOf(queue.id),
    teams: teamIdsOf(treeOf(queue.id)).flatMap((id): Team[] => {
      const team = teams.get(id);
      return team === undefined ? [] : [team];
    }),
    colour: queue.colour,
    schedulerId: queue.scheduler_id,
    rows: activeFirst(rowsByQueue.filter((row) => row.queueId === queue.id)),
  }));
}

/** The tree as the `conditions` column takes it, once it passes the rules. */
function storedConditions(conditions: ConditionGroup): string {
  const error = validateConditions(conditions);
  if (error !== null) throw new QueueRuleError(error, CONDITION_ERRORS[error]);
  return JSON.stringify(conditionsToJson(conditions));
}

/**
 * Refuses a tree that names a team the farm does not have, and holds the teams it names until the
 * transaction ends, so none is deleted while the tree is saved. Call it before any queue is locked:
 * deleting a team locks the team first and its queues after.
 */
async function holdTeams(trx: Transaction<Database>, conditions: ConditionGroup | undefined) {
  const ids = conditions === undefined ? [] : teamIdsOf(conditions);
  if (ids.length === 0) return;
  const found = await sql<{ id: string }>`select id from teams
    where id::text in (${sql.join(ids)}) order by id for share`.execute(trx);
  if (found.rows.length < ids.length) {
    throw new QueueRuleError('unknown_team', 'A condition names a team the farm does not have');
  }
}

const CONDITION_ERRORS = {
  too_many: 'A queue holds at most 50 conditions and groups, 8 levels deep',
  bad_window: 'The window ends before it starts',
  bad_condition: 'A condition has no value',
} as const;

function activeFirst(rows: QueueRow[]): QueueRow[] {
  return [...rows.filter((row) => !row.done), ...rows.filter((row) => row.done)];
}

/** The targets of a row outside orders, which are never null (shared order counter spec 10.1). */
function ownTargets(targets: Record<string, number | null>): Record<string, number> {
  return Object.fromEntries(Object.entries(targets).map(([partId, count]) => [partId, count ?? 0]));
}

export async function readRows(
  db: Db,
  rows: Selectable<Database['queue_rows']>[],
): Promise<QueueRow[]> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const orderIds = [
    ...new Set(rows.flatMap((row) => (row.order_id === null ? [] : [row.order_id]))),
  ];
  const [variants, targets, rules, runs, orders] = await Promise.all([
    db
      .selectFrom('queue_row_variants')
      .selectAll()
      .where('row_id', 'in', ids)
      .orderBy('position')
      .execute(),
    db.selectFrom('queue_row_targets').selectAll().where('row_id', 'in', ids).execute(),
    db
      .selectFrom('queue_row_colour_rules')
      .innerJoin('part_roles', 'part_roles.id', 'queue_row_colour_rules.role_id')
      .selectAll('queue_row_colour_rules')
      .where('queue_row_colour_rules.row_id', 'in', ids)
      .orderBy('part_roles.position')
      .execute(),
    runPartCounts(db, { rowIds: ids }),
    orderIds.length === 0
      ? Promise.resolve([])
      : db
          .selectFrom('orders')
          .selectAll()
          .where('id', 'in', orderIds)
          .execute()
          .then((found) => readOrders(db, found)),
  ]);
  const productOf = new Map(
    orders.map((order) => [
      order.id,
      order.target.kind === 'product' ? order.target.productId : null,
    ]),
  );
  /** Each order's counter by part (shared order counter spec 5.2), with its dates when several. */
  const countersOf = new Map(
    orders.map((order) => [
      order.id,
      Object.fromEntries(
        order.needs.map((need) => [
          need.partId,
          {
            needed: need.required + need.margin,
            made: need.made,
            printing: need.printing,
            left: need.left,
            ...(order.dates.length < 2
              ? {}
              : {
                  dates: order.dates.map(({ deadline, parts }) => ({
                    deadline,
                    needed: parts[need.partId]?.needed ?? 0,
                  })),
                }),
          },
        ]),
      ),
    ]),
  );
  return rows.map((row) => {
    const own = runs.filter((run) => run.key === row.id);
    const { made, printing } = runCounts(own as CountedRun[]);
    const rowTargets = Object.fromEntries(
      targets.filter((t) => t.row_id === row.id).map((t) => [t.part_id, t.count]),
    );
    const progress =
      row.order_id === null
        ? rowProgress(ownTargets(rowTargets), made, printing)
        : orderRowProgress(rowTargets, made, printing, countersOf.get(row.order_id) ?? {});
    const rowRules: Record<string, ColourRule[]> = {};
    for (const rule of rules.filter((r) => r.row_id === row.id)) {
      const list = rowRules[rule.part_id] ?? [];
      list.push(ruleOf(rule));
      rowRules[rule.part_id] = list;
    }
    return {
      id: row.id,
      queueId: row.queue_id,
      orderId: row.order_id,
      group: row.group_no,
      position: row.position,
      plateIds: variants.filter((v) => v.row_id === row.id).map((v) => v.plate_id),
      targets: rowTargets,
      rules: rowRules,
      productId: row.order_id === null ? null : (productOf.get(row.order_id) ?? null),
      progress,
      done: rowDone(progress),
    };
  });
}

/** Takes the queue's row lock first, so two changes to its rows never interleave. */
async function lockQueue(trx: Transaction<Database>, queueId: string) {
  const queue = await trx
    .selectFrom('queues')
    .selectAll()
    .where('id', '=', queueId)
    .forUpdate()
    .executeTakeFirst();
  if (queue === undefined) throw notFound();
  return queue;
}

/** Numbers the groups of a queue 1 to n and the rows of each group 0 to k, keeping their order. */
async function renumberRows(trx: Transaction<Database>, queueId: string): Promise<void> {
  await sql`
    update queue_rows set group_no = numbered.group_no, position = numbered.position
    from (
      select id,
        dense_rank() over (order by group_no) as group_no,
        row_number() over (partition by group_no order by position, created_at, id) - 1 as position
      from queue_rows where queue_id = ${queueId}
    ) as numbered
    where queue_rows.id = numbered.id
      and (queue_rows.group_no <> numbered.group_no or queue_rows.position <> numbered.position)
  `.execute(trx);
}

/** Opens room for a row: returns the group number and position it takes. */
async function makeRoom(
  trx: Transaction<Database>,
  queueId: string,
  choice: GroupChoice,
  index: number | undefined,
): Promise<{ group: number; position: number }> {
  if ('newAt' in choice) {
    const at = Math.max(1, choice.newAt);
    await sql`update queue_rows set group_no = group_no + 1
      where queue_id = ${queueId} and group_no >= ${at}`.execute(trx);
    return { group: at, position: 0 };
  }
  const members = await trx
    .selectFrom('queue_rows')
    .select(['id', 'position'])
    .where('queue_id', '=', queueId)
    .where('group_no', '=', choice.join)
    .orderBy('position')
    .execute();
  if (members.length === 0) throw notFound();
  const place = index === undefined ? members.length : Math.min(Math.max(0, index), members.length);
  await sql`update queue_rows set position = position + 1
    where queue_id = ${queueId} and group_no = ${choice.join} and position >= ${place}`.execute(
    trx,
  );
  return { group: choice.join, position: place };
}

/**
 * Checks a row's plates and targets: at least one plate, all making the target's parts, none
 * archived unless the row already has it (`kept`).
 */
async function checkRow(
  db: Db,
  input: Pick<RowInput, 'plateIds' | 'targets' | 'orderId'>,
  kept: readonly string[] = [],
): Promise<void> {
  if (input.plateIds.length === 0) throw new QueueRuleError('no_variant', 'A row needs a plate');
  const targetParts = Object.keys(input.targets).sort();
  const fromOrder = input.orderId != null;
  const bad = (count: number | null) => (count === null ? !fromOrder : !(count > 0));
  if (targetParts.length === 0 || Object.values(input.targets).some(bad)) {
    throw new QueueRuleError('no_target', 'A row needs a target of more than 0 for each part');
  }
  // The current version decides: the one a person chose, else the newest that was not deleted.
  const newest = await sql<{ plate_id: string; archived: boolean; parts: string[] | null }>`
    select plates.id as plate_id, plates.archived_at is not null as archived,
      (select array_agg(part_id order by part_id) from plate_version_parts
        where version_id = coalesce(plates.chosen_version_id, (select id from plate_versions
          where plate_id = plates.id and deleted_at is null order by number desc limit 1))
          and count > 0) as parts
    from plates where plates.id = any(${input.plateIds})`.execute(db);
  if (newest.rows.length !== new Set(input.plateIds).size) throw notFound();
  for (const plate of newest.rows) {
    if (plate.archived && !kept.includes(plate.plate_id)) {
      throw new QueueRuleError('plate_archived', 'An archived plate does not print');
    }
    const parts = plate.parts ?? [];
    if (parts.join(',') !== targetParts.join(',')) {
      throw new QueueRuleError('mixed_parts', 'The plates of a row make the same parts');
    }
  }
}

async function writeRowParts(
  trx: Transaction<Database>,
  rowId: string,
  input: Partial<RowInput>,
  storedRules: Record<string, ColourRule[]> = {},
): Promise<void> {
  if (input.plateIds !== undefined) {
    await trx.deleteFrom('queue_row_variants').where('row_id', '=', rowId).execute();
    await trx
      .insertInto('queue_row_variants')
      .values(
        input.plateIds.map((plateId, position) => ({ row_id: rowId, position, plate_id: plateId })),
      )
      .execute();
  }
  if (input.targets !== undefined) {
    await trx.deleteFrom('queue_row_targets').where('row_id', '=', rowId).execute();
    await trx
      .insertInto('queue_row_targets')
      .values(
        Object.entries(input.targets).map(([partId, count]) => ({
          row_id: rowId,
          part_id: partId,
          count,
        })),
      )
      .execute();
  }
  if (input.rules !== undefined) {
    await trx.deleteFrom('queue_row_colour_rules').where('row_id', '=', rowId).execute();
    const settled = Object.entries(input.rules).flatMap(([partId, rules]) =>
      settledRules(rules, storedRules[partId] ?? []).map((rule) => ({ partId, rule })),
    );
    const missing = await missingName(
      trx,
      settled.map(({ rule }) => rule),
      Object.values(storedRules).flat(),
    );
    if (missing !== null) throw new QueueRuleError(missing, MISSING_NAMES[missing]);
    const lines = settled.map(({ partId, rule }) => ({
      row_id: rowId,
      part_id: partId,
      ...ruleColumns(rule),
    }));
    if (lines.length > 0) await trx.insertInto('queue_row_colour_rules').values(lines).execute();
  }
}

/** The location a printer belongs to: its place's, or the default location without a place. */
async function locationOf(db: Db, printerId: string): Promise<string> {
  const found = await sql<{ location_id: string | null }>`
    select coalesce(places.location_id, (select id from locations where is_default)) as location_id
    from printers left join places on places.id = printers.place_id
    where printers.id = ${printerId}`.execute(db);
  const id = found.rows[0]?.location_id;
  if (id === undefined || id === null) throw notFound();
  return id;
}

/**
 * Queues on locations and printers and their rows (scheduler rethink spec 4, 5). Every location has
 * Manual, Day, Night and The rest from the start, every printer its Manual; Manual is first and fixed.
 */
export class QueueRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The queues of a location or a printer in their order, Manual first. */
  async list(owner: QueueOwner): Promise<Queue[]> {
    const rows = await this.#db
      .selectFrom('queues')
      .selectAll()
      .where(FIRST[owner.kind], '=', owner.id)
      .orderBy('position')
      .execute();
    return readQueues(this.#db, rows);
  }

  async get(id: string): Promise<Queue> {
    const row = await this.#db
      .selectFrom('queues')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    const queue = row === undefined ? undefined : (await readQueues(this.#db, [row]))[0];
    if (queue === undefined) throw notFound();
    return queue;
  }

  /**
   * A printer's own queues and its location's, with its tick "only its own queues". With `part`
   * `own` the location's are not read.
   */
  async forPrinter(printerId: string, part?: 'own'): Promise<PrinterQueues> {
    const printer = await this.#db
      .selectFrom('printers')
      .select('own_queues_only')
      .where('id', '=', printerId)
      .executeTakeFirst();
    if (printer === undefined) throw notFound();
    const locationId = await locationOf(this.#db, printerId);
    const [own, location] = await Promise.all([
      this.list({ kind: 'printer', id: printerId }),
      part === 'own' ? [] : this.list({ kind: 'location', id: locationId }),
    ]);
    return { locationId, ownOnly: printer.own_queues_only, own, location };
  }

  /** The location a printer belongs to. */
  async locationOf(printerId: string): Promise<string> {
    return locationOf(this.#db, printerId);
  }

  async setOwnOnly(printerId: string, on: boolean): Promise<void> {
    const done = await this.#db
      .updateTable('printers')
      .set({ own_queues_only: on })
      .where('id', '=', printerId)
      .returning('id')
      .executeTakeFirst();
    if (done === undefined) throw notFound();
  }

  /** Adds a queue after the owner's others. */
  async create(owner: QueueOwner, input: NewQueue): Promise<Queue> {
    if (input.name.trim() === '') throw new QueueRuleError('no_name', 'A queue needs a name');
    if (input.colour !== undefined) checkColour(input.colour);
    const id = await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        await holdTeams(trx, input.conditions);
        await sql`lock table queues in share row exclusive mode`.execute(trx);
        const others = await trx
          .selectFrom('queues')
          .select(['position', 'colour'])
          .where(FIRST[owner.kind], '=', owner.id)
          .execute();
        const last = Math.max(0, ...others.map((other) => other.position));
        const row = await trx
          .insertInto('queues')
          .values({
            [FIRST[owner.kind]]: owner.id,
            name: input.name.trim(),
            position: last + 1,
            ...(input.conditions === undefined
              ? {}
              : { conditions: storedConditions(input.conditions) }),
            colour: input.colour ?? nextQueueColour(others.map((other) => other.colour)),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        return row.id;
      }),
    );
    return this.get(id);
  }

  /** Renames a queue or changes its conditions; Manual takes no change. */
  async update(id: string, changes: QueueChanges): Promise<Queue> {
    if (changes.colour !== undefined) checkColour(changes.colour);
    await this.#db.transaction().execute(async (trx) => {
      await holdTeams(trx, changes.conditions);
      const queue = await lockQueue(trx, id);
      if (queue.preset === 'manual') throw manualFixed();
      const name = changes.name === undefined ? queue.name : changes.name?.trim() || null;
      if (name === null && queue.preset === null) {
        throw new QueueRuleError('no_name', 'A queue needs a name');
      }
      await trx
        .updateTable('queues')
        .set({
          name,
          colour: changes.colour ?? queue.colour,
          ...(changes.conditions === undefined
            ? {}
            : { conditions: storedConditions(changes.conditions) }),
        })
        .where('id', '=', id)
        .execute();
    });
    return this.get(id);
  }

  /**
   * Names the scheduler that picks the queue's plates (scheduler rethink spec 11.6b): `player` or a
   * registered outside scheduler, which the caller checks. Manual takes it like any queue.
   */
  async setScheduler(id: string, schedulerId: string): Promise<Queue> {
    const done = await this.#db
      .updateTable('queues')
      .set({ scheduler_id: schedulerId })
      .where('id', '=', id)
      .executeTakeFirst();
    if (done.numUpdatedRows === 0n) throw new QueueRuleError('not_found', 'No such queue');
    return this.get(id);
  }

  /** Moves every queue of one scheduler to another, as when a scheduler is removed; their ids. */
  async moveScheduler(from: string, to: string): Promise<string[]> {
    const rows = await this.#db
      .updateTable('queues')
      .set({ scheduler_id: to })
      .where('scheduler_id', '=', from)
      .returning('id')
      .execute();
    return rows.map((row) => row.id);
  }

  /**
   * Puts the owner's queues other than Manual in the order of `ids`, which must name each of them
   * once; Manual stays first.
   */
  async reorder(owner: QueueOwner, ids: string[]): Promise<Queue[]> {
    await this.#db.transaction().execute(async (trx) => {
      await sql`lock table queues in share row exclusive mode`.execute(trx);
      const existing = await trx
        .selectFrom('queues')
        .select(['id', 'preset'])
        .where(FIRST[owner.kind], '=', owner.id)
        .execute();
      const movable = new Set(existing.filter((q) => q.preset !== 'manual').map((q) => q.id));
      if (
        ids.length !== movable.size ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => movable.has(id))
      ) {
        throw new QueueRuleError(
          'order_mismatch',
          'The list must name every queue but Manual once',
        );
      }
      for (const [index, queueId] of ids.entries()) {
        await trx
          .updateTable('queues')
          .set({ position: index + 1 })
          .where('id', '=', queueId)
          .execute();
      }
    });
    return this.list(owner);
  }

  /** Deletes a queue, its rows and its setting values; Manual stays. The others close the gap. */
  async remove(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const queue = await lockQueue(trx, id);
      if (queue.preset === 'manual') throw manualFixed();
      await trx
        .deleteFrom('setting_values')
        .where('level', '=', 'queue')
        .where('target_id', '=', id)
        .execute();
      await trx.deleteFrom('queues').where('id', '=', id).execute();
      const owner = ownerOf(queue);
      await sql`update queues set position = numbered.position
        from (select id, row_number() over (order by position) as position from queues
          where ${sql.ref(FIRST[owner.kind])} = ${owner.id} and preset is distinct from 'manual')
          as numbered
        where queues.id = numbered.id`.execute(trx);
    });
  }

  /**
   * Adds a row to a queue in the group chosen (spec 5.4). `from` are the rules of the row it splits
   * from, which may name an effect or a colour deleted since.
   */
  async addRow(
    queueId: string,
    input: RowInput,
    group: GroupChoice,
    from: Record<string, ColourRule[]> = {},
  ): Promise<QueueRow> {
    await checkRow(this.#db, input);
    const rowId = await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        await lockQueue(trx, queueId);
        const place = await makeRoom(trx, queueId, group, undefined);
        const row = await trx
          .insertInto('queue_rows')
          .values({
            queue_id: queueId,
            order_id: input.orderId ?? null,
            group_no: place.group,
            position: place.position,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await writeRowParts(trx, row.id, input, from);
        await renumberRows(trx, queueId);
        return row.id;
      }),
    );
    return this.row(rowId);
  }

  /** Adds several rows of one order to a queue as one group (spec 9.3). */
  async addRows(queueId: string, inputs: RowInput[], group: GroupChoice): Promise<QueueRow[]> {
    const first = inputs[0];
    if (first === undefined) return [];
    const added = [await this.addRow(queueId, first, group)];
    for (const input of inputs.slice(1)) {
      const joined = { join: added[0]?.group ?? 1 };
      added.push(await this.addRow(queueId, input, joined));
    }
    return Promise.all(added.map((row) => this.row(row.id)));
  }

  async row(id: string): Promise<QueueRow> {
    const row = await this.#db
      .selectFrom('queue_rows')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    const found = row === undefined ? undefined : (await readRows(this.#db, [row]))[0];
    if (found === undefined) throw notFound();
    return found;
  }

  /**
   * Changes a row's plates, targets or colour rules, or its kind (shared order counter spec 6.1d):
   * `orderId` gives a row outside orders to an order or, null, takes it out. The row then counts
   * only the runs of its new kind, so its count starts afresh (spec 5.8).
   */
  async updateRow(id: string, input: Partial<RowInput>): Promise<QueueRow> {
    const current = await this.row(id);
    const orderId = input.orderId === undefined ? current.orderId : input.orderId;
    await checkRow(
      this.#db,
      {
        plateIds: input.plateIds ?? current.plateIds,
        targets: input.targets ?? current.targets,
        orderId,
      },
      current.plateIds,
    );
    await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        await lockQueue(trx, current.queueId);
        if (orderId !== current.orderId) {
          await trx
            .updateTable('queue_rows')
            .set({ order_id: orderId })
            .where('id', '=', id)
            .execute();
        }
        await writeRowParts(trx, id, input, current.rules);
      }),
    );
    return this.row(id);
  }

  /**
   * Splits a row (spec 11.7d): `take` parts by part id leave what the row still has to make for a new
   * row of the same order, plates and colour rules, last in `queueId` as a group of its own. The row
   * keeps what it made and what prints. `too_many` when a part takes more than the row has left or
   * the row would keep nothing; `no_target` when nothing is taken.
   */
  async splitRow(
    id: string,
    take: Record<string, number>,
    queueId: string,
  ): Promise<{ row: QueueRow; split: QueueRow }> {
    const current = await this.row(id);
    const taken = Object.entries(take).filter(([, count]) => count > 0);
    if (taken.length === 0) throw new QueueRuleError('no_target', 'Nothing to split off');
    const kept: Record<string, number | null> = { ...current.targets };
    for (const [partId, count] of taken) {
      const part = current.progress[partId];
      const target = current.targets[partId];
      if (
        part === undefined ||
        target === undefined ||
        target === null ||
        count > part.left ||
        count >= target
      ) {
        throw new QueueRuleError('too_many', 'A split takes only what the row has left');
      }
      kept[partId] = target - count;
    }
    const groups = (await this.get(queueId)).rows.map((row) => row.group);
    const split = await this.addRow(
      queueId,
      {
        orderId: current.orderId,
        plateIds: current.plateIds,
        targets: Object.fromEntries(taken),
        rules: current.rules,
      },
      { newAt: Math.max(0, ...groups) + 1 },
      current.rules,
    );
    try {
      return { row: await this.updateRow(id, { targets: kept }), split };
    } catch (error) {
      await this.removeRow(split.id);
      throw error;
    }
  }

  /** The id of every queue of the farm, for telling them all about a farm-wide change. */
  async allIds(): Promise<string[]> {
    const rows = await this.#db.selectFrom('queues').select('id').execute();
    return rows.map((row) => row.id);
  }

  /** Moves a row to a group, a place in it, or another queue (spec 5.4). */
  async placeRow(id: string, place: RowPlace): Promise<QueueRow> {
    const current = await this.row(id);
    const target = place.queueId ?? current.queueId;
    await missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        // Lock both queues in one order, so two moves between them never wait on each other.
        for (const queueId of [...new Set([current.queueId, target])].sort()) {
          await lockQueue(trx, queueId);
        }
        // The choice names groups as they stand now; a row alone in its group leaves a gap that
        // closes, so a group after it moves up by one.
        const mates = await trx
          .selectFrom('queue_rows')
          .select('id')
          .where('queue_id', '=', current.queueId)
          .where('group_no', '=', current.group)
          .execute();
        const choice =
          target === current.queueId && mates.length === 1
            ? shiftAfter(place.group, current.group)
            : place.group;
        // Out of its place first: a far group number nobody uses, then the rest close up.
        await trx
          .updateTable('queue_rows')
          .set({ queue_id: target, group_no: 1_000_000, position: 0 })
          .where('id', '=', id)
          .execute();
        await renumberRows(trx, current.queueId);
        if (target !== current.queueId) await renumberRows(trx, target);
        const groups = await trx
          .selectFrom('queue_rows')
          .select((eb) => eb.fn.max('group_no').as('last'))
          .where('queue_id', '=', target)
          .where('id', '<>', id)
          .executeTakeFirst();
        const room = await makeRoom(
          trx,
          target,
          clampChoice(choice, groups?.last ?? 0),
          place.index,
        );
        await trx
          .updateTable('queue_rows')
          .set({ group_no: room.group, position: room.position })
          .where('id', '=', id)
          .execute();
        await renumberRows(trx, target);
      }),
    );
    return this.row(id);
  }

  /** Removes a row; its runs keep their order lines. */
  async removeRow(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('queue_rows')
        .select('queue_id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (row === undefined) throw notFound();
      await lockQueue(trx, row.queue_id);
      await trx.deleteFrom('queue_rows').where('id', '=', id).execute();
      await renumberRows(trx, row.queue_id);
    });
  }

  /** Removes the rows of a cancelled order (spec 9.4). Returns the queues that changed. */
  async removeOrderRows(orderId: string): Promise<string[]> {
    return this.#db.transaction().execute(async (trx) => {
      const rows = await trx
        .selectFrom('queue_rows')
        .select('queue_id')
        .distinct()
        .where('order_id', '=', orderId)
        .execute();
      const queueIds = rows.map((row) => row.queue_id).sort();
      for (const queueId of queueIds) await lockQueue(trx, queueId);
      await trx.deleteFrom('queue_rows').where('order_id', '=', orderId).execute();
      for (const queueId of queueIds) await renumberRows(trx, queueId);
      return queueIds;
    });
  }

  /** Where the rows of each order stand, for the orders' pages. */
  async orderRows(orderIds: string[]): Promise<Map<string, OrderRowPlace[]>> {
    const found = new Map<string, OrderRowPlace[]>();
    if (orderIds.length === 0) return found;
    const rows = await this.#db
      .selectFrom('queue_rows')
      .innerJoin('queues', 'queues.id', 'queue_rows.queue_id')
      .select([
        'queue_rows.id as row_id',
        'queue_rows.order_id',
        'queues.id as queue_id',
        'queues.location_id',
        'queues.printer_id',
        'queues.preset',
        'queues.name',
      ])
      .where('queue_rows.order_id', 'in', orderIds)
      .orderBy('queues.position')
      .orderBy('queue_rows.group_no')
      .orderBy('queue_rows.position')
      .execute();
    if (rows.length === 0) return found;
    const targets = await this.#db
      .selectFrom('queue_row_targets')
      .select(['row_id', 'part_id', 'count'])
      .where(
        'row_id',
        'in',
        rows.map((row) => row.row_id),
      )
      .execute();
    for (const row of rows) {
      if (row.order_id === null) continue;
      const list = found.get(row.order_id) ?? [];
      list.push({
        rowId: row.row_id,
        queueId: row.queue_id,
        owner:
          row.location_id !== null
            ? { kind: 'location', id: row.location_id }
            : { kind: 'printer', id: row.printer_id ?? '' },
        preset: row.preset,
        name: row.name,
        partIds: targets
          .filter((t) => t.row_id === row.row_id)
          .map((t) => t.part_id)
          .sort(),
        caps: Object.fromEntries(
          targets.filter((t) => t.row_id === row.row_id).map((t) => [t.part_id, t.count]),
        ),
      });
      found.set(row.order_id, list);
    }
    return found;
  }

  /**
   * The rows that print a plate, done ones too, with the queue each stands in and the name of the
   * queue's location or printer; in the order of the queues, then of the rows.
   */
  async plateRows(plateId: string): Promise<PlateRow[]> {
    const rows = await this.#db
      .selectFrom('queue_rows')
      .innerJoin('queue_row_variants', 'queue_row_variants.row_id', 'queue_rows.id')
      .innerJoin('queues', 'queues.id', 'queue_rows.queue_id')
      .leftJoin('locations', 'locations.id', 'queues.location_id')
      .leftJoin('printers', 'printers.id', 'queues.printer_id')
      .selectAll('queue_rows')
      .select([
        'queues.location_id',
        'queues.printer_id',
        'queues.preset',
        'queues.name as queue_name',
        'locations.name as location_name',
        'printers.name as printer_name',
      ])
      .where('queue_row_variants.plate_id', '=', plateId)
      .orderBy('queues.printer_id', (ob) => ob.nullsFirst())
      .orderBy('locations.name')
      .orderBy('printers.name')
      .orderBy('queues.position')
      .orderBy('queue_rows.group_no')
      .orderBy('queue_rows.position')
      .execute();
    const read = await readRows(this.#db, rows);
    return rows.flatMap((stored, index) => {
      const row = read[index];
      if (row === undefined) return [];
      return [
        {
          row,
          queue: {
            id: stored.queue_id,
            owner:
              stored.location_id !== null
                ? { kind: 'location' as const, id: stored.location_id }
                : { kind: 'printer' as const, id: stored.printer_id ?? '' },
            preset: stored.preset,
            name: stored.queue_name,
          },
          ownerName: stored.location_name ?? stored.printer_name ?? '',
        },
      ];
    });
  }

  /**
   * Archives a plate and takes it out of the rows that print it, in one go: `replaceWith` takes its
   * place in each row (only once where the row has it already), or with null the plate leaves its
   * rows and a row left with no plate leaves its queue. The replacement must be another plate, not
   * archived, that makes the parts of each row. Returns the queues that changed.
   */
  async archivePlate(plateId: string, replaceWith: string | null): Promise<string[]> {
    return missingIsNotFound(() =>
      this.#db.transaction().execute(async (trx) => {
        const plate = await trx
          .selectFrom('plates')
          .select('id')
          .where('id', '=', plateId)
          .forUpdate()
          .executeTakeFirst();
        if (plate === undefined) throw notFound();
        const using = await trx
          .selectFrom('queue_rows')
          .innerJoin('queue_row_variants', 'queue_row_variants.row_id', 'queue_rows.id')
          .select(['queue_rows.id', 'queue_rows.queue_id'])
          .where('queue_row_variants.plate_id', '=', plateId)
          .execute();
        const queueIds = [...new Set(using.map((row) => row.queue_id))].sort();
        for (const queueId of queueIds) await lockQueue(trx, queueId);
        if (replaceWith === plateId) {
          throw new QueueRuleError('plate_archived', 'A plate cannot replace itself');
        }
        const rows =
          using.length === 0
            ? []
            : await readRows(
                trx,
                await trx
                  .selectFrom('queue_rows')
                  .selectAll()
                  .where(
                    'id',
                    'in',
                    using.map((row) => row.id),
                  )
                  .execute(),
              );
        for (const row of rows) {
          const plateIds = [
            ...new Set(row.plateIds.map((id) => (id === plateId ? replaceWith : id))),
          ].filter((id): id is string => id !== null);
          if (plateIds.length === 0) {
            await trx.deleteFrom('queue_rows').where('id', '=', row.id).execute();
            continue;
          }
          if (replaceWith !== null) {
            await checkRow(
              trx,
              { plateIds, targets: row.targets, orderId: row.orderId },
              row.plateIds,
            );
          }
          await writeRowParts(trx, row.id, { plateIds });
        }
        for (const queueId of queueIds) await renumberRows(trx, queueId);
        await trx
          .updateTable('plates')
          .set({ archived_at: sql`coalesce(archived_at, now())` })
          .where('id', '=', plateId)
          .execute();
        return queueIds;
      }),
    );
  }

  /** The plates of every row that still needs parts, by queue id, for the printers' storage. */
  async activePlates(): Promise<Array<{ queueId: string; owner: QueueOwner; plateIds: string[] }>> {
    const queues = await this.#db.selectFrom('queues').selectAll().execute();
    return (await readQueues(this.#db, queues)).map((queue) => ({
      queueId: queue.id,
      owner: queue.owner,
      plateIds: [...new Set(queue.rows.filter((row) => !row.done).flatMap((row) => row.plateIds))],
    }));
  }
}

/** A group choice once the group `left` closes: groups after it move up by one. */
function shiftAfter(choice: GroupChoice, left: number): GroupChoice {
  if ('join' in choice) return choice.join > left ? { join: choice.join - 1 } : choice;
  return choice.newAt > left ? { newAt: choice.newAt - 1 } : choice;
}

/** A join of a group that is gone becomes a new last group; a new group beyond the end goes last. */
function clampChoice(choice: GroupChoice, last: number): GroupChoice {
  if ('join' in choice)
    return choice.join >= 1 && choice.join <= last ? choice : { newAt: last + 1 };
  return { newAt: Math.min(Math.max(1, choice.newAt), last + 1) };
}

function notFound(): QueueRuleError {
  return new QueueRuleError('not_found', 'No such queue or row');
}

function checkColour(colour: string): void {
  if (!isQueueColour(colour)) {
    throw new QueueRuleError('bad_colour', 'A queue colour is a palette name or #rrggbb');
  }
}

function manualFixed(): QueueRuleError {
  return new QueueRuleError('manual_fixed', 'The Manual queue cannot be changed, moved or deleted');
}

/** Turns a foreign key violation (a queue, plate, part, order or colour that is gone) into `not_found`. */
async function missingIsNotFound<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === '23503') throw notFound();
    throw error;
  }
}
