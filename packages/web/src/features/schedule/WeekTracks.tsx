import { Add } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { Button as AriaButton, Tooltip, TooltipTrigger } from 'react-aria-components';
import type { WeeklyBreak, WeeklyStretch } from '../../app/locations.ts';
import { Button } from '../../ui/Button.tsx';
import { endsNextDay, ISO_DAYS, type IsoDay } from './WeeklyEditor.tsx';

/** A piece of one day's track, in minutes from local midnight. */
export interface TrackPiece {
  from: number;
  to: number;
  /**
   * `own`: the hours themselves; `carried`: the end of a stretch that began the day before;
   * `break`: a pause inside the hours (scheduler spec 4.1b), drawn thin so it reads apart from both
   * the hours and a gap.
   */
  tone: 'own' | 'carried' | 'hours' | 'lane' | 'break';
  /** Each lane's colour on a page of several people. */
  colour?: string;
}

const DAY_MIN = 24 * 60;

function minutes(hhmm: string): number {
  const [hours = 0, mins = 0] = hhmm.split(':').map(Number);
  return hours * 60 + mins;
}

/**
 * What is left of `pieces` once the breaks of `day` are taken out of them, followed by the parts
 * taken out as `break` pieces.
 */
function withoutBreaks(pieces: TrackPiece[], breaks: WeeklyBreak[], day: IsoDay): TrackPiece[] {
  let left = pieces;
  const pauses: TrackPiece[] = [];
  for (const one of breaks) {
    if (!one.days.includes(day)) continue;
    const from = minutes(one.from);
    const to = minutes(one.to);
    // A break that ends before it starts is refused on save; until then it cuts nothing.
    if (to <= from) continue;
    left = left.flatMap((piece) => {
      if (piece.to <= from || piece.from >= to) return [piece];
      pauses.push({ from: Math.max(piece.from, from), to: Math.min(piece.to, to), tone: 'break' });
      return [
        ...(piece.from < from ? [{ ...piece, to: from }] : []),
        ...(to < piece.to ? [{ ...piece, from: to }] : []),
      ];
    });
  }
  return [...left, ...pauses];
}

/**
 * Each day's pieces of a weekly schedule; a stretch past midnight carries into the next day. The
 * breaks cut the pieces of their days and are drawn as pauses (scheduler spec 4.1b).
 */
export function weeklyPieces(
  weekly: WeeklyStretch[],
  breaks: WeeklyBreak[] = [],
): Record<IsoDay, TrackPiece[]> {
  const pieces = Object.fromEntries(ISO_DAYS.map((day) => [day, [] as TrackPiece[]])) as Record<
    IsoDay,
    TrackPiece[]
  >;
  for (const stretch of weekly) {
    const day = stretch.day as IsoDay;
    if (!endsNextDay(stretch)) {
      pieces[day].push({
        from: minutes(stretch.from),
        to: minutes(stretch.to),
        tone: 'own',
      });
      continue;
    }
    pieces[day].push({ from: minutes(stretch.from), to: DAY_MIN, tone: 'own' });
    if (minutes(stretch.to) > 0) {
      const next = ((day % 7) + 1) as IsoDay;
      pieces[next].push({ from: 0, to: minutes(stretch.to), tone: 'carried' });
    }
  }
  for (const day of ISO_DAYS) pieces[day] = withoutBreaks(pieces[day], breaks, day);
  return pieces;
}

const TONES: Record<TrackPiece['tone'], string> = {
  own: 'bg-brass',
  carried: 'bg-busy',
  hours: 'bg-faint',
  lane: '',
  break: 'bg-pause',
};

