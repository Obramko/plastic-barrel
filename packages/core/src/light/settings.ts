import {
  resolveSetting,
  type SettingContext,
  type SettingKey,
  type SettingValues,
  settingDefinition,
} from '../settings.ts';
import type { LightControl, LightLevel, LightTuning } from './light.ts';

/** The camera light settings that apply in one context, in the shapes the light engine uses. */
export interface ResolvedLightSettings {
  /** Whether a camera view turns the light on by itself. */
  auto: boolean;
  /** Seconds without use after which a claim on the light ends; null never ends it for idleness. */
  idleLimitS: number | null;
  onDelayS: number;
  offGraceS: number;
  control: LightControl;
  level: LightLevel;
}

/** White in the `#rrggbb` form the colour setting is stored in; the light level calls it null. */
const WHITE = '#ffffff';

/**
 * The light settings for a context (camera light spec, section 7). The caller fills the context
 * with the printer, its model and its profile, and with `user` for a person's view; a context
 * without `user` skips the person's level, as a picture the server takes for itself does. A
 * person's own value beats the printer's, whichever way it points (`resolveSetting` orders the
 * levels).
 */
export function resolveLightSettings(
  values: SettingValues,
  context: SettingContext,
): ResolvedLightSettings {
  const value = <K extends SettingKey>(key: K) =>
    resolveSetting(settingDefinition(key), values, context).value;
  const idleMin = value('lightIdleMin');
  const colour = value('lightColour');
  return {
    auto: value('lightAuto') === 'on',
    idleLimitS: idleMin === 0 ? null : idleMin * 60,
    onDelayS: value('lightOnDelayS'),
    offGraceS: value('lightOffGraceS'),
    control: value('lightControl'),
    level: {
      brightnessPct: value('lightBrightnessPct'),
      colour: colour.toLowerCase() === WHITE ? null : colour,
    },
  };
}

/**
 * What a light is tuned to: the values it carries itself, else the printer's settings, key by key
 * (camera light spec, section 7). A light's level replaces the settings' level as a whole.
 */
export function tuningFor(settings: ResolvedLightSettings, own: Partial<LightTuning>): LightTuning {
  return {
    onDelayS: own.onDelayS ?? settings.onDelayS,
    offGraceS: own.offGraceS ?? settings.offGraceS,
    control: own.control ?? settings.control,
    level: own.level ?? settings.level,
  };
}
