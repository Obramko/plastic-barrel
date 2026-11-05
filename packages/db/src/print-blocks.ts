import type {
  Announcement,
  BlockScope,
  BlockTiming,
  PrintBlock,
  PrintBlockPolicy,
  WeeklyStretch,
} from '@plastic-barrel/core';
import { type Kysely, type Selectable, sql, type Transaction, type Updateable } from 'kysely';
import type { Database, PrintBlocksTable } from './database.ts';

/** What the author gives for a new block; the repository adds the rest. */
export type NewPrintBlock = Omit<PrintBlock, 'id' | 'createdAt' | 'liftedAt' | 'liftedBy'>;

/** What may change on a block in force or scheduled; `setById` and `setBy` name who changed it. */
export type PrintBlockChanges = Partial<
  Pick<PrintBlock, 'scope' | 'note' | 'timing' | 'policy' | 'announce' | 'setById' | 'setBy'>
>;

/** Print blocks (scheduler spec 5): those in force or scheduled, and the history of lifted ones. */
export class PrintBlockRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /**
   * The blocks not lifted whose window has not ended at `now`: a one-off block with an `until` at or
   * before `now` is over, though nobody lifted it. Oldest first.
   */
  async listOpen(now: Date): Promise<PrintBlock[]> {
    const rows = await this.#db
      .selectFrom('print_blocks')
      .selectAll()
      .where(isOpen(now))
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toBlock);
  }

  async get(id: string): Promise<PrintBlock | null> {
    const row = await this.#db
      .selectFrom('print_blocks')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toBlock(row);
  }

  async create(block: NewPrintBlock, now: Date): Promise<PrintBlock> {
    const row = await this.#db
      .insertInto('print_blocks')
      .values({
        ...scopeColumns(block.scope),
        ...timingColumns(block.timing),
        ...policyColumns(block.policy),
        note: block.note,
        announce: JSON.stringify(block.announce),
        set_by_id: block.setById,
        set_by: block.setBy,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return toBlock(row);
  }

  /** Changes a block; null when there is none or it was lifted. */
  async update(id: string, changes: PrintBlockChanges, now: Date): Promise<PrintBlock | null> {
    const values: Updateable<PrintBlocksTable> = {};
    if (changes.scope !== undefined) Object.assign(values, scopeColumns(changes.scope));
    if (changes.timing !== undefined) Object.assign(values, timingColumns(changes.timing));
    if (changes.policy !== undefined) Object.assign(values, policyColumns(changes.policy));
    if (changes.note !== undefined) values.note = changes.note;
    if (changes.announce !== undefined) values.announce = JSON.stringify(changes.announce);
    if (changes.setById !== undefined) values.set_by_id = changes.setById;
    if (changes.setBy !== undefined) values.set_by = changes.setBy;
    if (Object.keys(values).length === 0) {
      const block = await this.get(id);
      return block === null || block.liftedAt !== null ? null : block;
    }
    const row = await this.#db
      .updateTable('print_blocks')
      .set({ ...values, updated_at: now })
      .where('id', '=', id)
      .where('lifted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toBlock(row);
  }

  /**
   * Lifts a block and keeps its row for the history; `by` is a username. Null when there is none or
   * it was lifted already, so the first lift stays on record.
   */
  async lift(id: string, by: string, at: Date): Promise<PrintBlock | null> {
    const row = await this.#db
      .updateTable('print_blocks')
      .set({ lifted_at: at, lifted_by: by, updated_at: at })
      .where('id', '=', id)
      .where('lifted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return row === undefined ? null : toBlock(row);
  }

  /** Every block, newest first, lifted and over ones included. */
  async history(limit: number): Promise<PrintBlock[]> {
    const rows = await this.#db
      .selectFrom('print_blocks')
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit)
      .execute();
    return rows.map(toBlock);
  }
}

/**
 * The condition for "in force or scheduled at `now`": not lifted, and for a one-off block, no end or an
 * end after `now`.
 */
function isOpen(now: Date) {
  return sql<boolean>`print_blocks.lifted_at is null
    and (print_blocks.timing_kind = 'weekly'
      or print_blocks.once_until is null
      or print_blocks.once_until > ${now})`;
}

/** Whether a block still open at `now` is on this place or printer; deleting it is refused then. */
export async function hasOpenBlock(
  db: Kysely<Database> | Transaction<Database>,
  scope: { kind: 'place' | 'printer'; id: string },
  now: Date,
): Promise<boolean> {
  const row = await db
    .selectFrom('print_blocks')
    .select('id')
    .where('scope_kind', '=', scope.kind)
    .where('scope_id', '=', scope.id)
    .where(isOpen(now))
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Lifts every open block set on a place or a printer, as part of deleting it while the print blocks
 * feature is off and nobody can lift them by hand.
 */
export async function liftOpenBlocks(
  trx: Transaction<Database>,
  scope: { kind: 'place' | 'printer'; id: string },
  at: Date,
): Promise<string[]> {
  const rows = await trx
    .updateTable('print_blocks')
    .set({ lifted_at: at, lifted_by: LIFTED_BY_SYSTEM, updated_at: at })
    .where('scope_kind', '=', scope.kind)
    .where('scope_id', '=', scope.id)
    .where('lifted_at', 'is', null)
    .returning('id')
    .execute();
  return rows.map((row) => row.id);
}

/** The name `lifted_by` gets when a block is lifted because the thing it was on is gone. */
export const LIFTED_BY_SYSTEM = 'system';

/** Lifts every block not lifted yet that names this location, as part of deleting it. */
export async function liftBlocksOn(
  trx: Transaction<Database>,
  location: { id: string },
  at: Date,
): Promise<string[]> {
  const rows = await trx
    .updateTable('print_blocks')
    .set({ lifted_at: at, lifted_by: LIFTED_BY_SYSTEM, updated_at: at })
    .where('scope_kind', '=', 'location')
    .where('scope_id', '=', location.id)
    .where('lifted_at', 'is', null)
    .returning('id')
    .execute();
  return rows.map((row) => row.id);
}

/**
 * Lifts every block not lifted yet that is set on this printer, as part of archiving it. A one-off
 * block whose end has passed is lifted too, as `liftBlocksOn` does.
 */
export async function liftPrinterBlocks(
  trx: Transaction<Database>,
  printerId: string,
  at: Date,
): Promise<string[]> {
  const rows = await trx
    .updateTable('print_blocks')
    .set({ lifted_at: at, lifted_by: LIFTED_BY_SYSTEM, updated_at: at })
    .where('scope_kind', '=', 'printer')
    .where('scope_id', '=', printerId)
    .where('lifted_at', 'is', null)
    .returning('id')
    .execute();
  return rows.map((row) => row.id);
}

function scopeColumns(scope: BlockScope) {
  return {
    scope_kind: scope.kind,
    scope_id: scope.kind === 'farm' ? null : scope.id,
  } as const;
}

function timingColumns(timing: BlockTiming) {
  return timing.kind === 'once'
    ? ({
        timing_kind: 'once',
        once_from: timing.from,
        once_until: timing.until,
        weekly: null,
      } as const)
    : ({
        timing_kind: 'weekly',
        once_from: null,
        once_until: null,
        weekly: JSON.stringify(timing.stretches),
      } as const);
}

function policyColumns(policy: PrintBlockPolicy) {
  return {
    overrun_min: policy.overrunMin,
    preheat_before_end_min: policy.preheatBeforeEndMin,
    auto_start_after: policy.autoStartAfter,
    measurements_allowed: policy.measurementsAllowed,
  };
}

function toScope(row: Selectable<PrintBlocksTable>): BlockScope {
  if (row.scope_id === null || row.scope_kind === 'farm') return { kind: 'farm' };
  return { kind: row.scope_kind, id: row.scope_id };
}

function toBlock(row: Selectable<PrintBlocksTable>): PrintBlock {
  return {
    id: row.id,
    scope: toScope(row),
    note: row.note,
    timing:
      row.timing_kind === 'once'
        ? { kind: 'once', from: row.once_from, until: row.once_until }
        : { kind: 'weekly', stretches: row.weekly as WeeklyStretch[] },
    policy: {
      overrunMin: row.overrun_min,
      preheatBeforeEndMin: row.preheat_before_end_min,
      autoStartAfter: row.auto_start_after,
      measurementsAllowed: row.measurements_allowed,
    },
    announce: row.announce as Announcement,
    setById: row.set_by_id,
    setBy: row.set_by,
    createdAt: row.created_at,
    liftedAt: row.lifted_at,
    liftedBy: row.lifted_by,
  };
}
