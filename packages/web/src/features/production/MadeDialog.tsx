import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { ORDERS_KEY, type Order } from './queries.ts';

const MAX_MADE = 10_000_000;

/**
 * Corrects how many good parts of each part an order has made (scheduler rethink spec 16.2): a
 * number per part, saved together. An order whose parts are all made becomes done.
 */
export function MadeDialog({
  order,
  partName,
  isOpen,
  onClose,
}: {
  order: Order;
  partName: (partId: string) => string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const initial = () => Object.fromEntries(order.needs.map((need) => [need.partId, need.made]));
  const [made, setMade] = useState<Record<string, number>>(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the numbers start over each time it opens
  useEffect(() => {
    if (isOpen) {
      setMade(initial());
      setError(null);
    }
  }, [isOpen]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.PATCH('/api/orders/{id}', {
        params: { path: { id: order.id } },
        body: { made },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The counts did not change.`);
        return;
      }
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
      title={t`Correct the parts made`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            How many good parts of each the order already has. An order with every part made is
            done.
          </Trans>
        </p>
        {order.needs.map((need) => {
          const name = partName(need.partId);
          const needed = need.required + need.margin;
          return (
            <NumberField
              key={need.partId}
              label={name}
              minValue={0}
              maxValue={MAX_MADE}
              value={made[need.partId] ?? 0}
              onChange={(value) => setMade((was) => ({ ...was, [need.partId]: value }))}
              incrementLabel={t`More ${name}`}
              decrementLabel={t`Fewer ${name}`}
              description={t`Needs ${needed}.`}
            />
          );
        })}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
