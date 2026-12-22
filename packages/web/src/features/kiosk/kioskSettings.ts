import type { DisplayStyle, KioskSize, PlacesOpen } from '@plastic-barrel/core';
import { useSettings } from '../../app/settings.ts';

export interface KioskSettings {
  size: KioskSize;
  style: DisplayStyle;
  places: PlacesOpen;
  backToOverviewMin: number;
  screenSaverMin: number;
  keepAwake: boolean;
  lightCamera: boolean;
}

/** What applies to this kiosk (kiosk design, section 12): its own values over the farm's. */
export function useKioskSettings(): KioskSettings | null {
  const effective = useSettings().data?.effective;
  if (effective === undefined) return null;
  return {
    size: effective.kioskSize,
    style: effective.kioskDisplayStyle,
    places: effective.kioskDisplayPlaces,
    backToOverviewMin: effective.kioskBackToOverviewMin,
    screenSaverMin: effective.kioskScreenSaverMin,
    keepAwake: effective.kioskKeepAwake === 'on',
    lightCamera: effective.kioskCameraLight === 'on',
  };
}
