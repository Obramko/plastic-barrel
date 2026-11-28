import { useLingui } from '@lingui/react/macro';
import type { QuirkGroup } from '@plastic-barrel/core';

/** The names of the quirk groups and the name and explanation of each quirk the farm knows. */
export function useQuirkTexts() {
  const { t } = useLingui();
  const groups: Record<QuirkGroup, string> = { 'creality-k1': 'Creality K1' };
  const quirks: Record<string, { name: string; description: string }> = {
    boardFan: {
      name: t`The mainboard fan stops with the nozzle fan`,
      description: t`With Helper Script the mainboard fan stops when the nozzle cools, and at the next start the printer’s fan check pauses the print with a fan error. The farm keeps the fan running whenever the printer is on. It writes this only to a printer whose config has [multi_pin heater_fans], [temperature_fan soc_fan] and [fan_feedback].`,
    },
    screenPrepares: {
      name: t`The screen prepares a print by itself`,
      description: t`After Cleared, repeat on its screen the printer heats, wipes the nozzle and marks the print as prepared, so the next print skips its homing, wipe and bed mesh. The farm then lets the repeat go on over that heat, and Klipper forgets a preparation that no print used after three minutes. The farm changes the printer’s config only where its START_PRINT, PRINT_PREPARED and PRINT_PREPARE_CLEAR are the stock ones.`,
    },
  };
  return { groups, quirks };
}
