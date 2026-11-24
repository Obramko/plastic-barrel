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
  useSwitchScheduler,
} from '../scheduler/queries.ts';

type Position = SchedulerModeState['mode'];

/** The icon of each position, on the switch and on its line. */
export const POSITION_ICONS = { off: Power, player: Play } as const;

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
 * The scheduler switch of the farm page (rethink spec 11.4, 14.4): Off or Simple player, with who
 * switched and when. Off takes effect on the press; the simple player asks first and names what
 * starts at once (owner, 24 November). Without `scheduler.mode`, and on a kiosk, it is a line that
 * shows the player while it runs and nothing while the scheduler is off.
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
  const names: Record<Position, string> = { off: t`Off`, player: t`Simple player` };

  if (state === undefined) return null;
  const mode = state.mode;
  const caption = since(state);
  const meaning =
    mode === 'player'
      ? t`printers in auto take plates from their queues`
      : t`nothing starts by itself`;

  if (!canSwitch) {
    if (mode === 'off') return null;
    const name = names[mode];
    return (
      <div
        className={`flex flex-col items-start gap-0.5 ${align === 'end' ? 'desk:items-end' : ''}`}
      >
        <p className="m-0 inline-flex items-center gap-1.5 font-medium">
          <Play size={16} aria-hidden="true" />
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
            if (next === 'player') {
              setAsking(true);
              return;
            }
            void switchTo(next).then((problem) => setRefused(problem));
          }}
          options={[
            { id: 'off', label: names.off, icon: POSITION_ICONS.off },
            { id: 'player', label: names.player, icon: POSITION_ICONS.player },
          ]}
        />
      </div>
      <p className="m-0 text-meta text-muted">
        {caption === null ? meaning : `${caption} · ${meaning}`}
      </p>
      {refused !== null && (
        <Alert tone="error" className="max-w-prose">
          {refused}
        </Alert>
      )}
      {asking && (
        <PlayerConfirmDialog
          onClose={() => setAsking(false)}
          onConfirm={() => switchTo('player')}
        />
      )}
    </div>
  );
}

/** A printer the player would start at once: free, cleared and in auto. */
function startsAtOnce(printer: PrinterView): boolean {
  return printer.mode === 'auto' && printer.state === 'idle' && printer.needsCheck === null;
}

/**
 * "Switch on the simple player?" (owner, 24 November): what each free printer in auto would start
 * at once, the same decision the start dialog shows, and the printers in manual it leaves alone.
 */
export function PlayerConfirmDialog({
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
  const next = useQueries({ queries: free.map((printer) => nextRowQuery(api, printer.id)) });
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
      title={t`Switch on the simple player?`}
      isOpen
      onClose={onClose}
      tone="brass"
      confirmIcon={Play}
      confirmLabel={t`Switch on`}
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
          <p className="m-0">{t`In manual, the player leaves them alone: ${names}.`}</p>
        )}
      </div>
    </ConfirmDialog>
  );
}
