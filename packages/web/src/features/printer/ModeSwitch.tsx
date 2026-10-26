import { Construction, Flash, Tools } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';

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
}

/**
 * Auto, manual or out of service (`PUT /api/printers/{id}/mode`). Leaving out of service makes the
 * server ask for a check first, and the switch says so beforehand.
 */
export function ModeSwitch({ printer, canOperate }: ModeSwitchProps) {
  const { t } = useLingui();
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
      <p className="m-0 inline-flex items-center gap-2 text-muted">
        <Trans>Mode</Trans>
        <span className="inline-flex items-center gap-1.5 font-medium text-text">
          <Icon size={16} aria-hidden="true" />
          {names[printer.mode]}
        </span>
      </p>
    );
  }

  const shown = pending ?? printer.mode;
  return (
    <div className="flex flex-col items-start gap-1.5 desk:items-end">
      <SegmentedControl
        label={t`Mode`}
        value={shown}
        onChange={(value) => {
          if (value !== printer.mode) void change(value);
        }}
        isDisabled={pending !== null}
        options={MODES.map((mode) => ({ id: mode, label: names[mode], icon: ICONS[mode] }))}
      />
      {printer.mode === 'out_of_service' && (
        <p className="m-0 text-meta text-muted">
          <Trans>Back in service, the printer needs a check before it runs again.</Trans>
        </p>
      )}
      {error !== null && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
