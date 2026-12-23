/** What `datedForecast` reads of an order: its needs with what is made, and how its dates do. */
export interface DatedForecastOrder {
  id: string;
  deadline: Date | null;
  state: 'active' | 'paused' | 'done' | 'cancelled';
  needs: ReadonlyArray<{ partId: string; left: number; made: number }>;
  /** In time order; each counts what the ones before it need as well. */
  dates: ReadonlyArray<{
    deadline: Date | null;
    covered: boolean;
    parts: Readonly<Record<string, { needed: number; left: number }>>;
  }>;
}

/** Where a row of the order stands and what it may make: what `datedForecast` reads of it. */
export interface ForecastPlace {
  rowId: string;
  partIds: readonly string[];
  /** The location whose forecast plays the row; rows left without one share a location. */
  locationId?: string;
  /** The row's cap by part, null for none; left out, the row has none. */
  caps?: Readonly<Record<string, number | null>>;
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
  /**
   * When each row with plates left to start ends, by row id; null when it is not done within the
   * forecast.
   */
  ends: ReadonlyMap<string, Date | null>;
  /**
   * By row id, the parts the row has plates left to start for, none once it reached its caps. A row
   * nothing plays is not here.
   */
  makes: ReadonlyMap<string, ReadonlySet<string>>;
  /** What the plates planned for the order's rows make, in any order. */
  planned: readonly PlannedPart[];
  /** By part id, when the last print of it that runs now is ready; null when nobody knows. */
  printing: ReadonlyMap<string, Date | null>;
}

/**
 * Why an end is not given: it lies past the forecast, the order's rows are capped below what is
 * needed, or nobody knows when a part of it is made.
 */
export type NoEndReason = 'horizon' | 'caps' | 'unknown';

interface ForecastEnd {
  /** When the forecast ends it; null when it gives no end. */
  at: Date | null;
  /** Why `at` is null; null when it is not. */
  noEnd: NoEndReason | null;
  late: boolean;
}

export interface DateForecast extends ForecastEnd {
  deadline: Date | null;
}

/** When the forecast ends an order and its dates, and whether that misses a deadline. */
export interface OrderForecast extends ForecastEnd {
  orderId: string;
  /** The dates not covered yet of which there is something to say. */
  dates: DateForecast[];
}

/**
 * The forecast of an active order and of each of its dates (order dates spec, "The forecast"); null
 * when there is nothing to say. A date ends when the plates planned at the earliest location that can
 * make its missing parts alone have brought them all, and the prints it waits for are done; with
 * capped rows only, when the plates of all of them have, and never when the caps stop before.
 *
 * What is known gives the earliest possible end, and nothing missing is made before the forecast
 * starts at `span.from`. A date is late when that alone misses its deadline; past `span.until`
 * nothing is known. With a part whose end nobody knows, a date is late or not in `dates`, and never
 * on time. The order is late when any date is, and ends with its last one.
 *
 * Each location's forecast plays the order's counter as if no other location printed (shared order
 * counter spec 9.3). A location alone is no faster than all of them together, so the mark may warn
 * too early but never misses a late order.
 */
export function datedForecast(
  order: DatedForecastOrder,
  places: readonly ForecastPlace[],
  played: PlayedRows,
  span: { from: Date; until: Date },
): OrderForecast | null {
  if (order.state !== 'active' || order.dates.every((date) => date.deadline === null)) return null;
  const found = order.dates.map(({ deadline, covered, parts }) =>
    covered
      ? null
      : against(deadline, dateEnd(order, parts, places, played, span.from), span.until),
  );
  const dates = order.dates.flatMap(({ deadline }, index): DateForecast[] => {
    const end = found[index] ?? null;
    return end === null ? [] : [{ deadline, ...end }];
  });
  if (dates.length === 0) return null;
  const whole = found.at(-1) ?? null;
  return {
    orderId: order.id,
    at: whole?.at ?? null,
    noEnd: whole === null ? 'unknown' : whole.noEnd,
    late: dates.some((date) => date.late),
    dates,
  };
}

/** What is known of an end: the time it cannot come before, and why it is not the end itself. */
interface Known {
  earliest: number;
  noEnd: NoEndReason | null;
}

/** What to say of an end against its deadline; null when that is nothing. */
function against(
  deadline: Date | null,
  { earliest, noEnd }: Known,
  until: Date,
): ForecastEnd | null {
  const missed = deadline !== null && earliest > deadline.getTime();
  if (noEnd === 'unknown') return missed ? { at: null, noEnd, late: true } : null;
  if (noEnd !== null) return { at: null, noEnd, late: deadline !== null && deadline < until };
  return { at: new Date(earliest), noEnd, late: missed };
}

/** When a date has all its parts, as far as that is known. */
function dateEnd(
  order: DatedForecastOrder,
  parts: DatedForecastOrder['dates'][number]['parts'],
  places: readonly ForecastPlace[],
  played: PlayedRows,
  from: Date,
): Known {
  const known: number[] = [];
  const reasons = new Set<NoEndReason>();
  for (const [partId, { needed, left }] of Object.entries(parts)) {
    const made = order.needs.find((need) => need.partId === partId)?.made ?? 0;
    if (needed <= made) continue;
    // What prints now counts as made in `left`, so the date waits for those prints as well.
    if (left < needed - made) {
      const ready = played.printing.get(partId) ?? null;
      if (ready === null) reasons.add('unknown');
      else known.push(ready.getTime());
    }
    if (left > 0) {
      const end = partEnd(partId, left, places, played);
      if (typeof end === 'number') known.push(end);
      else reasons.add(end);
    }
  }
  // Nothing is missing: an order whose product has no parts.
  if (known.length === 0 && reasons.size === 0) {
    return { earliest: Number.NEGATIVE_INFINITY, noEnd: 'unknown' };
  }
  const noEnd = (['caps', 'horizon', 'unknown'] as const).find((reason) => reasons.has(reason));
  return { earliest: Math.max(from.getTime(), ...known), noEnd: noEnd ?? null };
}

/**
 * When `count` more of a part are made: at the earliest location that can make them alone, or by all
 * the rows together when each has a cap; or why the planned plates do not bring them.
 */
function partEnd(
  partId: string,
  count: number,
  places: readonly ForecastPlace[],
  { ends, makes, planned }: PlayedRows,
): number | NoEndReason {
  const rows = places.filter((place) => place.partIds.includes(partId));
  const making = rows.filter((row) => makes.get(row.rowId)?.has(partId));
  const plates = planned
    .filter((plate) => plate.partId === partId && making.some((row) => row.rowId === plate.rowId))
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
    making
      .filter((row) => (row.caps?.[partId] ?? null) === null)
      .map((row) => row.locationId ?? ''),
  );
  const end =
    alone.size === 0
      ? reached(plates)
      : Math.min(
          ...[...alone].map((locationId) =>
            reached(plates.filter((plate) => plate.locationId === locationId)),
          ),
        );
  if (end !== Number.POSITIVE_INFINITY) return end;
  if (alone.size > 0 || making.some((row) => ends.get(row.rowId) === null)) return 'horizon';
  // Every row stops at its cap, unless one of them is a row nothing plays.
  return rows.length > 0 && rows.every((row) => makes.has(row.rowId)) ? 'caps' : 'unknown';
}
