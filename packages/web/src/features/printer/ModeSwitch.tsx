import { Construction, Flash, Tools } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Label, Radio, RadioGroup } from 'react-aria-components';
import { type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';

type Mode = PrinterView['mode'];

const MODES: Mode[] = ['auto', 'manual', 'out_of_service'];
const ICONS = { auto: Flash, manual: Tools, out_of_service: Construction } as const;

function isMode(value: string): value is Mode {
  return MODES.some((mode) => mode === value);
}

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
      <RadioGroup
        value={shown}
        onChange={(value) => {
          if (isMode(value) && value !== printer.mode) void change(value);
        }}
        isDisabled={pending !== null}
        orientation="horizontal"
        className="flex flex-wrap items-center gap-2.5"
      >
        <Label className="font-medium text-cap text-muted">
          <Trans>Mode</Trans>
        </Label>
        <div className="well inline-flex gap-0.5 rounded-[9px] p-[3px]">
          {MODES.map((mode) => {
            const Icon = ICONS[mode];
            return (
              <Radio
                key={mode}
                value={mode}
                className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-well px-3 font-medium text-muted outline-brass-hi data-[disabled]:cursor-progress data-[selected]:bg-nested data-[selected]:text-text data-[selected]:shadow-raised data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-1 desk:min-h-[34px]"
              >
                <Icon size={16} aria-hidden="true" />
                {names[mode]}
              </Radio>
            );
          })}
        </div>
      </RadioGroup>
      {printer.mode === 'out_of_service' && (
        <p className="m-0 text-cap text-muted">
          <Trans>Back in service, the printer needs a check before it runs again.</Trans>
        </p>
      )}
      {error !== null && (
        <p role="alert" className="m-0 rounded-nested bg-check-tint px-3 py-2 text-check">
          {error}
        </p>
      )}
    </div>
  );
}
