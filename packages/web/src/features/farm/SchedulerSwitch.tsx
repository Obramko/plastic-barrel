import { Play, Power } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { nextRowQuery } from '../queues/queries.ts';
import { useQueueName } from '../queues/queueText.ts';
import { usePlateName } from '../scheduler/decisionText.tsx';
import {
  type SchedulerModeState,
  useSchedulerMode,
  useSchedulers,
  useSwitchScheduler,
} from '../scheduler/queries.ts';

type Position = SchedulerModeState['mode'];

/** The icon of each position, on the switch and on its line. */
export const POSITION_ICONS = { off: Power, on: Play } as const;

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
 * The auto starts switch of the farm page (rethink spec 11.6c, 14.4): Off or On, with who switched
 * and when. Off takes effect on the press; On asks first and names what starts at once (owner, 24
 * November). Without `scheduler.mode`, and on a kiosk, it is a line while auto starts are on and
 * nothing while they are off.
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
  const names: Record<Position, string> = { off: t`Off`, on: t`On` };

  if (state === undefined) return null;
  const mode = state.mode;
  const caption = since(state);
  const meaning =
    mode === 'on' ? t`printers in auto take plates from their queues` : t`nothing starts by itself`;

  if (!canSwitch) {
    if (mode === 'off') return null;
    return (
      <div
        className={`flex flex-col items-start gap-0.5 ${align === 'end' ? 'desk:items-end' : ''}`}
      >
        <p className="m-0 inline-flex items-center gap-1.5 font-medium">
          <Play size={16} aria-hidden="true" />
          {t`Auto starts: on`}
        </p>
        {caption !== null && <p className="m-0 text-meta text-muted">{caption}</p>}
        <OutsideWaiting />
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
      return reason === '' ? t`Auto starts were not switched.` : reason;
    }
  }

  const shown = switching.isPending ? (switching.variables ?? mode) : mode;
  return (
    <div className="flex w-full flex-col items-start gap-1 desk:w-auto desk:items-end">
      <div className="flex w-full flex-col items-start gap-1.5 desk:w-auto desk:flex-row desk:items-center desk:gap-2">
        <span aria-hidden="true" className="font-medium">
          {t`Auto starts`}
        </span>
        <SegmentedControl<Position>
          fill
          labelHidden
          label={t`Auto starts`}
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
            { id: 'off', label: names.off, icon: POSITION_ICONS.off },
            { id: 'on', label: names.on, icon: POSITION_ICONS.on },
          ]}
        />
      </div>
      <p className="m-0 text-meta text-muted">
        {caption === null ? meaning : `${caption} · ${meaning}`}
      </p>
      {mode === 'on' && <OutsideWaiting />}
      {refused !== null && (
        <Alert tone="error" className="max-w-prose">
          {refused}
        </Alert>
      )}
      {asking && (
        <AutoStartsDialog onClose={() => setAsking(false)} onConfirm={() => switchTo('on')} />
      )}
    </div>
  );
}

/**
 * "Auto starts: on · since 09:30, whiskers" on one line, for a narrow strip such as a kiosk's top
 * strip. Nothing while auto starts are off, as on a screen that cannot switch them.
 */
export function AutoStartsLine() {
  const { t } = useLingui();
  const state = useSchedulerMode().data;
  const since = useSinceText();
  if (state === undefined || state.mode === 'off') return null;
  const caption = since(state);
  return (
    <p className="m-0 inline-flex min-w-0 items-center gap-1.5 font-medium">
      <Play size={16} aria-hidden="true" className="shrink-0" />
      <span className="shrink-0">{t`Auto starts: on`}</span>
      {caption !== null && (
        <span className="truncate font-normal text-meta text-muted">· {caption}</span>
      )}
    </p>
  );
}

/**
 * "Longest plate first has not answered for Whiskers since 21:00" (rethink spec 11.6d): the printers
 * an outside scheduler keeps waiting, so a person can give its queues to another scheduler.
 */
export function OutsideWaiting() {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const schedulers = useSchedulers().data ?? [];
  const printers = useQuery(printersQuery(api)).data ?? [];
  const waiting = schedulers.filter(
    (scheduler) => scheduler.waitingSince !== null && scheduler.waitingPrinterIds.length > 0,
  );
  if (waiting.length === 0) return null;
  return (
    <>
      {waiting.map((scheduler) => {
        const names = scheduler.waitingPrinterIds
          .map((id) => printers.find((printer) => printer.id === id)?.name ?? id)
          .join(', ');
        const since = dates.time(new Date(scheduler.waitingSince ?? ''));
        const name = scheduler.name;
        return (
          <Alert key={scheduler.id} tone="warning" className="max-w-prose">
            {t`${name} has not answered for ${names} since ${since}. They wait until it answers or their queues get another scheduler.`}
          </Alert>
        );
      })}
    </>
  );
}

/** A printer auto starts would start at once: free, cleared and in auto. */
function startsAtOnce(printer: PrinterView): boolean {
  return printer.mode === 'auto' && printer.state === 'idle' && printer.needsCheck === null;
}

/**
 * "Turn auto starts on?" (owner, 24 November): what each free printer in auto would start at
 * once, the same decision the start dialog shows, and the printers in manual it leaves alone.
 */
export function AutoStartsDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  /** Switches; resolves to a message when it failed, null when done. */
  onConfirm: () => Promise<string | null>;
}) {
  const { t } = useLingui();
  const api = useApi();
  const plateName = usePlateName();
  const queueName = useQueueName();
  const printers = useQuery(printersQuery(api)).data ?? [];
  const free = printers.filter(startsAtOnce);
  const manual = printers.filter((printer) => printer.mode === 'manual').map((p) => p.name);
  const next = useQueries({
    queries: free.map((printer) => nextRowQuery(api, printer.id, true)),
  });
  const starts = free.flatMap((printer, index) => {
    const start = next[index]?.data?.decision?.start ?? null;
    if (start === null) return [];
    const plate = plateName(start.plateName);
    const queue = queueName(start.queue);
    return [{ printer: printer.name, text: t`${plate} from ${queue}` }];
  });
  const loading = next.some((query) => query.isPending);
  const names = manual.join(', ');
  return (
    <ConfirmDialog
      title={t`Turn auto starts on?`}
      isOpen
      onClose={onClose}
      tone="brass"
      confirmIcon={Play}
      confirmLabel={t`Turn on`}
      onConfirm={onConfirm}
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          <Trans>
            Printers in auto will start plates from their queues by themselves, as they are cleared.
          </Trans>
        </p>
        {loading ? (
          <p role="status" className="m-0">
            <Trans>Reading what would start…</Trans>
          </p>
        ) : starts.length === 0 ? (
          <p className="m-0">
            <Trans>Nothing starts right away.</Trans>
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="m-0 font-medium text-text">
              <Trans>These start right away:</Trans>
            </p>
            <ul className="m-0 flex flex-col gap-1 pl-5">
              {starts.map((start) => (
                <li key={start.printer}>
                  {start.printer}: {start.text}
                </li>
              ))}
            </ul>
          </div>
        )}
        {manual.length > 0 && (
          <p className="m-0">{t`In manual, nothing starts by itself: ${names}.`}</p>
        )}
      </div>
    </ConfirmDialog>
  );
}
