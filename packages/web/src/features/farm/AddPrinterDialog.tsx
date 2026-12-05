import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type Place, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { differs, useUnsavedChanges } from '../../ui/unsavedChanges.tsx';
import { type CellChoice, CellPicker, choicePlacement } from './CellPicker.tsx';

/** "big-bed, 0.6-nozzle" as a list of tags, without blanks or repeats. */
export function splitTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== ''),
    ),
  ];
}

/** Checks that a Moonraker address starts with a scheme; the server checks the rest. */
export function useBaseUrlRule(): (value: string) => string | null {
  const { t } = useLingui();
  return (value) =>
    /^https?:\/\//.test(value.trim()) ? null : t`Start the URL with http:// or https://.`;
}

function AddPrinterForm({
  places,
  printers,
  onDone,
}: {
  places: Place[];
  printers: PrinterView[];
  onDone: () => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const baseUrlRule = useBaseUrlRule();
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [tags, setTags] = useState('');
  const [choice, setChoice] = useState<CellChoice>({ placeId: null, cell: '' });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const unsaved = useUnsavedChanges({
    isDirty: differs(
      { name, baseUrl, apiKey, tags, choice },
      {
        name: '',
        baseUrl: '',
        apiKey: '',
        tags: '',
        choice: { placeId: null, cell: '' },
      },
    ),
    onSave: save,
    formRef,
  });

  /** Adds the printer; resolves to whether the server took it. */
  async function save(): Promise<boolean> {
    const { placement, full } = choicePlacement(choice, places, printers);
    if (full !== null) {
      const placeName = full.name;
      setError(t`${placeName} has no free cell. Pick another place.`);
      return false;
    }
    setPending(true);
    setError(null);
    try {
      const {
        data,
        error: failure,
        response,
      } = await api.POST('/api/printers', {
        body: {
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey === '' ? null : apiKey,
          tags: splitTags(tags),
          ...(placement === null ? {} : { placement }),
        },
      });
      if (data === undefined) {
        setError(
          response.status === 409
            ? t`That cell is already taken. Pick another one.`
            : (errorMessage(failure) ??
                t`The server did not accept the printer. Check the fields.`),
        );
        return false;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
      return true;
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
      return false;
    } finally {
      setPending(false);
    }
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
          validate={(value) => (value.trim() === '' ? t`Give the printer a name.` : null)}
        />
        <TextField
          label={t`Moonraker URL`}
          name="baseUrl"
          type="url"
          isRequired
          description={t`By IP address, such as http://192.168.1.20:7125. A name that ends in .local does not work here.`}
          value={baseUrl}
          onChange={setBaseUrl}
          validate={baseUrlRule}
        />
        <TextField
          label={t`API key`}
          name="apiKey"
          secret
          description={t`Leave empty if Moonraker does not ask for one.`}
          value={apiKey}
          onChange={setApiKey}
        />
        <TextField
          label={t`Tags`}
          name="tags"
          autoComplete="off"
          description={t`Separate tags with commas, such as big-bed, 0.6-nozzle.`}
          value={tags}
          onChange={setTags}
        />
        <CellPicker value={choice} onChange={setChoice} places={places} printers={printers} />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={() => unsaved.confirmLeave(onDone)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending}>
            <Trans>Add printer</Trans>
          </Button>
        </div>
      </Form>
      {unsaved.dialog}
    </>
  );
}

export interface AddPrinterDialogProps {
  isOpen: boolean;
  places: Place[];
  printers: PrinterView[];
  onClose: () => void;
}

/** Adds a Klipper printer to the farm, with its Moonraker address and, if wanted, a place. */
export function AddPrinterDialog({ isOpen, places, printers, onClose }: AddPrinterDialogProps) {
  const { t } = useLingui();
  return (
    <Modal
      title={t`Add printer`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {isOpen && <AddPrinterForm places={places} printers={printers} onDone={onClose} />}
    </Modal>
  );
}
