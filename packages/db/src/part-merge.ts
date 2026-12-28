import {
  type Clock,
  joinMargins,
  type Margin,
  marginFor,
  type OrderState,
  type PartRole,
  pairColours,
  type QueuePreset,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import { ruleColumns } from './colour-rule-rows.ts';
import type { Database } from './database.ts';
import type { FileStore } from './files/store.ts';
import { type OrderWithNeeds, readOrders, rulesKey, settleState } from './orders.ts';
import type { PartRepository, StoredPart } from './parts.ts';
import { readRows } from './queues.ts';

type Trx = Transaction<Database>;

/**
 * Every column that names a part or a colour of a part, as `table.column`, and how a merge treats
 * it. A test compares the foreign keys and the jsonb columns of the database with these lists, so a
 * new table cannot be forgotten.
 */
export const PART_COLUMNS = {
  /** References to `parts` and `part_roles`, moved by `mergeInto`. */
  references: [
    'bom_lines.part_id',
    'order_colour_rules.part_id',
    'order_colour_rules.role_id',
    'order_made_parts.part_id',
    'order_parts.part_id',
    'orders.part_id',
    'part_merges.part_id',
    'part_roles.part_id',
    'plate_version_objects.part_id',
    'plate_version_parts.part_id',
    'plate_version_roles.part_id',
    'plate_version_roles.role_id',
    'print_run_allocations.part_id',
    'queue_row_colour_rules.part_id',
    'queue_row_colour_rules.role_id',
    'queue_row_targets.part_id',
  ],
  /** Columns that hold ids without a reference: counts by part, a pause, the use of a picture. */
  loose: ['file_usage.ref_id', 'pauses.target_id', 'print_runs.rejects', 'print_runs.yields'],
  /** Documents where the id of the part that went is replaced wherever it stands. */
  documents: [
    'fill_beds.objects',
    'plate_uploads.proposal',
    'proposals.input',
    'proposals.outcome',
    'proposals.view',
  ],
  /** Logs of what the farm saw at the time; they keep the old id until they are pruned. */
  kept: ['player_decisions.input', 'player_decisions.reasons'],
} as const;

/** A part to merge into another. */
export interface MergeSource {
  partId: string;
  /** Its colours by id, each with the colour of the part that stays; by name and order when left out. */
  colours?: Record<string, string>;
}

/** Why two parts cannot become one: the farm tells them apart by colour (merging parts spec 4). */
export type MergeObstacle = {
  /** The part to merge that it is about. */
  partId: string;
} & (
  | { kind: 'colour_count' }
  | { kind: 'order'; orderId: string; name: string }
  | {
      kind: 'row';
      queueId: string;
      name: string | null;
      preset: QueuePreset | null;
      /** The queue's location or printer. */
      owner: string;
    }
  | { kind: 'plate'; plateId: string; name: string; version: number }
);

/** What a merge changes (merging parts spec 5). */
export interface MergeEffect {
  /** The products; `quantity` is that of the joined line of one that had both parts, null otherwise. */
  products: Array<{ id: string; name: string; quantity: number | null }>;
  plates: Array<{ id: string; name: string }>;
  /** Active and paused orders; `completes` for one whose parts are all made once they count together. */
  orders: Array<{ id: string; name: string; completes: boolean }>;
  /** How many done and cancelled orders. */
  closedOrders: number;
  rows: number;
  /** The queues those rows stand in. */
  queueIds: string[];
  prints: number;
  /** How many of the prints have not ended. */
  running: number;
  /** Whether a pause of a merged part comes to hold for the part that stays. */
  pauses: boolean;
  obstacles: MergeObstacle[];
}

/** A merge that something is in the way of. */
export class MergeRefused extends Error {
  readonly obstacles: MergeObstacle[];

  constructor(obstacles: MergeObstacle[]) {
    super('The parts are told apart by colour');
    this.obstacles = obstacles;
  }
}

/** What several sources change together, each thing once. */
class Tally {
  readonly products = new Map<string, MergeEffect['products'][number]>();
  readonly plates = new Map<string, MergeEffect['plates'][number]>();
  readonly orders = new Map<string, { id: string; name: string; state: OrderState }>();
  readonly completed = new Set<string>();
  readonly rows = new Map<string, string>();
  readonly runs = new Map<string, boolean>();
  readonly obstacles: MergeObstacle[] = [];
  pauses = false;

  effect(): MergeEffect {
    const byName = <T extends { name: string }>(list: Iterable<T>) =>
      [...list].sort((a, b) => a.name.localeCompare(b.name));
    const orders = byName(this.orders.values());
    const open = orders.filter(({ state }) => state === 'active' || state === 'paused');
    return {
      products: byName(this.products.values()),
      plates: byName(this.plates.values()),
      orders: open.map(({ id, name }) => ({ id, name, completes: this.completed.has(id) })),
      closedOrders: orders.length - open.length,
      rows: this.rows.size,
      queueIds: [...new Set(this.rows.values())].sort(),
      prints: this.runs.size,
      running: [...this.runs.values()].filter(Boolean).length,
      pauses: this.pauses,
      obstacles: this.obstacles,
    };
  }
}

/** Ends the transaction of a preview without keeping anything. */
class RolledBack extends Error {}

/** Makes parts of the catalog that are the same thing one part (merging parts spec). */
export class PartMergeRepository {
  readonly #db: Kysely<Database>;
  readonly #files: FileStore;
  readonly #parts: Pick<PartRepository, 'get'>;
  readonly #clock: Clock;

  constructor(
    db: Kysely<Database>,
    deps: { files: FileStore; parts: Pick<PartRepository, 'get'>; clock: Clock },
  ) {
    this.#db = db;
    this.#files = deps.files;
    this.#parts = deps.parts;
    this.#clock = deps.clock;
  }

  /** What the merge would change, by running it and taking it back. */
  async preview(intoId: string, sources: readonly MergeSource[]): Promise<MergeEffect> {
    let effect: MergeEffect | undefined;
    try {
      await this.#db.transaction().execute(async (trx) => {
        effect = (await this.#merge(trx, intoId, sources, null)).effect;
        throw new RolledBack();
      });
    } catch (error) {
      if (!(error instanceof RolledBack) || effect === undefined) throw error;
    }
    return effect as MergeEffect;
  }

  /**
   * Moves everything the sources are named by to the part and deletes them, all or nothing. Refused
   * with `MergeRefused` while colour tells the parts apart.
   */
  async merge(
    intoId: string,
    sources: readonly MergeSource[],
    by: string | null,
  ): Promise<{ part: StoredPart; effect: MergeEffect }> {
    const { effect, released } = await this.#db.transaction().execute(async (trx) => {
      const merged = await this.#merge(trx, intoId, sources, by);
      if (merged.effect.obstacles.length > 0) throw new MergeRefused(merged.effect.obstacles);
      return merged;
    });
    await this.#files.purge(released);
    const part = await this.#parts.get(intoId);
    if (part === null) throw new CatalogRuleError('not_found', 'No such part');
    return { part, effect };
  }

  async #merge(
    trx: Trx,
    intoId: string,
    sources: readonly MergeSource[],
    by: string | null,
  ): Promise<{ effect: MergeEffect; released: string[] }> {
    const ids = [intoId, ...sources.map(({ partId }) => partId)];
    if (sources.length === 0 || new Set(ids).size !== ids.length) {
      throw new CatalogRuleError('same_part', 'A part merges with other parts, each named once');
    }
    await lockWork(trx, ids);
    const tally = new Tally();
    const released: string[] = [];
    for (const source of sources) {
      released.push(...(await this.#mergeOne(trx, intoId, source, by, tally)));
    }
    return { effect: tally.effect(), released };
  }

  async #mergeOne(
    trx: Trx,
    intoId: string,
    source: MergeSource,
    by: string | null,
    tally: Tally,
  ): Promise<string[]> {
    const into = await partRow(trx, intoId);
    const from = await partRow(trx, source.partId);
    const pairs = pairsOf(from.roles, into.roles, source.colours);
    if (pairs === null) {
      tally.obstacles.push({ kind: 'colour_count', partId: from.id });
      return [];
    }
    const merge: Merge = { trx, from: from.id, into: into.id, pairs, tally };
    const both = await moveOrders(merge);
    await moveProducts(merge);
    await moveRows(merge);
    await movePlates(merge);
    await moveRuns(merge);
    await movePause(merge);
    await moveDocuments(merge);
    await trx
      .updateTable('part_merges')
      .set({ part_id: into.id })
      .where('part_id', '=', from.id)
      .execute();
    await trx
      .insertInto('part_merges')
      .values({
        old_id: from.id,
        part_id: into.id,
        name: from.name,
        merged_at: this.#clock.now(),
        merged_by: by,
      })
      .execute();
    if (into.image_id === null && from.image_id !== null) {
      await trx
        .updateTable('parts')
        .set({ image_id: from.image_id })
        .where('id', '=', into.id)
        .execute();
      const picture = { sha256: from.image_id, consumer: 'part', refId: into.id, role: 'picture' };
      await this.#files.attach(trx, picture);
    }
    const released = await this.#files.detach(trx, { consumer: 'part', refId: from.id });
    await trx.deleteFrom('parts').where('id', '=', from.id).execute();
    // Too many of one part may cover what an order lacked of the other.
    for (const id of both) {
      if (await settleState(trx, id)) tally.completed.add(id);
    }
    return released;
  }
}

