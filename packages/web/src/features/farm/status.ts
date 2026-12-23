import {
  type CarbonIconType,
  CheckmarkOutline,
  CircleDash,
  ConnectionSignalOff,
  Construction,
  InProgress,
  MisuseOutline,
  PauseOutline,
  Ruler,
  TemperatureFrigid,
  TemperatureHot,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { otherHeat } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { useInPass } from '../printing/PassBars.tsx';
import { runTitle, useCurrentRun, useRunStep, useStrayHeat } from '../printing/useOpenRuns.ts';
import {
  coolingEnd,
  jobProgress,
  overrunS,
  pausedFilamentStuck,
  pausedWithoutFilament,
} from './attention.ts';
import {
  type StateLook,
  useCheckReason,
  useOutOfServiceLook,
  usePrinterLook,
  useStateLook,
} from './states.tsx';
import { useTimeText } from './time.ts';

/**
 * What a printer is doing, as one of the states the small cards' legend explains. A latched check,
 * a print past its estimate and a pause without filament win over the technical state they sit on.
 */
export const LEGEND_KEYS = [
  'printing',
  'heating',
  'stray_heat',
  'measuring_bed',
  'cooling',
  'finished',
  'paused',
  'no_filament',
  'filament_stuck',
  'check',
  'overrun',
  'error',
  'out_of_service',
  'offline',
  'idle',
] as const;
export type LegendKey = (typeof LEGEND_KEYS)[number];

/**
 * `stray` says the printer's heat has no job and no run behind it (see `useStrayHeat`). Such heat and
 * a bed measurement are no print warming up, so each gets a key of its own (`otherHeat`), as in
 * `/status`.
 */
export function legendKey(printer: PrinterView, now: Date, stray = false): LegendKey {
  if (printer.mode === 'out_of_service') return 'out_of_service';
  if (printer.needsCheck !== null) return 'check';
  if (overrunS(printer, now) !== null) return 'overrun';
  if (pausedWithoutFilament(printer)) return 'no_filament';
  if (pausedFilamentStuck(printer)) return 'filament_stuck';
  if (coolingEnd(printer, now) !== null) return 'cooling';
  const other = otherHeat(printer.state, printer.bedLevel.running !== null, stray);
  if (other !== null) return other;
  switch (printer.state) {
    case 'printing':
    case 'heating':
    case 'paused':
    case 'error':
    case 'offline':
      return printer.state;
    case 'awaiting_clear':
      return 'finished';
    default:
      return 'idle';
  }
}

/** Everything a printer's state shows in the larger styles, worked out once. */
export interface PrinterStatus {
  key: LegendKey;
  /** The state as an icon and words, never cut short where there is room. */
  look: StateLook;
  /** The whole state in words for a screen reader or a tooltip: "Printing, 42%, ends at 16:40". */
  text: string;
  /** How far the print has run, from 0 to 1, while it runs or is paused; otherwise null. */
  progress: number | null;
  /** "42%" beside the progress. */
  percent: string | null;
  /** The end time of a print on time, "16:40". */
  ends: string | null;
  /** How far past its estimate a print has run, in seconds. */
  overS: number | null;
  /** How the progress bar looks, or null when there is none. */
  bar: 'busy' | 'paused' | 'overrun' | null;
  /** Paused while its filament sensor sees none: the reason line "No filament". */
  /** What is wrong with the filament of a paused printer, in words; null when nothing is. */
  filamentNote: string | null;
  /** Why a check is needed, "Print failed". */
  checkReason: string | null;
  /**
   * What the print that starts, runs, waits or has just finished makes: its plate, or its file when
   * the manager knows no plate for it.
   */
  file: string | null;
}

const WITH_FILE = new Set<LegendKey>([
  'printing',
  'paused',
  'no_filament',
  'overrun',
  'finished',
  'cooling',
]);

/** Works out a printer's state for the large cards, the small cards and the tables. */
export function usePrinterStatus(): (printer: PrinterView, now: Date) => PrinterStatus {
  const { t } = useLingui();
  const time = useTimeText();
  const printerLook = usePrinterLook();
  const stateLook = useStateLook();
  const broken = useOutOfServiceLook();
  const checkReason = useCheckReason();
  const runStep = useRunStep();
  const currentRun = useCurrentRun();
  const stray = useStrayHeat();
  const inPass = useInPass();
  return (printer, now) => {
    const key = legendKey(printer, now, stray(printer));
    // The plate a person knows the print by; the file only when the manager knows no run.
    const run = key === 'out_of_service' ? undefined : currentRun(printer);
    const { filename } = printer.snapshot.job;
    const progress = jobProgress(printer);
    const over = key === 'overrun' ? overrunS(printer, now) : null;
    const running = key === 'printing' || key === 'overrun';
    const paused = key === 'paused' || key === 'no_filament';
    const shown = running || paused ? (key === 'overrun' ? (progress ?? 1) : progress) : null;
    const percent = shown === null ? null : `${Math.round(shown * 100)}%`;
    const ends =
      key === 'printing' && printer.endsAt !== null
        ? time.clock(new Date(printer.endsAt), now)
        : null;

    let look: StateLook;
    if (key === 'out_of_service') look = broken;
    else if (key === 'check')
      look = { label: t`Needs a check`, icon: WarningAlt, tone: 'text-check' };
    else if (key === 'overrun' && over !== null) {
      look = { label: time.pastEstimate(over), icon: Time, tone: 'text-check' };
    } else if (key === 'no_filament' || key === 'filament_stuck') {
      look = runStep(printer) ?? stateLook('paused');
    } else look = runStep(printer) ?? printerLook(printer, now);

    const { passes } = printer;
    const said = passes != null && key === 'printing' ? inPass(look.label, passes) : look.label;
    let text = said;
    if (key === 'no_filament') text = t`Paused, no filament`;
    else if (key === 'filament_stuck') text = t`Paused, filament stuck`;
    else if (percent !== null && ends !== null) {
      text = t`${said}, ${percent}, ends at ${ends}`;
    } else if (percent !== null && key !== 'overrun') text = t`${said}, ${percent}`;

    return {
      key,
      look,
      text,
      progress: shown,
      percent,
      ends,
      overS: over,
      bar:
        key === 'overrun'
          ? 'overrun'
          : running
            ? 'busy'
            : paused && shown !== null
              ? 'paused'
              : null,
      filamentNote:
        key === 'no_filament'
          ? t({ context: 'printer tile', message: 'No filament' })
          : key === 'filament_stuck'
            ? t({ context: 'printer tile', message: 'Filament stuck' })
            : null,
      checkReason: printer.needsCheck === null ? null : checkReason(printer.needsCheck.reason),
      file: (run === undefined ? null : runTitle(run)) ?? (WITH_FILE.has(key) ? filename : null),
    };
  };
}

export interface LegendEntry {
  /** A state, or `warning`, which any state can carry on top. */
  key: LegendKey | 'warning';
  label: string;
  icons: { icon: CarbonIconType; tone: string }[];
}

/** The legend of the small cards' icons, in its order. */
export function useLegendEntries(): LegendEntry[] {
  const { t } = useLingui();
  const looks = useStateLook();
  const one = (icon: CarbonIconType, tone: string) => [{ icon, tone }];
  const label = (state: string) => looks(state).label;
  return [
    { key: 'printing', label: label('printing'), icons: one(InProgress, 'text-busy') },
    { key: 'heating', label: label('heating'), icons: one(TemperatureHot, 'text-busy') },
    { key: 'stray_heat', label: t`Heaters on, no print`, icons: one(TemperatureHot, 'text-check') },
    { key: 'measuring_bed', label: t`Measuring the bed`, icons: one(Ruler, 'text-busy') },
    { key: 'cooling', label: t`Cooling`, icons: one(TemperatureFrigid, 'text-busy') },
    { key: 'finished', label: label('awaiting_clear'), icons: one(CheckmarkOutline, 'text-done') },
    { key: 'paused', label: label('paused'), icons: one(PauseOutline, 'text-pause') },
    {
      key: 'no_filament',
      label: t({ context: 'printer tile', message: 'No filament' }),
      icons: [
        { icon: PauseOutline, tone: 'text-pause' },
        { icon: WarningAlt, tone: 'text-check' },
      ],
    },
    { key: 'check', label: t`Needs a check`, icons: one(WarningAlt, 'text-check') },
    { key: 'warning', label: t`Open warnings`, icons: one(WarningAlt, 'text-check') },
    { key: 'overrun', label: t`Past estimate`, icons: one(Time, 'text-check') },
    { key: 'error', label: label('error'), icons: one(MisuseOutline, 'text-err') },
    { key: 'out_of_service', label: t`Out of service`, icons: one(Construction, 'text-err') },
    { key: 'offline', label: label('offline'), icons: one(ConnectionSignalOff, 'text-off') },
    { key: 'idle', label: label('idle'), icons: one(CircleDash, 'text-muted') },
  ];
}
