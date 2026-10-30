import type { BuiltinRole } from './builtin-roles.ts';

/**
 * What the server has delivered so far: for each built-in role, every default permission it has ever
 * been given or offered. Stored under the `system_state` key `builtin_roles`.
 */
export type DeliveryRecord = Record<string, readonly string[]>;

export interface DeliveryPlan {
  /** Built-in roles to create with their default permissions. */
  create: BuiltinRole[];
  /** Permissions to add to roles that exist. */
  add: { name: string; permissions: string[] }[];
  /** The record to store once the plan is applied. */
  record: DeliveryRecord;
}

/**
 * What an upgrade adds to the built-in roles (built-in roles design, section 5). It only adds: a role
 * new to the record is created unless a role with its name exists, and a default permission new to the
 * record is added to the role if the role still exists. Whatever the record lists is never offered
 * again, so a permission the owner removed or a role the owner deleted stays gone. A `null` record
 * means nothing was delivered yet.
 */
export function planDelivery(
  defs: readonly BuiltinRole[],
  record: DeliveryRecord | null,
  existing: ReadonlySet<string>,
): DeliveryPlan {
  const next: Record<string, string[]> = {};
  for (const [name, permissions] of Object.entries(record ?? {})) next[name] = [...permissions];
  const create: BuiltinRole[] = [];
  const add: DeliveryPlan['add'] = [];
  for (const def of defs) {
    const delivered = next[def.name];
    if (delivered === undefined) {
      if (!existing.has(def.name)) create.push(def);
      next[def.name] = [...def.permissions];
      continue;
    }
    const fresh = def.permissions.filter((p) => !delivered.includes(p));
    if (fresh.length === 0) continue;
    if (existing.has(def.name)) add.push({ name: def.name, permissions: fresh });
    delivered.push(...fresh);
  }
  return { create, add, record: next };
}
