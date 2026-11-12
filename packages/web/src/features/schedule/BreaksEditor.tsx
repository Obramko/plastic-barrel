import { Add, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useId } from 'react';
import { ToggleButton } from 'react-aria-components';
import type { WeeklyBreak, WeeklyStretch } from '../../app/locations.ts';
import { Button } from '../../ui/Button.tsx';
import { ISO_DAYS, type IsoDay, TimeInput, useDayNames } from './WeeklyEditor.tsx';

/** The days of a week that have hours, Monday to Friday when none do. */
export function daysWithHours(weekly: WeeklyStretch[]): IsoDay[] {
  const days = ISO_DAYS.filter((day) => weekly.some((stretch) => stretch.day === day));
  return days.length > 0 ? days : [1, 2, 3, 4, 5];
}

export interface BreaksEditorProps {
  /** What the week is, for the labels of the controls: "Staffed hours", "My week". */
  label: string;
  value: WeeklyBreak[];
  onChange: (breaks: WeeklyBreak[]) => void;
  /** The week the breaks cut: a new break falls on the days it has hours. */
  weekly: WeeklyStretch[];
}

/**
 * The breaks of a weekly schedule (scheduler spec 4.1b): pauses such as lunch, each with its local
 * hours and the weekdays it falls on. They are saved with the week and cut its stretches, so a
 * changed lunch time is one edit instead of seven.
 */
export function BreaksEditor({ label, value, onChange, weekly }: BreaksEditorProps) {
  const { t } = useLingui();
  const short = useDayNames('short');
  const long = useDayNames();
  const titleId = useId();

  const update = (index: number, patch: Partial<WeeklyBreak>) =>
    onChange(value.map((one, i) => (i === index ? { ...one, ...patch } : one)));

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h3 id={titleId} className="m-0 font-semibold text-label">
        <Trans>Breaks</Trans>
      </h3>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          Pauses that repeat every week, such as lunch. A break counts as away: no visit reminders
          then, and prints are planned to finish before or after it.
        </Trans>
      </p>
      {value.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No breaks.</Trans>
        </p>
      ) : (
        <ul aria-label={t`${label}: breaks`} className="m-0 flex list-none flex-col p-0">
          {value.map((one, index) => {
            const number = index + 1;
            const backwards = one.to <= one.from;
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: breaks have no id; their place in the list is theirs
                key={index}
                className="flex flex-col gap-1.5 border-rule border-b py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex min-h-11 items-center gap-1 rounded-control border border-control-edge px-2.5 desk:min-h-9">
                    <TimeInput
                      label={t`Break ${number}, from`}
                      value={one.from}
                      onChange={(from) => update(index, { from })}
                    />
                    <span aria-hidden="true">–</span>
                    <TimeInput
                      label={t`Break ${number}, to`}
                      value={one.to}
                      onChange={(to) => update(index, { to })}
                    />
                  </span>
                  {/* On a phone the days take a line of their own, under the hours and the remove button. */}
                  <fieldset
                    aria-label={t`Days of break ${number}`}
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
                    aria-label={t`Remove break ${number}`}
                    onPress={() => onChange(value.filter((_, i) => i !== index))}
                  >
                    <Close size={16} aria-hidden="true" />
                  </Button>
                </div>
                {backwards && (
                  <p className="m-0 text-meta text-err">
                    <Trans>A break must end after it starts, on the same day.</Trans>
                  </p>
                )}
                {one.days.length === 0 && (
                  <p className="m-0 text-meta text-err">
                    <Trans>Pick at least one day.</Trans>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button
        variant="quiet"
        className="w-fit"
        onPress={() =>
          onChange([...value, { days: daysWithHours(weekly), from: '12:00', to: '13:00' }])
        }
      >
        <Add size={16} aria-hidden="true" />
        <Trans>Add a break</Trans>
      </Button>
    </section>
  );
}
