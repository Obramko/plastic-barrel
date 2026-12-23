import { Add, Close } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useRef, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { type DateRow, type DatesDraft, datesState, rowProblem } from './orderDates.ts';

const MAX = 100_000;

export interface OrderDatesFieldsProps {
  unit: 'kits' | 'parts';
  draft: DatesDraft;
  onChange: (draft: DatesDraft) => void;
  /** Whether a person chose the total; one they did not is left out when the order is split. */
  totalTyped: boolean;
  onTotalTyped: () => void;
  /** Whether to say what the rows lack: after the first try to save. */
  showProblems: boolean;
}

/**
 * How many an order makes and by when (order dates spec): the total with one deadline, or split by
 * dates with a quantity each. The form never fills in a quantity.
 */
export function OrderDatesFields({
  unit,
  draft,
  onChange,
  totalTyped,
  onTotalTyped,
  showProblems,
}: OrderDatesFieldsProps) {
  const { t, i18n } = useLingui();
  const addButton = useRef<HTMLButtonElement>(null);
  /** The row added last, which takes the focus. */
  const [added, setAdded] = useState<string | null>(null);
  const nextKey = useRef(0);
  const state = datesState(draft);
  const split = draft.rows.length > 0;

  const newRow = (day: string, saved?: DateRow['saved']): DateRow => {
    nextKey.current += 1;
    const key = `new-${nextKey.current}`;
    setAdded(key);
    return { key, quantity: null, day, saved };
  };
  const changeRow = (key: string, change: Partial<DateRow>) =>
    onChange({
      ...draft,
      rows: draft.rows.map((row) => (row.key === key ? { ...row, ...change } : row)),
    });
  const sum = state.kind === 'sum' && state.total > 0 ? i18n.number(state.total) : '';
  const howMany = <span className="text-err">{t`Say how many.`}</span>;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <NumberField
          label={unit === 'kits' ? t`Kits in total` : t`Parts in total`}
          minValue={1}
          maxValue={MAX}
          value={draft.total}
          onChange={(total) => {
            onTotalTyped();
            onChange({ ...draft, total });
          }}
          placeholder={sum}
          incrementLabel={t`One more`}
          decrementLabel={t`One less`}
          {...(split && draft.total === null
            ? { description: t`The sum of the dates. You can type your own number.` }
            : !split && draft.total === null && showProblems
              ? { description: howMany }
              : {})}
        />
        {!split && (
          <TextField
            label={t`Deadline`}
            type="date"
            value={draft.deadline}
            onChange={(deadline) => onChange({ ...draft, deadline })}
            description={t`Optional.`}
          />
        )}
      </div>
      {split && (
        <ul aria-label={t`Dates`} className="m-0 flex list-none flex-col gap-3 p-0">
          {draft.rows.map((row, index) => {
            const number = index + 1;
            const problem = rowProblem(draft, row.key);
            return (
              <li key={row.key} className="flex flex-wrap items-start gap-2">
                <NumberField
                  label={t`Quantity ${number}`}
                  labelHidden
                  minValue={1}
                  maxValue={MAX}
                  value={row.quantity}
                  onChange={(quantity) => changeRow(row.key, { quantity })}
                  placeholder=""
                  incrementLabel={t`One more`}
                  decrementLabel={t`One less`}
                  autoFocus={row.key === added}
                  {...(showProblems && problem === 'quantity' ? { description: howMany } : {})}
                />
                <span className="flex min-h-11 items-center text-muted">
                  <Trans context="a quantity by a date">by</Trans>
                </span>
                <div className="flex w-full items-start gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-48 sm:flex-none">
                    <TextField
                      label={t`Date ${number}`}
                      labelHidden
                      type="date"
                      value={row.day}
                      onChange={(day) => changeRow(row.key, { day })}
                      errorMessage={
                        problem === 'repeat'
                          ? t`Another row has this date.`
                          : showProblems && row.day === ''
                            ? t`Choose a date.`
                            : null
                      }
                    />
                  </div>
                  <Button
                    size="icon"
                    variant="quietDanger"
                    aria-label={t`Remove date ${number}`}
                    onPress={() => {
                      const rows = draft.rows.filter((other) => other.key !== row.key);
                      onChange({ ...draft, rows, ...(rows.length === 0 ? { deadline: '' } : {}) });
                      addButton.current?.focus();
                    }}
                  >
                    <Close size={20} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        ref={addButton}
        className="self-start"
        onPress={() =>
          onChange(
            split
              ? { ...draft, rows: [...draft.rows, newRow('')] }
              : {
                  total: totalTyped ? draft.total : null,
                  deadline: '',
                  rows: [newRow(draft.deadline, draft.saved)],
                },
          )
        }
      >
        <Add size={16} aria-hidden="true" />
        {split ? <Trans>Add a date</Trans> : <Trans>Split by dates</Trans>}
      </Button>
      {split && (
        <p role="status" className="m-0">
          {state.kind === 'missing' && (
            <>
              <span className="font-medium text-check">
                <Trans>{i18n.number(state.count)} missing.</Trans>
              </span>{' '}
              <span className="text-muted">
                <Trans>Saved like this, they will have no deadline.</Trans>
              </span>
            </>
          )}
          {state.kind === 'over' && (
            <span className="font-medium text-err">
              <Trans>{i18n.number(state.count)} too many.</Trans>
            </span>
          )}
        </p>
      )}
    </div>
  );
}
