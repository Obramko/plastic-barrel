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
  if (deadline === null) return null;
  const end = orderEnd(order, places, rowEnds);
  return end === null ? null : { orderId: order.id, ...against(deadline, end, horizon) };
}

/** An end in milliseconds, infinite when it lies past the forecast, against a deadline. */
function against(
  deadline: Date | null,
  end: number,
  horizon: Date,
): { at: Date | null; late: boolean } {
  if (end === Number.POSITIVE_INFINITY) {
    return { at: null, late: deadline !== null && deadline < horizon };
  }
  return { at: new Date(end), late: deadline !== null && end > deadline.getTime() };
}

/** When an active order ends, as `orderForecast` says it; null when there is nothing to say. */
function orderEnd(
  order: ForecastOrder,
  places: readonly ForecastPlace[],
  rowEnds: ReadonlyMap<string, Date | null>,
): number | null {
  if (order.state !== 'active') return null;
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
  return end === Number.NEGATIVE_INFINITY ? latest(played) : end;
}

/** A part a planned plate makes for the order, in one location's forecast. */
export interface PlannedPart {
  locationId: string;
  rowId: string;
  partId: string;
  count: number;
  endsAt: Date;
}

/** What `datedForecast` reads of the player played forward. */
export interface PlayedRows {
  /** When each row ends; see `orderForecast`. */
  ends: ReadonlyMap<string, Date | null>;
  /** What the plates planned for the order's rows make, in any order. */
  planned: readonly PlannedPart[];
  /** By part id, when the last print of it that runs now is ready; null when nobody knows. */
  printing: ReadonlyMap<string, Date | null>;
}

/** What `datedForecast` reads of an order: its needs with what is made, and how its dates do. */
export interface DatedForecastOrder extends ForecastOrder {
  needs: ReadonlyArray<{ partId: string; left: number; made: number }>;
  dates: ReadonlyArray<{
    deadline: Date | null;
    covered: boolean;
    parts: Readonly<Record<string, { needed: number; left: number }>>;
  }>;
}

export interface DateForecast {
  deadline: Date | null;
  /** When the forecast covers the date; null when that is past the forecast. */
  at: Date | null;
  late: boolean;
}

/**
 * The forecast of an order and of each of its dates (order dates spec, "The forecast"); null when
 * there is nothing to say. An order with one date ends as `orderForecast` says. With several, a date
 * ends when the plates planned at the earliest location that can make its missing parts alone have
 * brought them all, and the prints it waits for are done; with capped rows only, when the plates of
 * all of them have, and never when the caps stop before. A date that is covered, or of which nothing
 * can be said, is not in `dates`. The order is late when any date is, and ends with its last one;
 * its `at` is also null when only an earlier date is known.
 */
export function datedForecast(
  order: DatedForecastOrder,
  places: readonly ForecastPlace[],
  played: PlayedRows,
  horizon: Date,
): (OrderForecast & { dates: DateForecast[] }) | null {
  if (order.state !== 'active' || order.dates.every((date) => date.deadline === null)) return null;
  const split = order.dates.length > 1;
  const ends = order.dates.map((date) =>
    date.covered
      ? null
      : split
        ? dateEnd(order, date.parts, places, played)
        : orderEnd(order, places, played.ends),
  );
  const dates = order.dates.flatMap(({ deadline }, index): DateForecast[] => {
    const end = ends[index] ?? null;
    return end === null ? [] : [{ deadline, ...against(deadline, end, horizon) }];
  });
  if (dates.length === 0) return null;
  const whole = ends.at(-1) ?? null;
  return {
    orderId: order.id,
    at: whole === null ? null : against(null, whole, horizon).at,
    late: dates.some((date) => date.late),
    dates,
  };
}

/** When a date of an order with several has all its parts; null when that cannot be said. */
function dateEnd(
  order: DatedForecastOrder,
  parts: DatedForecastOrder['dates'][number]['parts'],
  places: readonly ForecastPlace[],
  { ends, planned, printing }: PlayedRows,
): number | null {
  let end = Number.NEGATIVE_INFINITY;
  for (const [partId, { needed, left }] of Object.entries(parts)) {
    const made = order.needs.find((need) => need.partId === partId)?.made ?? 0;
    if (needed <= made) continue;
    // What prints now counts as made in `left`, so the date waits for those prints as well.
    if (left < needed - made) {
      const ready = printing.get(partId) ?? null;
      if (ready === null) return null;
      end = Math.max(end, ready.getTime());
    }
    if (left > 0) {
      const rows = places.filter(
        (place) => place.partIds.includes(partId) && ends.has(place.rowId),
      );
      if (rows.length === 0) return null;
      end = Math.max(end, partEnd(partId, left, rows, planned));
    }
  }
  return end === Number.NEGATIVE_INFINITY ? null : end;
}

/**
 * When `count` more of a part are made: at the earliest location that can make them alone, or by all
 * the rows together when each has a cap; infinite when the planned plates do not bring them.
 */
function partEnd(
  partId: string,
  count: number,
  rows: readonly ForecastPlace[],
  planned: PlayedRows['planned'],
): number {
  const plates = planned
    .filter((plate) => plate.partId === partId && rows.some((row) => row.rowId === plate.rowId))
    .sort((a, b) => a.endsAt.getTime() - b.endsAt.getTime());
  const reached = (some: readonly PlannedPart[]) => {
    let missing = count;
    for (const plate of some) {
      missing -= plate.count;
      if (missing <= 0) return plate.endsAt.getTime();
    }
    return Number.POSITIVE_INFINITY;
  };
  const alone = new Set(
    rows.filter((row) => (row.caps?.[partId] ?? null) === null).map((row) => row.locationId ?? ''),
  );
  if (alone.size === 0) return reached(plates);
  return Math.min(
    ...[...alone].map((locationId) =>
      reached(plates.filter((plate) => plate.locationId === locationId)),
    ),
  );
}
