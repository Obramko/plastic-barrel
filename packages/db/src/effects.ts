import {
  effectName,
  effectNames,
  effectWords,
  type FilamentEffect,
  ORDINARY,
  ORDINARY_NAMES,
  type SpoolmanFilament,
  wordKey,
} from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import { CatalogRuleError } from './catalog-errors.ts';
import { readEffectMarks } from './colour-rule-rows.ts';
import { byId } from './colours.ts';
import type { Database } from './database.ts';
import { notNamedOrThrow } from './rule-usage.ts';
import { cleanWords, wordsFreeOrThrow } from './words.ts';

export interface NewEffect {
  name: string;
  /** Other words that mean this effect; trimmed, empty entries and repeats are dropped. */
  otherNames?: readonly string[];
}

type Db = Kysely<Database> | Transaction<Database>;

/** Ordinary is no effect of the list, so no effect may take its names. */
const ORDINARY_WORDS = { id: ORDINARY, name: ORDINARY_NAMES[0], words: [...ORDINARY_NAMES] };

/** An effect as the repository lists it. */
export type StoredEffect = FilamentEffect & {
  /** Whether a person deleted it; it only names itself in rules that asked for it. */
  deleted: boolean;
};

async function readEffects(db: Db): Promise<StoredEffect[]> {
  const rows = await db
    .selectFrom('filament_effects')
    .select(['id', 'builtin', 'name', 'other_names', 'deleted_at'])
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
    deleted: row.deleted_at !== null,
  }));
}

/** The farm's effects and the effect of each filament (filament effects spec). */
export class EffectRepository {
  readonly #db: Kysely<Database>;

  constructor(db: Kysely<Database>) {
    this.#db = db;
  }

  /** The farm's effects by name; with `deleted`, those a person deleted too. */
  async list(options: { deleted?: boolean } = {}): Promise<StoredEffect[]> {
    const effects = await readEffects(this.#db);
    return options.deleted === true ? effects : effects.filter((effect) => !effect.deleted);
  }

  /**
   * Adds an effect. Refuses, with `name_taken`, a word another effect has and the names of ordinary.
   * One a person deleted comes back when its name is given again, without its filaments, so the
   * orders that asked for it name it as before.
   */
  async create(input: NewEffect): Promise<StoredEffect> {
    return this.#db.transaction().execute(async (trx) => {
      const name = input.name.trim();
      const otherNames = cleanWords(name, input.otherNames ?? []);
      const { living, deleted } = await this.#locked(trx);
      this.#check(living, null, [name, ...otherNames]);
      const called = (effect: Pick<FilamentEffect, 'builtin' | 'name'>) =>
        effectNames(effect).some((one) => wordKey(one) === wordKey(name));
      const back = deleted.find(called);
      if (back !== undefined) {
        const own = back.builtin !== null && called({ builtin: back.builtin, name: null });
        const restored = { name: own ? null : name, otherNames };
        await trx
          .updateTable('filament_effects')
          .set({ name: restored.name, other_names: otherNames, deleted_at: null })
          .where('id', '=', back.id)
          .execute();
        return { ...back, ...restored, deleted: false };
      }
      const { id } = await trx
        .insertInto('filament_effects')
        .values({ builtin: null, name, other_names: otherNames })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id, builtin: null, name, otherNames, filamentIds: [], deleted: false };
    });
  }

  /**
   * Changes an effect's name or other names; fields left out stay. A null name gives a built-in
   * effect its built-in name back; an effect a person added keeps its name.
   */
  async change(
    id: string,
    changes: { name?: string | null; otherNames?: readonly string[] },
  ): Promise<StoredEffect> {
    return this.#db.transaction().execute(async (trx) => {
      const effects = (await this.#locked(trx)).living;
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
   * Deletes an effect with its marks, so its filaments are not marked. One that an order or a queue row
   * still in work names is refused with `in_use`; finished ones go on showing its name.
   */
  async delete(id: string): Promise<void> {
    await this.#db.transaction().execute(async (trx) => {
      const effect = (await this.#locked(trx)).living.find((candidate) => candidate.id === id);
      if (effect === undefined) throw new CatalogRuleError('not_found', 'No such effect');
      // Waits for a rule that names it and is not committed yet.
      await trx
        .selectFrom('filament_effects')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .execute();
      await notNamedOrThrow(trx, 'effect', { id, name: effectName(effect, 'en') });
      await trx.deleteFrom('effect_filaments').where('effect_id', '=', id).execute();
      await trx
        .updateTable('filament_effects')
        .set({ deleted_at: sql`now()` })
        .where('id', '=', id)
        .execute();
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
          .where('deleted_at', 'is', null)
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

  /**
   * The effects, the last deleted first among the deleted ones, with other writers of effects kept out
   * until the transaction ends.
   */
  async #locked(
    trx: Transaction<Database>,
  ): Promise<{ living: StoredEffect[]; deleted: StoredEffect[] }> {
    await sql`lock table filament_effects in share row exclusive mode`.execute(trx);
    const effects = await readEffects(trx);
    const { rows } = await sql<{ id: string }>`select id from filament_effects
      where deleted_at is not null order by deleted_at desc`.execute(trx);
    return {
      living: effects.filter((effect) => !effect.deleted),
      deleted: rows.flatMap(({ id }) => effects.filter((effect) => effect.id === id)),
    };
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
