import { type ColourWorld, type LotFilament, lotMatches } from './colour-rules.ts';
import { marginFor, requiredFor } from './margins.ts';
import { type BomLine, type Order, type OrderTarget, orderQuantity } from './model.ts';

/** What an order needs of one part and how much of it is made (scheduler rethink spec 9.2). */
export interface OrderNeed {
  partId: string;
  /** The kits times the BOM quantity, or the count of a part order. */
  required: number;
  /** The spare parts on top, over the whole order. */
  margin: number;
  /** Good parts made so far. */
  made: number;
  /** Parts its runs print now. */
  printing: number;
  /**
   * What is still to make: required plus margin less made and less what prints, never below 0, so
   * every row of the order reads the same counter (shared order counter spec 5.2).
   */
  left: number;
}

/**
 * What an order needs of each of its parts, in the order of the product's BOM: `bom` is the lines of
 * the product it orders, ignored for an order of one part. A part's margin is the order's own, or
 * else the BOM line's (M2a spec 2.2).
 */
export function orderNeeds(
  order: Pick<Order, 'target' | 'parts' | 'made' | 'printing'>,
  bom: BomLine[],
): OrderNeed[] {
  const kits = orderQuantity(order);
  const lines =
    order.target.kind === 'part'
      ? [{ partId: order.target.partId, quantity: 1, margin: null }]
      : bom;
  return lines.map((line) => {
    const own = order.parts.find((part) => part.partId === line.partId)?.margin ?? null;
    const required = requiredFor(kits, line.quantity);
    const margin = marginFor(own ?? line.margin, kits, line.quantity);
    const made = order.made[line.partId] ?? 0;
    const printing = order.printing?.[line.partId] ?? 0;
    return {
      partId: line.partId,
      required,
      margin,
      made,
      printing,
      left: Math.max(0, required + margin - made - printing),
    };
  });
}

/** The parts an active order still needs, by part id; empty for an order that is not active. */
export function orderDemand(
  order: Pick<Order, 'target' | 'parts' | 'made' | 'state'>,
  bom: BomLine[],
): Record<string, number> {
  if (order.state !== 'active') return {};
  return Object.fromEntries(
    orderNeeds(order, bom)
      .filter((need) => need.left > 0)
      .map((need) => [need.partId, need.left]),
  );
}

/** Whether every part of the order is made, its margin included. */
export function orderComplete(
  order: Pick<Order, 'target' | 'parts' | 'made'>,
  bom: BomLine[],
): boolean {
  const needs = orderNeeds(order, bom);
  return needs.length > 0 && needs.every((need) => need.made >= need.required + need.margin);
}

/**
 * Whether an order's colour rules take a part printed with these filaments, role by role (M2a spec
 * 2.8): each role of `filaments` and each role a rule names must match; a role with no filament is
 * unknown. `undecided` roles, such as those loaded at a pause, no rule judges.
 */
export function orderAccepts(
  order: Pick<Order, 'parts'>,
  partId: string,
  filaments: Record<string, LotFilament>,
  world: ColourWorld,
  namedOf: (filamentId: string) => string | null,
  undecided: readonly string[] = [],
): boolean {
  const rules = order.parts.find((part) => part.partId === partId)?.rules ?? [];
  const roles = new Set([...Object.keys(filaments), ...rules.map((rule) => rule.roleId)]);
  for (const roleId of undecided) roles.delete(roleId);
  return [...roles].every((roleId) =>
    lotMatches(
      rules.find((rule) => rule.roleId === roleId) ?? null,
      filaments[roleId] ?? { kind: 'unknown' },
      world,
      namedOf,
    ),
  );
}

/**
 * Whether the colour rules of the orders a print serves take a filament on one of its slots: each
 * order of the allocation judges the roles that slot prints of its part, as `orderAccepts` does, and
 * every order must take it. Roles on other slots are left alone. Null when no rule names a role of
 * the slot, so nothing narrows the choice.
 */
export function slotColourCheck(input: {
  slot: number;
  /** Which slot prints each role of each part, as a plate version says. */
  roles: ReadonlyArray<{ partId: string; roleId: string; slot: number }>;
  /** The print's allocation: the orders it prints parts for; a line for no order has no rules. */
  allocation: ReadonlyArray<{ orderId: string | null; partId: string }>;
  orders: ReadonlyArray<Pick<Order, 'id' | 'parts'>>;
  world: (orderId: string) => ColourWorld;
  namedOf: (filamentId: string) => string | null;
}): ((filamentId: string) => boolean) | null {
  const judged = input.allocation.flatMap((line) => {
    const order = input.orders.find((candidate) => candidate.id === line.orderId);
    if (order === undefined) return [];
    const rules = order.parts.find((part) => part.partId === line.partId)?.rules ?? [];
    const onSlot = input.roles
      .filter((role) => role.partId === line.partId && role.slot === input.slot)
      .map((role) => role.roleId);
    if (!rules.some((rule) => onSlot.includes(rule.roleId))) return [];
    const undecided = rules.map((rule) => rule.roleId).filter((id) => !onSlot.includes(id));
    return [{ order, partId: line.partId, onSlot, undecided }];
  });
  if (judged.length === 0) return null;
  return (filamentId) =>
    judged.every(({ order, partId, onSlot, undecided }) =>
      orderAccepts(
        order,
        partId,
        Object.fromEntries(
          onSlot.map((roleId) => [roleId, { kind: 'filaments', filamentIds: [filamentId] }]),
        ),
        input.world(order.id),
        input.namedOf,
        undecided,
      ),
    );
}

/**
 * The whole kits or parts an order has made: for a product, the kits its least made part covers;
 * spare parts on top of a kit do not count.
 */
export function madeQuantity(order: {
  target: OrderTarget;
  needs: ReadonlyArray<Pick<OrderNeed, 'required' | 'made'>>;
}): number {
  const total = orderQuantity(order);
  if (total === 0 || order.needs.length === 0) return 0;
  const kits = order.needs.map((need) => Math.floor((need.made * total) / need.required));
  return Math.min(total, ...kits);
}
