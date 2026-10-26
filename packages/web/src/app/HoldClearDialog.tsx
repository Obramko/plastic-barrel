import { CheckmarkOutline } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { endSentence } from '@plastic-barrel/core';
import { ConfirmDialog } from '../ui/ConfirmDialog.tsx';
import type { ClearingHold } from './api.ts';
import { useNow } from './clock.ts';
import { useHoldEnd } from './hold.ts';

export interface HoldClearDialogProps {
  /** The hold in force; the dialog stays closed without one. */
  hold: ClearingHold | null;
  isOpen: boolean;
  onClose: () => void;
  /** Records the cleared plate; resolves to a message when the server did not take it, or null. */
  onConfirm: () => Promise<string | null>;
}

/**
 * Asks before recording a plate cleared during a clearing hold (spec 4.2.15). The hold asks people
 * to leave prints on the beds, but a plate someone has already cleared must still be recorded.
 */
export function HoldClearDialog({ hold, isOpen, onClose, onConfirm }: HoldClearDialogProps) {
  const { t } = useLingui();
  const now = useNow();
  const end = useHoldEnd();
  if (hold === null) return null;
  const { note } = hold;
  const until = hold.endsAt === null ? null : end(hold.endsAt, now);
  return (
    <ConfirmDialog
      title={t`Mark the plate as already cleared?`}
      isOpen={isOpen}
      onClose={onClose}
      tone="brass"
      confirmIcon={CheckmarkOutline}
      confirmLabel={t`Mark as cleared`}
      onConfirm={onConfirm}
    >
      <p className="m-0">
        {endSentence(
          until === null
            ? t`Clearing is on hold: ${note}`
            : t`Clearing is on hold until ${until}: ${note}`,
        )}
      </p>
    </ConfirmDialog>
  );
}
