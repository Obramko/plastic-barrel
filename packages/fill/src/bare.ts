import type { Project, Settings } from 'platenest';
import type { FarmBed } from './layouts.ts';

/** What the farm knows of a printer that has no project to take settings from. */
export interface BarePrinter {
  bed: FarmBed;
  /** Nozzle diameters in millimetres, one for each extruder. */
  nozzles: readonly number[];
}

/** Stands for a printer where a version stands for its settings: all a bare project says of it. */
export const bareId = ({ bed, nozzles }: BarePrinter): string =>
  JSON.stringify([bed.polygon, bed.maxHeight, nozzles]);

/** A condition of the slicer's that no printer meets. */
const FITS_NOTHING = '1==0';

/**
 * A project that has a layout and no settings (fill the plate design 5). OrcaSlicer keeps the beds
 * of a project only when it comes with settings, so it has the size of the bed. The slicer fills in
 * the rest with its own defaults, which must not be printed with: as they fit no printer, they give
 * way to the presets of the printer a person chooses. The nozzle makes the slicer choose the
 * printer's preset for it.
 */
export function bareProject({ bed, nozzles }: BarePrinter): Project {
  const [nozzle] = nozzles;
  const settings = {
    printable_area: bed.polygon.map((point) => point.join('x')),
    printable_height: String(bed.maxHeight),
    ...(nozzle === undefined
      ? {}
      : { nozzle_diameter: [String(nozzle)], printer_variant: String(nozzle) }),
    // Conditions of the process, of the filament and of the printer, which has none.
    compatible_machine_expression_group: [FITS_NOTHING, FITS_NOTHING, ''],
  };
  return { files: {}, settings, plates: [] };
}

/** Whether the settings are those of a project without settings, which nothing was printed with. */
export const isBare = (settings: Readonly<Record<string, unknown>>): boolean =>
  [settings.compatible_machine_expression_group].flat()[0] === FITS_NOTHING;

/**
 * The settings to look for beds with. Parts of several filaments may need a prime tower, whose
 * place nobody knows before the presets are chosen.
 */
export const bareSearch = (bare: Settings, source: Settings): Settings => ({
  ...bare,
  ...(source.filament_type === undefined ? {} : { filament_type: source.filament_type }),
  enable_prime_tower: '1',
});