/** One part going into another, inside the transaction. */
interface Merge {
  trx: Trx;
  from: string;
  into: string;
  /** Each colour of the part that goes with that of the part that stays. */
  pairs: ReadonlyMap<string, string>;
  tally: Tally;
}

/**
 * Locks what a merge rewrites in the order other changes lock it: prints, orders, the queues of
 * their rows, then the parts, which holds back every new row that would name one of them.
 */
async function lockWork(trx: Trx, partIds: string[]): Promise<void> {
  // A print that settles or goes on to its next pass holds its row and then refers to its orders.
  await sql`select id from print_runs where jsonb_exists_any(yields, ${partIds})
      or id in (select run_id from print_run_allocations where part_id = any(${partIds}))
    order by id for update`.execute(trx);
  await sql`select id from orders where ${namesPart(partIds)} order by id for update`.execute(trx);
  await sql`select id from queues where id in (
      select queue_id from queue_rows join queue_row_targets on row_id = queue_rows.id
      where part_id = any(${partIds}))
    order by id for update`.execute(trx);
  await sql`select id from parts where id = any(${partIds}) order by id for update`.execute(trx);
}

/** The condition of the orders that need one of the parts or say something of it. */
const namesPart = (partIds: string[]) => sql<boolean>`(part_id = any(${partIds})
  or product_id in (select product_id from bom_lines where part_id = any(${partIds}))
  or id in (select order_id from order_parts where part_id = any(${partIds}))
  or id in (select order_id from order_colour_rules where part_id = any(${partIds}))
  or id in (select order_id from order_made_parts where part_id = any(${partIds})))`;

