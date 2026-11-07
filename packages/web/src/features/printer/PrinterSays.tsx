import { Trans } from '@lingui/react/macro';
import { decidesSight } from '@plastic-barrel/core';
import type { PrinterView } from '../../app/api.ts';
import { Alert } from '../../ui/Alert.tsx';

/**
 * What the printer itself says, in its own words: why its job stopped and what its display shows.
 * A printer out of sight says nothing, since what the manager last heard from it is old.
 */
export function PrinterSays({ printer }: { printer: PrinterView }) {
  const { name, snapshot } = printer;
  if (!decidesSight(snapshot)) return null;
  const { job, displayMessage } = snapshot;
  const messages = [...new Set([job.message, displayMessage])].filter((said) => said !== null);
  if (messages.length === 0) return null;
  return (
    <Alert tone={job.state === 'error' && job.message !== null ? 'error' : 'info'}>
      <Trans>{name} says:</Trans> <span className="break-words">{messages.join(' · ')}</span>
    </Alert>
  );
}
