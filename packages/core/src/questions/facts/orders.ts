import { cutLines, type FactContext, line, when } from './common.ts';

export interface OrdersInput {
  /** `GET /api/orders?state=active`. */
  orders: readonly {
    id: string;
    name: string;
    deadline: string | null;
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
  forecast: readonly { orderId: string; at: string | null; late: boolean }[];
  partNames: ReadonlyMap<string, string>;
  productNames: ReadonlyMap<string, string>;
}

/** Active orders with their parts, in the farm's order. */
export function ordersText(input: OrdersInput, ctx: FactContext): string {
  const part = (id: string) => input.partNames.get(id) ?? 'a part';
  const lines = input.orders.map((order) => {
    const { target } = order;
    const what =
      target.kind === 'product'
        ? `${target.kits} × ${input.productNames.get(target.productId) ?? 'a product'}`
        : `${target.count} × ${part(target.partId)}`;
    const forecast = input.forecast.find((one) => one.orderId === order.id);
    const done =
      forecast === undefined
        ? null
        : forecast.at === null
          ? 'its end is beyond what the farm can foresee'
          : `about done ${when(forecast.at, ctx)}`;
    const parts = order.needs.map(
      (need) =>
        `${part(need.partId)}: ${need.made} of ${need.required} made, ${need.printing} printing, ${need.left} left to start`,
    );
    return `- order "${line(order.name, 120)}" for ${what}; ${[
      order.deadline === null ? 'no deadline' : `deadline ${when(order.deadline, ctx)}`,
      ...(done === null ? [] : [done]),
      ...(forecast?.late === true ? ['late for its deadline'] : []),
      ...parts,
    ].join('; ')}`;
  });
  return cutLines(
    [
      input.orders.length === 0
        ? 'There is no active order.'
        : `${input.orders.length} active orders:`,
    ],
    lines,
    ctx.search,
  );
}
