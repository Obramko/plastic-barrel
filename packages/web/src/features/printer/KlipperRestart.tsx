import { Restart } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type KlipperRestartKind, restartRefusal } from '@plastic-barrel/core';
import { useEffect, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';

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
  onAsking,
}: RestartProps & { kind: KlipperRestartKind }) {
  const { t } = useLingui();
  const api = useApi();
  const [asking, setAsking] = useState(false);
  const firmware = kind === 'firmware';

  // The question goes away by itself when Klipper comes back some other way.
  const questionOpen = asking && restartRefusal(printer.snapshot) === null;
  useEffect(() => {
    if (!questionOpen) setAsking(false);
    onAsking?.(questionOpen);
    return () => onAsking?.(false);
  }, [questionOpen, onAsking]);

  async function restart(): Promise<string | null> {
    const { response, error } = await api.POST('/api/printers/{id}/restart', {
      params: { path: { id: printer.id } },
      body: { kind },
    });
    if (response.ok || error?.code === 'not_shut_down') return null;
    return errorMessage(error) ?? t`The server did not answer. Try again in a moment.`;
  }

  const label = firmware ? t`Restart firmware` : t`Restart Klipper`;
  return (
    <>
      <Button variant={firmware ? 'brass' : 'plain'} size={size} onPress={() => setAsking(true)}>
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
        tone="brass"
        onConfirm={restart}
      >
        {firmware ? (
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
 * What a stopped Klipper means and the ways to bring it back: a firmware restart, and after an error
 * also a Klipper restart, which cannot leave a shutdown because the boards stay stopped. It stays for
 * anyone who can see the printer; the buttons only for who may operate it, while the printer can be
 * reached.
 */
export function KlipperRestart({ printer, size = 'md', onAsking }: RestartProps) {
  const me = useMe().data;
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
      {restartable && (
        <>
          <div className={size === 'lg' ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
            <RestartButton printer={printer} kind="firmware" size={size} onAsking={onAsking} />
            {klippy === 'error' && (
              <RestartButton printer={printer} kind="klipper" size={size} onAsking={onAsking} />
            )}
          </div>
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
        </>
      )}
    </div>
  );
}
