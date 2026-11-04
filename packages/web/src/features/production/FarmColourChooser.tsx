import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import {
  ColourChooser,
  type ColourChooserProps,
  type ColourSwatch,
} from '../../ui/ColourChooser.tsx';
import {
  type NamedColour,
  namedColoursQuery,
  type SpoolmanFilament,
  spoolmanFilamentsQuery,
} from './queries.ts';

/**
 * The colours the farm already has, as swatches: the named colours with a hex, then the one-colour
 * Spoolman filaments by their own name. The chooser drops a value that repeats.
 */
export function farmColours(
  named: readonly NamedColour[],
  filaments: readonly SpoolmanFilament[],
): ColourSwatch[] {
  return [
    ...named.flatMap((colour) =>
      colour.hex === null ? [] : [{ hex: colour.hex, name: colour.name }],
    ),
    ...filaments.flatMap((filament) =>
      filament.colourHex === null ? [] : [{ hex: filament.colourHex, name: filament.name }],
    ),
  ];
}

/** The colour chooser with the farm's named colours and Spoolman filaments as its first swatches. */
export function FarmColourChooser(props: Omit<ColourChooserProps, 'farmColours'>) {
  const api = useApi();
  const named = useQuery(namedColoursQuery(api)).data ?? [];
  const filaments = useQuery(spoolmanFilamentsQuery(api)).data?.filaments ?? [];
  return <ColourChooser {...props} farmColours={farmColours(named, filaments)} />;
}
