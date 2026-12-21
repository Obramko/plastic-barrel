import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { placesQuery } from '../../app/printers.ts';
import { Places } from '../farm/Places.tsx';
import { useKioskFarm } from './KioskOverview.tsx';
import { useKioskSettings } from './kioskSettings.ts';

/**
 * The kiosk's printers page (kiosk design, section 7): the places in the kiosk's display style,
 * with no style button; the style comes from the kiosk settings.
 */
export function KioskPrinters() {
  const places = useQuery(placesQuery(useApi())).data ?? [];
  const settings = useKioskSettings();
  const { printers, all, now, attention } = useKioskFarm();
  if (printers.data === undefined || settings === null) {
    return (
      <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {printers.isError ? (
          <Trans>Could not load the printers.</Trans>
        ) : (
          <Trans>Loading the printers…</Trans>
        )}
      </p>
    );
  }
  return (
    <Places
      printers={all}
      places={places}
      now={now}
      needsYou={new Set(attention.map((item) => item.printer.id))}
      display={{
        device: 'computer',
        style: settings.style,
        places: settings.places,
        sort: 'name:asc',
      }}
      fitTables
      titleHidden
    />
  );
}