async function partRow(trx: Trx, id: string) {
  const part = await trx.selectFrom('parts').selectAll().where('id', '=', id).executeTakeFirst();
  if (part === undefined) throw new CatalogRuleError('not_found', 'No such part');
  if (part.archived_at !== null) {
    throw new CatalogRuleError('archived_part', `${part.name} is archived; restore it first`);
  }
  const roles = await trx
    .selectFrom('part_roles')
    .select(['id', 'name', 'position'])
    .where('part_id', '=', id)
    .orderBy('position')
    .execute();
  return { ...part, roles };
}

/** The pairs a person said, or the usual ones; null for different numbers of colours. */
function pairsOf(
  from: readonly PartRole[],
  into: readonly PartRole[],
  said: Record<string, string> | undefined,
): Map<string, string> | null {
  const usual = pairColours(from, into);
  if (said === undefined || usual === null) return usual;
  const targets = new Set(Object.values(said));
  const whole =
    Object.keys(said).length === from.length &&
    from.every((role) => said[role.id] !== undefined) &&
    into.every((role) => targets.has(role.id));
  if (!whole) {
    throw new CatalogRuleError('role_mismatch', 'Each colour goes with one of the other part');
  }
  return new Map(Object.entries(said));
}

/** The rules under the colours of the part that stays. */
const paired = <T extends { roleId: string }>(rules: readonly T[], pairs: Merge['pairs']): T[] =>
  rules.map((rule) => ({ ...rule, roleId: pairs.get(rule.roleId) ?? rule.roleId }));

