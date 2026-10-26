import { Checkmark, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { LastKnown } from '../../app/LastKnown.tsx';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Button } from '../../ui/Button.tsx';
import { Checkbox } from '../../ui/Checkbox.tsx';
import { formatPosition } from './position.ts';
import { useCheckReason, useStateLook, waitsForPerson } from './states.tsx';

/** Checks first, then plates to clear, then pauses; by name within each. */
function rank(printer: PrinterView): number {
  if (printer.needsCheck !== null) return 0;
  return printer.state === 'awaiting_clear' ? 1 : 2;
}

/** Confirms checks; `pending` holds the printers whose confirmation is on its way. */
function useClearChecks() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  async function clear(ids: string[]): Promise<boolean> {
    setPending((previous) => new Set([...previous, ...ids]));
    setFailed(false);
    try {
      const { data } = await api.POST('/api/printers/needs-check/clear', { body: { ids } });
      if (data === undefined) {
        setFailed(true);
        return false;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        data.reduce<PrinterView[] | undefined>((acc, printer) => mergePrinter(acc, printer), list),
      );
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setPending((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    }
  }
  return { clear, pending, failed };
}

export interface WaitingPanelProps {
  printers: PrinterView[];
  /** Whether the user may confirm checks (`printers.operate`). */
  canOperate: boolean;
}

/**
 * Printers that wait for a person now. On a wide screen several checks are confirmed at once; on a
 * phone each printer has its own full-width button.
 */
export function WaitingPanel({ printers, canOperate }: WaitingPanelProps) {
  const { t } = useLingui();
  const look = useStateLook();
  const checkReason = useCheckReason();
  const titleId = useId();
  const { clear, pending, failed } = useClearChecks();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());

  const waiting = printers
    .filter(waitsForPerson)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const checkable = waiting.filter((printer) => printer.needsCheck !== null);
  // A printer cleared elsewhere drops out of the selection by itself.
  const selected = checkable.filter((printer) => chosen.has(printer.id)).map((p) => p.id);
  const count = selected.length;

  function toggle(id: string, on: boolean) {
    setChosen((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function confirm(ids: string[]) {
    if (await clear(ids)) {
      setChosen((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    }
  }

  return (
    <LastKnown>
      <section aria-labelledby={titleId} className="flex flex-col gap-2.5 desk:panel desk:gap-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-0.5 desk:py-3 desk:pr-3.5 desk:pl-5">
          <h2 id={titleId} className="m-0 font-semibold text-[16px]">
            <Trans>Waiting for you</Trans>{' '}
            <span className="mono font-normal text-muted">{waiting.length}</span>
          </h2>
          {canOperate && checkable.length > 0 && (
            <div className="hidden items-center gap-3 desk:flex">
              <Checkbox
                isSelected={count === checkable.length}
                isIndeterminate={count > 0 && count < checkable.length}
                onChange={(on) => setChosen(new Set(on ? checkable.map((p) => p.id) : []))}
                className="text-muted"
              >
                <Trans>Select all</Trans>
              </Checkbox>
              <Button
                variant="brass"
                isDisabled={count === 0}
                isPending={selected.some((id) => pending.has(id))}
                onPress={() => void confirm(selected)}
              >
                <Checkmark size={16} aria-hidden="true" />
                {count === 0
                  ? t`Mark as checked`
                  : t({
                      message: plural(count, {
                        one: 'Mark # as checked',
                        other: 'Mark # as checked',
                      }),
                    })}
              </Button>
            </div>
          )}
        </div>
        {failed && (
          <p
            role="alert"
            className="m-0 rounded-nested bg-check-tint px-3 py-2.5 text-check desk:mx-3.5 desk:mb-2"
          >
            <Trans>Could not mark the printers as checked. Try again.</Trans>
          </p>
        )}
        {waiting.length === 0 ? (
          <p className="m-0 px-0.5 pb-1 text-muted desk:border-line desk:border-t desk:px-5 desk:py-3.5">
            <Trans>No printer needs you right now.</Trans>
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2.5 p-0 desk:gap-0">
            {waiting.map((printer) => {
              const state = look(printer.state);
              const name = printer.name;
              const Icon = printer.needsCheck === null ? state.icon : WarningAlt;
              const canCheck = canOperate && printer.needsCheck !== null;
              return (
                <li
                  key={printer.id}
                  className="nested flex flex-col gap-2.5 p-3.5 desk:min-h-12 desk:flex-row desk:items-center desk:gap-3 desk:rounded-none desk:border-line desk:border-t desk:bg-transparent desk:px-3.5 desk:py-0.5 desk:shadow-none"
                >
                  <div className="flex items-baseline justify-between gap-3 desk:contents">
                    {canCheck ? (
                      // Phones confirm one printer at a time with the button below.
                      <span className="hidden shrink-0 desk:block">
                        <Checkbox
                          aria-label={t`Select ${name}`}
                          isSelected={chosen.has(printer.id)}
                          onChange={(on) => toggle(printer.id, on)}
                          className="justify-center"
                        />
                      </span>
                    ) : (
                      <span aria-hidden="true" className="hidden w-11 shrink-0 desk:block" />
                    )}
                    <Link
                      to="/printers/$printerId"
                      params={{ printerId: printer.id }}
                      className="font-semibold text-[17px] text-text no-underline desk:min-w-[76px] desk:text-body"
                    >
                      {name}
                    </Link>
                    <span className="mono text-[12px] text-faint desk:min-w-[22px]">
                      {printer.grid === null ? '' : formatPosition(printer.grid)}
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 font-medium text-[15px] desk:min-w-[170px] desk:text-body ${printer.needsCheck === null ? state.tone : 'text-check'}`}
                  >
                    <Icon size={16} aria-hidden="true" className="shrink-0" />
                    {printer.needsCheck === null ? state.label : <Trans>Needs a check</Trans>}
                  </span>
                  {printer.needsCheck !== null && (
                    <span className="-mt-1 text-muted desk:mt-0 desk:ml-auto">
                      {checkReason(printer.needsCheck.reason)}
                    </span>
                  )}
                  {canCheck && (
                    <Button
                      variant="brass"
                      isPending={pending.has(printer.id)}
                      onPress={() => void confirm([printer.id])}
                      aria-label={t`Checked ${name}, ready to run`}
                      className="min-h-13 w-full text-[16px] desk:hidden"
                    >
                      <Checkmark size={20} aria-hidden="true" />
                      <Trans>Checked, ready to run</Trans>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </LastKnown>
  );
}
