import { Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { SHIFT_LINES, type ShiftLine } from '@plastic-barrel/core';
import { Button as AriaButton } from 'react-aria-components';
import { Select } from '../../ui/Select.tsx';
import { Swatch } from '../calendar/DayList.tsx';

/** The four lines of who is on shift, user ids by line. */
export type Shift = Record<ShiftLine, string[]>;

export const NO_SHIFT: Shift = { only: [], notOnly: [], someOf: [], noneOf: [] };

/** A person a line can name: an account that can be at the farm, with their calendar colour. */
export interface ShiftPerson {
  userId: string;
  name: string;
  colour: string;
}

/** Whether two shifts name the same people on every line. */
export function sameShift(a: Shift, b: Shift): boolean {
  return SHIFT_LINES.every(
    (line) => a[line].length === b[line].length && a[line].every((id) => b[line].includes(id)),
  );
}

/**
 * The section "Who is on shift" of the queue dialog (queue who is on shift spec): four fixed lines,
 * each a field of people; an empty field is off. A person whose account is gone stays, greyed.
 */
export function ShiftField({
  value,
  onChange,
  people,
}: {
  value: Shift;
  onChange: (value: Shift) => void;
  people: ShiftPerson[];
}) {
  const { t } = useLingui();
  const lines: Record<ShiftLine, { name: string; under: string | null }> = {
    only: { name: t`Only these people`, under: t`and nobody else` },
    notOnly: { name: t`Not only these people`, under: t`someone else is here too` },
    someOf: { name: t`Someone of these people`, under: t`others do not matter` },
    noneOf: { name: t`None of these people`, under: null },
  };
  const byId = new Map(people.map((person) => [person.userId, person]));
  return (
    <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
      <legend className="mb-2 p-0 font-semibold">
        <Trans>Who is on shift</Trans>
      </legend>
      {SHIFT_LINES.map((line) => {
        const chosen = value[line];
        const { name, under } = lines[line];
        const left = people.filter((person) => !chosen.includes(person.userId));
        return (
          <div
            key={line}
            className="grid gap-2 border-rule border-b pb-3 last-of-type:border-b-0 desk:grid-cols-[minmax(0,13rem)_minmax(0,1fr)] desk:gap-4"
          >
            <div className="flex flex-col">
              <span>{name}</span>
              {under !== null && <span className="text-meta text-muted">{under}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {chosen.length === 0 && (
                <span className="text-muted">
                  {t({ message: 'Off', context: 'a line of who is on shift that names nobody' })}
                </span>
              )}
              {chosen.map((userId) => {
                const person = byId.get(userId);
                const who = person?.name;
                return (
                  <span
                    key={userId}
                    className="inline-flex min-h-11 items-center gap-2 rounded-full border border-rule pr-1 pl-3 desk:min-h-9"
                  >
                    {person === undefined ? (
                      <span className="text-muted">
                        <Trans>no account</Trans>
                      </span>
                    ) : (
                      <>
                        <Swatch colour={person.colour} />
                        <span>{person.name}</span>
                      </>
                    )}
                    <AriaButton
                      aria-label={
                        person === undefined
                          ? t`Take a removed account out of ${name}`
                          : t`Take ${who} out of ${name}`
                      }
                      onPress={() =>
                        onChange({ ...value, [line]: chosen.filter((id) => id !== userId) })
                      }
                      className="inline-flex size-11 cursor-pointer items-center justify-center rounded-full text-muted outline-brass-hi hover:bg-surface-hover hover:text-text data-[focus-visible]:outline-2 desk:size-7"
                    >
                      <Close size={16} aria-hidden="true" />
                    </AriaButton>
                  </span>
                );
              })}
              {left.length > 0 && (
                <Select
                  label={t`Add a person to ${name}`}
                  labelHidden
                  placeholder={t`Add a person`}
                  value=""
                  options={left.map((person) => ({ id: person.userId, label: person.name }))}
                  onChange={(userId) =>
                    userId !== '' && onChange({ ...value, [line]: [...chosen, userId] })
                  }
                />
              )}
            </div>
          </div>
        );
      })}
      <span className="text-meta text-muted">
        <Trans>
          Looks at who will be here when the plate can be taken off. A plate passes when every
          filled line holds.
        </Trans>
      </span>
    </fieldset>
  );
}
