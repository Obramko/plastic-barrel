import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { FieldLabel } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { Select } from '../../ui/Select.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { PartThumb } from './bits.tsx';
import { namedColoursQuery, ORDERS_KEY, partsQuery, productsQuery, STOCK_KEY } from './queries.ts';

type Colour = 'unknown' | 'one';

/**
 * Adding kits of a product to free stock (spec 3.1): the parts of its BOM times the kits. Their
 * colour is unknown unless one colour is given for all, so only orders that accept any colour take
 * them by default.
 */
export function AddKitsDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const products = useQuery(productsQuery(api));
  const parts = useQuery(partsQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const active = (products.data ?? []).filter((product) => !product.archived);
  const [productId, setProductId] = useState('');
  const [kits, setKits] = useState(1);
  const [colour, setColour] = useState<Colour>('unknown');
  const [namedId, setNamedId] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addsId = useId();

  useEffect(() => {
    if (isOpen) {
      setKits(1);
      setColour('unknown');
      setNote('');
      setTried(false);
      setError(null);
    }
  }, [isOpen]);

  const chosen = active.find((product) => product.id === productId) ?? active[0];
  const chosenNamed = namedId !== '' ? namedId : (named.data?.[0]?.id ?? '');
  const lines = (chosen?.lines ?? []).map((line) => ({
    part: parts.data?.find((part) => part.id === line.partId),
    partId: line.partId,
    count: line.quantity * kits,
  }));
  const total = lines.reduce((sum, line) => sum + line.count, 0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (chosen === undefined || note.trim() === '') return;
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/stock/kits', {
        body: {
          productId: chosen.id,
          kits,
          namedColourId: colour === 'one' && chosenNamed !== '' ? chosenNamed : null,
          note: note.trim(),
        },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The kits were not added.`);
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
      title={t`Add kits to stock`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        {active.length === 0 ? (
          <p className="m-0 text-muted">
            <Trans>No products yet. A product says which parts make one kit.</Trans>
          </p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label={t`Product`}
                layout="stacked"
                options={active.map((product) => ({ id: product.id, label: product.name }))}
                value={chosen?.id ?? ''}
                onChange={setProductId}
              />
              <NumberField
                label={t`Kits`}
                minValue={1}
                maxValue={10000}
                value={kits}
                onChange={setKits}
                incrementLabel={t`One more`}
                decrementLabel={t`One less`}
              />
            </div>
            <div className="flex flex-col gap-2 rounded-control border border-rule border-dashed p-3">
              <p id={addsId} className="m-0 text-meta text-muted">
                <Trans>This adds to free stock</Trans>
              </p>
              <ul aria-labelledby={addsId} className="m-0 flex list-none flex-col gap-2 p-0">
                {lines.map((line) => (
                  <li key={line.partId} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-3">
                      <PartThumb imageId={line.part?.imageId ?? null} className="size-9" />
                      <span className="font-medium">{line.part?.name ?? '?'}</span>
                    </span>
                    <span className="mono font-semibold">+{line.count}</span>
                  </li>
                ))}
              </ul>
            </div>
            <RadioGroup
              value={colour}
              onChange={(next) => setColour(next === 'one' ? 'one' : 'unknown')}
              className="flex flex-col gap-2"
            >
              <FieldLabel>{t`Colour of these parts`}</FieldLabel>
              <Choice
                value="unknown"
                title={t`Not known`}
                hint={t`Only orders that accept any colour will take them.`}
              />
              <Choice value="one" title={t`One colour for all of them`} hint={null} />
            </RadioGroup>
            {colour === 'one' && (
              <Select
                label={t`Colour`}
                layout="stacked"
                options={(named.data ?? []).map((entry) => ({ id: entry.id, label: entry.name }))}
                value={chosenNamed}
                onChange={setNamedId}
              />
            )}
            <TextField
              label={t`Note`}
              value={note}
              onChange={setNote}
              labelSize="small"
              description={t`Required. It goes into the history.`}
              errorMessage={
                tried && note.trim() === '' ? t`Write a note: it goes into the history.` : null
              }
            />
          </>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            variant="brass"
            isPending={pending}
            isDisabled={chosen === undefined}
          >
            {t({ message: plural(total, { one: 'Add # part', other: 'Add # parts' }) })}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Choice({ value, title, hint }: { value: Colour; title: string; hint: string | null }) {
  return (
    <Radio
      value={value}
      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-control border border-rule p-3 outline-brass-hi data-[selected]:border-brass/60 data-[selected]:bg-brass-tint data-[focus-visible]:outline-2"
    >
      {({ isSelected }) => (
        <>
          <span
            aria-hidden="true"
            className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border-2 ${isSelected ? 'border-brass-hi' : 'border-control-edge'}`}
          >
            {isSelected && <span className="size-2 rounded-full bg-brass-hi" />}
          </span>
          <span className="flex flex-col">
            <span className="font-medium">{title}</span>
            {hint !== null && <span className="text-meta text-muted">{hint}</span>}
          </span>
        </>
      )}
    </Radio>
  );
}
