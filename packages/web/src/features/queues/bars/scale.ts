/** Day, Week and Month of the switch: how much of the strip they show (time bars, owner 24 November). */
export type Preset = 'day' | 'week' | 'month';

export const PRESET_HOURS: Record<Preset, number> = { day: 24, week: 168, month: 720 };

/**
 * The narrowest an hour gets at each preset, in rem, so a phone keeps the plates readable: a day
 * shows about five and a half hours across a phone, a week about two and a half days.
 */
export const MIN_REM_PER_HOUR: Record<Preset, number> = { day: 2.5, week: 0.25, month: 0.0625 };

/** The fewest hours the zoom shows across the chart. */
export const LEAST_HOURS = 3;

/** The width of an hour, in px, at a preset on a chart `chartPx` wide. */
export function presetPx(preset: Preset, chartPx: number, remPx: number): number {
  return Math.max(chartPx / PRESET_HOURS[preset], MIN_REM_PER_HOUR[preset] * remPx);
}

/** The width of an hour after zooming by `factor`, between 3 h and the whole strip across the chart. */
export function zoomPx(px: number, factor: number, chartPx: number, stripHours: number): number {
  return Math.min(chartPx / LEAST_HOURS, Math.max(chartPx / stripHours, px * factor));
}

/** The preset whose scale this is, within one per cent; null between them. */
export function activePreset(px: number, chartPx: number, remPx: number): Preset | null {
  const presets: Preset[] = ['day', 'week', 'month'];
  return (
    presets.find((preset) => Math.abs(presetPx(preset, chartPx, remPx) / px - 1) < 0.01) ?? null
  );
}

/** How far an arrow moves: the lit preset's span, else the hours on screen. */
export function stepHours(px: number, chartPx: number, remPx: number): number {
  const preset = activePreset(px, chartPx, remPx);
  return preset === null ? chartPx / px : PRESET_HOURS[preset];
}
