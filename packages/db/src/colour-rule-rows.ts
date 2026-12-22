import { type ColourRule, ORDINARY } from '@plastic-barrel/core';
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './database.ts';

/**
 * A colour rule as a person or a client sends it. Without `effects` a new rule takes any effect and a
 * changed one keeps the effects it had, so a client that knows nothing about effects changes none.
 */
export type RuleInput = Omit<ColourRule, 'effects'> & { effects?: string[] | null };

/** The rules to store, given the stored rules of the same part before the change. */
export function settledRules(
  rules: readonly RuleInput[],
  stored: readonly ColourRule[],
): ColourRule[] {
  return rules.map((rule) => {
    if (rule.mode === 'filament') return { ...rule, materials: null, effects: null };
    const kept = stored.find((one) => one.roleId === rule.roleId)?.effects ?? null;
    return { ...rule, effects: rule.effects === undefined ? kept : rule.effects };
  });
}

/** The columns the rule tables of orders and of queue rows share. */
interface RuleColumns {
  role_id: string;
  materials: string[] | null;
  mode: ColourRule['mode'];
  values: string[];
  effects: string[] | null;
}

export function ruleColumns(rule: ColourRule): RuleColumns {
  return {
    role_id: rule.roleId,
    materials: rule.materials,
    mode: rule.mode,
    values: rule.values,
    effects: rule.effects,
  };
}

export function ruleOf(row: RuleColumns): ColourRule {
  return {
    roleId: row.role_id,
    materials: row.materials,
    mode: row.mode,
    values: row.values,
    effects: row.effects,
  };
}

/**
 * What the rules name that the farm does not have, an effect or a named colour; null when it has them
 * all. What a rule of `stored` names already passes, so an order or a row that names a deleted one can
 * still be saved. Those it finds cannot be deleted until the transaction ends.
 */
export async function missingName(
  trx: Transaction<Database>,
  rules: readonly ColourRule[],
  stored: readonly ColourRule[],
): Promise<'unknown_effect' | 'unknown_colour' | null> {
  const effectsOf = (list: readonly ColourRule[]) => list.flatMap((rule) => rule.effects ?? []);
  const coloursOf = (list: readonly ColourRule[]) =>
    list.flatMap((rule) => (rule.mode === 'named' ? rule.values : []));
  const all = async (
    table: 'filament_effects' | 'named_colours',
    named: string[],
    kept: string[],
  ): Promise<boolean> => {
    const ids = [...new Set(named)].filter((id) => !kept.includes(id));
    if (ids.length === 0) return true;
    const found = await trx
      .selectFrom(table)
      .select('id')
      .where(sql<boolean>`id::text = any(${ids})`)
      .where('deleted_at', 'is', null)
      .forShare()
      .execute();
    return found.length === ids.length;
  };
  if (!(await all('filament_effects', effectsOf(rules), [ORDINARY, ...effectsOf(stored)]))) {
    return 'unknown_effect';
  }
  return (await all('named_colours', coloursOf(rules), coloursOf(stored)))
    ? null
    : 'unknown_colour';
}

export const MISSING_NAMES = {
  unknown_effect: 'A rule names an effect the farm does not have',
  unknown_colour: 'A rule names a colour the farm does not have',
} as const;

/** What people said about filaments, as `EffectMarks` in core. */
export async function readEffectMarks(
  db: Kysely<Database> | Transaction<Database>,
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom('effect_filaments')
    .select(['filament_id', 'effect_id'])
    .execute();
  return new Map(rows.map((row) => [row.filament_id, row.effect_id ?? ORDINARY]));
}
