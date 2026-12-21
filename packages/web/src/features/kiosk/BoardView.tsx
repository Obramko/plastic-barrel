import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { placesQuery } from '../../app/printers.ts';
import { Places } from '../farm/Places.tsx';
import { KioskOverview, useKioskFarm } from './KioskOverview.tsx';
import { useKioskSettings } from './kioskSettings.ts';

/**
 * A display board (kiosk design, section 10): the overview without buttons and every place open in
 * the board's display style, on one screen. A board holds `printers.view` only, so nothing on it
 * can act; the places are not folded either.
 */
export function BoardView() {
  const places = useQuery(placesQuery(useApi())).data ?? [];
  const settings = useKioskSettings();
  const { all, now, attention } = useKioskFarm();
  return (
    // Side by side only on a screen wide enough for both, such as a TV; narrower, one above the other.
    <div className="grid items-start gap-6 min-[100rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <KioskOverview board />
      {settings !== null && all.length > 0 && (
        <Places
          printers={all}
          places={places}
          now={now}
          needsYou={new Set(attention.map((item) => item.printer.id))}
          display={{ device: 'computer', style: settings.style, places: 'all', sort: 'name:asc' }}
          fitTables
        />
      )}
    </div>
  );
}
