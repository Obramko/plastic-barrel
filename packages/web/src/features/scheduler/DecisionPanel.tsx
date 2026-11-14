import {
  ArrowUp,
  CheckmarkOutline,
  CircleDash,
  EventSchedule,
  Locked,
  Play,
  Renew,
  View,
  WarningAlt,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { errorMessage, type PrinterView, useApi } from '../../app/api.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY, VISIT_KEY } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { PlatePicture } from '../printing/PlatePicker.tsx';
import {
  Forecast,
  useAt,
  useConfirmationLines,
  useLeadOrderName,
  usePlateName,
  useServedText,
  useSpan,
  useStretchText,
} from './decisionText.tsx';
import {
  type Candidate,
  type Decision,
  SCHEDULER_DECISIONS_KEY,
  type StartDecision,
  schedulerDecisionsQuery,
} from './queries.ts';
import { StartConfirmation } from './StartConfirmation.tsx';

/** A plate to start by hand through the start dialog. */
export interface HandStart {
  versionId: string;
  orderId: string;
}

export interface DecisionPanelProps {
  printer: PrinterView;
  /** Leads to the plate choice by hand: "Another plate…". */
  onAnother: () => void;
  /** Opens the start by hand of a compared plate: the rows' Print in shadow mode. */
  onStartByHand: (plate: HandStart) => void;
}

/** What the person may do from the panel. */
interface Rights {
  operate: boolean;
  print: boolean;
}

/** Why a ready printer gets no plate, in words. */
function useWaitText(): (wait: NonNullable<Decision['wait']>) => string {
  const { t } = useLingui();
  const stretchText = useStretchText();
  return (wait) => {
    switch (wait.reason) {
      case 'no_queue':
        return t`no queue serves this printer`;
      case 'no_filament':
        return t`no filament loaded`;
      case 'no_matching_plate':
        return t`no plate matches its tags, loaded filament and queues`;
      case 'no_matching_colour':
        return t`no loaded filament matches the orders’ colours`;
      case 'starts_by_hand_only':
        return t`the plates that would serve start by hand only`;
      case 'no_demand':
        return t`no open order needs a plate`;
      case 'over_power_capacity':
        return t`its start draws more than its power source can take`;
      case 'print_block':
        return stretchText(wait.stretch);
      case 'guard_vetoed':
        return t`a guard refused every plate`;
      case 'cancelled_by_person':
        return t`someone skipped its next plate`;
      case 'start_failed':
        return t`its last start failed`;
      case 'better_plate_available':
        return t`a better plate is available`;
      default:
        return wait.reason;
    }
  };
}

/** The rule that chose the plate and what limited it, as short lines under the table. */
function useRuleLines(): (start: StartDecision, awaits: boolean) => string[] {
  const { t } = useLingui();
  const span = useSpan();
  const at = useAt();
  const confirmationLines = useConfirmationLines();
  return (start, awaits) => {
    const lines: string[] = [];
    const threshold = Number.isFinite(start.thresholdS) ? span(start.thresholdS) : null;
    switch (start.rule) {
      case 'only_option':
        lines.push(t`The only plate that fits.`);
        break;
      case 'priority':
        lines.push(t`The highest priority of the plates that fit.`);
        break;
      case 'idle_swap':
        lines.push(
          threshold === null
            ? t`A lower priority goes first: it saves idle time.`
            : t`A lower priority goes first: it saves more idle time than the threshold of ${threshold}.`,
        );
        break;
      case 'free_swap':
        lines.push(
          t`A lower priority goes first to avoid idle time: the plate it passes over is cleared in the same visit anyway.`,
        );
        break;
      case 'deadline':
        lines.push(t`An order that misses its deadline otherwise goes first.`);
        break;
      case 'free_time':
        lines.push(t`Someone on site has time, so a plate that needs more care goes first.`);
        break;
      case 'kept_reservation':
        lines.push(t`The reserved plate stays: no other saves enough idle time to replace it.`);
        break;
      case 'frozen':
        if (start.confirmation !== null) {
          const time = at(start.confirmation.confirmedAt);
          const who = start.confirmation.confirmedBy;
          lines.push(
            who === null
              ? t`Confirmed at the printer at ${time}, so the plate stays.`
              : t`${who} confirmed this plate at ${time}, so it stays.`,
          );
        }
        break;
      default:
        break;
    }
    if (start.measurementFirst !== null) {
      const from = at(start.measurementFirst.at);
      const to = at(start.measurementFirst.endsAt);
      lines.push(t`The bed is measured first, from ${from} to ${to}.`);
    }
    if (awaits) lines.push(...confirmationLines(start));
    if (start.powerWaitS > 0) {
      const wait = span(start.powerWaitS);
      lines.push(t`Pre-heat waits ${wait} for a power slot.`);
    }
    return lines;
  };
}

/** The chosen plate: its name, the orders it serves, its forecast and what likely follows. */
function ChosenPlate({ start }: { start: StartDecision }) {
  const served = useServedText();
  const plateName = usePlateName();
  const at = useAt();
  const span = useSpan();
  const { plate, followUp } = start;
  const follow = followUp === null ? null : plateName(followUp.plateName);
  const end = followUp === null ? '' : at(followUp.endsAt);
  const idle = followUp === null ? '' : span(followUp.idleS);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold">{plateName(plate.plateName)}</span>
        <span className="text-muted">{served(plate)}</span>
      </div>
      <Forecast plate={plate} />
      {follow !== null && (
        <p className="m-0 text-muted">
          <Trans>
            Then likely <span className="text-text">{follow}</span> until{' '}
            <span className="mono">{end}</span>, idle {idle}
          </Trans>
        </p>
      )}
    </div>
  );
}

