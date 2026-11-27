import {
  type CarbonIconType,
  DownToBottom,
  Pause,
  Play,
  Printer,
  Stop,
  UpToTop,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { controlRefusal, emergencyStopRefusal } from '@plastic-barrel/core';
import { lazy, type ReactNode, Suspense, useState } from 'react';
import {
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { SpoolIcon } from '../../ui/heaterIcons.tsx';
import { EmergencyStop } from '../printer/EmergencyStop.tsx';
import { InterruptingRestart } from '../printer/KlipperRestart.tsx';
import { RestartMenu, showsRestartMenu, useMayRestart } from '../printer/RestartAfterPrint.tsx';
import type { FilamentAction } from './FilamentDialog.tsx';
import { controlErrorText, useControlRequest } from './queries.ts';

const FilamentDialog = lazy(() =>
  import('./FilamentDialog.tsx').then((module) => ({ default: module.FilamentDialog })),
);

const TOOLTIP = 'surface px-3 py-2 text-meta text-text shadow-surface';
const MENU_ITEM =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-3 text-text outline-none data-[focused]:bg-surface-hover data-[disabled]:cursor-default data-[disabled]:text-muted';

/** A button with only an icon, named for screen readers and in a tooltip. */
function IconAction({
  icon: Icon,
  label,
  variant = 'plain',
  size = 'icon',
  isPending = false,
  onPress,
}: {
  icon: CarbonIconType;
  label: string;
  variant?: 'plain' | 'brass' | 'alarm';
  size?: 'icon' | 'iconLg';
  isPending?: boolean;
  onPress: () => void;
}) {
  return (
    <TooltipTrigger delay={300}>
      <Button
        variant={variant}
        size={size}
        aria-label={label}
        isPending={isPending}
        onPress={onPress}
      >
        {!isPending && <Icon size={20} aria-hidden="true" />}
      </Button>
      <Tooltip offset={6} className={TOOLTIP}>
        {label}
      </Tooltip>
    </TooltipTrigger>
  );
}

/**
 * The filament button of the page header (printer control spec 12.2): a spool with a menu of
 * loading and unloading, each opening the loading dialog. While the printer prints, the items are
 * greyed with the reason.
 */
function FilamentMenu({ printer, size }: { printer: PrinterView; size: 'icon' | 'iconLg' }) {
  const { t } = useLingui();
  const [open, setOpen] = useState<FilamentAction | null>(null);
  const refusal = controlRefusal({ ...printer, startInProgress: false }, 'load_filament');
  // The header says only these two: the whole list of reasons stays with the Control tab.
  const reason =
    refusal === null
      ? null
      : refusal === 'printing'
        ? t`Printing: not available`
        : t`Not available now`;
  const label = t`Filament`;
  return (
    <>
      <MenuTrigger>
        <TooltipTrigger delay={300}>
          <Button size={size} aria-label={label}>
            <SpoolIcon size={20} />
          </Button>
          <Tooltip offset={6} className={TOOLTIP}>
            {label}
          </Tooltip>
        </TooltipTrigger>
        <Popover placement="bottom start" className="surface min-w-56 p-1 shadow-surface">
          <Menu
            className="outline-none"
            disabledKeys={refusal === null ? [] : ['load_filament', 'unload_filament']}
            onAction={(key) => setOpen(key as FilamentAction)}
          >
            <MenuItem id="load_filament" textValue={t`Load filament…`} className={MENU_ITEM}>
              <DownToBottom size={16} aria-hidden="true" className="text-muted" />
              <Trans>Load filament…</Trans>
            </MenuItem>
            <MenuItem id="unload_filament" textValue={t`Unload filament…`} className={MENU_ITEM}>
              <UpToTop size={16} aria-hidden="true" className="text-muted" />
              <Trans>Unload filament…</Trans>
            </MenuItem>
          </Menu>
          {reason !== null && (
            <p className="m-0 max-w-56 px-3 pt-1 pb-2 text-meta text-muted">{reason}</p>
          )}
        </Popover>
      </MenuTrigger>
      {open !== null && (
        <Suspense fallback={null}>
          <FilamentDialog printer={printer} action={open} onClose={() => setOpen(null)} />
        </Suspense>
      )}
    </>
  );
}

export interface PrintActionsProps {
  printer: PrinterView;
  /** Opens the start of a print; without it there is no start icon. */
  onStart?: () => void;
  /** `lg` for a kiosk, whose targets are larger. */
  size?: 'md' | 'lg';
}

/**
 * The print actions of the page header as icons (printer control spec 12.1): start, pause, resume
 * and cancel by the job's state, the filament button, and the emergency stop behind a hairline on a
 * computer and at the right edge on a phone. Cancel asks first (spec 8).
 */
export function PrintActions({ printer, onStart, size = 'md' }: PrintActionsProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const { send, pending, errors } = useControlRequest(printer.id);
  const [asking, setAsking] = useState(false);
  const may = (permission: Parameters<typeof can>[1]) => me != null && can(me, permission);
  const mayRestart = useMayRestart();
  const state = printer.snapshot.job.state;
  const printing = state === 'printing';
  const paused = state === 'paused';
  const iconSize = size === 'lg' ? 'iconLg' : 'icon';
  const name = printer.name;
  const stoppable = may('printers.operate') && emergencyStopRefusal(printer.snapshot) === null;
  // A pause or cancel Klipper has not answered: nothing else goes until it does (F188).
  const queued = printer.queuedAction ?? null;

  const actions: ReactNode[] = [];
  if (!printing && !paused && onStart !== undefined && may('prints.start')) {
    actions.push(
      <IconAction
        key="start"
        icon={Printer}
        label={t`Print`}
        variant="brass"
        size={iconSize}
        onPress={onStart}
      />,
    );
  }
  if (printing && queued === null && may('prints.pause')) {
    actions.push(
      <IconAction
        key="pause"
        icon={Pause}
        label={t`Pause the print`}
        size={iconSize}
        isPending={pending === 'pause'}
        onPress={() =>
          void send('pause', (client) =>
            client.POST('/api/printers/{id}/pause', { params: { path: { id: printer.id } } }),
          )
        }
      />,
    );
  }
  if (paused && queued === null && may('prints.pause')) {
    actions.push(
      <IconAction
        key="resume"
        icon={Play}
        label={t`Resume the print`}
        variant="brass"
        size={iconSize}
        isPending={pending === 'resume'}
        onPress={() =>
          void send('resume', (client) =>
            client.POST('/api/printers/{id}/resume', { params: { path: { id: printer.id } } }),
          )
        }
      />,
    );
  }
  if ((printing || paused) && queued === null && may('prints.cancel')) {
    actions.push(
      <IconAction
        key="cancel"
        icon={Stop}
        label={t`Cancel the print`}
        size={iconSize}
        onPress={() => setAsking(true)}
      />,
    );
  }
  if (may('printers.maintain')) {
    actions.push(<FilamentMenu key="filament" printer={printer} size={iconSize} />);
  }
  if (showsRestartMenu(printer, mayRestart)) {
    actions.push(<RestartMenu key="restart" printer={printer} size={iconSize} />);
  }

  const error = errors.pause ?? errors.resume ?? null;
  if (actions.length === 0 && !stoppable && queued === null) return null;
  return (
    <div className="flex w-full flex-col gap-2 desk:w-auto">
      <div className="flex w-full items-center gap-2 desk:w-auto">
        <div className="flex flex-1 flex-wrap items-center gap-2 desk:flex-none">{actions}</div>
        {stoppable && (
          <>
            {actions.length > 0 && (
              <span aria-hidden="true" className="mx-2 hidden h-6 w-px bg-rule desk:block" />
            )}
            <EmergencyStop printer={printer} size={size} iconOnly />
          </>
        )}
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      {queued !== null && (
        <div className="flex flex-col items-start gap-2">
          <Alert tone="warning">
            {queued.action === 'cancel' ? (
              <Trans>
                The cancel waits: Klipper is still running a command, such as a bed mesh, and
                cancels when it ends.
              </Trans>
            ) : (
              <Trans>
                The pause waits: Klipper is still running a command, such as a bed mesh, and pauses
                when it ends.
              </Trans>
            )}{' '}
            {stoppable && (
              <Trans>
                To stop the printer now, use the emergency stop or restart its firmware.
              </Trans>
            )}
          </Alert>
          <InterruptingRestart printer={printer} size={size} />
        </div>
      )}
      <ConfirmDialog
        title={t`Cancel the print on ${name}?`}
        isOpen={asking && (printing || paused)}
        onClose={() => setAsking(false)}
        confirmLabel={t`Cancel the print`}
        dismissLabel={t`Keep printing`}
        confirmIcon={Stop}
        onConfirm={async () => {
          const { response, error } = await api.POST('/api/printers/{id}/cancel-print', {
            params: { path: { id: printer.id } },
          });
          return response.ok
            ? null
            : (controlErrorText(error) ?? t`The server did not answer. Try again in a moment.`);
        }}
      >
        <Trans>The plate is lost.</Trans>
      </ConfirmDialog>
    </div>
  );
}
