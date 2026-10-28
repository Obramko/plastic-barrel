import { Trans, useLingui } from '@lingui/react/macro';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import type { Place, PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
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
  const [loaded] = useState<CellChoice>(() => ({
    placeId: printer.place?.id ?? null,
    cell: printer.place === null ? '' : cellKey(printer.place),
  }));
  const [choice, setChoice] = useState<CellChoice>(loaded);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({ isDirty: differs(choice, loaded), onSave: save, formRef });

  /** Moves the printer; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    const { placement, full } = choicePlacement(choice, places, printers, printer.id);
    if (full !== null) {
      const placeName = full.name;
      setError(t`${placeName} has no free cell. Pick another place.`);
      return false;
    }
    setPending(true);
    setError(null);
    const problem = await changes.movePrinter(printer, placement);
    setPending(false);
    if (problem !== null) setError(problem);
    return problem === null;
  }

  return (
    <>
      <Form
        ref={formRef}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save().then((saved) => saved && onDone());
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
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Move</Trans>
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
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
