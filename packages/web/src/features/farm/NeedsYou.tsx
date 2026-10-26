import {
  type CarbonIconType,
  CheckmarkOutline,
  ChevronRight,
  MisuseOutline,
  PauseOutline,
  Time,
  WarningAlt,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { endSentence } from '@plastic-barrel/core';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { HoldClearDialog } from '../../app/HoldClearDialog.tsx';
import { useHold, useHoldSummary } from '../../app/hold.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import type { AttentionItem, AttentionReason } from './attention.ts';
import { shortCell } from './position.ts';
import { useCheckReason, useCoolingLook } from './states.tsx';
import { secondsUntil, useTimeText } from './time.ts';

/** The requests that confirm something for several printers and answer with their new views. */
type ConfirmPath = '/api/printers/needs-check/clear' | '/api/printers/plate-cleared';

/**
 * Confirms checks or cleared plates; `pending` holds the printers whose confirmation is on its way.
 * `confirm` resolves to false when the server did not take it.
 */
function useConfirm(path: ConfirmPath) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  async function confirm(ids: string[]): Promise<boolean> {
    setPending((previous) => new Set([...previous, ...ids]));
    try {
      const { data } = await api.POST(path, { body: { ids } });
      if (data === undefined) return false;
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        data.reduce<PrinterView[] | undefined>((acc, printer) => mergePrinter(acc, printer), list),
      );
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
      return true;
    } catch {
      return false;
    } finally {
      setPending((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    }
  }
  return { confirm, pending };
}

/** Confirms checks; `clear` resolves to a message when the server did not take it, or null. */
function useClearChecks() {
  const { t } = useLingui();
  const { confirm, pending } = useConfirm('/api/printers/needs-check/clear');
  async function clear(ids: string[]): Promise<string | null> {
    return (await confirm(ids)) ? null : t`Could not mark the printers as checked. Try again.`;
  }
  return { clear, pending };
}

/**
 * "Mark all 12 as checked": one confirmation for every printer that waits for a check, such as a new
 * farm where each printer starts with one (spec 4.2.13). It asks first, since each printer should
 * have been looked at.
 */
function MarkAllChecked({
  printers,
  clear,
}: {
  printers: PrinterView[];
  clear: (ids: string[]) => Promise<string | null>;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const [open, setOpen] = useState(false);
  const count = printers.length;
  const names = time.names(printers.map((printer) => printer.name));
  return (
    <>
      <Button className="w-full desk:w-auto" onPress={() => setOpen(true)}>
        <CheckmarkOutline size={16} aria-hidden="true" />
        {t({
          message: plural(count, {
            one: 'Mark all # as checked',
            other: 'Mark all # as checked',
          }),
        })}
      </Button>
      <ConfirmDialog
        title={t({
          message: plural(count, {
            one: 'Mark # printer as checked?',
            other: 'Mark # printers as checked?',
          }),
        })}
        isOpen={open}
        onClose={() => setOpen(false)}
        tone="brass"
        confirmIcon={CheckmarkOutline}
        confirmLabel={t`Mark as checked`}
        onConfirm={() => clear(printers.map((printer) => printer.id))}
      >
        <p className="m-0">
          <Trans>This confirms that you have looked at {names}.</Trans>
        </p>
      </ConfirmDialog>
    </>
  );
}

interface ReasonLook {
  label: string;
  icon: CarbonIconType;
  tone: string;
}

function useReasonLook(): (item: AttentionItem, now: Date) => ReasonLook {
  const { t } = useLingui();
  const time = useTimeText();
  const coolingLook = useCoolingLook();
  return (item, now) => {
    const looks: Record<AttentionReason, () => ReasonLook> = {
      check: () => ({ label: t`Needs a check`, icon: WarningAlt, tone: 'text-check' }),
      error: () => ({ label: t`Klipper error`, icon: MisuseOutline, tone: 'text-err' }),
      finished: () => ({
        label: t`Finished, clear the plate`,
        icon: CheckmarkOutline,
        tone: 'text-done',
      }),
      paused: () => ({ label: t`Paused`, icon: PauseOutline, tone: 'text-pause' }),
      overrun: () => ({
        label: time.pastEstimate(item.overrunS ?? 0),
        icon: Time,
        tone: 'text-check',
      }),
      cooling: () => coolingLook(item.coolingUntil ?? now, now),
    };
    return looks[item.reason]();
  };
}

/** "Cat tower B2", or only the name where the place has one cell. */
function placeText(printer: PrinterView, places: Place[]): string | null {
  const { place } = printer;
  if (place === null) return null;
  const size = places.find((candidate) => candidate.id === place.id);
  const cell = size === undefined ? '' : shortCell(size, place);
  return cell === '' ? place.name : `${place.name} ${cell}`;
}

function AttentionRow({
  item,
  places,
  now,
  canOperate,
  pending,
  heldBy,
  onCheck,
  onClear,
}: {
  item: AttentionItem;
  places: Place[];
  now: Date;
  canOperate: boolean;
  pending: boolean;
  /** During a clearing hold: the id of the line that asks to leave prints on the beds. */
  heldBy: string | null;
  onCheck: (id: string) => void;
  onClear: (id: string) => void;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const checkReason = useCheckReason();
  const look = useReasonLook()(item, now);
  const { printer } = item;
  const name = printer.name;
  const where = placeText(printer, places);
  const detail =
    item.reason === 'check' && printer.needsCheck !== null
      ? checkReason(printer.needsCheck.reason)
      : item.reason === 'error'
        ? printer.snapshot.stateMessage
        : null;
  // A plate that cools does not wait for anyone yet; the label says when it will.
  const waited =
    item.since === null || item.reason === 'cooling' ? null : -secondsUntil(item.since, now);

  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 desk:min-h-14 desk:flex-row desk:items-center desk:gap-4 desk:py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1 desk:flex-row desk:items-center desk:gap-4">
        <div className="flex min-w-0 items-baseline gap-2 desk:w-48 desk:shrink-0">
          <Link
            to="/printers/$printerId"
            params={{ printerId: printer.id }}
            className="truncate font-semibold text-label text-text no-underline hover:underline"
          >
            {name}
          </Link>
          {where !== null && <span className="truncate text-meta text-muted">{where}</span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 desk:flex-1">
          <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />
          {detail !== null && <span className="text-muted">{detail}</span>}
        </div>
        {waited !== null && (
          <span className="text-meta text-muted tabular-nums desk:w-28 desk:text-right">
            {time.waiting(waited)}
          </span>
        )}
      </div>
      {item.reason === 'check' && canOperate ? (
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => onCheck(printer.id)}
          aria-label={t`Mark ${name} as checked`}
          className="w-full desk:w-auto"
        >
          <CheckmarkOutline size={16} aria-hidden="true" />
          <Trans>Mark as checked</Trans>
        </Button>
      ) : (item.reason === 'finished' || item.reason === 'cooling') && canOperate ? (
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => onClear(printer.id)}
          aria-label={t`Mark ${name} as cleared`}
          {...(heldBy === null ? {} : { 'aria-describedby': heldBy })}
          className="w-full desk:w-auto"
        >
          <CheckmarkOutline size={16} aria-hidden="true" />
          <Trans>Cleared</Trans>
        </Button>
      ) : (
        <Link
          to="/printers/$printerId"
          params={{ printerId: printer.id }}
          aria-label={t`Open ${name}`}
          className="-ml-3 inline-flex min-h-11 items-center gap-1 self-start rounded-control px-3 font-medium text-muted no-underline outline-brass-hi hover:text-text desk:ml-0 desk:self-auto"
        >
          <Trans>Open</Trans>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}
    </li>
  );
}

export interface NeedsYouProps {
  items: AttentionItem[];
  places: Place[];
  now: Date;
  /** Whether the user may confirm checks and cleared plates (`printers.operate`). */
  canOperate: boolean;
}

/**
 * Every printer that needs a person, most urgent first, each with its one action: a check first, then
 * the plate to clear once the check is done. When to come next is the visit header above it, so
 * nothing here repeats it.
 */
export function NeedsYou({ items, places, now, canOperate }: NeedsYouProps) {
  const { t } = useLingui();
  const { clear, pending } = useClearChecks();
  const plates = useConfirm('/api/printers/plate-cleared');
  const [problem, setProblem] = useState<string | null>(null);
  const checks = items.filter((item) => item.reason === 'check').map((item) => item.printer);
  const hold = useHold();
  const summary = useHoldSummary();
  const holdNoteId = useId();
  const held = items.filter(
    (item) => item.reason === 'finished' || item.reason === 'cooling',
  ).length;
  const showHold = hold !== null && canOperate && held > 0;
  /** The printer whose plate waits for "already cleared?" during a hold. */
  const [asking, setAsking] = useState<string | null>(null);
  const failedClear = t`Could not mark the plate as cleared. Try again.`;

  return (
    <Section
      aside={canOperate && checks.length >= 2 && <MarkAllChecked printers={checks} clear={clear} />}
      title={
        <>
          {t`Needs you`}{' '}
          {items.length > 0 && <span className="mono font-normal text-muted">{items.length}</span>}
        </>
      }
    >
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      {showHold && (
        <div id={holdNoteId}>
          <Alert tone="warning">
            {endSentence(summary(hold, now))}{' '}
            {t({
              message: plural(held, {
                one: 'Leave the print on the bed: # printer waits until the hold ends.',
                other: 'Leave the prints on the beds: # printers wait until the hold ends.',
              }),
            })}
          </Alert>
        </div>
      )}
      {items.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printer needs you right now.</Trans>
        </p>
      ) : (
        <ul className="m-0 list-none border-rule border-b p-0">
          {items.map((item) => (
            <AttentionRow
              key={item.printer.id}
              item={item}
              places={places}
              now={now}
              canOperate={canOperate}
              pending={pending.has(item.printer.id) || plates.pending.has(item.printer.id)}
              heldBy={showHold ? holdNoteId : null}
              onCheck={(id) => {
                setProblem(null);
                void clear([id]).then(setProblem);
              }}
              onClear={(id) => {
                setProblem(null);
                if (hold !== null) {
                  setAsking(id);
                  return;
                }
                void plates.confirm([id]).then((done) => setProblem(done ? null : failedClear));
              }}
            />
          ))}
        </ul>
      )}
      <HoldClearDialog
        hold={hold}
        isOpen={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={async () =>
          asking === null || (await plates.confirm([asking])) ? null : failedClear
        }
      />
    </Section>
  );
}
