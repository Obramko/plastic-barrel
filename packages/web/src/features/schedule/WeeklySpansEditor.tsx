import { Add, Close } from '@carbon/icons-react';
import { useId } from 'react';
import { ToggleButton } from 'react-aria-components';
import type { WeeklyStretch } from '../../app/locations.ts';
import { Button } from '../../ui/Button.tsx';
import { ISO_DAYS, type IsoDay, TimeInput, useDayNames } from './WeeklyEditor.tsx';

/** The days of a week that have hours, Monday to Friday when none do. */
export function daysWithHours(weekly: WeeklyStretch[]): IsoDay[] {
  const days = ISO_DAYS.filter((day) => weekly.some((stretch) => stretch.day === day));
  return days.length > 0 ? days : [1, 2, 3, 4, 5];
}

/** Hours on some weekdays, within one day: a break, or free hours. */
export interface WeeklySpan {
  days: number[];
  from: string;
  to: string;
}

/** What a list of weekly spans is called and how its controls read. */
export interface WeeklySpansTexts {
  title: string;
  description: string;
  none: string;
  /** The list's name for assistive technology: "My week: breaks". */
  list: string;
  from: (number: number) => string;
  to: (number: number) => string;
  days: (number: number) => string;
  remove: (number: number) => string;
  backwards: string;
  noDay: string;
  add: string;
}

export interface WeeklySpansEditorProps {
  texts: WeeklySpansTexts;
  value: WeeklySpan[];
  onChange: (spans: WeeklySpan[]) => void;
  /** The week the spans lie in: a new one falls on the days it has hours. */
  weekly: WeeklyStretch[];
  /** The hours a new span starts with. */
  initial: { from: string; to: string };
}

/**
 * A list of spans that repeat every week inside a weekly schedule, each with its local hours and
 * the weekdays it falls on: the breaks (scheduler spec 4.1b) and the free hours (17.4). They are
 * saved with the week, so a changed lunch time is one edit instead of seven.
 */
export function WeeklySpansEditor({
  texts,
  value,
  onChange,
  weekly,
  initial,
}: WeeklySpansEditorProps) {
  const short = useDayNames('short');
  const long = useDayNames();
  const titleId = useId();

  const update = (index: number, patch: Partial<WeeklySpan>) =>
    onChange(value.map((one, i) => (i === index ? { ...one, ...patch } : one)));

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="m-0 font-semibold text-label">
        {texts.title}
      </h3>
      <p className="m-0 max-w-prose text-meta text-muted">{texts.description}</p>
      {value.length === 0 ? (
        <p className="m-0 text-muted">{texts.none}</p>
      ) : (
        <ul aria-label={texts.list} className="m-0 flex list-none flex-col p-0">
          {value.map((one, index) => {
            const number = index + 1;
            const backwards = one.to <= one.from;
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: the spans have no id; their place in the list is theirs
                key={index}
                className="flex flex-col gap-1.5 border-rule border-b py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex min-h-11 items-center gap-1 rounded-control border border-control-edge px-2.5 desk:min-h-9">
                    <TimeInput
                      label={texts.from(number)}
                      value={one.from}
                      onChange={(from) => update(index, { from })}
                    />
                    <span aria-hidden="true">–</span>
                    <TimeInput
                      label={texts.to(number)}
                      value={one.to}
                      onChange={(to) => update(index, { to })}
                    />
                  </span>
                  {/* On a phone the days take a line of their own, under the hours and the remove button. */}
                  <fieldset
                    aria-label={texts.days(number)}
                    className="order-last m-0 flex basis-full flex-wrap gap-1 border-0 p-0 desk:order-none desk:basis-auto"
                  >
                    {ISO_DAYS.map((day) => (
                      <ToggleButton
                        key={day}
                        aria-label={long[day]}
                        isSelected={one.days.includes(day)}
                        onChange={(on) =>
                          update(index, {
                            days: on
                              ? ISO_DAYS.filter((d) => d === day || one.days.includes(d))
                              : one.days.filter((d) => d !== day),
                          })
                        }
                        className="min-h-11 min-w-11 cursor-pointer rounded-full border border-rule bg-transparent px-2 text-text outline-brass-hi data-[selected]:border-brass/70 data-[selected]:bg-brass-tint data-[selected]:text-brass-hi data-[focus-visible]:outline-2 desk:min-h-9"
                      >
                        {short[day]}
                      </ToggleButton>
                    ))}
                  </fieldset>
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={texts.remove(number)}
                    onPress={() => onChange(value.filter((_, i) => i !== index))}
                  >
                    <Close size={16} aria-hidden="true" />
                  </Button>
                </div>
                {backwards && <p className="m-0 text-meta text-err">{texts.backwards}</p>}
                {one.days.length === 0 && <p className="m-0 text-meta text-err">{texts.noDay}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <Button
        variant="quiet"
        className="w-fit"
        onPress={() => onChange([...value, { days: daysWithHours(weekly), ...initial }])}
      >
        <Add size={16} aria-hidden="true" />
        {texts.add}
      </Button>
    </section>
  );
}
