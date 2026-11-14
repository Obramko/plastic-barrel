import type { FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { KioskShows } from '@plastic-barrel/db';
import type { Principal } from './auth/plugin.ts';

/** What a printer needs for `showsPrinter`: its id, its place and its location. */
export type ShownPrinter = Pick<PrinterView, 'id' | 'place' | 'location'>;

/**
 * What a kiosk that shows only some of the farm shows (kiosk design, section 13a), or null when the
 * caller sees every printer: a person, a token, or a kiosk that shows everything.
 */
export function shownBy(principal: Principal | null): KioskShows | null {
  return principal?.kiosk?.shows ?? null;
}

/** Whether the kiosk shows the printer: chosen itself, or its place or its location is. */
export function showsPrinter(shows: KioskShows | null, printer: ShownPrinter): boolean {
  if (shows === null) return true;
  return (
    shows.printers.includes(printer.id) ||
    (printer.place !== null && shows.places.includes(printer.place.id)) ||
    shows.locations.includes(printer.location.id)
  );
}

/** Whether the kiosk shows a place: chosen itself or with its location, or holding a shown printer. */
export function showsPlace(
  shows: KioskShows | null,
  place: { id: string; locationId: string },
  printers: readonly ShownPrinter[],
): boolean {
  if (shows === null) return true;
  return (
    shows.places.includes(place.id) ||
    shows.locations.includes(place.locationId) ||
    printers.some((printer) => printer.place?.id === place.id && showsPrinter(shows, printer))
  );
}

/** Whether the kiosk shows a location: chosen itself, or holding a printer it shows. */
export function showsLocation(
  shows: KioskShows | null,
  locationId: string,
  printers: readonly ShownPrinter[],
): boolean {
  if (shows === null) return true;
  return (
    shows.locations.includes(locationId) ||
    printers.some((printer) => printer.location.id === locationId && showsPrinter(shows, printer))
  );
}

/** The part of the farm a visit plan reads. */
type PlannedFarm = Pick<FarmRuntime, 'views' | 'lastVisitAt' | 'hold' | 'onMyWay' | 'locations'>;

/**
 * The farm as a kiosk sees it, for the visit plan: only the printers it shows and the locations that
 * hold them. With nothing to narrow, the farm itself.
 */
export function narrowFarm(farm: PlannedFarm, shows: KioskShows | null): PlannedFarm {
  if (shows === null) return farm;
  return {
    views: () => farm.views().filter((printer) => showsPrinter(shows, printer)),
    locations: () =>
      farm.locations().filter((location) => showsLocation(shows, location.id, farm.views())),
    lastVisitAt: (locationId?: string) => farm.lastVisitAt(locationId),
    hold: () => farm.hold(),
    onMyWay: (locationId: string) => farm.onMyWay(locationId),
  } as PlannedFarm;
}
