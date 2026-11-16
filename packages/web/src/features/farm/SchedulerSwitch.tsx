import { Automatic, Shadow } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import {
  type Decision,
  type SchedulerModeState,
  useSchedulerDecisions,
  useSchedulerMode,
  useSwitchScheduler,
} from '../scheduler/queries.ts';

type Position = 'on' | 'shadow';

/** The icon of each position, the same on the switch, the line and the printers' marks. */
export const POSITION_ICONS = { on: Automatic, shadow: Shadow } as const;

/** One start that would begin as soon as the scheduler is in Auto. */
export interface DueStart {
  printer: string;
  plate: string;
}

/**
 * The starts a switch to Auto begins at once (scheduler switch spec 5.6): decisions to start whose
 * pre-heat time has come, without likely ones and without those that wait for a person to confirm.
 * It tells the person what to expect; the decision run after the switch decides what really starts.
 */
export function dueStarts(
  decisions: readonly Decision[],
  printers: readonly PrinterView[],
  now: Date,
): DueStart[] {
  return decisions.flatMap((decision) => {
    const start = decision.start;
    if (decision.likely || decision.kind !== 'start' || start == null) return [];
    if (Date.parse(start.plate.heatAt) > now.getTime()) return [];
    if (start.awaitsConfirmation && start.confirmation === null) return [];
    const printer = printers.find((candidate) => candidate.id === decision.printerId);
    if (printer === undefined) return [];
    return [{ printer: printer.name, plate: start.plate.plateName ?? '' }];
  });
}

/** "since 19:30, tiger", or "since 24 Oct 08:05, tiger" for a change made on another day. */
function useSinceText(): (state: SchedulerModeState) => string | null {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow();
  return (state) => {
    if (state.changedAt === null || state.changedBy === null) return null;
    const at = new Date(state.changedAt);
    const when =
      dates.day(at) === dates.day(now)
        ? dates.time(at)
        : dates.format(at, {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
          });
    const by = state.changedBy;
    return t`since ${when}, ${by}`;
  };
}

/**
 * The scheduler switch of the farm page (scheduler switch spec, section 5): Auto or Shadow, with who
 * switched and when. Shadow takes effect on the press; Auto asks first and names the starts that are
 * due. Without `scheduler.mode`, and on a kiosk, it is a line that only shows the mode. With the
 * scheduler off, or its mode unknown, it shows nothing.
 */
export function SchedulerSwitch({
  align = 'end',
}: {
  /** Where the line and the switch stand on a computer: at the right of a header, or at the left. */
  align?: 'end' | 'start';
}) {
  const { t } = useLingui();
  const me = useMe().data;
  const canSwitch = me != null && can(me, 'scheduler.mode');
  const state = useSchedulerMode().data;
  const since = useSinceText();
  const switching = useSwitchScheduler();
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const names: Record<Position, string> = { on: t`Auto`, shadow: t`Shadow` };

  if (state === undefined || state.mode === 'off') return null;
  const mode = state.mode;
  const caption = since(state);
  const meaning = mode === 'shadow' ? t`The farm suggests plates and starts none.` : null;

  if (!canSwitch) {
    const Icon = POSITION_ICONS[mode];
    const name = names[mode];
    return (
      <div
        className={`flex flex-col items-start gap-0.5 ${align === 'end' ? 'desk:items-end' : ''}`}
      >
        <p className="m-0 inline-flex items-center gap-1.5 font-medium">
          <Icon size={16} aria-hidden="true" />
          {t`Scheduler: ${name}`}
        </p>
        {caption !== null && <p className="m-0 text-meta text-muted">{caption}</p>}
      </div>
    );
  }

  async function switchTo(position: Position): Promise<string | null> {
    setRefused(null);
    try {
      await switching.mutateAsync(position);
      return null;
    } catch (error) {
      const reason = error instanceof Error ? error.message : '';
      return reason === '' ? t`The scheduler was not switched.` : reason;
    }
  }

  const shown = switching.isPending ? (switching.variables ?? mode) : mode;
  return (
    <div className="flex w-full flex-col items-start gap-1 desk:w-auto desk:items-end">
      {/*
        The word stays small beside the segments, as on the drawn header, rather than a field's
        heading; the group keeps it as its name.
      */}
      <div className="flex w-full flex-col items-start gap-1.5 desk:w-auto desk:flex-row desk:items-center desk:gap-2">
        <span aria-hidden="true" className="font-medium">
          {t`Scheduler`}
        </span>
        <SegmentedControl<Position>
          fill
          labelHidden
          label={t`Scheduler`}
          value={shown}
          isDisabled={switching.isPending}
          onChange={(next) => {
            if (next === mode) return;
            if (next === 'on') {
              setAsking(true);
              return;
            }
            void switchTo(next).then((problem) => setRefused(problem));
          }}
          options={[
            { id: 'on', label: names.on, icon: POSITION_ICONS.on },
            { id: 'shadow', label: names.shadow, icon: POSITION_ICONS.shadow },
          ]}
        />
      </div>
      {caption !== null && (
        <p className="m-0 text-meta text-muted">
          <span>{caption}</span>
          {meaning !== null && <span className="desk:hidden"> · {meaning}</span>}
        </p>
      )}
      {refused !== null && (
        <Alert tone="error" className="max-w-prose">
          {refused}
        </Alert>
      )}
      <AutoConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => switchTo('on')}
      />
    </div>
  );
}

export interface AutoConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** Switches; resolves to a message when it failed, null when done. */
  onConfirm: () => Promise<string | null>;
}

/**
 * "Switch the scheduler to Auto?" with the starts that begin at once (scheduler switch spec 5.6), for
 * the switch on the farm page and the mode in the farm settings.
 */
export function AutoConfirmDialog({ isOpen, onClose, onConfirm }: AutoConfirmDialogProps) {
  const { t } = useLingui();
  const api = useApi();
  const decisions = useSchedulerDecisions().data;
  const printers = useQuery({ ...printersQuery(api), enabled: isOpen }).data ?? [];
  const now = useNow();
  const due = isOpen ? dueStarts(decisions?.decisions ?? [], printers, now) : [];
  return (
    <ConfirmDialog
      title={t`Switch the scheduler to Auto?`}
      isOpen={isOpen}
      onClose={onClose}
      tone="brass"
      confirmIcon={Automatic}
      confirmLabel={t`Switch to Auto`}
      onConfirm={onConfirm}
    >
      <p className="m-0">
        <Trans>
          The farm will heat beds and start the next plate by itself on every printer in Auto.
        </Trans>
      </p>
      {due.length === 0 ? (
        <p className="mt-3 mb-0">
          <Trans>Nothing is due to start right now.</Trans>
        </p>
      ) : (
        <>
          <p className="mt-3 mb-1">
            <Trans>Starts at once:</Trans>
          </p>
          <ul className="m-0 flex flex-col gap-1 pl-5 text-text">
            {due.map((start) => (
              <li key={`${start.printer}/${start.plate}`}>
                {start.printer}: {start.plate}
              </li>
            ))}
          </ul>
        </>
      )}
    </ConfirmDialog>
  );
}
