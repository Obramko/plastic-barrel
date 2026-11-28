/** What `orderForecast` reads of an order. */
export interface ForecastOrder {
  id: string;
  deadline: Date | null;
  state: 'active' | 'paused' | 'done' | 'cancelled';
  needs: ReadonlyArray<{ partId: string; left: number }>;
}

/** When the forecast ends an order and whether that misses its deadline (rethink spec 9.5). */
export interface OrderForecast {
  orderId: string;
  /** When its last row ends in the forecast; null when a row is not done within it. */
  at: Date | null;
  late: boolean;
}

/**
 * An active order with a deadline against the player played forward: it ends when its last row
 * ends (`rowEnds`, by row id; null when the row is not done within the forecast). It is late when
 * that end falls after the deadline, or when a row is not done within the forecast and the deadline
 * comes before the forecast's end at `horizon`; past the horizon nothing is known. Null when there
 * is nothing to say: no deadline, not active, a part still needed that no row makes, or no row with
 * plates left to start.
 */
export function orderForecast(
  order: ForecastOrder,
  places: ReadonlyArray<{ rowId: string; partIds: readonly string[] }>,
  rowEnds: ReadonlyMap<string, Date | null>,
  horizon: Date,
): OrderForecast | null {
  const { deadline } = order;
  if (deadline === null || order.state !== 'active') return null;
  const queued = order.needs
    .filter((need) => need.left > 0)
    .every((need) => places.some((place) => place.partIds.includes(need.partId)));
  if (!queued) return null;
  const ends = places.flatMap((place) =>
    rowEnds.has(place.rowId) ? [rowEnds.get(place.rowId) ?? null] : [],
  );
  if (ends.length === 0) return null;
  if (ends.some((end) => end === null)) {
    return { orderId: order.id, at: null, late: deadline < horizon };
  }
  const at = new Date(Math.max(...ends.map((end) => end?.getTime() ?? 0)));
  return { orderId: order.id, at, late: at > deadline };
}
