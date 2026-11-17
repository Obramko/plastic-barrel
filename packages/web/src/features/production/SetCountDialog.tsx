import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { type CountStep, colourGroups, countSteps, type LotFilament } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { LotColours, useLotColours } from './PartDetail.tsx';
import { namedColoursQuery, ORDERS_KEY, type Part, STOCK_KEY, type StockLot } from './queries.ts';

const MAX = 1_000_000;
const UNKNOWN = 'unknown';

/**
 * Setting a part to the number a person counted on the table (F192): one field for the whole
 * part, or one per colour when the part is on hand in several. More parts go to free stock; fewer
 * come out of free stock first, then out of batches, the newest first, and the dialog says which.
 * The note is optional.
 */
export function SetCountDialog({
  part,
  lots,
  batchName,
  onClose,
}: {
  part: Part;
  /** The part's lots in the stock page's order: free first, then batches as they opened. */
  lots: StockLot[];
  batchName: (batchId: string) => string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const groups = colourGroups(lots);
  const perColour = groups.length > 1;
  const colourText = useLotColours(part, lots);
  const named = useQuery({ ...namedColoursQuery(api), enabled: groups.length === 0 });
  const [counts, setCounts] = useState(() =>
    groups.map((group) => group.lots.reduce((sum, lot) => sum + lot.count, 0)),
  );
  const [count, setCount] = useState(() => lots.reduce((sum, lot) => sum + lot.count, 0));
  const [colour, setColour] = useState(UNKNOWN);
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changesId = useId();
  const name = part.name;

  const newColour: Record<string, LotFilament> =
    colour === UNKNOWN
      ? {}
      : Object.fromEntries(
          part.roles.map((role) => [role.id, { kind: 'named', namedColourId: colour }]),
        );
  const steps: CountStep[] = perColour
    ? groups.flatMap((group, index) => countSteps(group.lots, counts[index] ?? 0, group.filaments))
    : countSteps(lots, count, groups[0]?.filaments ?? newColour);
  const free = lots.filter((lot) => lot.batchId === null).reduce((sum, l) => sum + l.count, 0);
  const held = lots.filter((lot) => lot.batchId !== null).reduce((sum, l) => sum + l.count, 0);
  const total = free + held;

  function describe(step: CountStep): string {
    const n = Math.abs(step.delta);
    if (step.batchId !== null) {
      const batch = batchName(step.batchId);
      return t({
        message: plural(n, { one: `# comes out of ${batch}`, other: `# come out of ${batch}` }),
      });
    }
    if (step.delta > 0) {
      return t({
        message: plural(n, { one: '# goes to free stock', other: '# go to free stock' }),
      });
    }
    return t({
      message: plural(n, { one: '# comes out of free stock', other: '# come out of free stock' }),
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (steps.length === 0) {
      onClose();
      return;
    }
    setPending(true);
    setError(null);
    const trimmed = note.trim();
    const body = perColour
      ? {
          colours: groups.flatMap((group, index) => {
            const now = group.lots.reduce((sum, lot) => sum + lot.count, 0);
            const counted = counts[index] ?? now;
            return counted === now ? [] : [{ filaments: group.filaments, count: counted }];
          }),
        }
      : { count, ...(groups.length === 0 && colour !== UNKNOWN ? { filaments: newColour } : {}) };
    try {
      const { data, error: failure } = await api.PUT('/api/stock/parts/{id}/count', {
        params: { path: { id: part.id } },
        body: { ...body, ...(trimmed === '' ? {} : { note: trimmed }) },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The count was not saved.`);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: STOCK_KEY });
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`Set count: ${name}`}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        {perColour ? (
          <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
            <legend className="mb-2 p-0 font-medium">
              <Trans>How many of each colour do you have?</Trans>
            </legend>
            {groups.map((group, index) => {
              const now = group.lots.reduce((sum, lot) => sum + lot.count, 0);
              const label = colourText(group)
                .map((entry) => entry.text)
                .join(', ');
              return (
                <div
                  key={JSON.stringify(group.filaments)}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
                >
                  <span className="flex flex-col gap-1">
                    <LotColours part={part} lot={group} />
                    <span className="text-meta text-muted">{t`Now ${now}`}</span>
                  </span>
                  <NumberField
                    label={label}
                    labelHidden
                    minValue={0}
                    maxValue={MAX}
                    value={counts[index] ?? now}
                    onChange={(next) =>
                      setCounts((before) => before.map((v, i) => (i === index ? next : v)))
                    }
                    incrementLabel={t`One more`}
                    decrementLabel={t`One less`}
                    autoFocus={index === 0}
                  />
                </div>
              );
            })}
          </fieldset>
        ) : (
          <NumberField
            label={t`How many do you have?`}
            minValue={0}
            maxValue={MAX}
            value={count}
            onChange={setCount}
            incrementLabel={t`One more`}
            decrementLabel={t`One less`}
            description={t`Now ${total}: ${free} free, ${held} held by batches.`}
            autoFocus
          />
        )}
        {groups.length === 0 && count > 0 && (
          <Select
            label={t`Colour`}
            layout="stacked"
            options={[
              { id: UNKNOWN, label: t`Not known` },
              ...(named.data ?? []).map((entry) => ({ id: entry.id, label: entry.name })),
            ]}
            value={colour}
            onChange={setColour}
          />
        )}
        {steps.length > 0 && (
          <div className="flex flex-col gap-1">
            <p id={changesId} className="m-0 text-meta text-muted">
              <Trans>What changes</Trans>
            </p>
            <ul aria-labelledby={changesId} className="m-0 flex list-none flex-col gap-1 p-0">
              {steps.map((step) => (
                <li
                  key={`${step.batchId ?? 'free'} ${JSON.stringify(step.filaments)}`}
                  className={step.batchId === null ? '' : 'font-medium'}
                >
                  {describe(step)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <TextField
          label={t`Note`}
          value={note}
          onChange={setNote}
          labelSize="small"
          description={t`Optional. It goes into the history.`}
        />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Save count</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
