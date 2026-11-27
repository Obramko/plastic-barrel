import { Restart } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type KlipperRestartKind, restartDue } from '@plastic-barrel/core';
import { useState } from 'react';
import {
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';

const TOOLTIP = 'surface px-3 py-2 text-meta text-text shadow-surface';
const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover';

/** Whether this person may restart printers from here: never on a kiosk. */
export function useMayRestart(): boolean {
  const me = useMe().data;
  return me != null && me.kiosk == null && can(me, 'printers.operate');
}

/**
 * Whether the header shows the restart menu: while Klipper runs or starts and no restart is armed.
 * A stopped Klipper has its own restart buttons.
 */
export function showsRestartMenu(printer: PrinterView, mayRestart: boolean): boolean {
  const { connection, klippy } = printer.snapshot;
  return (
    mayRestart &&
    (printer.restartAfterPrint ?? null) === null &&
    connection === 'online' &&
    (klippy === 'ready' || klippy === 'startup')
  );
}

/**
 * The restart button of the page header (F208): a menu of a Klipper restart and a firmware restart.
 * On a free printer the restart goes at once; while a print runs or is paused it waits for the print
 * to end, and no new print starts until it went through. Each asks first. The caller shows it where
 * `showsRestartMenu` says.
 */
export function RestartMenu({ printer, size }: { printer: PrinterView; size: 'icon' | 'iconLg' }) {
  const { t } = useLingui();
  const api = useApi();
  const [asking, setAsking] = useState<KlipperRestartKind | null>(null);
  const now = restartDue(printer.snapshot);
  const name = printer.name;
  const label = t`Restart`;

  async function restart(kind: KlipperRestartKind): Promise<string | null> {
    const { response, error } = await api.PUT('/api/printers/{id}/restart-after-print', {
      params: { path: { id: printer.id } },
      body: { kind },
    });
    if (response.ok) return null;
    return errorMessage(error) ?? t`The server did not answer. Try again in a moment.`;
  }

  return (
    <>
      <MenuTrigger>
        <TooltipTrigger delay={300}>
          <Button size={size} aria-label={label}>
            <Restart size={20} aria-hidden="true" />
          </Button>
          <Tooltip offset={6} className={TOOLTIP}>
            {label}
          </Tooltip>
        </TooltipTrigger>
        <Popover placement="bottom start" className="surface min-w-56 p-1 shadow-surface">
          <Menu
            className="outline-none"
            onAction={(key) => setAsking(key === 'klipper' ? 'klipper' : 'firmware')}
          >
            <MenuItem
              id="klipper"
              textValue={now ? t`Restart Klipper…` : t`Restart Klipper after the print…`}
              className={MENU_ITEM}
            >
              <Restart size={16} aria-hidden="true" className="text-muted" />
              {now ? (
                <Trans>Restart Klipper…</Trans>
              ) : (
                <Trans>Restart Klipper after the print…</Trans>
              )}
            </MenuItem>
            <MenuItem
              id="firmware"
              textValue={now ? t`Restart firmware…` : t`Restart firmware after the print…`}
              className={MENU_ITEM}
            >
              <Restart size={16} aria-hidden="true" className="text-muted" />
              {now ? (
                <Trans>Restart firmware…</Trans>
              ) : (
                <Trans>Restart firmware after the print…</Trans>
              )}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      <ConfirmDialog
        title={
          asking === 'klipper'
            ? now
              ? t`Restart Klipper on ${name}?`
              : t`Restart Klipper on ${name} after the print?`
            : now
              ? t`Restart firmware on ${name}?`
              : t`Restart firmware on ${name} after the print?`
        }
        isOpen={asking !== null}
        onClose={() => setAsking(null)}
        confirmLabel={
          now
            ? asking === 'klipper'
              ? t`Restart Klipper`
              : t`Restart firmware`
            : t`Restart after the print`
        }
        confirmIcon={Restart}
        tone="brass"
        onConfirm={() => restart(asking ?? 'firmware')}
      >
        {asking === 'klipper' ? (
          now ? (
            <Trans>
              Klipper reloads its configuration and leaves the boards as they are. This does not
              mark the printer as checked.
            </Trans>
          ) : (
            <Trans>
              Once the print ends and the printer is free, Klipper reloads its configuration. No new
              print starts until then.
            </Trans>
          )
        ) : now ? (
          <Trans>
            The printer’s boards reset and Klipper starts again. This does not mark the printer as
            checked.
          </Trans>
        ) : (
          <Trans>
            Once the print ends and the printer is free, its boards reset and Klipper starts again.
            No new print starts until then.
          </Trans>
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * A restart armed after the print (F208): what waits, who asked and when, and a button that takes it
 * back for who may restart printers.
 */
export function ArmedRestartNote({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const api = useApi();
  const { time } = useDates();
  const mayRestart = useMayRestart();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const armed = printer.restartAfterPrint ?? null;
  if (armed === null) return null;
  const at = time(new Date(armed.since));
  const who = armed.name ?? t`someone`;

  async function disarm() {
    setPending(true);
    const { response, error } = await api.DELETE('/api/printers/{id}/restart-after-print', {
      params: { path: { id: printer.id } },
    });
    setPending(false);
    setFailed(
      response.ok
        ? null
        : (errorMessage(error) ?? t`The server did not answer. Try again in a moment.`),
    );
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Alert tone="info">
        {armed.kind === 'firmware' ? (
          <Trans>
            The firmware restarts once the print ends, as {who} asked at {at}. No new print starts
            until then.
          </Trans>
        ) : (
          <Trans>
            Klipper restarts once the print ends, as {who} asked at {at}. No new print starts until
            then.
          </Trans>
        )}
      </Alert>
      {mayRestart && (
        <Button isPending={pending} onPress={() => void disarm()}>
          <Trans>Do not restart</Trans>
        </Button>
      )}
      {failed !== null && <Alert tone="error">{failed}</Alert>}
    </div>
  );
}
