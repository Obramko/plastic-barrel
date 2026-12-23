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
  TouchInteraction,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { otherHeat } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { printerWorks } from '../filament-change/queries.ts';
import { useHeatWithoutPrint } from '../printing/useOpenRuns.ts';
import { coolingEnd } from './attention.ts';
import { useTimeText } from './time.ts';

/** How each technical state looks: a word, an icon and a colour (spec 4.1). */
export interface StateLook {
  label: string;
  icon: CarbonIconType;
  /** A text colour class. */
  tone: string;
}

/** The states in the order the summary lists them. */
export const STATE_ORDER = [
  'printing',
  'heating',
  'paused',
  'awaiting_clear',
  'idle',
  'error',
  'offline',
] as const;

export type KnownState = (typeof STATE_ORDER)[number];

export function isKnownState(state: string): state is KnownState {
  return STATE_ORDER.some((known) => known === state);
}

export function useStateLook(): (state: string) => StateLook {
  const { t } = useLingui();
  const looks: Record<KnownState, StateLook> = {
    printing: { label: t`Printing`, icon: InProgress, tone: 'text-busy' },
    heating: { label: t`Heating`, icon: TemperatureHot, tone: 'text-busy' },
    paused: { label: t`Paused`, icon: PauseOutline, tone: 'text-pause' },
    awaiting_clear: {
      label: t`Finished, clear the plate`,
      icon: CheckmarkOutline,
      tone: 'text-done',
    },
    idle: { label: t`Idle`, icon: CircleDash, tone: 'text-muted' },
    error: { label: t`Klipper error`, icon: MisuseOutline, tone: 'text-err' },
    offline: { label: t`Offline`, icon: ConnectionSignalOff, tone: 'text-off' },
  };
  // A state from a newer server still gets a name rather than a blank.
  return (state) =>
    isKnownState(state) ? looks[state] : { label: state, icon: CircleDash, tone: 'text-muted' };
}

/** "Cooling, ready to clear at 14:20": a finished plate that still cools (spec 4.1.8). */
export function useCoolingLook(): (until: Date, now: Date) => StateLook {
  const { t } = useLingui();
  const time = useTimeText();
  return (until, now) => {
    const at = time.clock(until, now);
    return {
      label: t`Cooling, ready to clear at ${at}`,
      icon: TemperatureFrigid,
      tone: 'text-busy',
    };
  };
}

/**
 * How a printer's state looks now: its technical state, or cooling while its plate cools. A bed
 * measurement says so, and heat with no job or run behind it needs a look: it may be a failed job's,
 * and is no start under way. Neither is heating, which is a print warming up (`otherHeat`). Heat the
 * printer prepared a print with by itself is named as that, and a filament change under way as one.
 */
export function usePrinterLook(): (printer: PrinterView, now: Date) => StateLook {
  const { t } = useLingui();
  const stateLook = useStateLook();
  const coolingLook = useCoolingLook();
  const heatWithoutPrint = useHeatWithoutPrint();
  return (printer, now) => {
    const until = coolingEnd(printer, now);
    if (until !== null) return coolingLook(until, now);
    const change = printer.filamentChange ?? null;
    if (change !== null && (printer.state === 'idle' || printer.state === 'heating')) {
      const works = printerWorks(change);
      return {
        label: t`Filament change`,
        icon: works ? InProgress : TouchInteraction,
        tone: works ? 'text-busy' : 'text-check',
      };
    }
    const heat = heatWithoutPrint(printer);
    const other = otherHeat(printer.state, printer.bedLevel.running !== null, heat === 'stray');
    if (other === 'measuring_bed') {
      return { label: t`Measuring the bed`, icon: Ruler, tone: 'text-busy' };
    }
    if (other === 'stray_heat') {
      return { label: t`Heaters on, no print`, icon: TemperatureHot, tone: 'text-check' };
    }
    if (printer.state === 'heating' && heat === 'preparation') {
      return { label: t`Prepared for a print`, icon: TemperatureHot, tone: 'text-busy' };
    }
    return stateLook(printer.state);
  };
}

/**
 * A printer out of service is broken: the farm shows this instead of its technical state, which
 * would only invite someone to act on it.
 */
export function useOutOfServiceLook(): StateLook {
  const { t } = useLingui();
  return { label: t`Out of service`, icon: Construction, tone: 'text-err' };
}

/**
 * Lower emphasis for the tile of a printer out of service: the darker chrome surface and a muted
 * name. The name (muted on chrome) and the red label stay above 4.5:1.
 */
export const OUT_OF_SERVICE_TILE = 'bg-chrome';

/** Why a printer waits for a person to look at it before it may run again (spec 4.1.3). */
export function useCheckReason(): (reason: string) => string {
  const { t } = useLingui();
  const reasons: Record<string, string> = {
    first_connection: t`First connection`,
    klipper_error: t`Klipper error`,
    emergency_stop: t`Emergency stop`,
    print_failed: t`Print failed`,
    print_cancelled: t`Print cancelled`,
    left_out_of_service: t`Back from out of service`,
    unclean_shutdown: t`The server stopped unexpectedly`,
    restart: t`The server restarted`,
    reconnected: t`Back after a lost connection`,
    preheat_timeout: t`The bed did not heat in time`,
    homing_failed: t`Homing failed before a print`,
    bed_measurement_failed: t`Bed measurement failed`,
    bed_not_empty: t`The camera sees something on the bed`,
    restored: t`The farm was restored from an archive`,
  };
  return (reason) => reasons[reason] ?? reason;
}

/** A short line on why an offline printer is offline, or null when there is nothing to add. */
export function useOfflineReason(): (printer: PrinterView) => string | null {
  const { t } = useLingui();
  return (printer) => {
    const { connection, klippy } = printer.snapshot;
    if (connection === 'unreachable') return t`Moonraker does not answer`;
    if (connection === 'auth_failed') return t`Moonraker refused the API key`;
    if (connection === 'connecting') return t`Connecting…`;
    if (klippy === 'startup') return t`Klipper is starting`;
    if (klippy === 'disconnected') return t`Klipper is not connected to Moonraker`;
    return null;
  };
}
