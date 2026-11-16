import { Add, Close, Copy, Time } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Fragment, useState } from 'react';
import { readClockTime } from '../../app/clockTime.ts';
import type { WeeklyBreak, WeeklyFreeHours, WeeklyStretch } from '../../app/locations.ts';
import { Button } from '../../ui/Button.tsx';

/** A stretch of a person's week, which may have a flexible end (shift-end spec 2). */
export type EditorStretch = WeeklyStretch & { latest?: string };

/** An ISO weekday: 1 is Monday, 7 is Sunday. */
export type IsoDay = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const ISO_DAYS: readonly IsoDay[] = [1, 2, 3, 4, 5, 6, 7];

/** "Monday" … "Sunday", by ISO weekday, in the interface language. */
export function useDayNames(style: 'long' | 'short' = 'long'): Record<IsoDay, string> {
  const { i18n } = useLingui();
  const format = new Intl.DateTimeFormat(i18n.locale, { weekday: style, timeZone: 'UTC' });
  // 5 January 2026 is a Monday.
  return Object.fromEntries(
    ISO_DAYS.map((day) => [day, format.format(new Date(Date.UTC(2026, 0, 4 + day)))]),
  ) as Record<IsoDay, string>;
}

/** Whether a stretch ends the next day: its end is at or before its start. */
export function endsNextDay(stretch: Pick<WeeklyStretch, 'from' | 'to'>): boolean {
  return stretch.to <= stretch.from;
}

/** "Mon–Fri", "Sat, Sun", "Mon, Wed": days in a row run together. */
function dayRuns(days: readonly IsoDay[], short: Record<IsoDay, string>): string {
  const runs: string[] = [];
  let start = 0;
  while (start < days.length) {
    let end = start;
    while (end + 1 < days.length && days[end + 1] === (days[end] as number) + 1) end++;
    const first = short[days[start] as IsoDay];
    const last = short[days[end] as IsoDay];
    if (end === start) runs.push(first);
    else if (end === start + 1) runs.push(first, last);
    else runs.push(`${first}–${last}`);
    start = end + 1;
  }
  return runs.join(', ');
}

/**
 * "Mon–Fri 08:00–18:00, Sat 10:00–14:00 · break Mon–Fri 12:40–13:40 · free Mon–Fri 10:00–16:00":
 * days with the same hours run together, and the breaks and the free hours follow.
 */
export function useWeekSummary(): (
  weekly: EditorStretch[],
  breaks?: WeeklyBreak[],
  freeHours?: WeeklyFreeHours[],
) => string {
  const { i18n, t } = useLingui();
  const short = useDayNames('short');
  return (weekly, breaks = [], freeHours = []) => {
    const byDay = ISO_DAYS.map((day) =>
      weekly
        .filter((stretch) => stretch.day === day)
        .map((stretch) => {
          const hours = `${stretch.from}–${stretch.to}`;
          const latest = stretch.latest;
          return latest === undefined ? hours : t`${hours}, maybe until ${latest}`;
        })
        .join(', '),
    );
    const parts: string[] = [];
    let start = 0;
    while (start < 7) {
      let end = start;
      while (end + 1 < 7 && byDay[end + 1] === byDay[start]) end++;
      const hours = byDay[start];
      if (hours !== '') {
        const days = dayRuns(ISO_DAYS.slice(start, end + 1), short);
        parts.push(`${days} ${hours}`);
      }
      start = end + 1;
    }
    const list = (items: string[]) =>
      new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' }).format(items);
    const pauses = breaks.map((one) => {
      const days = dayRuns(
        ISO_DAYS.filter((day) => one.days.includes(day)),
        short,
      );
      const hours = `${one.from}–${one.to}`;
      return t`break ${days} ${hours}`;
    });
    const free = freeHours.map((one) => {
      const days = dayRuns(
        ISO_DAYS.filter((day) => one.days.includes(day)),
        short,
      );
      const hours = `${one.from}–${one.to}`;
      return t`free ${days} ${hours}`;
    });
    return [
      list(parts),
      ...(pauses.length > 0 ? [list(pauses)] : []),
      ...(free.length > 0 ? [list(free)] : []),
    ].join(' · ');
  };
}

/**
 * A local time typed in a text field: the browser's own time field follows the computer's 12- or
 * 24-hour habit, and the schedule is always on the 24-hour clock. It takes what `readClockTime` reads
 * ("18", "18.30", "1830" as well as "18:30") and shows "HH:MM" once the person leaves it; leaving it
 * with anything else puts the last good time back.
 */
export function TimeInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setDraft(value);
  }
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft}
      maxLength={5}
      placeholder="HH:MM"
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        // A phone's number keys often have no colon: "18", "18.30" and "1830" count too.
        const time = readClockTime(next);
        if (time !== null) onChange(time);
      }}
      onBlur={() => setDraft(value)}
      className="mono w-[3.25rem] rounded-control border-0 bg-transparent px-0.5 text-body text-text focus-visible:outline-2 focus-visible:outline-brass-hi"
    />
  );
}

