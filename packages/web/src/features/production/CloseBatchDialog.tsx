import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Radio, RadioGroup } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { FieldLabel } from '../../ui/FieldLabel.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { ROW, TH } from './bits.tsx';
import { type Batch, ORDERS_KEY, type Order, STOCK_KEY } from './queries.ts';

type Extras = 'stock' | 'box';

export interface CloseBatchDialogProps {
  order: Order;
  batch: Batch;
  partName: (partId: string) => string;
  stockOn: boolean;
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Closing a batch (spec 3.5): a complete one boxes its kits and asks what happens to the extras, back
 * to stock by default; an open one says what is missing first. With stock off nothing is asked and
 * the extras are not counted.
 */
export function CloseBatchDialog({
  order,
  batch,
  partName,
  stockOn,
  isOpen,
  onClose,
}: CloseBatchDialogProps) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [extras, setExtras] = useState<Extras>('stock');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "Feather clip A ×3 and Feather clip B ×5", joined the way the app language joins a list.
  const list = (items: { partId: string; count: number }[]) =>
    new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
      items.map((item) => `${partName(item.partId)} ×${item.count}`),
    );

  const open = batch.state === 'open';
  const over = batch.parts
    .map((part) => ({ partId: part.partId, count: part.have - part.required, part }))
    .filter((item) => item.count > 0);
  const missing = batch.parts
    .map((part) => ({ partId: part.partId, count: part.required - part.have - part.running }))
    .filter((item) => item.count > 0);
  const boxed = batch.parts
    .map((part) => ({ partId: part.partId, count: Math.min(part.have, part.required) }))
    .filter((item) => item.count > 0);
  const extraCount = over.reduce((sum, item) => sum + item.count, 0);
  const ask = !open && stockOn && extraCount > 0;
  const number = batch.number;
  const name = order.name;
  const quantity = batch.quantity;
  const goes =
    order.target.kind === 'product'
      ? t({
          message: plural(quantity, {
            one: 'The # kit goes into the box.',
            other: 'The # kits go into the box.',
          }),
        })
      : t({
          message: plural(quantity, {
            one: 'The # part goes into the box.',
            other: 'The # parts go into the box.',
          }),
        });

  async function close() {
    setPending(true);
    setError(null);
    try {
      const body = ask
        ? { extras: Object.fromEntries(over.map((item) => [item.partId, extras])) }
        : {};
      const { data, error: failure } = await api.POST('/api/batches/{id}/close', {
        params: { path: { id: batch.id } },
        body,
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The batch was not closed.`);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      void queryClient.invalidateQueries({ queryKey: STOCK_KEY });
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`Close batch ${number}: ${name}`}
      isOpen={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <div className="flex flex-col gap-4">
        {open ? (
          <>
            <Alert tone="warning">
              <strong>
                <Trans>This batch is not complete.</Trans>
              </strong>{' '}
              {missing.length > 0 && (
                <Trans>Still missing: {list(missing)}. They will not be printed for it.</Trans>
              )}
            </Alert>
            {boxed.length > 0 && (
              <p className="m-0">
                <Trans>What it has goes into the box: {list(boxed)}.</Trans>
              </p>
            )}
          </>
        ) : ask ? (
          <>
            <p className="m-0">
              {goes} <Trans>Some parts are over the required count:</Trans>
            </p>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={TH}>
                    <Trans>Part</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Required</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Have</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Extra</Trans>
                  </th>
                </tr>
              </thead>
              <tbody>
                {over.map((item) => (
                  <tr key={item.partId} className={ROW}>
                    <td className="px-3 py-2">{partName(item.partId)}</td>
                    <td className="mono px-3 py-2 text-right">{item.part.required}</td>
                    <td className="mono px-3 py-2 text-right">{item.part.have}</td>
                    <td className="mono px-3 py-2 text-right font-semibold">{item.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <RadioGroup
              value={extras}
              onChange={(next) => setExtras(next === 'box' ? 'box' : 'stock')}
              className="flex flex-col gap-2"
            >
              <FieldLabel>
                {t({
                  message: plural(extraCount, {
                    one: 'What happens to the # extra part',
                    other: 'What happens to the # extra parts',
                  }),
                })}
              </FieldLabel>
              <ExtrasChoice
                value="stock"
                title={t`Back to stock`}
                hint={t`They become free stock for any order that accepts them.`}
              />
              <ExtrasChoice
                value="box"
                title={t`In the box`}
                hint={t`They leave with this batch.`}
              />
            </RadioGroup>
          </>
        ) : (
          <p className="m-0">
            {goes} {over.length > 0 && <Trans>Extra parts are not counted: {list(over)}.</Trans>}
          </p>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            {open ? <Trans>Keep it open</Trans> : <Trans>Cancel</Trans>}
          </Button>
          <Button
            variant={open ? 'danger' : 'brass'}
            isPending={pending}
            onPress={() => void close()}
          >
            {open ? <Trans>Close anyway</Trans> : <Trans>Close batch</Trans>}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function ExtrasChoice({ value, title, hint }: { value: Extras; title: string; hint: string }) {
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
            <span className="text-meta text-muted">{hint}</span>
          </span>
        </>
      )}
    </Radio>
  );
}
