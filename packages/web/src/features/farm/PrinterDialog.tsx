import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Form } from 'react-aria-components';
import { errorMessage, type PrinterConnection, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { connectionKey, PRINTERS_KEY } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { formatPosition, parsePosition } from './position.ts';

export type PrinterDialogTarget =
  | { kind: 'add' }
  /**
   * `position` focuses the shelf position, for "Set position". With `connection`, the dialog also
   * changes the Moonraker URL and the API key.
   */
  | {
      kind: 'edit';
      printer: PrinterView;
      focus?: 'position';
      connection?: Pick<PrinterConnection, 'baseUrl' | 'hasApiKey'>;
    };

function splitTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== ''),
    ),
  ];
}

interface FormProps {
  target: PrinterDialogTarget;
  onDone: () => void;
}

function PrinterForm({ target, onDone }: FormProps) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const editing = target.kind === 'edit' ? target.printer : null;
  const focusPosition = target.kind === 'edit' && target.focus === 'position';
  const connection = target.kind === 'edit' ? (target.connection ?? null) : null;
  const showsConnection = editing === null || connection !== null;
  const [name, setName] = useState(editing?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [tags, setTags] = useState(editing?.tags.join(', ') ?? '');
  const [position, setPosition] = useState(
    editing?.grid === null || editing === null ? '' : formatPosition(editing.grid),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const positionProblem = (value: string) =>
    value.trim() === '' || parsePosition(value) !== null
      ? null
      : t`Write the position like B3: a row letter and a column number.`;

  async function submit() {
    setPending(true);
    setError(null);
    const grid = position.trim() === '' ? null : parsePosition(position);
    try {
      const result =
        editing === null
          ? await api.POST('/api/printers', {
              body: {
                name: name.trim(),
                baseUrl: baseUrl.trim(),
                apiKey: apiKey === '' ? null : apiKey,
                tags: splitTags(tags),
                ...(grid === null ? {} : { grid }),
              },
            })
          : await api.PATCH('/api/printers/{id}', {
              params: { path: { id: editing.id } },
              body: {
                name: name.trim(),
                tags: splitTags(tags),
                grid,
                ...(connection !== null && baseUrl.trim() !== connection.baseUrl
                  ? { baseUrl: baseUrl.trim() }
                  : {}),
                // An empty key field keeps the key the printer has.
                ...(removeKey ? { apiKey: null } : apiKey === '' ? {} : { apiKey }),
              },
            });
      if (result.data === undefined) {
        setError(
          errorMessage(result.error) ?? t`The server did not accept the printer. Check the fields.`,
        );
        return;
      }
      const saved = result.data;
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, saved));
      if (connection !== null)
        void queryClient.invalidateQueries({ queryKey: connectionKey(saved.id) });
      onDone();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label={t`Name`}
        name="name"
        isRequired
        autoFocus={!focusPosition}
        maxLength={100}
        value={name}
        onChange={setName}
        validate={(value) => (value.trim() === '' ? t`Give the printer a name.` : null)}
      />
      {showsConnection && (
        <>
          <TextField
            label={t`Moonraker URL`}
            name="baseUrl"
            type="url"
            isRequired
            placeholder="http://printer.local:7125"
            value={baseUrl}
            onChange={setBaseUrl}
            validate={(value) =>
              /^https?:\/\//.test(value.trim()) ? null : t`Start the URL with http:// or https://.`
            }
          />
          {!removeKey && (
            <TextField
              label={connection?.hasApiKey === true ? t`New API key` : t`API key`}
              name="apiKey"
              type="password"
              autoComplete="off"
              description={
                connection?.hasApiKey === true
                  ? t`Leave empty to keep the current key.`
                  : t`Leave empty if Moonraker does not ask for one.`
              }
              value={apiKey}
              onChange={setApiKey}
            />
          )}
          {connection?.hasApiKey === true && (
            <Checkbox isSelected={removeKey} onChange={setRemoveKey}>
              <Trans>Remove the API key</Trans>
            </Checkbox>
          )}
        </>
      )}
      <TextField
        label={t`Tags`}
        name="tags"
        description={t`Separate tags with commas, such as big-bed, 0.6-nozzle.`}
        value={tags}
        onChange={setTags}
      />
      <TextField
        label={t`Shelf position`}
        name="position"
        autoFocus={focusPosition}
        description={t`Row letter and column number, such as B3. Leave empty if it is not on the shelf.`}
        value={position}
        onChange={setPosition}
        validate={positionProblem}
      />
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="submit" variant="brass" isPending={pending}>
          {editing === null ? <Trans>Add printer</Trans> : <Trans>Save</Trans>}
        </Button>
      </div>
    </Form>
  );
}

export interface PrinterDialogProps {
  /** What the dialog does, or null while it is closed. */
  target: PrinterDialogTarget | null;
  onClose: () => void;
}

/**
 * Adds a printer, or changes the name, tags and shelf position of one (`printers.manage`); given the
 * printer's connection, also its Moonraker URL and API key.
 */
export function PrinterDialog({ target, onClose }: PrinterDialogProps) {
  const { t } = useLingui();
  const name = target?.kind === 'edit' ? target.printer.name : '';
  return (
    <Modal
      title={target?.kind === 'edit' ? t`Edit ${name}` : t`Add printer`}
      isOpen={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {target !== null && <PrinterForm target={target} onDone={onClose} />}
    </Modal>
  );
}
