import type { RejectReason, RejectReasonKey } from '@plastic-barrel/core';
import type { Kysely } from 'kysely';
import type { Database } from './database.ts';

/** One entry of a new list: a reason the farm has, or one to add. */
export interface RejectReasonInput {
  /** The reason to keep or put back; left out for a new one. */
  id?: string;
  /** Null shows the translated name, which only a reason with a `key` has. */
  name: string | null;
}

export type RejectReasonRule = 'unknown' | 'nameless' | 'repeated';

/** The list would hold a reason that does not exist, has no name, or stands in it twice. */
export class RejectReasonRuleError extends Error {
  readonly code: RejectReasonRule;

  constructor(code: RejectReasonRule, message: string) {
    super(message);
    this.name = 'RejectReasonRuleError';
    this.code = code;
  }
}

/** The farm's reasons for rejects (reject reasons spec 2). */
export class RejectReasonRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** Every reason: the list in its order, then the ones taken off it. */
  async list(): Promise<RejectReason[]> {
    return this.#read(this.#db);
  }

  /** Whether a person may pick it now: it exists and is on the list. */
  async offers(id: string): Promise<boolean> {
    const row = await this.#db
      .selectFrom('reject_reasons')
      .select('id')
      .where('id', '=', id)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Makes this the list, in this order: a reason with an id keeps it and takes the name, one
   * without is added, and a reason left out is taken off. All of it, or `RejectReasonRuleError`.
   */
  async replace(items: readonly RejectReasonInput[], at: Date): Promise<RejectReason[]> {
    return this.#db.transaction().execute(async (trx) => {
      const rows = await trx.selectFrom('reject_reasons').selectAll().forUpdate().execute();
      const byId = new Map(rows.map((row) => [row.id, row]));
      const kept = new Set<string>();
      for (const { id, name } of items) {
        if (id !== undefined) {
          if (!byId.has(id)) throw new RejectReasonRuleError('unknown', `No such reason: ${id}`);
          if (kept.has(id)) throw new RejectReasonRuleError('repeated', `Listed twice: ${id}`);
          kept.add(id);
        }
        if (name === null && (id === undefined || byId.get(id)?.key == null)) {
          throw new RejectReasonRuleError('nameless', 'A reason the farm adds needs a name');
        }
      }
      for (const [position, { id, name }] of items.entries()) {
        if (id === undefined) {
          await trx.insertInto('reject_reasons').values({ name, position }).execute();
        } else {
          await trx
            .updateTable('reject_reasons')
            .set({ name, position, archived_at: null })
            .where('id', '=', id)
            .execute();
        }
      }
      const gone = rows.filter((row) => row.archived_at === null && !kept.has(row.id));
      if (gone.length > 0) {
        await trx
          .updateTable('reject_reasons')
          .set({ archived_at: at })
          .where(
            'id',
            'in',
            gone.map((row) => row.id),
          )
          .execute();
      }
      return this.#read(trx);
    });
  }

  async #read(db: Kysely<Database>): Promise<RejectReason[]> {
    const rows = await db.selectFrom('reject_reasons').selectAll().orderBy('position').execute();
    const reasons = rows.map((row) => ({
      id: row.id,
      key: row.key as RejectReasonKey | null,
      name: row.name,
      archived: row.archived_at !== null,
    }));
    return [
      ...reasons.filter((reason) => !reason.archived),
      ...reasons.filter((reason) => reason.archived),
    ];
  }
}
