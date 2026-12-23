import { type EarlierDate, type Order, orderQuantity } from './model.ts';
import type { OrderNeed } from './order-needs.ts';

/** A date of an order with the kits or parts due by it; a null deadline is the open rest. */
export interface OrderDate {
  deadline: Date | null;
  quantity: number;
}

/** What an order has of one part for a date and every date before it, spares included. */
export interface DatePart {
  needed: number;
  /** `needed` less what is made and what prints, never below 0. */
  left: number;
}

/** How a date of an order is doing (order dates spec). */
export interface DateProgress extends OrderDate {
  /** Whole kits or parts made for this date, once the dates before it have theirs with the spares. */
  made: number;
  /** Everything for this date and the ones before it is made, with the spares. */
  covered: boolean;
  parts: Record<string, DatePart>;
}

type DatedOrder = Pick<Order, 'target' | 'deadline' | 'earlier'>;

/** Every date of an order in time order; the last one is due what the earlier ones leave. */
export function orderDates(order: DatedOrder): OrderDate[] {
  const earlier = [...(order.earlier ?? [])].sort(
    (a, b) => a.deadline.getTime() - b.deadline.getTime(),
  );
  const before = earlier.reduce((sum, date) => sum + date.quantity, 0);
  return [...earlier, { deadline: order.deadline, quantity: orderQuantity(order) - before }];
}

/**
 * How each date of an order is doing: what is made fills the dates in time order. The spares are
 * spread over the dates by their quantities, rounded up, and all dates together need exactly what
 * the order does. `needs` are the order's own (`orderNeeds`).
 */
export function dateProgress(order: DatedOrder, needs: readonly OrderNeed[]): DateProgress[] {
  const total = orderQuantity(order);
  const neededBy = (need: OrderNeed, kits: number) =>
    (need.required * kits) / total + Math.ceil((need.margin * kits) / total);
  let before = 0;
  return orderDates(order).map((date) => {
    const through = before + date.quantity;
    const kits = needs.map((need) =>
      Math.floor(((need.made - neededBy(need, before)) * total) / need.required),
    );
    const parts = Object.fromEntries(
      needs.map((need) => {
        const needed = neededBy(need, through);
        return [need.partId, { needed, left: Math.max(0, needed - need.made - need.printing) }];
      }),
    );
    before = through;
    return {
      ...date,
      made: needs.length === 0 ? 0 : Math.max(0, Math.min(date.quantity, ...kits)),
      covered:
        needs.length > 0 && needs.every((need) => need.made >= (parts[need.partId]?.needed ?? 0)),
      parts,
    };
  });
}

/** The first date that is not covered, also when it has passed; null once all of them are. */
export function nearestDate<T extends { covered: boolean }>(dates: readonly T[]): T | null {
  return dates.find((date) => !date.covered) ?? null;
}

export type DatesProblem = 'dates_over_total' | 'dates_repeat' | 'dates_after_deadline';

/** The rule the earlier dates of an order break, or null when they hold together. */
export function datesProblem(order: {
  quantity: number;
  deadline: Date | null;
  earlier: readonly EarlierDate[];
}): DatesProblem | null {
  const { quantity, deadline, earlier } = order;
  if (earlier.length === 0) return null;
  const times = earlier.map((date) => date.deadline.getTime());
  if (new Set(times).size < times.length) return 'dates_repeat';
  if (deadline !== null && Math.max(...times) >= deadline.getTime()) return 'dates_after_deadline';
  const sum = earlier.reduce((all, date) => all + date.quantity, 0);
  return sum >= quantity ? 'dates_over_total' : null;
}
