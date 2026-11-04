import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Chip } from './bits.tsx';
import { LotColours } from './PartDetail.tsx';
import { ORDERS_KEY, type Part, STOCK_KEY, type StockLot } from './queries.ts';

/** A signed count with a real minus sign: "+2", "−1". */
export function signed(delta: number): string {
  return delta > 0 ? `+${delta}` : delta < 0 ? `−${-delta}` : '0';
}

/** Correcting a lot to the count really on the shelf; the note goes into the history (spec 3.1). */
export function LotCorrection({
  part,
  lot,
  heldBy,
  onClose,
}: {
  part: Part;
  lot: StockLot;
  /** The batch holding the lot, or null for free stock. */
  heldBy: string | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [count, setCount] = useState(lot.count);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const delta = count - lot.count;
  const name = part.name;
  const change = signed(delta);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (note.trim() === '' || delta === 0) return;
    setPending(true);
    setError(null);
    try {
      const { data, error: failure } = await api.POST('/api/stock/lots/{id}/correct', {
        params: { path: { id: lot.id } },
        body: { delta, note: note.trim() },
      });
      if (data === undefined) {
        setError(errorMessage(failure) ?? t`The correction was not saved.`);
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
      title={t`Correct stock: ${name}`}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form noValidate onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <LotColours part={part} lot={lot} />
          {heldBy === null ? <Chip tone="brass">{t`Free`}</Chip> : <Chip>{heldBy}</Chip>}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-medium text-muted">
              <Trans>Count now</Trans>
            </span>
            <span className="mono flex min-h-11 items-center text-heading">{lot.count}</span>
          </div>
          <NumberField
            label={t`Count really`}
            minValue={0}
            maxValue={100000}
            value={count}
            onChange={setCount}
            incrementLabel={t`One more`}
            decrementLabel={t`One less`}
            description={t`Change: ${change}`}
          />
        </div>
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
        {tried && delta === 0 && (
          <p role="alert" className="m-0 text-err text-meta">
            <Trans>The count is the same; nothing to correct.</Trans>
          </p>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="quiet" onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Save correction</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