/** "HH:MM" `hours` later on the clock, wrapping past midnight. */
function laterBy(hhmm: string, hours: number): string {
  const minutes = (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + hours * 60) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export interface WeeklyEditorProps {
  /** What the rows are, for the labels of their controls: "Staffed hours", "My week". */
  label: string;
  value: EditorStretch[];
  onChange: (weekly: EditorStretch[]) => void;
  /** Only these days, such as the one day a dialog changes; every day by default. */
  days?: readonly IsoDay[];
  /**
   * Whether a stretch may have a flexible end: a person's week has one, staffed hours do not
   * (shift-end spec 2.3).
   */
  flexibleEnd?: boolean;
}

/**
 * A week as one row per day, each with its stretches of local time (scheduler spec 4.1). A stretch
 * whose end is at or before its start ends the next day and says so. The plus adds a stretch to
 * the day; the first row can copy its hours to every other day.
 */
export function WeeklyEditor({
  label,
  value,
  onChange,
  days = ISO_DAYS,
  flexibleEnd = false,
}: WeeklyEditorProps) {
  const { t } = useLingui();
  const names = useDayNames();
  const first = value.filter((stretch) => stretch.day === 1);

  function replaceDay(day: IsoDay, stretches: Omit<EditorStretch, 'day'>[]) {
    onChange(
      [
        ...value.filter((stretch) => stretch.day !== day),
        ...stretches.map((stretch) => ({ ...stretch, day })),
      ].sort((a, b) => a.day - b.day || a.from.localeCompare(b.from)),
    );
  }

  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
      {days.map((day) => {
        const own = value.filter((stretch) => stretch.day === day);
        const dayName = names[day];
        return (
          <li
            key={day}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-rule border-b py-2.5 desk:grid-cols-[8rem_minmax(0,1fr)_auto]"
          >
            <span className="font-semibold">{dayName}</span>
            <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-2 desk:col-span-1 desk:row-start-auto">
              {own.length === 0 ? (
                <span className="text-muted">
                  <Trans>Not here</Trans>
                </span>
              ) : (
                own.map((stretch, index) => {
                  const number = index + 1;
                  const update = (patch: Partial<EditorStretch>) =>
                    replaceDay(
                      day,
                      own.map((other, i) => (i === index ? { ...other, ...patch } : other)),
                    );
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: stretches have no id; their place in the day is theirs
                    <Fragment key={index}>
                      <span className="inline-flex min-h-9 items-center gap-1 rounded-control border border-control-edge pl-2.5">
                        <TimeInput
                          label={t`${dayName}, stretch ${number}, from`}
                          value={stretch.from}
                          onChange={(from) => update({ from })}
                        />
                        <span aria-hidden="true">–</span>
                        <TimeInput
                          label={t`${dayName}, stretch ${number}, to`}
                          value={stretch.to}
                          onChange={(to) => update({ to })}
                        />
                        {endsNextDay(stretch) && (
                          <span className="text-meta text-pause">
                            <Trans>until the next day</Trans>
                          </span>
                        )}
                        {flexibleEnd && stretch.latest === undefined && (
                          <Button
                            variant="quiet"
                            size="icon"
                            className="size-9"
                            aria-label={t`${dayName} stretch ${number}: you may stay longer`}
                            onPress={() => update({ latest: laterBy(stretch.to, 3) })}
                          >
                            <Time size={16} aria-hidden="true" />
                          </Button>
                        )}
                        <Button
                          variant="quiet"
                          size="icon"
                          className="size-9"
                          aria-label={t`Remove ${dayName} stretch ${number}`}
                          onPress={() =>
                            replaceDay(
                              day,
                              own.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <Close size={16} aria-hidden="true" />
                        </Button>
                      </span>
                      {flexibleEnd && stretch.latest !== undefined && (
                        <span className="inline-flex min-h-9 items-center gap-1 rounded-control border border-control-edge pl-2.5">
                          <span className="whitespace-nowrap text-meta text-muted">
                            <Trans>maybe until</Trans>
                          </span>
                          <TimeInput
                            label={t`${dayName}, stretch ${number}, maybe until`}
                            value={stretch.latest}
                            onChange={(latest) => update({ latest })}
                          />
                          <Button
                            variant="quiet"
                            size="icon"
                            className="size-9"
                            aria-label={t`Remove the flexible end of ${dayName} stretch ${number}`}
                            onPress={() =>
                              replaceDay(
                                day,
                                own.map((other, i) => {
                                  if (i !== index) return other;
                                  const { latest: _dropped, ...fixed } = other;
                                  return fixed;
                                }),
                              )
                            }
                          >
                            <Close size={16} aria-hidden="true" />
                          </Button>
                        </span>
                      )}
                    </Fragment>
                  );
                })
              )}
            </div>
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="quiet"
                size="icon"
                aria-label={t`Add hours on ${dayName}`}
                onPress={() => {
                  const last = own.at(-1);
                  replaceDay(day, [
                    ...own,
                    last === undefined
                      ? { from: '09:00', to: '17:00' }
                      : { from: last.to, to: last.to },
                  ]);
                }}
              >
                <Add size={16} aria-hidden="true" />
              </Button>
              {day === 1 && days.length > 1 && (
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={t`Copy Monday to every day`}
                  isDisabled={first.length === 0}
                  onPress={() =>
                    onChange(
                      ISO_DAYS.flatMap((target) =>
                        first.map((stretch) => ({ ...stretch, day: target })),
                      ),
                    )
                  }
                >
                  <Copy size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
