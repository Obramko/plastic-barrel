import type { PrinterView } from '../../app/api.ts';
import type { PrintRun } from '../printing/queries.ts';
import { runThumbnail } from '../printing/runPlate.ts';
import { startUnderWay } from '../printing/useOpenRuns.ts';

/** States in which the plate on the bed is the one the job's file made. */
const PLATE_ON_BED: ReadonlySet<string> = new Set(['printing', 'paused', 'awaiting_clear']);

/**
 * The thumbnail the slicer drew into the file of the job, while the plate it made is on the bed:
 * printing, paused, or waiting to be cleared, after a failed print too. Null otherwise, and for a
 * file without one. The file's time keys the address, so the browser keeps the picture.
 */
export function jobThumbnailUrl(printer: PrinterView): string | null {
  const { filename, thumbnail } = printer.snapshot.job;
  if (filename === null || thumbnail == null) return null;
  if (printer.mode === 'out_of_service' || !PLATE_ON_BED.has(printer.state)) return null;
  const path = encodeURIComponent(filename);
  return `/api/printers/${printer.id}/gcode-files/thumbnail?path=${path}&v=${thumbnail.modifiedS}`;
}

/**
 * The picture of what a printer prints or is about to print. While a start is under way it is the
 * run's: its plate version's or its one-off file's, since until the print runs Klipper still reports
 * the file before it, or none. After that it is the job's thumbnail, while the plate is on the bed.
 * Null when there is none, and for a start of a file already on the printer.
 */
export function printPictureUrl(printer: PrinterView, run: PrintRun | undefined): string | null {
  if (printer.mode === 'out_of_service') return null;
  if (startUnderWay(run)) return runThumbnail(run);
  return jobThumbnailUrl(printer);
}
