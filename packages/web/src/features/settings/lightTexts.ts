import { useLingui } from '@lingui/react/macro';
import type { LightControl } from '@plastic-barrel/core';
import type { LightKind } from '../../app/lightDescriptors.ts';

/** The names of the six kinds of light. Technical names stay as the projects call them. */
export function useKindNames(): Record<LightKind, string> {
  const { t } = useLingui();
  return {
    klipper_pin: t`Klipper pin`,
    klipper_led: t`Klipper LED`,
    klipper_macro: t`Klipper macros`,
    moonraker_power: t`Moonraker power device`,
    moonraker_wled: t`Moonraker WLED strip`,
    wled_http: t`WLED over HTTP`,
  };
}

/** The three values of "who controls the light": a name and one line each (camera light spec, section 6). */
export function useControlTexts(): Record<LightControl, { name: string; line: string }> {
  const { t } = useLingui();
  return {
    together: {
      name: t`Together with the printer`,
      line: t`The manager turns on a light it finds off and off again afterwards, and leaves one the printer turned on.`,
    },
    manager: {
      name: t`Manager only`,
      line: t`The manager owns the light, so it is off when nobody looks.`,
    },
    enforced: {
      name: t`Enforced by the manager`,
      line: t`The manager also checks every 30 seconds and corrects the light.`,
    },
  };
}
