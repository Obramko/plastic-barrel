import {
  type CarbonIconType,
  CheckmarkOutline,
  CircleDash,
  ConnectionSignalOff,
  InProgress,
  MisuseOutline,
  PauseOutline,
  TemperatureHot,
} from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { PrinterView } from '../../app/api.ts';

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

export function useModeLabel(): (mode: PrinterView['mode']) => string | null {
  const { t } = useLingui();
  return (mode) =>
    mode === 'manual' ? t`Manual` : mode === 'out_of_service' ? t`Out of service` : null;
}

/** "Bed 41 / 60 °C" for each heater that is heating or holding a target. */
export function useHeaterText(): (printer: PrinterView) => string[] {
  const { t } = useLingui();
  return (printer) =>
    printer.snapshot.heaters
      .filter((heater) => heater.target > 0)
      .map((heater) => {
        const temperature = Math.round(heater.temperature);
        const target = Math.round(heater.target);
        if (heater.kind === 'bed') return t`Bed ${temperature} / ${target} °C`;
        if (heater.kind === 'extruder') return t`Nozzle ${temperature} / ${target} °C`;
        const name = heater.id;
        return t`${name} ${temperature} / ${target} °C`;
      });
}

/** Whether a printer waits for a person now: a check, a plate to clear or a pause. */
export function waitsForPerson(printer: PrinterView): boolean {
  return (
    printer.needsCheck !== null || printer.state === 'awaiting_clear' || printer.state === 'paused'
  );
}