/**
 * Moves counts by part that are one row per part and `key`: they add up where both parts have one,
 * and null stays null.
 */
async function addUp(
  { trx, from, into }: Merge,
  table: 'order_made_parts' | 'plate_version_parts' | 'queue_row_targets',
  key: 'order_id' | 'version_id' | 'row_id',
): Promise<void> {
  const t = sql.table(table);
  const k = sql.ref(key);
  // The hand-counted parts of an order are never 0: two that cancel out leave no row.
  await sql`delete from ${t} where part_id in (${from}, ${into}) and ${k} in (
    select a.${k} from ${t} a join ${t} b on a.${k} = b.${k}
    where a.part_id = ${from} and b.part_id = ${into} and a.count + b.count = 0)`.execute(trx);
  await sql`update ${t} as kept set count = kept.count + gone.count from ${t} as gone
    where kept.${k} = gone.${k} and kept.part_id = ${into} and gone.part_id = ${from}`.execute(trx);
  await sql`delete from ${t} where part_id = ${from}
    and ${k} in (select ${k} from ${t} where part_id = ${into})`.execute(trx);
  await sql`update ${t} set part_id = ${into} where part_id = ${from}`.execute(trx);
}

/**
 * Moves the colours of the part to those of the part that stays, in a table with one row per colour
 * and `key`. Where both have a row, that of the part that stays is kept.
 */
async function moveColours(
  { trx, into, pairs }: Merge,
  table: 'plate_version_roles' | 'queue_row_colour_rules',
  key: 'version_id' | 'row_id',
): Promise<void> {
  const t = sql.table(table);
  const k = sql.ref(key);
  for (const [gone, kept] of pairs) {
    await sql`delete from ${t} where role_id = ${gone}
      and ${k} in (select ${k} from ${t} where role_id = ${kept})`.execute(trx);
    await sql`update ${t} set role_id = ${kept}, part_id = ${into} where role_id = ${gone}`.execute(
      trx,
    );
  }
}

/** The margins the two lines of a product had, when it has both. */
interface JoinedLine {
  from: { margin: Margin; quantity: number };
  into: { margin: Margin; quantity: number };
}

/** The products with both parts and their two lines, by product id. */
async function joinedLines({ trx, from, into }: Merge): Promise<Map<string, JoinedLine>> {
  const rows = await trx
    .selectFrom('bom_lines')
    .selectAll()
    .where('part_id', 'in', [from, into])
    .execute();
  const line = (row: (typeof rows)[number]) => ({
    quantity: row.quantity,
    margin:
      row.margin_kind === null || row.margin_value === null
        ? null
        : { kind: row.margin_kind, value: row.margin_value },
  });
  return new Map(
    rows.flatMap((row): Array<[string, JoinedLine]> => {
      const other = rows.find((one) => one.product_id === row.product_id && one.part_id === into);
      return row.part_id !== from || other === undefined
        ? []
        : [[row.product_id, { from: line(row), into: line(other) }]];
    }),
  );
}

/**
 * Moves the orders: their target, margins, colour rules and hand-counted parts. Call it before the
 * products change. Returns the orders that needed both parts.
 */
