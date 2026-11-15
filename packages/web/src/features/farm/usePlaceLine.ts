import { useQuery } from '@tanstack/react-query';
import { type PrinterView, useApi } from '../../app/api.ts';
import { placesQuery } from '../../app/printers.ts';
import { placeLine } from './position.ts';

/**
 * "Cat tower · B2" for a printer's place, the cell as short as the place allows; null without a
 * place. Until the places are read, the cell keeps its row and its column.
 */
export function usePlaceLine(): (place: PrinterView['place'] | undefined) => string | null {
  const places = useQuery(placesQuery(useApi())).data ?? [];
  return (place) => (place == null ? null : placeLine(place, places));
}
