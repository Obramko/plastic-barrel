import { Checkmark } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { useConfirm } from '../farm/NeedsYou.tsx';
import { ClearButton } from '../printing/ClearButton.tsx';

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
  const checks = useConfirm('/api/printers/needs-check/clear');
  const [problem, setProblem] = useState<string | null>(null);
  const needsCheck = printer.needsCheck !== null;
  const needsClearing = printer.state === 'awaiting_clear';

  if (me == null || !can(me, 'printers.operate') || (!needsCheck && !needsClearing)) return null;

  const checkFailed = t`Could not mark the printer as checked. Try again.`;

  async function check() {
    setProblem((await checks.confirm([printer.id])) ? null : checkFailed);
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
        <ClearButton
          printer={printer}
          // The check, when there is one, is the main action; this one comes after it.
          variant={needsCheck ? 'plain' : 'brass'}
          size="lg"
          onProblem={setProblem}
          {...(onAsking === undefined ? {} : { onAsking })}
          className="w-full"
        />
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
    </div>
  );
}
