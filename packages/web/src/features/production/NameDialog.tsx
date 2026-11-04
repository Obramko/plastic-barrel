import { Trans, useLingui } from '@lingui/react/macro';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';

export interface NameDialogProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  label: string;
  submitLabel: string;
  initial?: string;
  /** A line above the field, such as what the name is for. */
  children?: ReactNode;
  /** Saves the name; resolves to a message when it failed, or null when it is done. */
  onSubmit: (name: string) => Promise<string | null>;
}

/** Asks for one name: a new part, product, customer or colour, or a new name for one. */
export function NameDialog({
  title,
  isOpen,
  onClose,
  label,
  submitLabel,
  initial = '',
  children,
  onSubmit,
}: NameDialogProps) {
  const { t } = useLingui();
  const [name, setName] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setName(initial);
      setError(null);
    }
  }, [isOpen, initial]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // A dialog opened from inside another form must not submit that form too.
    event.stopPropagation();
    const trimmed = name.trim();
    if (trimmed === '') return;
    setPending(true);
    setError(null);
    let problem: string | null;
    try {
      problem = await onSubmit(trimmed);
    } catch {
      problem = t`Could not reach the server. Try again in a moment.`;
    }
    setPending(false);
    if (problem === null) onClose();
    else setError(problem);
  }

  return (
    <Modal
      title={title}
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        {children !== undefined && <div className="m-0 text-muted">{children}</div>}
        <TextField label={label} value={name} onChange={setName} isRequired autoFocus />
        {error !== null && <Alert tone="error">{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onPress={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="brass" isPending={pending} isDisabled={name.trim() === ''}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
