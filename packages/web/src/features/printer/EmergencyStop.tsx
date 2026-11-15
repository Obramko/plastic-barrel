import { StopFilled, StopSignFilled } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { emergencyStopRefusal } from '@plastic-barrel/core';
import { useEffect, useState } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';

export interface EmergencyStopProps {
  printer: PrinterView;
  size?: 'md' | 'lg';
  /**
   * An octagon with a tooltip in place of the words, among the print actions of a page header
   * (printer control spec 12.1).
   */
  iconOnly?: boolean;
  /** Called when the question opens and closes. */
  onAsking?: ((asking: boolean) => void) | undefined;
}

/**
 * Halts a printer whatever it is doing. One press asks, and Enter or a second press on the dialog's
 * button sends: never more, since a person reaching for this has no time for a form. It stays on the
 * page itself, never in a menu, for as long as the printer can take it.
 */
export function EmergencyStop({
  printer,
  size = 'md',
  iconOnly = false,
  onAsking,
}: EmergencyStopProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const [asking, setAsking] = useState(false);
  const stoppable = emergencyStopRefusal(printer.snapshot) === null;

  // The question goes away by itself when the printer stops some other way.
  const questionOpen = asking && stoppable;
  useEffect(() => {
    if (!questionOpen) setAsking(false);
    onAsking?.(questionOpen);
    return () => onAsking?.(false);
  }, [questionOpen, onAsking]);

  if (me == null || !can(me, 'printers.operate') || !stoppable) return null;

  async function stop(): Promise<string | null> {
    const { response, error } = await api.POST('/api/printers/{id}/emergency-stop', {
      params: { path: { id: printer.id } },
    });
    if (response.ok || error?.code === 'already_shut_down') return null;
    if (error?.code === 'print_writes_off') {
      return t`This server may not write to this printer. Switch it off at the machine.`;
    }
    if (error?.code === 'offline') {
      return t`The manager cannot reach the printer. Switch it off at the machine.`;
    }
    return (
      errorMessage(error) ?? t`The server did not answer. Switch the printer off at the machine.`
    );
  }

  const label = t`Emergency stop`;
  return (
    <>
      {iconOnly ? (
        <TooltipTrigger delay={300}>
          <Button
            variant="alarm"
            size={size === 'lg' ? 'iconLg' : 'icon'}
            aria-label={label}
            onPress={() => setAsking(true)}
          >
            <StopSignFilled size={20} aria-hidden="true" />
          </Button>
          <Tooltip offset={6} className="surface px-3 py-2 text-meta text-text shadow-surface">
            {label}
          </Tooltip>
        </TooltipTrigger>
      ) : (
        <Button variant="alarm" size={size} onPress={() => setAsking(true)}>
          <StopFilled size={size === 'lg' ? 20 : 16} aria-hidden="true" />
          <Trans>Emergency stop</Trans>
        </Button>
      )}
      <ConfirmDialog
        title={t`Stop ${printer.name} now?`}
        isOpen={questionOpen}
        onClose={() => setAsking(false)}
        confirmLabel={t`Stop now`}
        confirmIcon={iconOnly ? StopSignFilled : StopFilled}
        focusConfirm
        onConfirm={stop}
      >
        <Trans>
          The printer halts at once and the print is lost. It stays stopped until someone restarts
          its firmware.
        </Trans>
      </ConfirmDialog>
    </>
  );
}
