import { Construction } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { REPAIR_REASONS, type RepairReason, useRepairReasonLabel } from './repairReasons.tsx';

/** What the dialog hands back: the reasons ticked, in list order, and the note of "Other". */
export interface RepairAnswer {
  reasons: RepairReason[];
  note: string | null;
}

export interface RepairDialogProps {
  printerName: string;
  /** How many parts the plate made, all of which go to rejects; 0 when it made none. */
  parts: number;
  onClose: () => void;
  /** Clears the plate and sends the printer to repair; resolves to a message when refused, or null. */
  onSubmit: (answer: RepairAnswer) => Promise<string | null>;
}

/**
 * "Whiskers to repair" (clear-to-repair spec 6.1): every part on the plate goes to rejects and the
 * printer leaves work. The person may tick what happened, any number of reasons or none; "Other"
 * opens a line for a note.
 */
export function RepairDialog({ printerName, parts, onClose, onSubmit }: RepairDialogProps) {
  const { t } = useLingui();
  const label = useRepairReasonLabel();
  const [ticked, setTicked] = useState<ReadonlySet<RepairReason>>(new Set());
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function toggle(reason: RepairReason, on: boolean) {
    const next = new Set(ticked);
    if (on) next.add(reason);
    else next.delete(reason);
    setTicked(next);
  }

  async function submit() {
    const reasons = REPAIR_REASONS.filter((reason) => ticked.has(reason));
    const text = note.trim();
    setPending(true);
    setProblem(null);
    let refused: string | null;
    try {
      refused = await onSubmit({
        reasons,
        note: ticked.has('other') && text !== '' ? text : null,
      });
    } catch {
      refused = t`Could not reach the server. Try again in a moment.`;
    }
    setPending(false);
    if (refused === null) onClose();
    else setProblem(refused);
  }

  return (
    <Modal title={t`${printerName} to repair`} isOpen onOpenChange={(open) => !open && onClose()}>
      <p className="m-0 text-muted">
        {parts === 0
          ? t`${printerName} leaves work.`
          : t({
              message: plural(parts, {
                one: `The part goes to rejects and ${printerName} leaves work.`,
                other: `All # parts go to rejects and ${printerName} leaves work.`,
              }),
            })}
      </p>
      <fieldset className="m-0 flex flex-col border-0 p-0">
        <legend className="mb-1 p-0 font-medium">
          <Trans>
            What happened <span className="font-normal text-muted">· optional</span>
          </Trans>
        </legend>
        {REPAIR_REASONS.map((reason) => (
          <Checkbox
            key={reason}
            isSelected={ticked.has(reason)}
            onChange={(on) => toggle(reason, on)}
            className="border-rule border-t"
          >
            {label(reason)}
          </Checkbox>
        ))}
        {ticked.has('other') && (
          <TextField
            label={t`What happened`}
            labelHidden
            placeholder={t`What happened to ${printerName}`}
            maxLength={200}
            value={note}
            onChange={setNote}
            autoFocus
          />
        )}
      </fieldset>
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" onPress={onClose}>
          <Trans>Back</Trans>
        </Button>
        <Button variant="brass" isPending={pending} onPress={() => void submit()}>
          {!pending && <Construction size={16} aria-hidden="true" />}
          <Trans>To repair</Trans>
        </Button>
      </div>
    </Modal>
  );
}