/** A reserved plate the scheduler replaced, on its own line above the comparison. */
function ReplaceLine({ start }: { start: StartDecision }) {
  const { t } = useLingui();
  if (start.replaces === null) return null;
  const { plateId } = start.replaces;
  const name =
    start.passedOver.find((entry) => entry.plate.plateId === plateId)?.plate.plateName ??
    start.skipped.find((entry) => entry.plateId === plateId)?.plateName ??
    (start.followUp?.plateId === plateId ? start.followUp.plateName : null);
  return (
    <StatusMark
      icon={Renew}
      tone="text-text"
      label={name === null ? t`Plate replaced` : t`Plate replaced: it was ${name}`}
      truncate={false}
    />
  );
}

/** Orders at risk among the plates passed over, each with why the chosen plate still goes first. */
function RiskLines({ start }: { start: StartDecision }) {
  const { t } = useLingui();
  const span = useSpan();
  const plateName = usePlateName();
  const orderName = useLeadOrderName();
  const threshold = Number.isFinite(start.thresholdS) ? span(start.thresholdS) : null;
  const risks = start.passedOver.filter((entry) => entry.plate.deadlineAtRisk);
  if (risks.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {risks.map(({ plate, reason, savedS }) => {
        const order = orderName(plate);
        const name = plateName(plate.plateName);
        const idle = span(plate.idleS);
        const saved = span(savedS);
        const why =
          reason === 'runout_unattended'
            ? t`The plate for it, ${name}, would run out of filament with nobody there.`
            : reason === 'hassle_busy'
              ? t`The plate for it, ${name}, needs more care than anyone on site has time for.`
              : savedS <= 0
                ? t`The plate for it, ${name}, would stand idle ${idle}.`
                : threshold === null
                  ? t`The plate for it, ${name}, would stand idle ${idle}; this one saves ${saved}, so it goes first.`
                  : t`The plate for it, ${name}, would stand idle ${idle}; this one saves ${saved}, more than the threshold of ${threshold}, so it goes first.`;
        return (
          <div key={plate.plateId} className="flex flex-col gap-0.5">
            <StatusMark
              icon={WarningAlt}
              tone="text-check"
              label={
                order === null
                  ? t`An order misses its deadline`
                  : t`The order ${order} misses its deadline`
              }
              truncate={false}
            />
            <p className="m-0 max-w-prose text-muted">{why}</p>
          </div>
        );
      })}
    </div>
  );
}

