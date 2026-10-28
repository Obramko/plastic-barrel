import { Trans, useLingui } from '@lingui/react/macro';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import type { Place, PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { NumberField } from '../../ui/NumberField.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { type PlaceFields, useFarmChanges } from './farmChanges.ts';

/** The largest grid a place may have, as the API allows. */
export const MAX_PLACE_SIZE = 20;

export type PlaceDialogTarget = { kind: 'add' } | { kind: 'edit'; place: Place };

/** "Rack", "Table", "Floor": how a place is drawn. */
export function usePlaceKindNames(): Record<Place['kind'], string> {
  const { t } = useLingui();
  return { rack: t`Rack`, table: t`Table`, floor: t`Floor` };
}

function PlaceForm({
  target,
  printers,
  onDone,
}: {
  target: PlaceDialogTarget;
  printers: PrinterView[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const changes = useFarmChanges();
  const kinds = usePlaceKindNames();
  const editing = target.kind === 'edit' ? target.place : null;
  const [name, setName] = useState(editing?.name ?? '');
  const [kind, setKind] = useState<Place['kind']>(editing?.kind ?? 'rack');
  const [rows, setRows] = useState(editing?.rows ?? 1);
  const [columns, setColumns] = useState(editing?.columns ?? 1);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded] = useState(() => ({ name, kind, rows, columns }));
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: differs({ name, kind, rows, columns }, loaded),
    onSave: save,
    formRef,
  });

  /** Adds or changes the place; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    setPending(true);
    setError(null);
    const fields: PlaceFields = { name: name.trim(), kind, rows, columns };
    const problem =
      editing === null
        ? await changes.createPlace(fields)
        : await changes.updatePlace(editing, fields, printers);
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
        <TextField
          label={t`Name`}
          name="name"
          isRequired
          autoFocus
          maxLength={100}
          value={name}
          onChange={setName}
          description={t`As you call it on the farm, such as "Window sill".`}
          validate={(value) => (value.trim() === '' ? t`Give the place a name.` : null)}
        />
        <SegmentedControl
          label={t`Kind`}
          layout="stacked"
          value={kind}
          onChange={setKind}
          options={(['rack', 'table', 'floor'] as const).map((id) => ({ id, label: kinds[id] }))}
        />
        <div className="flex flex-wrap gap-x-6 gap-y-4">
          <NumberField
            label={t`Rows`}
            value={rows}
            onChange={setRows}
            minValue={1}
            maxValue={MAX_PLACE_SIZE}
            incrementLabel={t`More rows`}
            decrementLabel={t`Fewer rows`}
          />
          <NumberField
            label={t`Columns`}
            value={columns}
            onChange={setColumns}
            minValue={1}
            maxValue={MAX_PLACE_SIZE}
            incrementLabel={t`More columns`}
            decrementLabel={t`Fewer columns`}
          />
        </div>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            {editing === null ? <Trans>Add place</Trans> : <Trans>Save</Trans>}
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

export interface PlaceDialogProps {
  target: PlaceDialogTarget | null;
  /** The farm's printers, to name the ones a smaller place would leave out. */
  printers: PrinterView[];
  onClose: () => void;
}

/** Adds a place, or renames, redraws and resizes one. */
export function PlaceDialog({ target, printers, onClose }: PlaceDialogProps) {
  const { t } = useLingui();
  const name = target?.kind === 'edit' ? target.place.name : '';
  return (
    <Modal
      title={target?.kind === 'edit' ? t`Edit ${name}` : t`Add place`}
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && <PlaceForm target={target} printers={printers} onDone={onClose} />}
    </Modal>
  );
}
