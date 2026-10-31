/**
 * A location (spec 3.1, 5.1.7): a site with its own printers, schedule, power sources and time zone.
 * Every place belongs to one; a printer belongs to its place's location, else to the default one.
 */
export interface Location {
  id: string;
  name: string;
  /** The location's IANA time zone, or null to use the farm's. */
  timeZone: string | null;
  /** The one location that exists from the start; it cannot be deleted. */
  isDefault: boolean;
  /** Order in lists; lower comes first. */
  sort: number;
  /** The last time a person acted at this location (spec 2.1.8), or null before the first visit. */
  lastVisitAt: Date | null;
}

/** The time zone a location's wall times are read in: its own, else the farm's. */
export function zoneOf(location: Pick<Location, 'timeZone'>, farmZone: string): string {
  return location.timeZone ?? farmZone;
}
