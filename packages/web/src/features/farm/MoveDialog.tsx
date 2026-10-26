import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import type { Place, PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { type CellChoice, CellPicker, choicePlacement } from './CellPicker.tsx';
import { useFarmChanges } from './farmChanges.ts';
import { cellKey } from './position.ts';

function MoveForm({
  printer,
  places,
  printers,
  onDone,
}: {
  printer: PrinterView;
  places: Place[];
  printers: PrinterView[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const changes = useFarmChanges();
  const [choice, setChoice] = useState<CellChoice>({
    placeId: printer.place?.id ?? null,
    cell: printer.place === null ? '' : cellKey(printer.place),
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const { placement, full } = choicePlacement(choice, places, printers, printer.id);
    if (full !== null) {
      const placeName = full.name;
      setError(t`${placeName} has no free cell. Pick another place.`);
      return;
    }
    setPending(true);
    setError(null);
    const problem = await changes.movePrinter(printer, placement);
    setPending(false);
    if (problem === null) onDone();
    else setError(problem);
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <CellPicker
        value={choice}
        onChange={setChoice}
        places={places}
        printers={printers}
        except={printer.id}
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          <Trans>Move</Trans>
        </Button>
      </div>
    </Form>
  );
}

export interface MoveDialogProps {
  /** The printer to move, or null while the dialog is closed. */
  printer: PrinterView | null;
  places: Place[];
  printers: PrinterView[];
  onClose: () => void;
}

/** Puts a printer in another place and cell, or takes it off its place: moving without dragging. */
export function MoveDialog({ printer, places, printers, onClose }: MoveDialogProps) {
  const { t } = useLingui();
  const name = printer?.name ?? '';
  return (
    <Modal
      title={t`Move ${name}`}
      isOpen={printer !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {printer !== null && (
        <MoveForm printer={printer} places={places} printers={printers} onDone={onClose} />
      )}
    </Modal>
  );
}
