import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';
import type { PrintRun } from './queries.ts';

const BED_TIMEOUT = /^the bed did not reach (\d+) °C in (\d+) min$/;

/** How a run ended, or that it is under way: "Finished". */
export function useRunResult(): (run: PrintRun) => string {
  const { t } = useLingui();
  return (run) => {
    if (run.outcome === 'complete') return t`Finished`;
    if (run.outcome === 'cancelled') return t`Cancelled`;
    if (run.outcome === 'error') {
      return run.reachedAt.printing === undefined ? t`Did not start` : t`Failed`;
    }
    return t`Under way`;
  };
}

/** When a run was created: "10 Nov, 14:20". */
export function useRunTime(): (run: PrintRun) => string {
  const dates = useDates();
  return (run) =>
    dates.format(new Date(run.createdAt), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
}

/** The farm's own words for a print that failed; any other reason is what the printer said. */
const FARM_WORDS: ReadonlySet<string> = new Set([
  'the manager restarted',
  'another print replaced it',
  'the printer reported an error',
  'the printer stopped printing',
  'Klipper shut down during the print',
  'Klipper disconnected during the print',
  'it did not start',
  'emergency_stop',
  'file_changed',
]);

/** What the printer itself said of a failed run; null when only the farm's words tell of it. */
export function printerWords({ outcome, reason }: PrintRun): string | null {
  if (outcome !== 'error' || reason === null) return null;
  return FARM_WORDS.has(reason) || BED_TIMEOUT.test(reason) ? null : reason;
}

/** Why a run ended, in the person's language; a printer's own words stay as they came. */
export function useRunReason(): (reason: string) => string {
  const { t } = useLingui();
  const known: Record<string, string> = {
    'the manager restarted': t`the manager restarted during the start`,
    'another print replaced it': t`another print replaced it`,
    'the printer stopped printing': t`the printer stopped printing`,
    'it did not start': t`it did not start`,
    cancelled: t`cancelled by a person`,
    emergency_stop: t`emergency stop`,
    file_changed: t`the file changed on the printer`,
  };
  return (reason) => {
    const timeout = BED_TIMEOUT.exec(reason);
    if (timeout !== null) {
      const [, temperature, minutes] = timeout;
      return t`the bed did not reach ${temperature} °C in ${minutes} min`;
    }
    return known[reason] ?? reason;
  };
}

/** What to load at a filament change: "Load Cat PLA Pink for ears". */
export function useLoadText(): (change: NonNullable<PrintRun['pauseChange']>) => string {
  const { t } = useLingui();
  return ({ profile, roles, toSlot }) => {
    const what = profile?.name ?? t`filament ${toSlot + 1}`;
    const colours = roles.join(', ');
    return roles.length === 0 ? t`Load ${what}` : t`Load ${what} for ${colours}`;
  };
}

/** The same in few words, for a tile: "Cat PLA Pink: ears". */
export function useLoadShort(): (change: NonNullable<PrintRun['pauseChange']>) => string {
  const { t } = useLingui();
  return ({ profile, roles, toSlot }) => {
    const what = profile?.name ?? t`filament ${toSlot + 1}`;
    return roles.length === 0 ? what : `${what}: ${roles.join(', ')}`;
  };
}

/** "4 × Wand handle: Cat wands", or "4 × Wand handle" for no order. */
export function useLineText(): (line: PrintRun['allocation'][number]) => string {
  const { t } = useLingui();
  return ({ count, partName, orderName }) =>
    orderName === null ? t`${count} × ${partName}` : t`${count} × ${partName}: ${orderName}`;
}
