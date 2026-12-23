import { ArrowDown, ArrowUp, Repeat } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { Button } from '../../../ui/Button.tsx';
import { usePassWords } from '../../printing/PassBars.tsx';
import type { QueueCatalog } from '../catalog.ts';
import { progressWhole } from '../progress.ts';
import type { Queue, QueueRow } from '../queries.ts';
import { useQueueName } from '../queueText.ts';
import { rowTitle } from '../RowLine.tsx';
import type { LoopTotals } from './loops.ts';
import type { Move } from './moves.ts';
import type { PlannedStart } from './queries.ts';

/** The plate a person opened from the bars, with what is known around it. */
export interface OpenedPlate {
  start: PlannedStart;
  /** The other passes of its file; null for a file that prints its plate once. */
  loop: LoopTotals | null;
  printerName: string;
  queue: Queue;
  row: QueueRow;
  /** The row's way one place earlier and later in its queue; null where it cannot go. */
  earlier: Move | null;
  later: Move | null;
  /** The row in front of which Raise priority puts it; null when it shares its group. */
  inFrontOf: QueueRow | null;
}

/**
 * What a plate of the bars says when it is tapped or clicked (time bars, owner 24 November): the
 * plate, its printer and times, its row and place in the queue, Raise and Lower priority (one place
 * in the queue, owner 24 November), Open the row.
 */
export function PlateSheet({
  opened,
  catalog,
  zone,
  canMove,
  pending,
  onMove,
  onOpenRow,
}: {
  opened: OpenedPlate;
  catalog: QueueCatalog;
  zone: string;
  canMove: boolean;
  pending: boolean;
  onMove: (move: Move) => void;
  onOpenRow: () => void;
}) {
  const { i18n } = useLingui();
  const queueName = useQueueName();
  const { start, queue, row } = opened;
  const when = (at: string, day: boolean) =>
    i18n.date(new Date(at), {
      ...(day ? { weekday: 'short' } : {}),
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    });
  const printer = opened.printerName;
  const from = when(start.printAt, true);
  const to = when(start.endsAt, true);
  const cleared = start.clearedAt === null ? null : when(start.clearedAt, false);
  const title = rowTitle(row, catalog);
  const parts = Object.values(row.progress);
  const left = parts.reduce((sum, part) => sum + part.left, 0);
  const target = parts.reduce((sum, part) => sum + progressWhole(part), 0);
  const name = queueName(queue);
  const place = row.group;
  const places = Math.max(...queue.rows.map((one) => one.group));
  const passWords = usePassWords();
  const loop = opened.loop;
  const pass =
    start.loop === null || loop === null
      ? null
      : passWords({ number: start.loop.pass, planned: loop.passes });
  const last = loop?.endsAt == null ? null : when(loop.endsAt, true);
  const ahead = opened.inFrontOf === null ? null : rowTitle(opened.inFrontOf, catalog);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5 text-muted">
        <span>
          {cleared === null ? (
            <Trans>
              {printer} · {from} – {to}
            </Trans>
          ) : (
            <Trans>
              {printer} · {from} – {to} · cleared at {cleared}
            </Trans>
          )}
        </span>
        {pass !== null && (
          <span className="flex items-start gap-1.5">
            <Repeat size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            {last === null ? (
              pass
            ) : (
              <Trans>
                {pass}, all until {last}
              </Trans>
            )}
          </span>
        )}
        <span>
          <Trans>
            Row «{title}» · {left} left of {target} · {name}, {place} of {places}
          </Trans>
        </span>
      </div>
      {canMove && (
        <div className="grid grid-cols-1 gap-2 desk:grid-cols-2">
          <Button
            size="lg"
            isDisabled={opened.earlier === null || pending}
            onPress={() => opened.earlier !== null && onMove(opened.earlier)}
          >
            <ArrowUp size={16} aria-hidden="true" />
            <Trans>Raise priority</Trans>
          </Button>
          <Button
            size="lg"
            isDisabled={opened.later === null || pending}
            onPress={() => opened.later !== null && onMove(opened.later)}
          >
            <ArrowDown size={16} aria-hidden="true" />
            <Trans>Lower priority</Trans>
          </Button>
          {ahead !== null && (
            <span className="text-meta text-muted desk:col-span-2">
              <Trans>
                Raise priority: the row goes in front of «{ahead}» in {name}.
              </Trans>
            </span>
          )}
        </div>
      )}
      <Button onPress={onOpenRow}>
        <Trans>Open the row</Trans>
      </Button>
    </div>
  );
}
