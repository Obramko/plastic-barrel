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
  /** When the forecast ends it; null when it is not done within the forecast. */
  at: Date | null;
  late: boolean;
}

/** Where a row of the order stands and what it may make: what `orderForecast` reads of it. */
export interface ForecastPlace {
  rowId: string;
  partIds: readonly string[];
  /** The location whose forecast plays the row; rows left without one share a location. */
  locationId?: string;
  /** The row's cap by part, null for none; left out, the row has none. */
  caps?: Readonly<Record<string, number | null>>;
}

/**
 * An active order with a deadline against the player played forward (`rowEnds`, by row id; null
 * when the row is not done within the forecast). It is late when its end falls after the deadline,
 * or when it is not done within the forecast and the deadline comes before the forecast's end at
 * `horizon`; past the horizon nothing is known. Null when there is nothing to say: no deadline, not
 * active, a part still needed that no row makes, or no row with plates left to start.
 *
 * Each location's forecast plays the order's counter as if no other location printed (shared order
 * counter spec 9.3). A part ends at the earliest location that can make all of it alone, one with a
 * row of the part without a cap, when its last row of the part there ends; with no such location it
 * ends when its last row anywhere ends. The order ends with its last part. A location alone is no
 * faster than all of them together, so this end is never earlier than the real one: the mark may
 * warn too early but never misses a late order.
 */
export function orderForecast(
  order: ForecastOrder,
  places: readonly ForecastPlace[],
  rowEnds: ReadonlyMap<string, Date | null>,
  horizon: Date,
): OrderForecast | null {
  const { deadline } = order;
  if (deadline === null || order.state !== 'active') return null;
  const needed = order.needs.filter((need) => need.left > 0).map((need) => need.partId);
  if (!needed.every((partId) => places.some((place) => place.partIds.includes(partId)))) {
    return null;
  }
  const played = places.filter((place) => rowEnds.has(place.rowId));
  if (played.length === 0) return null;
  /** Ends as milliseconds, never done within the forecast as infinity. */
  const endOf = (place: ForecastPlace) =>
    rowEnds.get(place.rowId)?.getTime() ?? Number.POSITIVE_INFINITY;
  const latest = (rows: readonly ForecastPlace[]) =>
    rows.length === 0 ? Number.NEGATIVE_INFINITY : Math.max(...rows.map(endOf));
  const partEnds = needed.map((partId) => {
    const rows = played.filter((place) => place.partIds.includes(partId));
    const alone = [
      ...new Set(
        rows
          .filter((place) => (place.caps?.[partId] ?? null) === null)
          .map((place) => place.locationId ?? ''),
      ),
    ];
    if (alone.length === 0) return latest(rows);
    return Math.min(
      ...alone.map((locationId) =>
        latest(rows.filter((place) => (place.locationId ?? '') === locationId)),
      ),
    );
  });
  const end = needed.length === 0 ? latest(played) : Math.max(...partEnds);
  if (end === Number.POSITIVE_INFINITY) {
    return { orderId: order.id, at: null, late: deadline < horizon };
  }
  const at = new Date(end === Number.NEGATIVE_INFINITY ? latest(played) : end);
  return { orderId: order.id, at, late: at > deadline };
}
