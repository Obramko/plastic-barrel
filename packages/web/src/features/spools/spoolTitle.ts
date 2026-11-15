import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';
import type { SpoolmanFilament } from '../production/queries.ts';

type Spool = NonNullable<PrinterView['spool']>;

/** The Spoolman filament of a loaded spool, once the farm's filaments have loaded. */
export function filamentOf(
  spool: Spool | null,
  filaments: readonly SpoolmanFilament[] | undefined,
): SpoolmanFilament | undefined {
  if (spool?.filamentId == null) return undefined;
  return filaments?.find((entry) => entry.id === spool.filamentId);
}

/**
 * A loaded spool in words: the material with the farm's name for its colour. A Spoolman spool takes
 * the name from its filament, since the spool itself carries only the colour code; a hand-entered
 * spool already holds the words a person typed. Without a name it is the material alone.
 */
export function useSpoolTitle() {
  const { t } = useLingui();
  return (spool: Spool, filament: SpoolmanFilament | undefined): string => {
    const colourName =
      filament !== undefined
        ? (filament.namedColour?.name ?? null)
        : spool.source === 'manual'
          ? spool.colour
          : null;
    return colourName === null ? spool.material : t`${spool.material}, ${colourName}`;
  };
}
