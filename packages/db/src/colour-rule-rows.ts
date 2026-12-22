import { type ColourRule, ORDINARY } from '@plastic-barrel/core';
import { sql, type Transaction } from 'kysely';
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

/** Whether the farm has every effect the rules name; keeps those from being deleted meanwhile. */
export async function effectsExist(
  trx: Transaction<Database>,
  rules: readonly ColourRule[],
): Promise<boolean> {
  const ids = [...new Set(rules.flatMap((rule) => rule.effects ?? []))].filter(
    (id) => id !== ORDINARY,
  );
  if (ids.length === 0) return true;
  const found = await trx
    .selectFrom('filament_effects')
    .select('id')
    .where(sql<boolean>`id::text = any(${ids})`)
    .forShare()
    .execute();
  return found.length === ids.length;
}
