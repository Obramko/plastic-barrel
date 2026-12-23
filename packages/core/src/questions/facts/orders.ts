import { nearestDate } from '../../production/order-dates.ts';
import { cutLines, type FactContext, hidden, line, when } from './common.ts';

interface ForecastEnd {
  at: string | null;
  /** Why `at` is null. */
  noEnd?: 'horizon' | 'caps' | 'unknown' | null;
  late: boolean;
}

const NO_END = {
  horizon: 'its end is beyond what the farm can foresee',
  caps: 'its queues print fewer than it needs',
  unknown: 'its end is not known',
};

export interface OrdersInput {
  /** `GET /api/orders` with the states active and paused. */
  orders: readonly {
    id: string;
    name: string;
    state: 'active' | 'paused';
    customerId?: string | null;
    deadline: string | null;
    /** Every date of the order in time order; the last one may have no deadline. */
    dates: readonly {
      deadline: string | null;
      quantity: number;
      made: number;
      covered: boolean;
    }[];
    target:
      | { kind: 'product'; productId: string; kits: number }
      | { kind: 'part'; partId: string; count: number };
    needs: readonly {
      partId: string;
      required: number;
      made: number;
      printing: number;
      left: number;
    }[];
  }[];
  /** `GET /api/orders/forecast`. */
  forecast: readonly (ForecastEnd & {
    orderId: string;
    /** The dates not covered yet of which the forecast can say something. */
    dates: readonly (ForecastEnd & { deadline: string | null })[];
  })[];
  partNames: ReadonlyMap<string, string>;
  productNames: ReadonlyMap<string, string>;
  /** Whose order each is; absent for the farm's own AI, which is told no customers. */
  customerNames?: ReadonlyMap<string, string>;
}

/** Active orders with their parts, in the farm's order, and the paused ones after them. */
export function ordersText(input: OrdersInput, ctx: FactContext): string {
  const part = (id: string) => input.partNames.get(id) ?? 'a part';
  const lines = input.orders.map((order) => {
    const { target } = order;
    const what =
      target.kind === 'product'
        ? `${target.kits} × ${input.productNames.get(target.productId) ?? 'a product'}`
        : `${target.count} × ${part(target.partId)}`;
    const forecast = input.forecast.find((one) => one.orderId === order.id);
    const doneAt = ({ at, noEnd }: ForecastEnd) =>
      at === null ? NO_END[noEnd ?? 'horizon'] : `about done ${when(at, ctx)}`;
    const nearest = nearestDate(order.dates);
    const deadline = nearest === null ? order.deadline : nearest.deadline;
    const split = order.dates.length > 1;
    const dates = order.dates.map((date) => {
      const foreseen = forecast?.dates.find((one) => one.deadline === date.deadline);
      return [
        date.deadline === null ? 'without a deadline' : `by ${when(date.deadline, ctx)}`,
        `${date.made} of ${date.quantity} made`,
        ...(date.covered ? ['ready'] : []),
        ...(foreseen === undefined ? [] : [doneAt(foreseen)]),
        ...(foreseen?.late === true ? ['late'] : []),
      ].join(', ');
    });
    const parts = order.needs.map(
      (need) =>
        `${part(need.partId)}: ${need.made} of ${need.required} made, ${need.printing} printing, ${need.left} left to start`,
    );
    const customer =
      order.customerId == null || hidden(ctx, 'customers')
        ? undefined
        : input.customerNames?.get(order.customerId);
    const whose = customer === undefined ? '' : ` customer "${line(customer, 120)}",`;
    return `- ${order.state === 'paused' ? 'PAUSED ' : ''}order "${line(order.name, 120)}" for${whose} ${what}; ${[
      deadline === null
        ? 'no deadline'
        : `${split ? 'nearest deadline' : 'deadline'} ${when(deadline, ctx)}`,
      ...(split
        ? dates
        : [
            ...(forecast === undefined ? [] : [doneAt(forecast)]),
            ...(forecast?.late === true ? ['late for its deadline'] : []),
          ]),
      ...parts,
    ].join('; ')}`;
  });
  const paused = input.orders.filter(({ state }) => state === 'paused').length;
  const active = input.orders.length - paused;
  const alsoPaused = (sign: string, end: string) =>
    paused === 0 ? end : `${sign} ${paused} paused:`;
  return cutLines(
    [
      active === 0
        ? `There is no active order${alsoPaused(';', '.')}`
        : `${active} active orders${alsoPaused(',', ':')}`,
    ],
    lines,
    ctx.search,
  );
}
