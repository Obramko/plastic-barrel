import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../../app/api.ts';
import { useCheckReason } from '../../farm/states.tsx';
import { useRunReason } from '../../printing/runText.ts';
import { spoolmanFilamentsQuery } from '../../production/queries.ts';
import { labelSpoolOfRow, useSpoolLabel } from '../../spools/spoolLabel.ts';
import type { PastCheck, PastOffline, PastRestart, PastRun } from './history.ts';
import type { BarRun } from './queries.ts';

type SpoolChange = PastRun['spoolChanges'][number];
type Spool = SpoolChange['to'];

const DAY_MS = 86_400_000;

/** What a mark of the past says in one line, in the location's time. */
export interface PastText {
  time: (at: Date | string) => string;
  /** "03:30"; a day or more after `since` it names its day: "Mon, Nov 2, 03:30". */
  moment: (at: string, since: string) => string;
  /** "20:10–20:30"; one longer than a day names its days: "Mon, Nov 2, 14:00 – Wed, Nov 4, 02:00". */
  span: (from: string, to: string) => string;
  pause: (pause: { from: string; cause: BarRun['pauses'][number]['cause'] }, to: string) => string;
  spoolChange: (change: SpoolChange) => string;
  check: (check: PastCheck, now: string) => string;
  offline: (one: PastOffline, now: string) => string;
  restart: (restart: PastRestart) => string;
  /** Why a print ended; null when it finished or nothing said why. */
  reason: (run: Pick<PastRun, 'outcome' | 'reason' | 'cancelledBy'>) => string | null;
  /** "Failed: Laser mouse shell, 22:00–03:30, Move out of range". */
  run: (run: PastRun) => string;
}

/** `changes` is whether a spool change is on the screen: only then are the filaments needed. */
export function usePastText(zone: string, changes: boolean): PastText {
  const { t, i18n } = useLingui();
  const api = useApi();
  const checkReason = useCheckReason();
  const runReason = useRunReason();
  const look = useSpoolLabel();
  const filaments = useQuery({ ...spoolmanFilamentsQuery(api), enabled: changes }).data?.filaments;
  const format = (at: Date | string, options: Intl.DateTimeFormatOptions) =>
    i18n.date(new Date(at), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
      ...options,
    });
  const time = (at: Date | string) => format(at, {});
  const day = { weekday: 'short', day: 'numeric', month: 'short' } as const;
  const moment = (at: string, since: string) =>
    Date.parse(at) - Date.parse(since) < DAY_MS ? time(at) : format(at, day);
  const span = (from: string, to: string) => {
    if (Date.parse(to) - Date.parse(from) < DAY_MS) return `${time(from)}–${time(to)}`;
    return `${format(from, day)} – ${format(to, day)}`;
  };
  const causes = {
    runout: t`filament ran out`,
    jam: t`filament stuck`,
    filament_change: t`filament change`,
  };
  const spoolTitle = (spool: Spool): string => {
    if (spool.manual !== null) {
      return look({
        source: 'manual',
        id: null,
        filamentId: null,
        material: spool.manual.material,
        colour: spool.manual.colour,
        filamentName: null,
        vendor: null,
        multiColourHexes: null,
        multiColourKind: null,
        comment: null,
      }).parts.title;
    }
    const filament = filaments?.find((one) => one.id === spool.filamentId);
    const number = spool.spoolId === null ? null : `№${spool.spoolId}`;
    const title =
      filament === undefined
        ? null
        : look(labelSpoolOfRow({ id: spool.spoolId ?? '', filament })).parts.title;
    return [title, number].filter((part) => part !== null).join(' ') || t`unknown spool`;
  };
  const reason = (run: Pick<PastRun, 'outcome' | 'reason' | 'cancelledBy'>) => {
    if (run.outcome === 'complete') return null;
    const by = run.cancelledBy;
    if (by !== null) return t`cancelled by ${by}`;
    return run.reason === null ? null : runReason(run.reason);
  };
  return {
    time,
    moment,
    span,
    pause: (pause, to) => {
      const paused = t`paused ${time(pause.from)}–${time(to)}`;
      return pause.cause === null ? paused : `${paused}: ${causes[pause.cause]}`;
    },
    spoolChange: (change) => {
      const at = time(change.at);
      const spool = spoolTitle(change.to);
      if (change.from === null) return t`${at} spool: ${spool}`;
      // The same filament on both: the number of the old spool says enough.
      const before =
        change.from.spoolId !== null && change.from.filamentId === change.to.filamentId
          ? `№${change.from.spoolId}`
          : spoolTitle(change.from);
      return t`${at} spool: ${spool} instead of ${before}`;
    },
    check: (check, now) => {
      const when = span(check.from, check.to ?? now);
      const why = check.reason === null ? null : checkReason(check.reason);
      const waited =
        why === null ? t`waited for a check ${when}` : t`waited for a check ${when}: ${why}`;
      const by = check.by;
      return by === null ? waited : t`${waited}, checked by ${by}`;
    },
    offline: (one, now) => {
      const when = span(one.from, one.to ?? now);
      return t`offline ${when}`;
    },
    restart: ({ at, by }) => {
      const when = time(at);
      return by === null
        ? t`Klipper restarted at ${when}`
        : t`Klipper restarted at ${when} by ${by}`;
    },
    reason,
    run: (run) => {
      const why = reason(run);
      const label = [
        run.plateName,
        span(run.startedAt, run.endedAt),
        ...(why === null ? [] : [why]),
      ].join(', ');
      if (run.outcome === 'complete') return t`Printed: ${label}`;
      return run.outcome === 'cancelled' ? t`Cancelled: ${label}` : t`Failed: ${label}`;
    },
  };
}
