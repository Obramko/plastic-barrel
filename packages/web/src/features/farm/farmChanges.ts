import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage, type Place, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { POWER_SOURCES_KEY } from '../../app/locations.ts';
import { PLACES_KEY, PRINTERS_KEY } from '../../app/printers.ts';

export interface PlaceFields {
  name: string;
  kind: Place['kind'];
  rows: number;
  columns: number;
  /** Left out keeps the place where it is; a new place without it goes to the default location. */
  locationId?: string;
  /** A source of the place's location, or null to follow the location. */
  powerSourceId?: string | null;
}

export type Placement = { placeId: string; row: number; column: number } | null;

/**
 * Changes to the farm's layout (`printers.manage`): places and where printers stand. Each change
 * resolves to a message to show when the server refused it, or null once it is done; the server's
 * own wording is English only, so the refusals are told here by their status and code.
 */
export function useFarmChanges() {
  const { i18n, t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const unreachable = t`Could not reach the server. Try again in a moment.`;

  /** Printer views carry their place's name, so a changed place refreshes both lists. */
  async function refresh(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: PLACES_KEY }),
      queryClient.invalidateQueries({ queryKey: POWER_SOURCES_KEY }),
      queryClient.invalidateQueries({ queryKey: PRINTERS_KEY, exact: true }),
    ]);
  }

  async function attempt(work: () => Promise<string | null>): Promise<string | null> {
    try {
      return await work();
    } catch {
      return unreachable;
    }
  }

  /** "Luna would stand outside Cat tower": the printers a smaller size would leave out. */
  function shrinkProblem(place: Place, fields: PlaceFields, printers: PrinterView[]): string {
    const outside = printers.filter(
      (printer) =>
        printer.place?.id === place.id &&
        (printer.place.row >= fields.rows || printer.place.column >= fields.columns),
    );
    if (outside.length === 0) return t`Printers would stand outside the new size. Move them first.`;
    const names = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      outside.map((printer) => printer.name),
    );
    const placeName = place.name;
    const count = outside.length;
    return t({
      message: plural(count, {
        one: `${names} would stand outside ${placeName}. Move it first.`,
        other: `${names} would stand outside ${placeName}. Move them first.`,
      }),
    });
  }

  return {
    createPlace: (fields: PlaceFields) =>
      attempt(async () => {
        const { data, error } = await api.POST('/api/places', { body: fields });
        if (data === undefined) {
          return errorMessage(error) ?? t`The server did not accept the place. Check the fields.`;
        }
        await refresh();
        return null;
      }),

    updatePlace: (place: Place, fields: PlaceFields, printers: PrinterView[]) =>
      attempt(async () => {
        const { data, error, response } = await api.PATCH('/api/places/{id}', {
          params: { path: { id: place.id } },
          body: fields,
        });
        if (data === undefined) {
          const code = error !== undefined && 'code' in error ? error.code : undefined;
          if (response.status === 400 && code === 'shrink') {
            return shrinkProblem(place, fields, printers);
          }
          if (response.status === 404) return t`That place no longer exists.`;
          return t`The server did not accept the place. Check the fields.`;
        }
        await refresh();
        return null;
      }),

    deletePlace: (place: Place) =>
      attempt(async () => {
        const { response } = await api.DELETE('/api/places/{id}', {
          params: { path: { id: place.id } },
        });
        // Already gone is as good as deleted.
        if (!response.ok && response.status !== 404) return t`The server did not delete the place.`;
        await refresh();
        return null;
      }),

    /** Moves the place at `index` one step up (-1) or down (1), renumbering the places that moved. */
    reorder: (places: Place[], index: number, step: -1 | 1) =>
      attempt(async () => {
        const order = [...places];
        const [moved] = order.splice(index, 1);
        if (moved === undefined) return null;
        order.splice(index + step, 0, moved);
        for (const [sort, place] of order.entries()) {
          if (place.sort === sort) continue;
          const { response } = await api.PATCH('/api/places/{id}', {
            params: { path: { id: place.id } },
            body: { sort },
          });
          if (!response.ok) {
            await refresh();
            return t`The server did not change the order. Try again.`;
          }
        }
        await refresh();
        return null;
      }),

    movePrinter: (printer: PrinterView, placement: Placement) =>
      attempt(async () => {
        const { data, response } = await api.PATCH('/api/printers/{id}', {
          params: { path: { id: printer.id } },
          body: { placement },
        });
        if (data === undefined) {
          if (response.status === 409) return t`That cell is already taken. Pick another one.`;
          if (response.status === 400)
            return t`That place or cell no longer exists. Pick another one.`;
          if (response.status === 404) return t`That printer is no longer on the farm.`;
          return t`The server did not move the printer.`;
        }
        queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
        return null;
      }),
  };
}
