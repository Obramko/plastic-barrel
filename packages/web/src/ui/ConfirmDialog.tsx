import type { CarbonIconType } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useState } from 'react';
import { Alert } from './Alert.tsx';
import { Button } from './Button.tsx';
import { Modal } from './Modal.tsx';

export interface ConfirmDialogProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  /** What happens if the person goes ahead. */
  children: ReactNode;
  confirmLabel: string;
  /**
   * The words of the button that goes back, where "Cancel" would read as the action itself, such as
   * "Keep printing" beside "Cancel the print".
   */
  dismissLabel?: string;
  confirmIcon?: CarbonIconType;
  /** `danger` for deleting or revoking, `brass` for anything else. */
  tone?: 'danger' | 'brass';
  /** Keeps the confirm button disabled, for example while the dialog still loads what it says. */
  isConfirmDisabled?: boolean;
  /** Gives the confirm button the focus, so Enter confirms: only for what must be quick. */
  focusConfirm?: boolean;
  /**
   * Does the work. Resolves to a message to show when it failed, or null when it is done; the dialog
   * then closes. A thrown error reads as an unreachable server.
   */
  onConfirm: () => Promise<string | null>;
}

/** Asks before something that cannot be undone, shows the work in progress and any refusal. */
export function ConfirmDialog({
  title,
  isOpen,
  onClose,
  children,
  confirmLabel,
  dismissLabel,
  confirmIcon: Icon,
  tone = 'danger',
  isConfirmDisabled = false,
  focusConfirm = false,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useLingui();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) setError(null);
  }, [isOpen]);

  async function confirm() {
    setPending(true);
    setError(null);
    let problem: string | null;
    try {
      problem = await onConfirm();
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
      <div className="m-0 text-muted">{children}</div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>{dismissLabel ?? <Trans>Cancel</Trans>}</Button>
        <Button
          variant={tone}
          isPending={pending}
          isDisabled={isConfirmDisabled}
          autoFocus={focusConfirm}
          onPress={() => void confirm()}
        >
          {Icon !== undefined && !pending && <Icon size={16} aria-hidden="true" />}
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
