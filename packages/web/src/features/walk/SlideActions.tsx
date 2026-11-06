import { Checkmark } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { HoldClearDialog } from '../../app/HoldClearDialog.tsx';
import { useHold } from '../../app/hold.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { useConfirm } from '../farm/NeedsYou.tsx';

/**
 * What a person can confirm while walking the farm: the check and the cleared plate, the same
 * requests and words as on the printer page. The row takes other actions as they come.
 */
export function SlideActions({
  printer,
  onAsking,
}: {
  printer: PrinterView;
  /** Called when the hold's question opens and closes. */
  onAsking?: ((asking: boolean) => void) | undefined;
}) {
  const { t } = useLingui();
  const me = useMe().data;
  const hold = useHold();
  const checks = useConfirm('/api/printers/needs-check/clear');
  const plates = useConfirm('/api/printers/plate-cleared');
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const needsCheck = printer.needsCheck !== null;
  const needsClearing = printer.state === 'awaiting_clear';

  // The question can go away by itself: the hold ends, or someone else clears the plate.
  const questionOpen = asking && hold !== null && needsClearing;
  useEffect(() => {
    if (!questionOpen) setAsking(false);
    onAsking?.(questionOpen);
    return () => onAsking?.(false);
  }, [questionOpen, onAsking]);

  if (me == null || !can(me, 'printers.operate') || (!needsCheck && !needsClearing)) return null;

  const checkFailed = t`Could not mark the printer as checked. Try again.`;
  const clearFailed = t`Could not mark the plate as cleared. Try again.`;

  async function check() {
    setProblem((await checks.confirm([printer.id])) ? null : checkFailed);
  }
  async function clear() {
    setProblem((await plates.confirm([printer.id])) ? null : clearFailed);
  }

  return (
    <div className="flex flex-col gap-2">
      {needsCheck && (
        <Button
          variant="brass"
          size="lg"
          isPending={checks.pending.has(printer.id)}
          onPress={() => void check()}
        >
          <Checkmark size={20} aria-hidden="true" />
          <Trans>Checked, ready to run</Trans>
        </Button>
      )}
      {needsClearing && (
        <Button
          // The check, when there is one, is the main action; this one comes after it.
          variant={needsCheck ? 'plain' : 'brass'}
          size="lg"
          isPending={plates.pending.has(printer.id)}
          onPress={() => {
            if (hold === null) void clear();
            else setAsking(true);
          }}
        >
          <Checkmark size={20} aria-hidden="true" />
          <Trans>Cleared</Trans>
        </Button>
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      <HoldClearDialog
        hold={hold}
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={async () => ((await plates.confirm([printer.id])) ? null : clearFailed)}
      />
    </div>
  );
}