async function moveOrders(merge: Merge): Promise<string[]> {
  const { trx, from, into, pairs, tally } = merge;
  const orders = await readOrders(
    trx,
    await trx
      .selectFrom('orders')
      .selectAll()
      .where(namesPart([from]))
      .execute(),
  );
  const lines = await joinedLines(merge);
  const needsBoth: string[] = [];
  for (const order of orders) {
    const needed = order.needs.map((need) => need.partId);
    if (needed.includes(from)) {
      tally.orders.set(order.id, { id: order.id, name: order.name, state: order.state });
    }
    const gone = order.parts.find((part) => part.partId === from);
    const kept = order.parts.find((part) => part.partId === into);
    const goneRules = paired(gone?.rules ?? [], pairs);
    // What an order says of a part it no longer needs gives way to what it says of one it does.
    let rules = kept?.rules ?? goneRules;
    let margin = kept === undefined ? (gone?.margin ?? null) : kept.margin;
    if (needed.includes(from) && needed.includes(into)) {
      needsBoth.push(order.id);
      const open = order.state === 'active' || order.state === 'paused';
      if (open && rulesKey(goneRules) !== rulesKey(kept?.rules ?? [])) {
        tally.obstacles.push({ kind: 'order', partId: from, orderId: order.id, name: order.name });
      }
      rules = kept?.rules ?? [];
      margin = joinedMargin(merge, order, lines);
    } else if (needed.includes(from)) {
      rules = goneRules;
      margin = gone?.margin ?? null;
    }
    if (gone === undefined && kept === undefined && margin === null) continue;
    for (const table of ['order_colour_rules', 'order_parts'] as const) {
      await trx
        .deleteFrom(table)
        .where('order_id', '=', order.id)
        .where('part_id', 'in', [from, into])
        .execute();
    }
    await trx
      .insertInto('order_parts')
      .values({
        order_id: order.id,
        part_id: into,
        margin_kind: margin?.kind ?? null,
        margin_value: margin?.value ?? null,
      })
      .execute();
    if (rules.length > 0) {
      await trx
        .insertInto('order_colour_rules')
        .values(rules.map((rule) => ({ order_id: order.id, part_id: into, ...ruleColumns(rule) })))
        .execute();
    }
  }
  await addUp(merge, 'order_made_parts', 'order_id');
  await trx.updateTable('orders').set({ part_id: into }).where('part_id', '=', from).execute();
  return needsBoth;
}

/**
 * The own margin of an order that needs both parts, null to follow its product. The order never
 * needs more than before: where the joined margin would give more spares, or does not hold what the
 * two said, the exact number stands instead.
 */
function joinedMargin(
  { from, into }: Merge,
  order: OrderWithNeeds,
  lines: ReadonlyMap<string, JoinedLine>,
): Margin {
  const line = order.target.kind === 'product' ? lines.get(order.target.productId) : undefined;
  if (order.target.kind !== 'product' || line === undefined) return null;
  const own = (partId: string) =>
    order.parts.find((part) => part.partId === partId)?.margin ?? null;
  const joined = joinMargins(
    { ...line.from, margin: own(from) ?? line.from.margin },
    { ...line.into, margin: own(into) ?? line.into.margin },
  );
  const quantity = line.from.quantity + line.into.quantity;
  const before = order.needs
    .filter((need) => need.partId === from || need.partId === into)
    .reduce((sum, need) => sum + need.margin, 0);
  if (!joined.exact || marginFor(joined.margin, order.target.kits, quantity) > before) {
    return { kind: 'count', value: before };
  }
  return own(from) === null && own(into) === null ? null : joined.margin;
}

/** Moves the lines of products; one with both parts keeps one line with both quantities. */
async function moveProducts(merge: Merge): Promise<void> {
  const { trx, from, into, tally } = merge;
  const lines = await joinedLines(merge);
  const products = await trx
    .selectFrom('products')
    .innerJoin('bom_lines', 'bom_lines.product_id', 'products.id')
    .select(['products.id', 'products.name'])
    .where('bom_lines.part_id', '=', from)
    .execute();
  for (const product of products) {
    const line = lines.get(product.id);
    const quantity = line === undefined ? null : line.from.quantity + line.into.quantity;
    const known = tally.products.get(product.id)?.quantity ?? null;
    tally.products.set(product.id, { ...product, quantity: quantity ?? known });
    if (line === undefined) continue;
    const { margin } = joinMargins(line.from, line.into);
    await trx
      .deleteFrom('bom_lines')
      .where('product_id', '=', product.id)
      .where('part_id', '=', from)
      .execute();
    await trx
      .updateTable('bom_lines')
      .set({
        quantity: line.from.quantity + line.into.quantity,
        margin_kind: margin?.kind ?? null,
        margin_value: margin?.value ?? null,
      })
      .where('product_id', '=', product.id)
      .where('part_id', '=', into)
      .execute();
  }
  await trx.updateTable('bom_lines').set({ part_id: into }).where('part_id', '=', from).execute();
}

