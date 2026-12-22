import type { QueuePreset } from '@plastic-barrel/core';
import {
  effectName,
  effectWords,
  type FilamentEffect,
  ORDINARY,
  ORDINARY_NAMES,
  type SpoolmanFilament,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import { byId } from './colours.ts';
import type { Database } from './database.ts';
import { cleanWords, wordsFreeOrThrow } from './words.ts';

export interface NewEffect {
  name: string;
  /** Other words that mean this effect; trimmed, empty entries and repeats are dropped. */
  otherNames?: readonly string[];
}

type Db = Kysely<Database> | Transaction<Database>;

/** Ordinary is no effect of the list, so no effect may take its names. */
const ORDINARY_WORDS = { id: ORDINARY, name: ORDINARY_NAMES[0], words: [...ORDINARY_NAMES] };

/** Where a colour rule names an effect: an order, or the queue of a row outside orders. */
export interface EffectUsage {
  order: { id: string; name: string } | null;
  queue: { id: string; name: string | null; preset: QueuePreset | null } | null;
}

/** An effect that a colour rule names cannot be deleted; `usage` says where the first one is. */
export class EffectInUseError extends CatalogRuleError {
  readonly usage: EffectUsage;

  constructor(message: string, usage: EffectUsage) {
    super('in_use', message);
    this.usage = usage;
  }
}

async function readEffects(db: Db): Promise<FilamentEffect[]> {
  const rows = await db
    .selectFrom('filament_effects')
    .select(['id', 'builtin', 'name', 'other_names'])
    .orderBy(sql`lower(coalesce(name, builtin))`)
    .orderBy('id')
    .execute();
  const marks = await db
    .selectFrom('effect_filaments')
    .select(['filament_id', 'effect_id'])
    .execute();
  return rows.map((row) => ({
    id: row.id,
    builtin: row.builtin,
    name: row.name,
    otherNames: row.other_names,
    filamentIds: marks
      .filter((mark) => mark.effect_id === row.id)
      .map((mark) => mark.filament_id)
      .sort(byId),
  }));
}

/** The farm's effects and the effect of each filament (filament effects spec). */
export class EffectRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  async list(): Promise<FilamentEffect[]> {
    return readEffects(this.#db);
  }

  /** Refuses, with `name_taken`, a word another effect has and the names of ordinary. */
  async create(input: NewEffect): Promise<FilamentEffect> {
    return this.#db.transaction().execute(async (trx) => {
      const name = input.name.trim();
      const otherNames = cleanWords(name, input.otherNames ?? []);
      this.#check(await this.#locked(trx), null, [name, ...otherNames]);
      const { id } = await trx
        .insertInto('filament_effects')
        .values({ builtin: null, name, other_names: otherNames })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id, builtin: null, name, otherNames, filamentIds: [] };
    });
  }

  /**
   * Changes an effect's name or other names; fields left out stay. A null name gives a built-in
   * effect its built-in name back; an effect a person added keeps its name.
   */
  async change(
    id: string,
    changes: { name?: string | null; otherNames?: readonly string[] },
  ): Promise<FilamentEffect> {
    return this.#db.transaction().execute(async (trx) => {
      const effects = await this.#locked(trx);
      const current = effects.find((effect) => effect.id === id);
      if (current === undefined) throw new CatalogRuleError('not_found', 'No such effect');
      const name =
        changes.name === undefined || (changes.name === null && current.builtin === null)
          ? current.name
          : (changes.name?.trim() ?? null);
      const next = {
        ...current,
        name,
        otherNames: cleanWords(name ?? '', changes.otherNames ?? current.otherNames),
      };
      this.#check(effects, id, effectWords(next));
      await trx
        .updateTable('filament_effects')
        .set({ name: next.name, other_names: next.otherNames })
        .where('id', '=', id)
        .execute();
      return next;
    });
  }

  /**
   * Deletes an effect with its marks, so its filaments are not marked. One that the rule of an order
   * or a queue row names is refused with `in_use`.
   */
  async delete(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const effect = (await this.#locked(trx)).find((candidate) => candidate.id === id);
      if (effect === undefined) throw new CatalogRuleError('not_found', 'No such effect');
      // Waits for a rule that names it and is not committed yet.
      await trx
        .selectFrom('filament_effects')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .execute();
      const name = effectName(effect, 'en');
      const order = await trx
        .selectFrom('orders')
        .select(['orders.id', 'orders.name'])
        .where((eb) =>
          eb.or([
            eb.exists(
              eb
                .selectFrom('order_colour_rules')
                .select('order_id')
                .whereRef('order_colour_rules.order_id', '=', 'orders.id')
                .where(sql<boolean>`${id} = any(order_colour_rules.effects)`),
            ),
            eb.exists(
              eb
                .selectFrom('queue_row_colour_rules')
                .innerJoin('queue_rows', 'queue_rows.id', 'queue_row_colour_rules.row_id')
                .select('queue_rows.id')
                .whereRef('queue_rows.order_id', '=', 'orders.id')
                .where(sql<boolean>`${id} = any(queue_row_colour_rules.effects)`),
            ),
          ]),
        )
        .orderBy('orders.created_at')
        .executeTakeFirst();
      if (order !== undefined) {
        throw new EffectInUseError(`The order ${order.name} names ${name}`, { order, queue: null });
      }
      const queue = await trx
        .selectFrom('queue_row_colour_rules')
        .innerJoin('queue_rows', 'queue_rows.id', 'queue_row_colour_rules.row_id')
        .innerJoin('queues', 'queues.id', 'queue_rows.queue_id')
        .select(['queues.id', 'queues.name', 'queues.preset'])
        .where(sql<boolean>`${id} = any(queue_row_colour_rules.effects)`)
        .executeTakeFirst();
      if (queue !== undefined) {
        throw new EffectInUseError(
          `A row of the queue ${queue.name ?? queue.preset ?? ''} names ${name}`,
          { order: null, queue },
        );
      }
      await trx.deleteFrom('filament_effects').where('id', '=', id).execute();
    });
  }

  /**
   * Gives a filament this effect in place of any other, or marks it ordinary with null. `filaments`
   * is the farm's Spoolman list: a filament it lacks is refused with `unknown_filament`, except that
   * one marked earlier can still be called ordinary.
   */
  async mark(
    filamentId: string,
    effectId: string | null,
    filaments: ReadonlyMap<string, SpoolmanFilament>,
  ): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const known =
        filaments.has(filamentId) ||
        (effectId === null && (await readEffectMarks(trx)).has(filamentId));
      if (!known) {
        throw new CatalogRuleError('unknown_filament', `Spoolman has no filament ${filamentId}`);
      }
      if (effectId !== null) {
        const effect = await trx
          .selectFrom('filament_effects')
          .select('id')
          .where('id', '=', effectId)
          .forShare()
          .executeTakeFirst();
        if (effect === undefined) throw new CatalogRuleError('not_found', 'No such effect');
      }
      await trx
        .insertInto('effect_filaments')
        .values({ filament_id: filamentId, effect_id: effectId })
        .onConflict((oc) => oc.column('filament_id').doUpdateSet({ effect_id: effectId }))
        .execute();
    });
  }

  /** What people said about filaments, as `EffectMarks` in core. */
  async marks(): Promise<Map<string, string>> {
    return readEffectMarks(this.#db);
  }

  /** The effects, with other writers of effects kept out until the transaction ends. */
  async #locked(trx: Transaction<Database>): Promise<FilamentEffect[]> {
    await sql`lock table filament_effects in share row exclusive mode`.execute(trx);
    return readEffects(trx);
  }

  #check(effects: readonly FilamentEffect[], ownId: string | null, words: string[]): void {
    wordsFreeOrThrow(
      [
        ORDINARY_WORDS,
        ...effects.map((effect) => ({
          id: effect.id,
          name: effectName(effect, 'en'),
          words: effectWords(effect),
        })),
      ],
      ownId,
      words,
    );
  }
}

export async function readEffectMarks(db: Db): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('effect_filaments')
    .select(['filament_id', 'effect_id'])
    .execute();
  return new Map(rows.map((row) => [row.filament_id, row.effect_id ?? ORDINARY]));
}
