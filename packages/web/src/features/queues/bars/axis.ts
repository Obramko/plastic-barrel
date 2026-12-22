const HOUR_MS = 3_600_000;

/** The hour of the day at `at` in `zone`, 0 to 23. */
function hourIn(at: Date, zone: string): number {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: zone }).format(
      at,
    ),
  );
  return Number.isNaN(hour) ? 0 : hour;
}

/** The local midnight that began the day of `at` in `zone`. */
export function midnightOf(at: Date, zone: string): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: zone,
  }).formatToParts(at);
  const of = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const passed = ((of('hour') * 60 + of('minute')) * 60 + of('second')) * 1000;
  const guess = at.getTime() - passed - (at.getTime() % 1000);
  // The clocks changed since midnight: the guess is an hour off.
  const hour = hourIn(new Date(guess), zone);
  return new Date(guess + (hour === 23 ? HOUR_MS : hour === 1 ? -HOUR_MS : 0));
}

/**
 * The local midnights from `from` (itself a local midnight) up to `until`, in `zone`. A day around a
 * change of clocks is 23 or 25 hours long, so each guess a whole day on is put back on midnight.
 */
export function dayStarts(from: Date, until: Date, zone: string): Date[] {
  const days: Date[] = [];
  let at = from.getTime();
  while (at < until.getTime()) {
    days.push(new Date(at));
    let next = at + 24 * HOUR_MS;
    const hour = hourIn(new Date(next), zone);
    if (hour === 23) next += HOUR_MS;
    else if (hour === 1) next -= HOUR_MS;
    at = next;
  }
  return days;
}

/** Hours from `origin` to `at`. */
export function hoursFrom(origin: Date, at: Date | string): number {
  const time = typeof at === 'string' ? Date.parse(at) : at.getTime();
  return (time - origin.getTime()) / HOUR_MS;
}

/** The moment `hours` after `origin`. */
export function atHour(origin: Date, hours: number): Date {
  return new Date(origin.getTime() + hours * HOUR_MS);
}
