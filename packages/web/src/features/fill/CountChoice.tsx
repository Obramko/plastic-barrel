import { Add } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { MOST, type Wanted } from '@plastic-barrel/fill';
import { type FormEvent, useState } from 'react';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { NumberField } from '../../ui/NumberField.tsx';

const CHIP =
  'rounded-control border border-rule px-3 data-[selected]:border-brass/60 data-[selected]:bg-brass-tint';

/** The counts a bed is made for: a few to start with, the largest, and any a person adds. */
export function CountChoice({
  offered,
  wanted,
  onAdd,
  onChange,
}: {
  offered: readonly number[];
  wanted: Wanted;
  onAdd: (count: number) => void;
  onChange: (wanted: Wanted) => void;
}) {
  const { t, i18n } = useLingui();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState(2);

  function add(event: FormEvent) {
    event.preventDefault();
    onAdd(draft);
    setAdding(false);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {offered.map((count) => (
          <Checkbox
            key={count}
            className={CHIP}
            isSelected={wanted.counts.includes(count)}
            onChange={(on) =>
              onChange({
                ...wanted,
                counts: on
                  ? [...wanted.counts, count]
                  : wanted.counts.filter((other) => other !== count),
              })
            }
          >
            <span className="mono">{i18n.number(count)}</span>
          </Checkbox>
        ))}
        <Checkbox
          className={CHIP}
          isSelected={wanted.most}
          onChange={(most) => onChange({ ...wanted, most })}
        >
          <Trans>As many as fit</Trans>
        </Checkbox>
        {adding ? (
          <form onSubmit={add} className="flex items-center gap-2">
            <NumberField
              label={t`Another count`}
              labelHidden
              autoFocus
              value={draft}
              onChange={setDraft}
              minValue={1}
              maxValue={MOST}
              incrementLabel={t`One more`}
              decrementLabel={t`One less`}
            />
            <Button type="submit">
              <Trans>Add</Trans>
            </Button>
          </form>
        ) : (
          <Button variant="quiet" onPress={() => setAdding(true)}>
            <Add size={16} aria-hidden="true" />
            <Trans>Add a count</Trans>
          </Button>
        )}
      </div>
      <p className="m-0 max-w-prose text-meta text-muted">
        <Trans>
          Each count becomes a bed of its own in the project. A count that does not fit a printer is
          left out for it.
        </Trans>
      </p>
    </div>
  );
}