/** The better plate a run found after a confirmation froze this one (H12). */
function BetterPlate({ plate, savedS }: { plate: Candidate; savedS: number }) {
  const plateName = usePlateName();
  const span = useSpan();
  const name = plateName(plate.plateName);
  const less = span(-savedS);
  return (
    <Alert tone="info">
      <div className="flex flex-col gap-1">
        <span className="font-semibold">
          <Trans>A better plate turned up: {name}</Trans>
        </span>
        <span>
          <Trans>
            With it the printer <strong className="font-semibold">stands idle {less} less</strong>.
            The scheduler does not replace a confirmed plate by itself: to switch, press Print in
            its row.
          </Trans>
        </span>
      </div>
    </Alert>
  );
}

interface Row {
  plate: Candidate;
  chosen: boolean;
  /** Idle time the chosen plate saves against this one; null on the chosen row. */
  savedS: number | null;
  better: boolean;
}

const CELL = 'py-2 desk:px-3 desk:first:pl-0 desk:last:pr-0';

/** Every plate the scheduler compared, the chosen one first, then those left out for a block. */
function CandidateTable({
  rows,
  start,
  action,
}: {
  rows: Row[];
  start: StartDecision;
  action: (row: Row) => ReactNode;
}) {
  const { t } = useLingui();
  const at = useAt();
  const span = useSpan();
  const served = useServedText();
  const plateName = usePlateName();
  const stretchText = useStretchText();
  const block = stretchText(start.stretch);
  return (
    <div className="flex flex-col gap-3">
      <h3 className="m-0 font-semibold">{t`Plates compared`}</h3>
      <table className="w-full border-collapse text-left">
        <thead className="hidden desk:table-header-group">
          <tr className="text-meta text-muted">
            <th className={`${CELL} font-medium`}>{t`Plate`}</th>
            <th className={`${CELL} text-right font-medium`}>
              {t({ message: 'Ends', context: 'a plate forecast' })}
            </th>
            <th className={`${CELL} text-right font-medium`}>
              {t({ message: 'Cleared', context: 'a plate forecast' })}
            </th>
            <th className={`${CELL} text-right font-medium`}>
              {t({ message: 'Idle', context: 'a plate forecast' })}
            </th>
            <th className={`${CELL} font-medium`}>{t`Then likely`}</th>
            <th className={`${CELL} text-right font-medium`}>{t`Chosen saves`}</th>
            <th className={`${CELL} font-medium`}>
              <span className="sr-only">
                {t({ message: 'Start', context: 'a table column of buttons' })}
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { plate, chosen, savedS, better } = row;
            const follow = chosen ? start.followUp : null;
            const until = follow === null ? '' : at(follow.endsAt);
            return (
              <tr
                key={plate.plateId}
                className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-rule border-t py-2 desk:table-row desk:py-0 ${better ? 'bg-brass-tint' : ''}`}
              >
                <td className={`${CELL} col-span-2 align-top`}>
                  <div className="flex items-start gap-3">
                    <PlatePicture url={plate.thumbnailUrl} />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-x-2">
                        <span className="font-medium">{plateName(plate.plateName)}</span>
                        {chosen && (
                          <StatusMark
                            icon={CheckmarkOutline}
                            tone="text-brass-hi"
                            label={t`Chosen`}
                            truncate={false}
                            className="text-meta"
                          />
                        )}
                        {better && (
                          <StatusMark
                            icon={ArrowUp}
                            tone="text-brass-hi"
                            label={t`Better`}
                            truncate={false}
                            className="text-meta"
                          />
                        )}
                      </span>
                      <span className="text-meta text-muted">{served(plate)}</span>
                    </div>
                  </div>
                </td>
                <td className={`${CELL} mono align-top text-muted desk:text-right desk:text-text`}>
                  <span className="font-sans desk:hidden">{t`ends`} </span>
                  {at(plate.endsAt)}
                </td>
                <td className={`${CELL} mono align-top text-right text-muted desk:text-text`}>
                  <span className="font-sans desk:hidden">{t`cleared`} </span>
                  {plate.clearAt === null ? '—' : at(plate.clearAt)}
                </td>
                <td className={`${CELL} mono align-top text-muted desk:text-right desk:text-text`}>
                  <span className="font-sans desk:hidden">{t`idle`} </span>
                  {span(plate.idleS)}
                </td>
                <td className={`${CELL} align-top text-right text-muted desk:text-left`}>
                  {follow === null ? (
                    '—'
                  ) : (
                    <>
                      {plateName(follow.plateName)}{' '}
                      <span className="mono">{t`until ${until}`}</span>
                    </>
                  )}
                </td>
                <td className={`${CELL} mono col-span-2 align-top desk:text-right`}>
                  {savedS === null ? (
                    <span className="hidden text-muted desk:inline">—</span>
                  ) : savedS >= 0 ? (
                    <span>
                      <span className="font-sans text-muted desk:hidden">
                        {t`the chosen one saves`}{' '}
                      </span>
                      {span(savedS)}
                    </span>
                  ) : (
                    <span>
                      <span className="font-sans text-muted desk:hidden">
                        {t`this one would idle less by`}{' '}
                      </span>
                      <span className="desk:hidden">{span(-savedS)}</span>
                      <span className="hidden desk:inline">−{span(-savedS)}</span>
                    </span>
                  )}
                </td>
                <td className={`${CELL} col-span-2 align-top desk:w-px desk:text-right`}>
                  {action(row)}
                </td>
              </tr>
            );
          })}
          {start.skipped.map((left) => (
            <tr
              key={left.plateId}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-rule border-t py-2 text-muted desk:table-row desk:py-0"
            >
              <td className={`${CELL} col-span-2 align-top`}>
                <div className="flex items-center gap-3">
                  <span className="opacity-50">
                    <PlatePicture url={null} />
                  </span>
                  {plateName(left.plateName)}
                </div>
              </td>
              <td className={`${CELL} mono align-top desk:text-right`}>
                <span className="font-sans desk:hidden">{t`would end`} </span>
                {at(left.endsAt)}
              </td>
              <td className={`${CELL} hidden align-top desk:table-cell desk:text-right`}>—</td>
              <td className={`${CELL} hidden align-top desk:table-cell desk:text-right`}>—</td>
              <td className={`${CELL} hidden align-top desk:table-cell`}>—</td>
              <td className={`${CELL} col-span-2 align-top desk:text-right`}>
                <StatusMark icon={Locked} tone="text-muted" label={block} truncate={false} />
              </td>
              <td className={`${CELL} hidden align-top desk:table-cell`} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A start the scheduler decided or expects, with the plates it compared. */
function StartPanel({
  printer,
  decision,
  start,
  rights,
  onStartByHand,
}: {
  printer: PrinterView;
  decision: Decision;
  start: StartDecision;
  rights: Rights;
  onStartByHand: (plate: HandStart) => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const at = useAt();
  const ruleLines = useRuleLines();
  const plateName = usePlateName();
  const [confirming, setConfirming] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shadow = decision.mode === 'shadow';
  const awaits =
    start.awaitsConfirmation && start.confirmation === null && !decision.likely && !shadow;
  // A confirmation froze the plate: the passed-over plate that saves the most is the better one.
  const better = start.frozen
    ? start.passedOver
        .filter((entry) => entry.savedS < 0)
        .reduce<StartDecision['passedOver'][number] | null>(
          (best, entry) => (best === null || entry.savedS < best.savedS ? entry : best),
          null,
        )
    : null;
  const rows: Row[] = [
    { plate: start.plate, chosen: true, savedS: null, better: false },
    ...start.passedOver.map((entry) => ({
      plate: entry.plate,
      chosen: false,
      savedS: entry.savedS,
      better: entry === better,
    })),
  ];
  const lines = better === null ? ruleLines(start, awaits) : [];

  async function switchTo(plateId: string) {
    setSwitching(plateId);
    setProblem(null);
    try {
      const { data, error } = await api.PUT('/api/printers/{id}/next-plate', {
        params: { path: { id: printer.id } },
        body: { plateId },
      });
      if (data === undefined) {
        setProblem(errorMessage(error) ?? t`The scheduler did not take that plate.`);
        return;
      }
      void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setSwitching(null);
    }
  }

  function action({ plate, chosen, better }: Row): ReactNode {
    const name = plateName(plate.plateName);
    if (chosen && start.confirmation !== null) {
      const time = at(start.confirmation.confirmedAt);
      const who = start.confirmation.confirmedBy;
      return (
        <span className="text-muted">
          {who === null ? t`confirmed at ${time} at the printer` : t`confirmed at ${time}, ${who}`}
        </span>
      );
    }
    if (decision.likely) {
      if (chosen) return <span className="whitespace-nowrap text-muted">{t`goes next`}</span>;
      // A plate scheduled now stays the printer's next one through the clear (Task 7.6a).
      if (shadow || !rights.operate) return null;
      return (
        <Button
          variant="plain"
          aria-label={t`Schedule ${name}`}
          isPending={switching === plate.plateId}
          isDisabled={switching !== null && switching !== plate.plateId}
          onPress={() => void switchTo(plate.plateId)}
          className="w-full desk:w-auto"
        >
          <EventSchedule size={16} aria-hidden="true" />
          {t({ message: 'Schedule', context: 'a button that sets a printer’s next plate' })}
        </Button>
      );
    }
    if (!shadow) {
      if (chosen)
        return awaits ? null : (
          <span className="whitespace-nowrap text-muted">{t`starts by itself`}</span>
        );
      if (!rights.operate) return null;
      return (
        <Button
          variant={better ? 'brass' : 'plain'}
          aria-label={t`Print ${name}`}
          isPending={switching === plate.plateId}
          isDisabled={switching !== null && switching !== plate.plateId}
          onPress={() => void switchTo(plate.plateId)}
          className="w-full desk:w-auto"
        >
          <Play size={16} aria-hidden="true" />
          {t`Print`}
        </Button>
      );
    }
    const { versionId } = plate;
    if (!rights.print || versionId === null) return null;
    return (
      <Button
        variant={chosen ? 'brass' : 'plain'}
        aria-label={t`Print ${name}`}
        onPress={() => onStartByHand({ versionId, orderId: plate.orderId })}
        className="w-full desk:w-auto"
      >
        <Play size={16} aria-hidden="true" />
        {t`Print`}
      </Button>
    );
  }

  return (
    <>
      {awaits && (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <StatusMark
            icon={WarningAlt}
            tone="text-check"
            label={t`Waits for a start confirmation`}
            truncate={false}
          />
          {rights.operate && (
            <Button
              variant="brass"
              onPress={() => setConfirming(true)}
              className="w-full desk:w-auto"
            >
              {t`Confirm start`}
            </Button>
          )}
        </div>
      )}
      {better !== null && <BetterPlate plate={better.plate} savedS={better.savedS} />}
      <ChosenPlate start={start} />
      {decision.likely && (
        <p className="m-0 max-w-prose text-muted">
          {t`The scheduler decides when the current plate is cleared; until then the choice can change.`}
        </p>
      )}
      <ReplaceLine start={start} />
      <RiskLines start={start} />
      {(start.passedOver.length > 0 || start.skipped.length > 0) && (
        <CandidateTable rows={rows} start={start} action={action} />
      )}
      {problem !== null && <Alert tone="error">{problem}</Alert>}
      {lines.length > 0 && (
        <ul className="m-0 flex max-w-prose list-none flex-col gap-1.5 p-0 text-muted">
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {confirming && (
        <StartConfirmation
          printerId={printer.id}
          printerName={printer.name}
          start={start}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}

/** "Do not print": the printer goes to manual mode, as the header's mode switch does. */
function useManualMode(printer: PrinterView) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function toManual() {
    setPending(true);
    setProblem(null);
    try {
      const { data, error } = await api.PUT('/api/printers/{id}/mode', {
        params: { path: { id: printer.id } },
        body: { mode: 'manual' },
      });
      if (data === undefined) {
        setProblem(errorMessage(error) ?? t`The server did not change the mode.`);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
      void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
      void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
    } catch {
      setProblem(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setPending(false);
    }
  }
  return { toManual, pending, problem };
}

/**
 * "Next plate" on the printer's Print tab: the scheduler's decision for the printer and why, with
 * the plates it compared. Nothing while the scheduler is off or has no decision for the printer.
 */
export function DecisionPanel({ printer, onAnother, onStartByHand }: DecisionPanelProps) {
  const { t } = useLingui();
  const api = useApi();
  const me = useMe().data;
  const canView = me != null && can(me, 'printers.view');
  const rights: Rights = {
    operate: me != null && can(me, 'printers.operate'),
    print: me != null && can(me, 'prints.start'),
  };
  const answer = useQuery({ ...schedulerDecisionsQuery(api), enabled: canView });
  const manual = useManualMode(printer);
  const waitText = useWaitText();
  const at = useAt();

  if (answer.isError) {
    return (
      <Section title={t`Next plate`} divider={false}>
        <p role="alert" className="m-0 text-muted">
          {t`Could not load the scheduler’s decision.`}
        </p>
      </Section>
    );
  }
  const decision =
    answer.data?.mode === 'off'
      ? undefined
      : answer.data?.decisions.find((entry) => entry.printerId === printer.id);
  if (decision === undefined) return null;
  const measureFrom = decision.measure === null ? '' : at(decision.measure.at);
  const measureTo = decision.measure === null ? '' : at(decision.measure.endsAt);

  const title = decision.likely ? t`Next plate, likely` : t`Next plate`;
  const aside =
    decision.mode === 'shadow' ? (
      <StatusMark
        icon={View}
        tone="text-muted"
        label={t`Shadow mode: starts nothing`}
        truncate={false}
      />
    ) : decision.start !== null ? (
      <div className="flex flex-wrap gap-2">
        {rights.print && (
          <Button variant="plain" onPress={onAnother}>
            {t`Another plate…`}
          </Button>
        )}
        {rights.operate && (
          <Button variant="quiet" isPending={manual.pending} onPress={() => void manual.toManual()}>
            {decision.likely ? t`Plan nothing` : t`Do not print`}
          </Button>
        )}
      </div>
    ) : null;

  return (
    <Section title={title} aside={aside} divider={false}>
      {manual.problem !== null && <Alert tone="error">{manual.problem}</Alert>}
      {decision.start !== null && (
        <StartPanel
          printer={printer}
          decision={decision}
          start={decision.start}
          rights={rights}
          onStartByHand={onStartByHand}
        />
      )}
      {decision.wait !== null && (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 inline-flex flex-wrap items-baseline gap-x-1.5">
            <StatusMark icon={CircleDash} tone="text-muted" label={t`Waits:`} truncate={false} />{' '}
            <span>{waitText(decision.wait)}</span>
          </p>
          {decision.wait.text !== null && (
            <p className="m-0 max-w-prose text-muted">{decision.wait.text}</p>
          )}
        </div>
      )}
      {decision.measure !== null && (
        <p className="m-0">{t`Measures its bed from ${measureFrom} to ${measureTo}.`}</p>
      )}
    </Section>
  );
}
