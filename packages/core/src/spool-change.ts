/** When a spool will likely run out, and when the next person comes; null when nobody is expected. */
export interface SpoolChangeTimes {
  at: Date;
  until: Date | null;
}

/** The `detail` of `spool_change_now`: the likely runout, then a space and the next arrival, if any. */
export function spoolChangeDetail({ at, until }: SpoolChangeTimes): string {
  return until === null ? at.toISOString() : `${at.toISOString()} ${until.toISOString()}`;
}

/** Reads a `spoolChangeDetail`; null for anything else. */
export function parseSpoolChangeDetail(detail: string | null | undefined): SpoolChangeTimes | null {
  if (detail == null) return null;
  const [at, until] = detail.split(' ').map((part) => new Date(part));
  if (at === undefined || Number.isNaN(at.getTime())) return null;
  if (until === undefined) return { at, until: null };
  return Number.isNaN(until.getTime()) ? null : { at, until };
}
