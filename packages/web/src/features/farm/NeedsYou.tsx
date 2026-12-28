import {
  CarouselHorizontal,
  CheckmarkOutline,
  ChevronRight,
  Link as LinkIcon,
  MisuseOutline,
  PlayOutline,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { endSentence } from '@plastic-barrel/core';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Fragment, type ReactNode, useId, useState } from 'react';
import { type Place, type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { mergePrinter } from '../../app/events.ts';
import { useHold, useHoldSummary } from '../../app/hold.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { SpoolQuestionButtons } from '../printer/SpoolQuestion.tsx';
import { ClearButton } from '../printing/ClearButton.tsx';
import { useClearProblem, usePlateClearing } from '../printing/clearing.tsx';
import type { PrintRun } from '../printing/queries.ts';
import { plateRequest } from '../printing/queries.ts';
import { usePartNames } from '../printing/runParts.ts';
import { useLoadText } from '../printing/runText.ts';
import { useOpenRuns, useWaitingRunList } from '../printing/useOpenRuns.ts';
import { ConfirmStartRow, useAwaitingStarts } from '../scheduler/ConfirmStartGroup.tsx';
import { MissingLinksRow, useMissingLinks } from '../scheduler/LinkFilamentsGroup.tsx';
import { ExplainStop, useExplainableStop } from '../stops/ExplainStop.tsx';
import {
  ATTENTION_GROUP_ORDER,
  type AttentionGroup,
  type AttentionItem,
  type AttentionReason,
  attentionGroups,
  jobProgress,
  type SightBatch,
  sightBatches,
} from './attention.ts';
import { type GroupLook, useGroupLook } from './groupLooks.ts';
import { placeText } from './position.ts';
import { useCheckReason, useCoolingLook } from './states.tsx';
import { secondsUntil, useTimeText } from './time.ts';

/** The request that confirms checks for several printers and answers with their new views. */
type ConfirmPath = '/api/printers/needs-check/clear';

/**
 * Confirms checks; `pending` holds the printers whose confirmation is on its way. `confirm` resolves
 * to false when the server did not take it. Cleared plates go through `usePlateClearing`.
 */
export function useConfirm(path: ConfirmPath) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  async function confirm(ids: string[]): Promise<boolean> {
    setPending((previous) => new Set([...previous, ...ids]));
    try {
      const data = (await api.POST(path, { body: { ids } })).data;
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

/**
 * "All 3 cleared": one confirmation for every plate in the group. It asks once and lists what each
 * printer's print made, the rejects already known from the objects the printer skipped among it;
 * further rejects are entered later, from the print's history.
 */
function MarkAllCleared({
  printers,
  onProblem,
}: {
  printers: PrinterView[];
  onProblem: (problem: string | null) => void;
}) {
  const { t } = useLingui();
  const now = useNow();
  const hold = useHold();
  const summary = useHoldSummary();
  const { runs: waiting, loaded } = useWaitingRunList();
  const clearing = usePlateClearing();
  const problemText = useClearProblem();
  const [open, setOpen] = useState(false);
  const count = printers.length;
  const label = t({ message: plural(count, { one: 'All # cleared', other: 'All # cleared' }) });
  return (
    <>
      <Button
        className="w-full desk:w-auto"
        // Until the waiting runs are known the clear would name none and skip the stale check.
        isDisabled={!loaded}
        onPress={() => setOpen(true)}
      >
        <CheckmarkOutline size={16} aria-hidden="true" />
        {label}
      </Button>
      <ConfirmDialog
        title={t({
          message: plural(count, {
            one: 'Mark # print as cleared?',
            other: 'Mark # prints as cleared?',
          }),
        })}
        isOpen={open}
        onClose={() => setOpen(false)}
        tone="brass"
        confirmIcon={CheckmarkOutline}
        confirmLabel={label}
        isConfirmDisabled={!loaded}
        onConfirm={async () => {
          onProblem(null);
          const refused = await clearing.clear(
            printers.map((printer) => plateRequest(printer.id, waiting.get(printer.id))),
          );
          return refused === null ? null : problemText(refused.code);
        }}
      >
        <div className="flex flex-col gap-3">
          {hold !== null && <p className="m-0">{endSentence(summary(hold, now))}</p>}
          <ul className="m-0 flex list-none flex-col p-0">
            {printers.map((printer) => (
              <KnownRejects key={printer.id} printer={printer} run={waiting.get(printer.id)} />
            ))}
          </ul>
          <p className="m-0 max-w-prose text-meta">
            <Trans>
              More rejects can be entered later, in the history of each printer’s prints.
            </Trans>
          </p>
        </div>
      </ConfirmDialog>
    </>
  );
}

/** One printer of "All cleared": its name and the rejects already known for its print. */
function KnownRejects({ printer, run }: { printer: PrinterView; run: PrintRun | undefined }) {
  const { t } = useLingui();
  const partName = usePartNames(run ?? { allocation: [] });
  const known = Object.entries(run?.excludedParts ?? {}).filter(([, count]) => count > 0);
  const name = printer.name;
  return (
    <li className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 border-rule border-t py-2">
      <span className="w-28 shrink-0 font-semibold text-text">{name}</span>
      {run === undefined ? null : run.outcome !== 'complete' ? (
        <span>
          <Trans>nothing lands: the print did not finish</Trans>
        </span>
      ) : known.length === 0 ? (
        <span>
          <Trans>every part is good</Trans>
        </span>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col">
          {known.map(([partId, count]) => {
            const part = partName(partId);
            return (
              <StatusMark
                key={partId}
                icon={MisuseOutline}
                tone="text-err"
                truncate={false}
                label={t`${count} × ${part} rejected: skipped during the print`}
              />
            );
          })}
        </span>
      )}
    </li>
  );
}

function AttentionRow({
  item,
  places,
  now,
  canOperate,
  pending,
  heldBy,
  onCheck,
  onProblem,
}: {
  item: AttentionItem;
  places: Place[];
  now: Date;
  canOperate: boolean;
  pending: boolean;
  /** During a clearing hold: the id of the line that asks to leave prints on the beds. */
  heldBy: string | null;
  onCheck: (id: string) => void;
  /** What the server refused when the plate was cleared, or null when that is gone. */
  onProblem: (problem: string | null) => void;
}) {
  const { t } = useLingui();
  const time = useTimeText();
  const checkReason = useCheckReason();
  const coolingLook = useCoolingLook();
  const { printer } = item;
  const change = useOpenRuns().get(printer.id)?.pauseChange;
  const run = useWaitingRunList().runs.get(printer.id);
  // The objects the printer skipped during the print: parts that are rejects already.
  const skipped = Object.values(run?.excludedParts ?? {}).reduce((sum, count) => sum + count, 0);
  const loadText = useLoadText();
  const name = printer.name;
  const where = placeText(printer.place, places);
  const done = jobProgress(printer);
  const progress = done === null ? null : Math.round(done * 100);
  // The group heading names the state; a row keeps only what tells it apart.
  const muted = (text: string | null) =>
    text === null ? null : <span className="text-muted">{text}</span>;
  const details: Record<AttentionReason, () => ReactNode> = {
    check: () => muted(printer.needsCheck === null ? null : checkReason(printer.needsCheck.reason)),
    error: () => (
      <>
        <StatusMark
          icon={MisuseOutline}
          tone="text-err"
          label={t`Klipper error`}
          truncate={false}
        />
        {muted(printer.snapshot.stateMessage)}
      </>
    ),
    finished: () => (
      <>
        {muted(run?.plate?.name ?? null)}
        {skipped > 0 && (
          <StatusMark
            icon={MisuseOutline}
            tone="text-err"
            truncate={false}
            label={t({
              message: plural(skipped, {
                one: '# part skipped during the print',
                other: '# parts skipped during the print',
              }),
            })}
          />
        )}
      </>
    ),
    cooling: () => {
      const look = coolingLook(item.coolingUntil ?? now, now);
      return <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />;
    },
    runout: () => muted(progress === null ? null : t`Paused at ${progress}%`),
    filament_change: () => muted(change == null ? null : loadText(change)),
    spool_question: () => {
      const tool = printer.spoolQuestion?.tool ?? null;
      const question =
        printer.spoolQuestion?.untracked === true
          ? t`The filament ran out. Same filament loaded?`
          : t`The print went on after a runout. Spool replaced?`;
      return muted(tool === null ? question : `T${tool}: ${question}`);
    },
    empty: () => {
      const heads = item.emptyTools.map((tool) => `T${tool}`).join(', ');
      return muted(
        heads === '' || printer.empty != null
          ? t`Empty: choose a spool or say what is loaded`
          : t`${heads} empty: choose a spool or say what is loaded`,
      );
    },
    paused: () => muted(progress === null ? null : `${progress}%`),
    overrun: () => muted(time.pastEstimate(item.overrunS ?? 0)),
  };
  const detail = details[item.reason]();
  const stop = useExplainableStop(printer);
  // A plate that cools does not wait for anyone yet; the label says when it will.
  const waited =
    item.since === null || item.reason === 'cooling' ? null : -secondsUntil(item.since, now);

  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 @lg:min-h-14 @lg:flex-row @lg:items-center @lg:gap-4 @lg:py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1 @3xl:flex-row @3xl:items-center @3xl:gap-4">
        <div className="flex min-w-0 items-baseline gap-2 @3xl:w-48 @3xl:shrink-0">
          <Link
            to="/printers/$printerId"
            params={{ printerId: printer.id }}
            className="truncate font-semibold text-label text-text no-underline hover:underline"
          >
            {name}
          </Link>
          {where !== null && <span className="truncate text-meta text-muted">{where}</span>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 empty:hidden @3xl:flex-1 @3xl:empty:flex">
          {detail}
        </div>
        {waited !== null && (
          <span className="text-meta text-muted tabular-nums @3xl:w-28 @3xl:shrink-0 @3xl:text-right">
            {time.waiting(waited)}
          </span>
        )}
      </div>
      {stop !== null && (
        <ExplainStop subject={stop} printerName={name} className="w-full @lg:w-auto" />
      )}
      {item.reason === 'check' && canOperate ? (
        <Button
          variant="brass"
          isPending={pending}
          onPress={() => onCheck(printer.id)}
          aria-label={t`Mark ${name} as checked`}
          className="w-full @lg:w-auto"
        >
          <CheckmarkOutline size={16} aria-hidden="true" />
          <Trans>Mark as checked</Trans>
        </Button>
      ) : item.reason === 'spool_question' && canOperate ? (
        <SpoolQuestionButtons printer={printer} named className="w-full @lg:w-auto" />
      ) : (item.reason === 'finished' || item.reason === 'cooling') && canOperate ? (
        <ClearButton
          printer={printer}
          label={t`Mark ${name} as cleared`}
          {...(heldBy === null ? {} : { describedBy: heldBy })}
          onProblem={onProblem}
          className="w-full @lg:w-auto"
        />
      ) : (
        <Link
          to="/printers/$printerId"
          params={{ printerId: printer.id }}
          aria-label={t`Open ${name}`}
          className="-ml-3 inline-flex min-h-11 items-center gap-1 self-start rounded-control px-3 font-medium text-muted no-underline outline-brass-hi hover:text-text @lg:ml-0 @lg:self-auto"
        >
          <Trans>Open</Trans>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      )}
    </li>
  );
}

/**
 * The printers of one location that ask for a check after the manager lost sight of them, as one
 * task (load test finding 6): how many and where, their names behind a disclosure, and a walk-through
 * of the location's checks, which shows each printer's camera and its "Checked, ready to run".
 */
function SightBatchRow({ batch, now }: { batch: SightBatch; now: Date }) {
  const { t } = useLingui();
  const time = useTimeText();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const count = batch.items.length;
  const place = batch.location.name;
  const names = batch.items.map((item) => item.printer.name);
  const shown = names.slice(0, 3).join(', ');
  const more = count - 3;
  return (
    <li className="flex flex-col gap-3 border-rule border-t py-3 desk:flex-row desk:items-start desk:gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-semibold text-label">
          {t({
            message: plural(count, {
              one: `# printer in ${place} needs a check`,
              other: `# printers in ${place} need a check`,
            }),
          })}
        </span>
        <span className="text-meta text-muted">
          {batch.since !== null && (
            <>
              <Trans>
                Back in sight at <span className="mono">{time.clock(batch.since, now)}</span>
              </Trans>
              {' · '}
            </>
          )}
          {more > 0
            ? t({
                message: plural(more, { one: `${shown} and # more`, other: `${shown} and # more` }),
              })
            : shown}
        </span>
        <Button
          variant="quiet"
          className="-ml-4 self-start"
          aria-expanded={open}
          aria-controls={listId}
          onPress={() => setOpen((was) => !was)}
        >
          <ChevronRight
            size={16}
            aria-hidden="true"
            className={`transition-transform ${open ? 'rotate-90' : ''}`}
          />
          {t({ message: plural(count, { one: 'Show the printer', other: 'Show all #' }) })}
        </Button>
        <ul id={listId} hidden={!open} className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
          {open &&
            batch.items.map(({ printer }) => (
              <li key={printer.id}>
                <Link
                  to="/printers/$printerId"
                  params={{ printerId: printer.id }}
                  className="inline-flex min-h-11 items-center text-text underline decoration-control-edge underline-offset-4 hover:decoration-text"
                >
                  {printer.name}
                </Link>
              </li>
            ))}
        </ul>
      </div>
      <Link
        to="/walk"
        search={{ state: 'check', place: batch.location.id }}
        className={`${buttonClass('brass', 'md')} w-full desk:w-auto`}
      >
        <CarouselHorizontal size={16} aria-hidden="true" />
        {t({ message: plural(count, { one: 'Walk through #', other: 'Walk through #' }) })}
      </Link>
    </li>
  );
}

export interface NeedsYouProps {
  items: AttentionItem[];
  places: Place[];
  now: Date;
  /** Whether the user may confirm checks and cleared plates (`printers.operate`). */
  canOperate: boolean;
  /** The order of the groups, top to bottom; the default order without it. */
  order?: readonly AttentionGroup[] | undefined;
  /** Every printer, for the starts that wait for a confirmation. */
  printers?: PrinterView[];
}

/**
 * One group of the list: its heading (what to do, and how many), an optional action for the whole
 * group beside it, and its rows. The rows' list takes the group's name, so a screen reader hears
 * "Check, list, 2 items".
 */
function Group({
  look,
  count,
  aside,
  children,
}: {
  look: GroupLook;
  count: number;
  aside?: ReactNode;
  children: ReactNode;
}) {
  const nameId = useId();
  const Icon = look.icon;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="m-0 flex items-center gap-2 font-semibold text-label">
          <span id={nameId} className={`inline-flex items-center gap-1.5 ${look.tone}`}>
            <Icon size={16} aria-hidden="true" className="shrink-0" />
            {look.label}
          </span>
          <span className="mono font-normal text-muted">{count}</span>
        </h3>
        {aside}
      </div>
      {/* A container: a row lays out by the room the list has, so a narrow column, such as a
          kiosk's at a large size, keeps the name, the detail and the wait apart from the button. */}
      <ul aria-labelledby={nameId} className="@container m-0 list-none border-rule border-b p-0">
        {children}
      </ul>
    </div>
  );
}

/**
 * Every printer that needs a person, in groups by what a person has to do (check, clear the plate,
 * load filament, a pause, past the estimate), each printer with its one action: a check first, then
 * the plate to clear once the check is done. When to come next is the visit header above it, so
 * nothing here repeats it.
 */
export function NeedsYou({
  items,
  places,
  now,
  canOperate,
  order = ATTENTION_GROUP_ORDER,
  printers = [],
}: NeedsYouProps) {
  const { t } = useLingui();
  const awaiting = useAwaitingStarts(printers);
  const missingLinks = useMissingLinks(printers, awaiting);
  const { clear, pending } = useClearChecks();
  const [problem, setProblem] = useState<string | null>(null);
  const looks = useGroupLook();
  const checks = items.filter((item) => item.reason === 'check').map((item) => item.printer);
  const hold = useHold();
  const summary = useHoldSummary();
  const holdNoteId = useId();
  const held = items.filter(
    (item) => item.reason === 'finished' || item.reason === 'cooling',
  ).length;
  const showHold = hold !== null && canOperate && held > 0;
  const total = items.length + awaiting.length + missingLinks.length;
  const groups = attentionGroups(items, order);
  // After a location lost its network, its printers' checks are one task (load test finding 6).
  const { batches } = sightBatches(items);
  const batched = new Set(batches.flatMap((batch) => batch.items));
  // The starts to confirm come right after the plates to clear, wherever the order puts those.
  const clearAt = order.indexOf('clear');
  const confirmAt = groups.filter(({ group }) => order.indexOf(group) <= clearAt).length;
  const confirmGroup = awaiting.length > 0 && (
    <Group
      look={{ label: t`Confirm start`, icon: PlayOutline, tone: 'text-check' }}
      count={awaiting.length}
    >
      {awaiting.map((item) => (
        <ConfirmStartRow
          key={item.printer.id}
          item={item}
          places={places}
          canOperate={canOperate}
        />
      ))}
    </Group>
  );
  // Nothing on this list stands still for these yet, so they come last.
  const linksGroup = missingLinks.length > 0 && (
    <Group
      look={{
        label: t({ message: 'Link filaments', context: 'an action' }),
        icon: LinkIcon,
        tone: 'text-check',
      }}
      count={missingLinks.length}
    >
      {missingLinks.map((item) => (
        <MissingLinksRow key={item.profile.id} item={item} />
      ))}
    </Group>
  );

  return (
    <Section
      title={
        <>
          {t`Needs you`} {total > 0 && <span className="mono font-normal text-muted">{total}</span>}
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
      {total === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printer needs you right now.</Trans>
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {confirmAt === 0 && confirmGroup}
          {groups.map(({ group, items: rows }, index) => (
            <Fragment key={group}>
              <Group
                look={looks[group]}
                count={rows.length}
                aside={
                  canOperate &&
                  ((group === 'check' && checks.length >= 2 && (
                    <MarkAllChecked printers={checks} clear={clear} />
                  )) ||
                    (group === 'clear' && rows.length >= 2 && (
                      <MarkAllCleared
                        printers={rows.map((row) => row.printer)}
                        onProblem={setProblem}
                      />
                    )))
                }
              >
                {group === 'check' &&
                  batches.map((batch) => (
                    <SightBatchRow key={batch.location.id} batch={batch} now={now} />
                  ))}
                {(group === 'check' ? rows.filter((item) => !batched.has(item)) : rows).map(
                  (item) => (
                    <AttentionRow
                      key={item.printer.id}
                      item={item}
                      places={places}
                      now={now}
                      canOperate={canOperate}
                      pending={pending.has(item.printer.id)}
                      heldBy={showHold ? holdNoteId : null}
                      onCheck={(id) => {
                        setProblem(null);
                        void clear([id]).then(setProblem);
                      }}
                      onProblem={setProblem}
                    />
                  ),
                )}
              </Group>
              {index === confirmAt - 1 && confirmGroup}
            </Fragment>
          ))}
          {linksGroup}
        </div>
      )}
    </Section>
  );
}
