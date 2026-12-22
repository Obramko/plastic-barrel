import { TemperatureHot, Time, Upload, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { heatWithoutPrint } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useMe } from '../../app/session.ts';
import type { StateLook } from '../farm/states.tsx';
import { openRunsQuery, type PrintRun, UPLOAD_REPORTS_KEY, waitingRunsQuery } from './queries.ts';
import { runFileTitle } from './runPlate.ts';
import { useLoadText } from './runText.ts';
import type { UploadReport } from './uploadRate.ts';

/** Every run's upload reports so far, by run; only the event stream writes them. */
export type UploadReports = Record<string, UploadReport[]>;

export function useUploadReports(): UploadReports {
  return (
    useQuery<UploadReports>({
      queryKey: UPLOAD_REPORTS_KEY,
      queryFn: () => ({}),
      staleTime: Number.POSITIVE_INFINITY,
    }).data ?? {}
  );
}

/** The runs that have not ended, by printer (M2b plan R14). */
export function useOpenRuns(): Map<string, PrintRun> {
  const api = useApi();
  const signedIn = useMe().data != null;
  const runs = useQuery({ ...openRunsQuery(api), enabled: signedIn }).data ?? [];
  return new Map(
    runs.flatMap((run) => (run.printerId === null ? [] : [[run.printerId, run] as const])),
  );
}

/**
 * The run each printer's plate waits on, by printer: its id is what a clear names (M2c R3). `loaded`
 * is false until the list has been read once, and when that first read failed: a clear made then would
 * name no run and skip the server's check that the plate is still the one the person saw. A later
 * read that fails leaves the list it has, which is safe: the server checks the run a clear names.
 */
export function useWaitingRunList(): { runs: Map<string, PrintRun>; loaded: boolean } {
  const api = useApi();
  const signedIn = useMe().data != null;
  const query = useQuery({ ...waitingRunsQuery(api), enabled: signedIn });
  const runs = new Map(
    (query.data ?? []).flatMap((run) =>
      run.printerId === null ? [] : [[run.printerId, run] as const],
    ),
  );
  return { runs, loaded: query.data !== undefined };
}

/**
 * What stands behind a printer's heat with no job or run: a filament change, the printer's own
 * preparation for a print, or nothing (`stray`). Null without such heat, and until the runs are known.
 */
export function useHeatWithoutPrint(): (
  printer: PrinterView,
) => ReturnType<typeof heatWithoutPrint> {
  const api = useApi();
  const signedIn = useMe().data != null;
  const clock = useClock();
  const runs = useQuery({ ...openRunsQuery(api), enabled: signedIn }).data;
  return (printer) =>
    runs === undefined
      ? null
      : heatWithoutPrint(
          printer,
          runs.some((run) => run.printerId === printer.id),
          clock.now(),
        );
}

/** Whether a printer's heat has nothing behind it, its own preparation for a print included. */
export function useStrayHeat(): (printer: PrinterView) => boolean {
  const heat = useHeatWithoutPrint();
  return (printer) => heat(printer) === 'stray';
}

const BEFORE_PRINTING: ReadonlySet<string> = new Set([
  'waiting_for_power',
  'uploading',
  'preheating',
  'starting',
  'unclear',
]);

/** Whether a run is a start that has not reached printing yet. */
export function startUnderWay(run: PrintRun | undefined): run is PrintRun {
  return run !== undefined && BEFORE_PRINTING.has(run.state);
}

/**
 * What a run prints, in a person's words: the plate's name, or for a print without a plate the
 * file's name without its folders, and a one-off file's without `.gcode` (plain printing 5.6). Null
 * when the run names neither.
 */
export function runTitle(run: PrintRun): string | null {
  if (run.plate !== null) return run.plate.name;
  return run.path === null ? null : runFileTitle(run);
}

/**
 * The run behind what a printer does or holds now: the run that has not ended, or the one whose
 * plate waits to be cleared. Undefined when the manager knows of none.
 */
export function useCurrentRun(): (printer: PrinterView) => PrintRun | undefined {
  const open = useOpenRuns();
  const { runs: waiting } = useWaitingRunList();
  return (printer) =>
    open.get(printer.id) ??
    (printer.state === 'awaiting_clear' ? waiting.get(printer.id) : undefined);
}

/**
 * The bed's temperature and the target of a start, in whole degrees. A bed of several zones shows
 * the zone that heats, or of those that heat the one furthest below its target, since the start
 * waits for it. Null without a bed, and while no zone heats: a target of 0 is no heating.
 */
export function bedReading(printer: PrinterView): { now: number; target: number } | null {
  const heating = printer.snapshot.heaters.filter(
    (heater) => heater.kind === 'bed' && heater.target > 0,
  );
  const left = (zone: { temperature: number; target: number }) => zone.target - zone.temperature;
  const bed = heating.reduce<(typeof heating)[number] | null>(
    (furthest, zone) => (furthest === null || left(zone) > left(furthest) ? zone : furthest),
    null,
  );
  if (bed === null) return null;
  return { now: Math.round(bed.temperature), target: Math.round(bed.target) };
}

/** A start's step in a few words, as the tile and the table show it (screens README 10). */
export function useRunStep(): (printer: PrinterView) => StateLook | null {
  const { t } = useLingui();
  const runs = useOpenRuns();
  const reports = useUploadReports();
  const loadText = useLoadText();
  return (printer) => {
    const run = runs.get(printer.id);
    if (run?.pauseChange != null) {
      return { label: loadText(run.pauseChange), icon: WarningAlt, tone: 'text-check' };
    }
    switch (run?.state) {
      case 'uploading': {
        const sent = reports[run.id]?.at(-1)?.sentBytes ?? run.upload?.sentBytes ?? null;
        const total = run.upload?.totalBytes ?? null;
        const percent = sent === null || total === null ? null : Math.round((sent / total) * 100);
        return {
          label: percent === null ? t`Sending the file` : t`Sending the file ${percent}%`,
          icon: Upload,
          tone: 'text-busy',
        };
      }
      case 'waiting_for_power':
        return { label: t`Waiting for power`, icon: Time, tone: 'text-busy' };
      case 'preheating': {
        const bed = bedReading(printer);
        const now = bed?.now;
        const target = bed?.target;
        return {
          label: bed === null ? t`Heating the bed` : t`Heating the bed ${now}/${target} °C`,
          icon: TemperatureHot,
          tone: 'text-busy',
        };
      }
      case 'starting':
        return { label: t`Starting`, icon: Time, tone: 'text-busy' };
      case 'unclear':
        return { label: t`Start unclear`, icon: WarningAlt, tone: 'text-check' };
      default:
        return null;
    }
  };
}
