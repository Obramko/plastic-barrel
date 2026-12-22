import { CheckmarkOutline, Time, WarningAlt } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { placesQuery, printersQuery, visitQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { useSettings } from '../../app/settings.ts';
import { useWatchPrinters } from '../../app/watch.ts';
import { attentionList } from '../farm/attention.ts';
import { NeedsYou } from '../farm/NeedsYou.tsx';
import { OutsideWaiting } from '../farm/SchedulerSwitch.tsx';
import { type LegendKey, legendKey, useLegendEntries } from '../farm/status.ts';
import { NOW_WITHIN_S, secondsUntil, useTimeText } from '../farm/time.ts';
import { startUnderWay, useOpenRuns, useStrayHeat } from '../printing/useOpenRuns.ts';
import { useLackingHeads } from '../scheduler/queries.ts';

/** The printers and what needs someone, as the kiosk's pages and its screen saver read them. */
export function useKioskFarm() {
  const api = useApi();
  const printers = useQuery(printersQuery(api));
  useWatchPrinters({ shown: 'all' });
  const now = useNow();
  const openRuns = useOpenRuns();
  const atChange = new Set(
    [...openRuns].flatMap(([id, run]) => (run.pauseChange === null ? [] : [id])),
  );
  const lacking = useLackingHeads();
  const all = printers.data ?? [];
  return { printers, all, now, attention: attentionList(all, now, atChange, lacking) };
}

/**
 * The kiosk's overview (kiosk design, section 6): the next visit and the counts on the left, what
 * needs someone on the right with big buttons. With `board`, a display board's: no buttons.
 */
export function KioskOverview({ board = false }: { board?: boolean }) {
  const me = useMe().data;
  const api = useApi();
  const places = useQuery(placesQuery(api)).data ?? [];
  const order = useSettings().data?.effective.attentionGroupOrder;
  const { printers, all, now, attention } = useKioskFarm();
  const canOperate = !board && me != null && can(me, 'printers.operate');

  if (printers.data === undefined) {
    return (
      <p role={printers.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {printers.isError ? (
          <Trans>Could not load the printers.</Trans>
        ) : (
          <Trans>Loading the printers…</Trans>
        )}
      </p>
    );
  }
  return (
    // Two columns from the desk width measured in the kiosk's own rem (the shell's container), so a
    // large kiosk size on a small screen gets the phone's one column.
    <div className="grid items-start gap-6 @desk:grid-cols-[14.75rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-6">
        <KioskNextVisit />
        <FarmCounts printers={all} needYou={attention.length} now={now} />
        {/* Whether auto starts are on is in the top strip; a scheduler that keeps printers waiting
            stays here (scheduler switch spec 5.4). */}
        <OutsideWaiting />
      </div>
      {attention.length === 0 ? (
        <NothingNeedsYou printers={all} now={now} />
      ) : (
        <NeedsYou
          items={attention}
          places={places}
          now={now}
          canOperate={canOperate}
          order={order}
          printers={all}
        />
      )}
    </div>
  );
}

/** "Next visit": the big line and the visit after, one block per location the kiosk shows. */
function KioskNextVisit() {
  const { t } = useLingui();
  const time = useTimeText();
  const now = useNow();
  const visit = useQuery(visitQuery(useApi()));
  const locations = visit.data?.locations ?? [];
  if (visit.data === undefined) {
    return (
      <p role={visit.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {visit.isError ? (
          <Trans>Could not load the next visit.</Trans>
        ) : (
          <Trans>Loading the next visit…</Trans>
        )}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {locations.map(({ location, plan }) => {
        const next = plan.next;
        const after = plan.after;
        let headline: React.ReactNode;
        if (next === null) {
          headline = (
            <p className="m-0 font-semibold text-heading">
              <Trans>Nothing to collect</Trans>
            </p>
          );
        } else {
          const canGoAt = new Date(next.canGoAt);
          const shouldGoAt = next.shouldGoAt === null ? null : new Date(next.shouldGoAt);
          const wait = secondsUntil(canGoAt, now);
          const called = shouldGoAt !== null && secondsUntil(shouldGoAt, now) < NOW_WITHIN_S;
          headline = called ? (
            <p className="m-0 font-semibold text-brass text-clock">
              <Trans>Time to go</Trans>
            </p>
          ) : wait < NOW_WITHIN_S ? (
            <p className="m-0 font-semibold text-clock">
              <Trans>Go now</Trans>
            </p>
          ) : (
            <p className="m-0 mono font-semibold text-clock">{time.clock(canGoAt, now)}</p>
          );
        }
        const afterClock = after === null ? null : time.clock(new Date(after.canGoAt), now);
        return (
          <section key={location.id} aria-label={t`Next visit`} className="flex flex-col gap-1">
            <h2 className="m-0 font-medium text-muted">
              {locations.length > 1 ? (
                <Trans>Next visit · {location.name}</Trans>
              ) : (
                <Trans>Next visit</Trans>
              )}
            </h2>
            {headline}
            {afterClock !== null && (
              <p className="m-0 text-muted">
                <Trans>
                  The visit after <span className="mono font-semibold text-text">{afterClock}</span>
                </Trans>
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

type CountKey =
  | 'printing'
  | 'heating'
  | 'stray_heat'
  | 'measuring_bed'
  | 'starting'
  | 'needYou'
  | 'idle'
  | 'offline'
  | 'out_of_service';

/** Which count each printer state goes to; what needs someone is counted from the list instead. */
const COUNT_OF: Partial<Record<LegendKey, CountKey>> = {
  printing: 'printing',
  paused: 'printing',
  overrun: 'printing',
  heating: 'heating',
  stray_heat: 'stray_heat',
  measuring_bed: 'measuring_bed',
  cooling: 'heating',
  idle: 'idle',
  finished: 'idle',
  offline: 'offline',
  out_of_service: 'out_of_service',
};

/** The rows of the counts that show only while some printer is in them. */
const SHOWN_WHEN_COUNTED: ReadonlySet<CountKey> = new Set([
  'stray_heat',
  'measuring_bed',
  'starting',
]);

/**
 * "On the farm now" (kiosk design, section 6): how many printers are in each state, an icon and a
 * word for each, the number in mono; a zero in the faint colour. A free printer whose start the
 * scheduler reserved, or whose start is under way and not heating yet, waits to start rather than
 * idles.
 */
export function FarmCounts({
  printers,
  needYou,
  now,
}: {
  printers: PrinterView[];
  needYou: number;
  now: Date;
}) {
  const { t } = useLingui();
  const legend = useLegendEntries();
  const look = (key: LegendKey) => legend.find((entry) => entry.key === key);
  const stray = useStrayHeat();
  const runs = useOpenRuns();
  const counts: Record<CountKey, number> = {
    printing: 0,
    heating: 0,
    stray_heat: 0,
    measuring_bed: 0,
    starting: 0,
    needYou,
    idle: 0,
    offline: 0,
    out_of_service: 0,
  };
  for (const printer of printers) {
    const state = legendKey(printer, now, stray(printer));
    const starts = state === 'idle' && startUnderWay(runs.get(printer.id));
    const key = starts ? 'starting' : COUNT_OF[state];
    if (key !== undefined) counts[key] += 1;
  }
  const rows: {
    key: CountKey;
    label: string;
    icon: ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>;
    tone: string;
  }[] = [
    { key: 'printing', label: t`Printing`, ...iconOf(look('printing')) },
    { key: 'heating', label: t`Heating`, ...iconOf(look('heating')) },
    { key: 'stray_heat', label: t`Heaters on, no print`, ...iconOf(look('stray_heat')) },
    { key: 'measuring_bed', label: t`Measuring the bed`, ...iconOf(look('measuring_bed')) },
    { key: 'starting', label: t`Waiting to start`, icon: Time, tone: 'text-busy' },
    { key: 'needYou', label: t`Need you`, icon: WarningAlt, tone: 'text-check' },
    { key: 'idle', label: t`Idle`, ...iconOf(look('idle')) },
    { key: 'offline', label: t`Offline`, ...iconOf(look('offline')) },
    { key: 'out_of_service', label: t`Out of service`, ...iconOf(look('out_of_service')) },
  ];
  // Stat tiles in two columns (style guide, "Stat tiles"): half the height of a list, so the next
  // visit and every count fit beside "Needs you" on a short screen.
  return (
    <section aria-labelledby="kiosk-counts" className="flex flex-col">
      <h2 id="kiosk-counts" className="m-0 mb-2 font-medium text-muted">
        <Trans>On the farm now</Trans>
      </h2>
      <ul className="m-0 grid list-none grid-cols-2 gap-x-4 border-rule border-t p-0">
        {/* Heat nobody started a print for and bed measurements are rare, and starts wait only on
            Auto: their rows show only while some printer is in them. */}
        {rows
          .filter(({ key }) => !SHOWN_WHEN_COUNTED.has(key) || counts[key] > 0)
          .map(({ key, label, icon: Icon, tone }) => (
            // The word comes first for a screen reader ("Idle 4"); the grid draws the number above it.
            <li
              key={key}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1.5 border-rule border-b py-1.5 [grid-template-areas:'icon_count'_'word_word']"
            >
              <Icon size={20} aria-hidden className={`${tone} [grid-area:icon]`} />
              <span className={`text-meta [grid-area:word] ${tone}`}>{label}</span>
              <span
                className={`mono font-semibold text-heading [grid-area:count] ${counts[key] === 0 ? 'text-faint' : ''}`}
              >
                {counts[key]}
              </span>
            </li>
          ))}
      </ul>
    </section>
  );
}

function iconOf(entry: ReturnType<typeof useLegendEntries>[number] | undefined) {
  const first = entry?.icons[0];
  return {
    icon: (first?.icon ?? WarningAlt) as ComponentType<{
      size?: number;
      className?: string;
      'aria-hidden'?: boolean;
    }>,
    tone: first?.tone ?? 'text-muted',
  };
}

/** The right column when nothing needs anyone: a green check and when the next print ends. */
function NothingNeedsYou({ printers, now }: { printers: PrinterView[]; now: Date }) {
  const time = useTimeText();
  const ends = printers
    .filter((printer) => printer.state !== 'paused' && printer.endsAt !== null)
    .map((printer) => new Date(printer.endsAt as string))
    .filter((at) => at.getTime() > now.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  const first = ends[0];
  const clock = first === undefined ? null : time.clock(first, now);
  return (
    <section className="flex flex-col items-start gap-2">
      <CheckmarkOutline size={32} aria-hidden className="text-done" />
      <h2 className="m-0 font-semibold text-heading">
        <Trans>Nothing needs you</Trans>
      </h2>
      {clock !== null && (
        <p className="m-0 text-muted">
          <Trans>
            The next print ends at <span className="mono text-text">{clock}</span>.
          </Trans>
        </p>
      )}
    </section>
  );
}
