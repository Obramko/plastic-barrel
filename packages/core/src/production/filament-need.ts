/**
 * What a plate's slot takes from the spool on a printer, in grams (corrected grams design, "What a
 * plate needs"): the slicer's grams carry the density of the slicer's own filament profile, so they
 * are turned into the filament's on that printer. The slicer's grams where either density is unknown.
 */
export function neededG(
  slicerG: number,
  slicerDensity: number | null | undefined,
  density: number | null,
): number {
  if (slicerDensity == null || slicerDensity <= 0 || density === null || density <= 0) {
    return slicerG;
  }
  return (slicerG * density) / slicerDensity;
}
