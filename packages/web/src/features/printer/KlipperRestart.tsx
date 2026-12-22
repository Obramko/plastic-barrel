import { Restart } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type KlipperRestartKind, restartRefusal } from '@plastic-barrel/core';
import { useEffect, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { ExplainStop, useExplainableStop } from '../stops/ExplainStop.tsx';

interface RestartProps {
  printer: PrinterView;
  size?: 'md' | 'lg';
  /** Called when a question opens and closes. */
  onAsking?: ((asking: boolean) => void) | undefined;
}

function RestartButton({
  printer,
  kind,
  size = 'md',
  interrupt = false,
  onAsking,
}: RestartProps & { kind: KlipperRestartKind; interrupt?: boolean }) {
  const { t } = useLingui();
  const api = useApi();
  const [asking, setAsking] = useState(false);
  const firmware = kind === 'firmware';
  const job = printer.snapshot.job.state;
  const printLost = interrupt && (job === 'printing' || job === 'paused');

  // The question goes away by itself when Klipper comes back some other way.
  const questionOpen = asking && restartRefusal(printer.snapshot, { kind, interrupt }) === null;
  useEffect(() => {
    if (!questionOpen) setAsking(false);
    onAsking?.(questionOpen);
    return () => onAsking?.(false);
  }, [questionOpen, onAsking]);

  async function restart(): Promise<string | null> {
    const { response, error } = await api.POST('/api/printers/{id}/restart', {
      params: { path: { id: printer.id } },
      body: interrupt ? { kind, interrupt } : { kind },
    });
    if (response.ok || error?.code === 'not_shut_down') return null;
    return errorMessage(error) ?? t`The server did not answer. Try again in a moment.`;
  }

  const label = firmware ? t`Restart firmware` : t`Restart Klipper`;
  return (
    <>
      <Button
        variant={firmware && !interrupt ? 'brass' : 'plain'}
        size={size}
        onPress={() => setAsking(true)}
      >
        <Restart size={size === 'lg' ? 20 : 16} aria-hidden="true" />
        {label}
      </Button>
      <ConfirmDialog
        title={
          firmware
            ? t`Restart firmware on ${printer.name}?`
            : t`Restart Klipper on ${printer.name}?`
        }
        isOpen={questionOpen}
        onClose={() => setAsking(false)}
        confirmLabel={label}
        confirmIcon={Restart}
        tone={interrupt ? 'danger' : 'brass'}
        onConfirm={restart}
      >
        {interrupt ? (
          printLost ? (
            <Trans>
              Klipper is still running a command. The printer’s boards reset and stop it at once,
              and Klipper starts again. The print is lost, and the printer then waits for a check.
            </Trans>
          ) : (
            <Trans>
              Klipper is still running a command. The printer’s boards reset and stop it at once,
              and Klipper starts again. This does not mark the printer as checked.
            </Trans>
          )
        ) : firmware ? (
          <Trans>
            The printer’s boards reset and Klipper starts again. This does not mark the printer as
            checked.
          </Trans>
        ) : (
          <Trans>
            Klipper reloads its configuration and leaves the boards as they are. This does not mark
            the printer as checked.
          </Trans>
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * A firmware restart for a printer whose Klipper runs but is stuck in a command, such as a bed mesh
 * that a cancel waits behind (F188). It ends whatever the printer does, so it asks first and says
 * when a print is lost. Only for who may operate the printer, never on a kiosk, and only while the
 * printer can take it.
 */
export function InterruptingRestart({ printer, size = 'md', onAsking }: RestartProps) {
  const me = useMe().data;
  // A kiosk may stop a printer but never restart it.
  if (me == null || me.kiosk != null || !can(me, 'printers.operate')) return null;
  if (restartRefusal(printer.snapshot, { kind: 'firmware', interrupt: true }) !== null) return null;
  return (
    <RestartButton printer={printer} kind="firmware" size={size} interrupt onAsking={onAsking} />
  );
}

/**
 * What a stopped Klipper means and the ways to bring it back: a firmware restart, and after an error
 * also a Klipper restart, which cannot leave a shutdown because the boards stay stopped. It stays for
 * anyone who can see the printer, with Explain for a stop the farm knows; the restarts only for who
 * may operate it, while the printer can be reached.
 */
export function KlipperRestart({ printer, size = 'md', onAsking }: RestartProps) {
  const me = useMe().data;
  const stop = useExplainableStop(printer);
  const { klippy } = printer.snapshot;
  if (klippy !== 'shutdown' && klippy !== 'error') return null;
  const restartable =
    me != null && can(me, 'printers.operate') && restartRefusal(printer.snapshot) === null;
  return (
    <div className="flex flex-col gap-3">
      <Alert tone="error">
        {klippy === 'shutdown' ? (
          <Trans>Klipper is shut down.</Trans>
        ) : (
          <Trans>Klipper stopped with an error.</Trans>
        )}{' '}
        {!restartable ? (
          <Trans>The printer stays stopped until someone restarts it.</Trans>
        ) : (
          printer.needsCheck !== null && (
            <Trans>After a restart, look the printer over and mark it as checked.</Trans>
          )
        )}
      </Alert>
      {(restartable || stop !== null) && (
        <div className={size === 'lg' ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
          {restartable && (
            <RestartButton printer={printer} kind="firmware" size={size} onAsking={onAsking} />
          )}
          {restartable && klippy === 'error' && (
            <RestartButton printer={printer} kind="klipper" size={size} onAsking={onAsking} />
          )}
          {stop !== null && (
            <ExplainStop
              subject={stop}
              printerName={printer.name}
              size={size}
              onAsking={onAsking}
            />
          )}
        </div>
      )}
      {restartable && (
        <p className="m-0 text-meta text-muted">
          {klippy === 'shutdown' ? (
            <Trans>
              The printer’s boards are stopped, so only a firmware restart brings it back.
            </Trans>
          ) : (
            <Trans>
              Restart Klipper reloads the configuration once it is fixed. Restart firmware also
              resets the printer’s boards.
            </Trans>
          )}
        </p>
      )}
    </div>
  );
}
