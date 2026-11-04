import { Add, Edit, TrashCan } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type FormEvent, useEffect, useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { Section } from '../../ui/Section.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { NameDialog } from './NameDialog.tsx';
import type { Part, PartColour } from './queries.ts';

export interface PartColoursEditorProps {
  part: Part;
  /** Whether the user may change the catalog (`catalog.manage`). */
  manage: boolean;
  /** Takes the part as the server answered a change. */
  onChange: (part: Part) => void;
}

type Target =
  | { kind: 'second' }
  | { kind: 'add' }
  | { kind: 'rename'; colour: PartColour }
  | { kind: 'remove'; colour: PartColour };

/**
 * The colours of a part (spec 2.1, decision 14). A part printed in one colour shows no colour block,
 * only a way to print it in several; the first extra colour asks to name the one it had. The API
 * calls a colour of a part a role; the screen never does.
 */
export function PartColoursEditor({ part, manage, onChange }: PartColoursEditorProps) {
  const { t } = useLingui();
  const api = useApi();
  const [target, setTarget] = useState<Target | null>(null);
  const close = () => setTarget(null);
  const path = { params: { path: { id: part.id } } };

  async function addColour(name: string): Promise<string | null> {
    const { data, error } = await api.POST('/api/parts/{id}/roles', { ...path, body: { name } });
    if (data === undefined) return errorMessage(error);
    onChange(data);
    return null;
  }

  const [single] = part.roles;
  const removedName = target?.kind === 'remove' ? target.colour.name : '';
  if (part.roles.length <= 1) {
    return (
      <Section title={t`Colour`} divider={false}>
        <p className="m-0 max-w-prose text-muted">
          <Trans>
            The part is printed in one colour. Plates and orders treat it as a single colour.
          </Trans>
        </p>
        {manage && single !== undefined && (
          <>
            <Button className="self-start" onPress={() => setTarget({ kind: 'second' })}>
              <Add size={16} aria-hidden="true" />
              <Trans>Print in several colours</Trans>
            </Button>
            <SecondColourDialog
              part={part}
              existing={single}
              isOpen={target?.kind === 'second'}
              onClose={close}
              onChange={onChange}
            />
          </>
        )}
      </Section>
    );
  }

  return (
    <Section title={t`Colours of the part`} divider={false}>
      <p className="m-0 max-w-prose text-muted">
        <Trans>
          A part can be printed in several colours at once, like a body and ears. Each colour has a
          name. A plate prints each colour from one of its filament slots.
        </Trans>
      </p>
      <ul className="m-0 flex list-none flex-col border-rule border-b p-0">
        {part.roles.map((colour) => {
          const name = colour.name;
          return (
            <li
              key={colour.id}
              className="flex min-h-13 items-center gap-2 border-rule border-t px-1"
            >
              <span className="grow font-medium">{colour.name}</span>
              {manage && (
                <>
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={t`Rename ${name}`}
                    onPress={() => setTarget({ kind: 'rename', colour })}
                  >
                    <Edit size={16} aria-hidden="true" />
                  </Button>
                  <Button
                    variant="quietDanger"
                    size="icon"
                    aria-label={t`Remove colour ${name}`}
                    onPress={() => setTarget({ kind: 'remove', colour })}
                  >
                    <TrashCan size={16} aria-hidden="true" />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {manage && (
        <Button className="self-start" onPress={() => setTarget({ kind: 'add' })}>
          <Add size={16} aria-hidden="true" />
          <Trans>Add a colour</Trans>
        </Button>
      )}
      <NameDialog
        title={t`Add a colour`}
        isOpen={target?.kind === 'add'}
        onClose={close}
        label={t`New colour`}
        submitLabel={t`Add colour`}
        onSubmit={addColour}
      />
      <NameDialog
        title={t`Rename the colour`}
        isOpen={target?.kind === 'rename'}
        onClose={close}
        label={t`Name`}
        submitLabel={t`Rename`}
        initial={target?.kind === 'rename' ? target.colour.name : ''}
        onSubmit={async (name) => {
          if (target?.kind !== 'rename') return null;
          const { data, error } = await api.PATCH('/api/parts/{id}/roles/{roleId}', {
            params: { path: { id: part.id, roleId: target.colour.id } },
            body: { name },
          });
          if (data === undefined) return errorMessage(error);
          onChange(data);
          return null;
        }}
      />
      <ConfirmDialog
        title={t`Remove colour`}
        isOpen={target?.kind === 'remove'}
        onClose={close}
        confirmLabel={t`Remove colour`}
        confirmIcon={TrashCan}
        onConfirm={async () => {
          if (target?.kind !== 'remove') return null;
          const { data, error } = await api.DELETE('/api/parts/{id}/roles/{roleId}', {
            params: { path: { id: part.id, roleId: target.colour.id } },
          });
          if (data === undefined) {
            return (error as { code?: string } | undefined)?.code === 'part_in_use'
              ? t`Stock, an order or a plate version uses this colour, so it stays.`
              : errorMessage(error);
          }
          onChange(data);
          return null;
        }}
      >
        {target?.kind === 'remove' && (
          <Trans>
            The part loses the colour “{removedName}”. A colour that stock, an order or a plate
            version uses cannot be removed.
          </Trans>
        )}
      </ConfirmDialog>
    </Section>
  );
}

/**
 * Turns a one-colour part into a two-colour one: the colour it had gets a name first, then the new
 * one is added, so everything that used the part keeps working with the existing colour.
 */
function SecondColourDialog({
  part,
  existing,
  isOpen,
  onClose,
  onChange,
}: {
  part: Part;
  existing: PartColour;
  isOpen: boolean;
  onClose: () => void;
  onChange: (part: Part) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const [first, setFirst] = useState(existing.name);
  const [second, setSecond] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setFirst(existing.name);
      setSecond('');
      setError(null);
    }
  }, [isOpen, existing.name]);

  const ready = first.trim() !== '' && second.trim() !== '';
  const partName = part.name;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      if (first.trim() !== existing.name) {
        const named = await api.PATCH('/api/parts/{id}/roles/{roleId}', {
          params: { path: { id: part.id, roleId: existing.id } },
          body: { name: first.trim() },
        });
        if (named.data === undefined) {
          setError(errorMessage(named.error));
          return;
        }
        onChange(named.data);
      }
      const added = await api.POST('/api/parts/{id}/roles', {
        params: { path: { id: part.id } },
        body: { name: second.trim() },
      });
      if (added.data === undefined) {
        setError(errorMessage(added.error));
        return;
      }
      onChange(added.data);
      onClose();
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal
      title={t`Print in several colours: ${partName}`}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <p className="m-0 text-muted">
          <Trans>
            The part has one colour so far and it has no name. Name it, then name the new one.
          </Trans>
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t`Existing colour`}
            value={first}
            onChange={setFirst}
            isRequired
            autoFocus
          />
          <TextField label={t`New colour`} value={second} onChange={setSecond} isRequired />
        </div>
        <p className="m-0 text-meta text-muted">
          <Trans>
            Stock, orders and plate versions of this part keep working: the existing colour keeps
            everything it had.
          </Trans>
        </p>
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={!ready}>
            <Trans>Add colour</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