/** One lane of a day: a 24-hour bar with its pieces placed by the minute. */
export function Lane({ pieces, thin = false }: { pieces: TrackPiece[]; thin?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative block w-full overflow-hidden rounded-sm border border-rule bg-field ${thin ? 'h-2' : 'h-6'}`}
    >
      {[6, 12, 18].map((hour) => (
        <span
          key={hour}
          className="absolute inset-y-0 w-px bg-rule"
          style={{ left: `${(hour / 24) * 100}%` }}
        />
      ))}
      {pieces.map((piece) => (
        <span
          key={`${piece.from}-${piece.to}-${piece.tone}`}
          className={`absolute rounded-sm ${piece.tone === 'break' ? 'inset-y-1/3' : 'inset-y-0'} ${TONES[piece.tone]}`}
          style={{
            left: `${(piece.from / DAY_MIN) * 100}%`,
            width: `${((piece.to - piece.from) / DAY_MIN) * 100}%`,
            ...(piece.colour === undefined ? {} : { backgroundColor: piece.colour }),
          }}
        />
      ))}
    </span>
  );
}

/** The hour marks under the tracks: 00, 06, 12, 18, 24. */
export function HourScale({ inset }: { inset: string }) {
  return (
    <div aria-hidden="true" className={`relative h-4 text-meta text-faint ${inset}`}>
      {[0, 6, 12, 18, 24].map((hour) => (
        <span
          key={hour}
          className="mono absolute -translate-x-1/2"
          style={{ left: `${(hour / 24) * 100}%` }}
        >
          {String(hour).padStart(2, '0')}
        </span>
      ))}
    </div>
  );
}

export interface TrackDayProps {
  /** What a screen reader hears and the tooltip shows: the day and its hours. */
  label: string;
  hours: string;
  /** Opens the day; without it the day only shows its hours. */
  onOpen?: () => void;
  children: ReactNode;
  /** A thin lane among several: a 24 px target instead of 44 px. */
  compact?: boolean;
}

/**
 * A day of the tracks as a button (README "Tracks are buttons"): focus or a pointer shows the
 * day's hours, a press opens the day.
 */
export function TrackDay({ label, hours, onOpen, children, compact = false }: TrackDayProps) {
  return (
    <TooltipTrigger delay={300}>
      <AriaButton
        aria-label={`${label}: ${hours}`}
        {...(onOpen === undefined ? {} : { onPress: onOpen })}
        className={`flex w-full ${onOpen === undefined ? '' : 'cursor-pointer '}flex-col justify-center gap-1 rounded-control border border-transparent bg-transparent px-1 outline-brass-hi hover:border-rule data-[focus-visible]:outline-2 ${compact ? 'min-h-6' : 'min-h-11'}`}
      >
        {children}
      </AriaButton>
      <Tooltip
        offset={6}
        className="rounded-control border border-control-edge bg-surface px-2.5 py-1.5 text-body shadow-surface"
      >
        <span className="font-semibold">{label}</span> {hours}
      </Tooltip>
    </TooltipTrigger>
  );
}

export interface WeekTracksProps {
  weekly: WeeklyStretch[];
  /** Drawn as pauses, and named with the hours of their days. */
  breaks?: WeeklyBreak[];
  dayNames: Record<IsoDay, string>;
  longNames: Record<IsoDay, string>;
  onOpenDay: (day: IsoDay) => void;
  onAdd: (day: IsoDay) => void;
}

/** A person's week as one track per day (README decision 4, "Tracks"). */
export function WeekTracks({
  weekly,
  breaks = [],
  dayNames,
  longNames,
  onOpenDay,
  onAdd,
}: WeekTracksProps) {
  const { t } = useLingui();
  const pieces = weeklyPieces(weekly, breaks);
  const hoursOf = (day: IsoDay) => {
    const own = weekly.filter((stretch) => stretch.day === day);
    if (own.length === 0) return t`not here`;
    const hours = own.map((s) => `${s.from}–${s.to}`).join(', ');
    const pauses = breaks
      .filter((one) => one.days.includes(day))
      .map((one) => `${one.from}–${one.to}`)
      .join(', ');
    return pauses === '' ? hours : t`${hours}, break ${pauses}`;
  };
  return (
    <div className="flex flex-col gap-1">
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {ISO_DAYS.map((day) => {
          const name = longNames[day];
          return (
            <li key={day} className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3">
              <span className="font-semibold">{dayNames[day]}</span>
              <TrackDay label={name} hours={hoursOf(day)} onOpen={() => onOpenDay(day)}>
                <Lane pieces={pieces[day]} />
              </TrackDay>
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Add hours on ${name}`}
                onPress={() => onAdd(day)}
              >
                <Add size={16} aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <HourScale inset="ml-[3.75rem] mr-14" />
    </div>
  );
}
