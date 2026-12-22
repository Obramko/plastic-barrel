import { Construction, Flash, Tools } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { useRepairLine } from '../printing/repairReasons.tsx';

type Mode = PrinterView['mode'];

const MODES: Mode[] = ['auto', 'manual', 'out_of_service'];
const ICONS = { auto: Flash, manual: Tools, out_of_service: Construction } as const;

export function useModeNames(): Record<Mode, string> {
  const { t } = useLingui();
  return { auto: t`Auto`, manual: t`Manual`, out_of_service: t`Out of service` };
}

export interface ModeSwitchProps {
  printer: PrinterView;
  /** Whether the user may change the mode (`printers.operate`); otherwise the mode is only shown. */
  canOperate: boolean;
  /** The switch takes the full width below the desk breakpoint, as in the page header on a phone. */
  fill?: boolean;
}

type ManualBy = NonNullable<PrinterView['manualBy']>;

/** "Bob homed the printer": who switched the printer to manual and by what (control spec 3.2). */
function useManualByText(): (by: ManualBy) => string {
  const { t } = useLingui();
  return (by) => {
    const name = by.name ?? (by.via === 'kiosk' ? t`A kiosk` : t`Someone`);
    switch (by.action) {
      case 'home':
        return t`${name} homed the printer`;
      case 'move':
      case 'force_move':
        return t`${name} moved the head`;
      case 'set_heater':
        return t`${name} set a heater`;
      case 'set_fan':
        return t`${name} set a fan`;
      case 'cool_down':
        return t`${name} switched the heaters off`;
      case 'motors_off':
        return t`${name} switched the motors off`;
      case 'load_filament':
        return t`${name} loaded filament`;
      case 'unload_filament':
        return t`${name} unloaded filament`;
      case 'cold_pull':
        return t`${name} started a cold pull`;
      case 'level':
        return t`${name} levelled the gantry`;
      case 'bed_mesh':
        return t`${name} measured the bed mesh`;
      case 'save_config':
        return t`${name} saved the config`;
      case 'console':
        return t`${name} sent a command from the console`;
      case 'macro':
        return t`${name} ran a macro`;
      default:
        return t`${name} acted on the printer`;
    }
  };
}

/**
 * Auto, manual or out of service (`PUT /api/printers/{id}/mode`). Leaving out of service makes the
 * server ask for a check first, and the switch says so beforehand.
 */
export function ModeSwitch({ printer, canOperate, fill = false }: ModeSwitchProps) {
  const { t } = useLingui();
  const { time } = useDates();
  const manualByText = useManualByText();
  const repairLine = useRepairLine()(printer, useNow());
  const manualBy = printer.mode === 'manual' && printer.manualBy != null ? printer.manualBy : null;
  const manualLine =
    manualBy === null ? null : (
      <p className="m-0 text-meta text-muted">
        {t`Manual since ${time(new Date(manualBy.since))}: ${manualByText(manualBy)}`}
      </p>
    );
  const api = useApi();
  const queryClient = useQueryClient();
  const names = useModeNames();
  const [pending, setPending] = useState<Mode | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function change(mode: Mode) {
    setPending(mode);
    setError(null);
    try {
      const { data, error: failure } = await api.PUT('/api/printers/{id}/mode', {
        params: { path: { id: printer.id } },
        body: { mode },
      });
      if (data === undefined) {
        setError(failure?.error ?? t`The server did not change the mode.`);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(null);
    }
  }

  if (!canOperate) {
    const Icon = ICONS[printer.mode];
    return (
      <div className="flex flex-col items-start gap-1.5 desk:items-end">
        <p className="m-0 inline-flex items-center gap-2 text-muted">
          <Trans>Mode</Trans>
          <span className="inline-flex items-center gap-1.5 font-medium text-text">
            <Icon size={16} aria-hidden="true" />
            {names[printer.mode]}
          </span>
        </p>
        {manualLine}
      </div>
    );
  }

  const shown = pending ?? printer.mode;
  return (
    <div
      className={`flex flex-col items-start gap-1.5 desk:items-end ${fill ? 'w-full desk:w-auto' : ''}`}
    >
      <SegmentedControl
        fill={fill}
        label={t`Mode`}
        value={shown}
        onChange={(value) => {
          if (value !== printer.mode) void change(value);
        }}
        isDisabled={pending !== null}
        options={MODES.map((mode) => ({ id: mode, label: names[mode], icon: ICONS[mode] }))}
      />
      {manualLine}
      {repairLine !== null && printer.mode === 'out_of_service' && (
        <p className="m-0 font-medium text-meta text-text">{repairLine}</p>
      )}
      {printer.mode === 'out_of_service' && (
        <p className="m-0 text-meta text-muted">
          <Trans>Back in service, the printer needs a check before it runs again.</Trans>
        </p>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