/** Moves the targets, caps and colour rules of queue rows. */
async function moveRows(merge: Merge): Promise<void> {
  const { trx, from, into, pairs, tally } = merge;
  const found = await trx
    .selectFrom('queue_rows')
    .innerJoin('queue_row_targets', 'queue_row_targets.row_id', 'queue_rows.id')
    .selectAll('queue_rows')
    .where('queue_row_targets.part_id', '=', from)
    .execute();
  for (const row of found) tally.rows.set(row.id, row.queue_id);
  const apart = new Set<string>();
  for (const row of await readRows(trx, found)) {
    if (row.done || !(into in row.targets)) continue;
    const gone = rulesKey(paired(row.rules[from] ?? [], pairs));
    if (gone !== rulesKey(row.rules[into] ?? [])) apart.add(row.queueId);
  }
  if (apart.size > 0) {
    const queues = await trx
      .selectFrom('queues')
      .leftJoin('locations', 'locations.id', 'queues.location_id')
      .leftJoin('printers', 'printers.id', 'queues.printer_id')
      .select([
        'queues.id',
        'queues.name',
        'queues.preset',
        'locations.name as location',
        'printers.name as printer',
      ])
      .where('queues.id', 'in', [...apart])
      .orderBy('queues.position')
      .execute();
    for (const { id, name, preset, location, printer } of queues) {
      const owner = location ?? printer ?? '';
      tally.obstacles.push({ kind: 'row', partId: from, queueId: id, name, preset, owner });
    }
  }
  // A rule goes with its target: of a row with only one of the parts, that part's rules stay.
  const rulesOf = (gone: string, kept: string) =>
    sql`delete from queue_row_colour_rules where part_id = ${gone}
      and row_id in (select row_id from queue_row_targets where part_id = ${kept})`;
  await rulesOf(from, into).execute(trx);
  await sql`delete from queue_row_colour_rules where part_id = ${into}
    and row_id in (select row_id from queue_row_targets where part_id = ${from})
    and row_id not in (select row_id from queue_row_targets where part_id = ${into})`.execute(trx);
  await moveColours(merge, 'queue_row_colour_rules', 'row_id');
  await addUp(merge, 'queue_row_targets', 'row_id');
}

/** Moves what plate versions print: their yields, objects and colour maps. */
async function movePlates(merge: Merge): Promise<void> {
  const { trx, from, into, pairs, tally } = merge;
  const versions = await trx
    .selectFrom('plate_version_parts')
    .innerJoin('plate_versions', 'plate_versions.id', 'plate_version_parts.version_id')
    .innerJoin('plates', 'plates.id', 'plate_versions.plate_id')
    .select(['plate_versions.id', 'plate_versions.number', 'plates.id as plateId', 'plates.name'])
    .where('plate_version_parts.part_id', '=', from)
    .where('plate_versions.deleted_at', 'is', null)
    .orderBy('plates.name')
    .orderBy('plate_versions.number')
    .execute();
  for (const { plateId, name } of versions) tally.plates.set(plateId, { id: plateId, name });
  // Only a version that can print counts: a version whose files are gone never starts again.
  const roles = await trx
    .selectFrom('plate_version_roles')
    .innerJoin('plate_version_files', (join) =>
      join
        .onRef('plate_version_files.version_id', '=', 'plate_version_roles.version_id')
        .on('plate_version_files.role', '=', 'marked'),
    )
    .select([
      'plate_version_roles.version_id',
      'plate_version_roles.role_id',
      'plate_version_roles.slot',
    ])
    .where('plate_version_roles.part_id', 'in', [from, into])
    .execute();
  const slotOf = new Map(roles.map((role) => [`${role.version_id} ${role.role_id}`, role.slot]));
  for (const { id, plateId, name, number } of versions) {
    const apart = [...pairs].some(([gone, kept]) => {
      const mine = slotOf.get(`${id} ${gone}`);
      const theirs = slotOf.get(`${id} ${kept}`);
      return mine !== undefined && theirs !== undefined && mine !== theirs;
    });
    if (apart)
      tally.obstacles.push({ kind: 'plate', partId: from, plateId, name, version: number });
  }
  await moveColours(merge, 'plate_version_roles', 'version_id');
  await addUp(merge, 'plate_version_parts', 'version_id');
  await trx
    .updateTable('plate_version_objects')
    .set({ part_id: into })
    .where('part_id', '=', from)
    .execute();
}

/** Moves what prints made: their lines, yields and rejects. */
async function moveRuns({ trx, from, into, tally }: Merge): Promise<void> {
  const { rows: runs } = await sql<{ id: string; open: boolean }>`
    select id, state <> 'ended' as open from print_runs
    where jsonb_exists(yields, ${from}) or jsonb_exists(rejects, ${from})
      or id in (select run_id from print_run_allocations where part_id = ${from})`.execute(trx);
  for (const { id, open } of runs) tally.runs.set(id, open);
  if (runs.length === 0) return;
  const ids = runs.map(({ id }) => id);
  await trx
    .updateTable('print_run_allocations')
    .set({ part_id: into })
    .where('part_id', '=', from)
    .execute();
  // Two lines for one order become one, in the place of the first.
  await sql`update print_run_allocations as line set count = joined.count
    from (select run_id, order_id, min(position) as position, sum(count)::int as count
      from print_run_allocations where part_id = ${into} and run_id = any(${ids})
      group by run_id, order_id having count(*) > 1) as joined
    where line.run_id = joined.run_id and line.position = joined.position`.execute(trx);
  await sql`delete from print_run_allocations as line using print_run_allocations as first
    where line.part_id = ${into} and first.part_id = ${into} and line.run_id = any(${ids})
      and first.run_id = line.run_id and first.position < line.position
      and first.order_id is not distinct from line.order_id`.execute(trx);
  for (const column of ['yields', 'rejects'] as const) {
    const counts = sql.ref(column);
    await sql`update print_runs set ${counts} = (${counts} - ${from}::text) || jsonb_build_object(
        ${into}::text, coalesce((${counts} ->> ${into}::text)::int, 0) + (${counts} ->> ${from}::text)::int)
      where jsonb_exists(${counts}, ${from})`.execute(trx);
  }
}

/** A pause of either part holds for the one that stays; of two, the one that ends later. */
async function movePause({ trx, from, into, tally }: Merge): Promise<void> {
  const pauses = await trx
    .selectFrom('pauses')
    .selectAll()
    .where('target_kind', '=', 'part')
    .where('target_id', 'in', [from, into])
    .execute();
  const gone = pauses.find((pause) => pause.target_id === from);
  if (gone === undefined) return;
  const kept = pauses.find((pause) => pause.target_id === into);
  const later =
    kept === undefined || (kept.until !== null && (gone.until === null || gone.until > kept.until));
  await trx
    .deleteFrom('pauses')
    .where('id', '=', later && kept !== undefined ? kept.id : gone.id)
    .$if(later && kept === undefined, (query) => query.where(sql<boolean>`false`))
    .execute();
  if (!later) return;
  await trx.updateTable('pauses').set({ target_id: into }).where('id', '=', gone.id).execute();
  if (kept === undefined) tally.pauses = true;
}

/** Puts the id of the part that stays where a stored document names the other. */
async function moveDocuments({ trx, from, into }: Merge): Promise<void> {
  for (const place of PART_COLUMNS.documents) {
    const [table = '', name = ''] = place.split('.');
    const column = sql.ref(name);
    const { rows } = await sql<{ id: string; document: unknown }>`
      select id, ${column} as document from ${sql.table(table)}
      where ${column}::text like ${`%${from}%`} for update`.execute(trx);
    for (const { id, document } of rows) {
      const moved = JSON.stringify(renamed(document, from, into));
      await sql`update ${sql.table(table)} set ${column} = ${moved}::jsonb where id = ${id}`.execute(
        trx,
      );
    }
  }
}

/**
 * A document with the id of a part in place of another's. Counts that come under one key add up, and
 * null, which is no limit, stays null.
 */
function renamed(value: unknown, from: string, into: string): unknown {
  if (typeof value === 'string') return value.replaceAll(from, into);
  if (Array.isArray(value)) return value.map((one) => renamed(one, from, into));
  if (typeof value !== 'object' || value === null) return value;
  const result: Record<string, unknown> = {};
  for (const [key, one] of Object.entries(value)) {
    const name = key.replaceAll(from, into);
    const moved = renamed(one, from, into);
    const known = result[name];
    if (typeof known === 'number' && typeof moved === 'number') result[name] = known + moved;
    else if (known !== null) result[name] = moved;
  }
  return result;
}
