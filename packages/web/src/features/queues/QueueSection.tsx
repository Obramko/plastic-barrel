import {
  Add,
  ChevronDown,
  ChevronRight,
  OverflowMenuVertical,
  PauseOutline,
  Time,
} from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { errorMessage, useApi } from '../../app/api.ts';
import type { ArrivalProps } from '../../app/useArrival.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useSchedulerName, useSchedulers } from '../scheduler/queries.ts';
import { AddToQueueDialog } from './AddToQueueDialog.tsx';
import type { QueueCatalog } from './catalog.ts';
import { PauseDialog } from './PauseDialog.tsx';
import { type PauseKind, usePauses } from './pauses.ts';
import { QueueSchedulerDialog } from './QueueSchedulerDialog.tsx';
import { type GroupChoice, groupsOf, QUEUES_KEY, type Queue, type QueueRow } from './queries.ts';
import { useConditionsLine, useEndLine, useQueueName } from './queueText.ts';
import { type RowAction, RowLine, rowTitle, usePauseText } from './RowLine.tsx';
import { SplitDialog } from './SplitDialog.tsx';

const MENU_ITEM = 'popup-item desk:pointer-fine:min-h-9';

export type QueueAction = 'change' | 'up' | 'down' | 'delete';

/** Where "Move up" and "Move down" put a row: next to its neighbour, or into the next group. */
export function moveTarget(
  queue: Pick<Queue, 'rows'>,
  row: QueueRow,
  way: 'up' | 'down',
): { group: GroupChoice; index: number } | null {
  const groups = groupsOf(queue);
  const at = groups.findIndex((entry) => entry.group === row.group);
  const group = groups[at];
  if (group === undefined) return null;
  const index = group.rows.findIndex((candidate) => candidate.id === row.id);
  if (way === 'up') {
    if (index > 0) return { group: { join: group.group }, index: index - 1 };
    const before = groups[at - 1];
    return before === undefined
      ? null
      : { group: { join: before.group }, index: before.rows.length };
  }
  if (index < group.rows.length - 1) return { group: { join: group.group }, index: index + 1 };
  const after = groups[at + 1];
  return after === undefined ? null : { group: { join: after.group }, index: 0 };
}

/** The number of a group in a round mark. */
export function GroupNumber({ n }: { n: number }) {
  const { t } = useLingui();
  return (
    <span className="mono inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-control-edge font-medium text-text">
      <span aria-hidden="true">{n}</span>
      <span className="sr-only">{t`Group ${n}`}</span>
    </span>
  );
}

/**
 * A queue with its conditions, its rough end and its rows by group (scheduler rethink spec 14.1):
 * a group is one block, its number once and a bracket down the side (owner, 23 November).
 */
export function QueueSection({
  queue,
  arrival,
  catalog,
  now,
  canStructure,
  canRows,
  label,
  first,
  last,
  onAddPrint,
  onEditRow,
  onCopyRow,
  onChangeQueue,
  onMoveQueue,
}: {
  queue: Queue;
  /** Set where a link can lead to one queue of the list (`useArrival`). */
  arrival?: ArrivalProps;
  catalog: QueueCatalog;
  now: Date;
  canStructure: boolean;
  canRows: boolean;
  /** A line above the name, such as where in a printer's walk the queue stands. */
  label?: ReactNode;
  first: boolean;
  last: boolean;
  onAddPrint: () => void;
  onEditRow: (row: QueueRow) => void;
  onCopyRow: (row: QueueRow) => void;
  onChangeQueue: () => void;
  onMoveQueue: (way: 'up' | 'down') => void;
}) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const name = useQueueName();
  const conditions = useConditionsLine();
  const endLine = useEndLine(now);
  const [removing, setRemoving] = useState<QueueRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [pausing, setPausing] = useState<{
    kind: PauseKind;
    id: string;
    title: string;
    what: string;
  } | null>(null);
  const [splitting, setSplitting] = useState<QueueRow | null>(null);
  const [adding, setAdding] = useState<QueueRow | null>(null);
  const pauseOf = usePauses();
  const pauseText = usePauseText();
  const queuePause = pauseOf('queue', queue.id);
  const schedulers = useSchedulers().data ?? [];
  const schedulerName = useSchedulerName();
  // A queue names its scheduler once an outside scheduler has registered (rethink spec 11.6b).
  const choice = schedulers.length > 1;
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manual = queue.preset === 'manual';
  const groups = groupsOf(queue);
  const done = queue.rows.filter((row) => row.done);
  const end = endLine(queue.end);
  const condition = manual
    ? t`No conditions. Looked at first.`
    : (conditions(queue) ?? t`No conditions`);

  async function resume(kind: PauseKind, id: string): Promise<void> {
    setError(null);
    const { error: failure } = await api.DELETE('/api/pauses/{kind}/{id}', {
      params: { path: { kind, id } },
    });
    if (failure !== undefined) setError(errorMessage(failure) ?? t`It was not resumed.`);
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
  }

  async function rowAction(row: QueueRow, action: RowAction) {
    if (action === 'edit') return onEditRow(row);
    if (action === 'copy') return onCopyRow(row);
    if (action === 'remove') return setRemoving(row);
    if (action === 'split') return setSplitting(row);
    if (action === 'add-elsewhere') return setAdding(row);
    const title = rowTitle(row, catalog);
    if (action === 'pause-row') {
      return setPausing({
        kind: 'row',
        id: row.id,
        title: t`Pause «${title}»`,
        what: t`This row stops in ${name(queue)}. The other rows go on.`,
      });
    }
    if (action === 'resume-row') return resume('row', row.id);
    if (action === 'pause-product' && row.productId != null) {
      const product = catalog.productName(row.productId);
      return setPausing({
        kind: 'product',
        id: row.productId,
        title: t`Pause ${product}`,
        what: t`Every row of an order for ${product} stops, in every queue. Rows added by hand go on.`,
      });
    }
    if (action === 'resume-product' && row.productId != null) {
      return resume('product', row.productId);
    }
    if (action.startsWith('pause-part:')) {
      const partId = action.slice('pause-part:'.length);
      const part = catalog.partName(partId);
      return setPausing({
        kind: 'part',
        id: partId,
        title: t`Pause ${part}`,
        what: t`Every row that makes ${part} stops, in every queue of the farm.`,
      });
    }
    if (action.startsWith('resume-part:'))
      return resume('part', action.slice('resume-part:'.length));
    if (action !== 'up' && action !== 'down') return;
    const target = moveTarget(queue, row, action);
    if (target === null) return;
    setError(null);
    const { error: failure } = await api.PUT('/api/queue-rows/{id}/place', {
      params: { path: { id: row.id } },
      body: target,
    });
    if (failure !== undefined) setError(errorMessage(failure) ?? t`The row did not move.`);
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
  }

  async function removeRow(row: QueueRow): Promise<string | null> {
    const { error: failure } = await api.DELETE('/api/queue-rows/{id}', {
      params: { path: { id: row.id } },
    });
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
    return failure === undefined ? null : (errorMessage(failure) ?? t`The row was not removed.`);
  }

  async function deleteQueue(): Promise<string | null> {
    const { error: failure } = await api.DELETE('/api/queues/{id}', {
      params: { path: { id: queue.id } },
    });
    await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
    return failure === undefined ? null : (errorMessage(failure) ?? t`The queue was not deleted.`);
  }

  return (
    <section
      aria-label={name(queue)}
      {...arrival}
      className="flex flex-col gap-2 border-rule border-t pt-6 outline-brass-hi focus:outline-2 focus:outline-offset-4"
    >
      {label}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="m-0 font-semibold text-heading">{name(queue)}</h2>
          <span className="text-muted">{condition}</span>
          {queuePause !== undefined && (
            <StatusMark
              icon={PauseOutline}
              tone="text-pause"
              truncate={false}
              label={pauseText(t`Queue paused`, queuePause)}
            />
          )}
          {choice && (
            <span className="text-muted">{t`Picked by ${schedulerName(queue.schedulerId)}`}</span>
          )}
          {end !== null && (
            <span className="flex items-center gap-1.5 text-muted">
              <Time size={16} aria-hidden="true" className="shrink-0" />
              {end}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canRows && (
            <Button variant="brass" onPress={onAddPrint}>
              <Add size={16} aria-hidden="true" />
              <Trans>Add print</Trans>
            </Button>
          )}
          {canStructure && (
            <MenuTrigger>
              <Button variant="quiet" size="icon" aria-label={t`Queue actions`}>
                <OverflowMenuVertical size={16} aria-hidden="true" />
              </Button>
              <Popover placement="bottom end" className="popup min-w-48 p-1">
                <Menu
                  className="outline-none"
                  disabledKeys={[...(first ? ['up'] : []), ...(last ? ['down'] : [])]}
                  onAction={(key) => {
                    if (key === 'change') onChangeQueue();
                    else if (key === 'scheduler') setChoosing(true);
                    else if (key === 'pause') {
                      setPausing({
                        kind: 'queue',
                        id: queue.id,
                        title: t`Pause ${name(queue)}`,
                        what: t`No plate of this queue starts; its printers walk on to their next queue.`,
                      });
                    } else if (key === 'resume') void resume('queue', queue.id);
                    else if (key === 'delete') setDeleting(true);
                    else onMoveQueue(key === 'up' ? 'up' : 'down');
                  }}
                >
                  {!manual && (
                    <MenuItem id="change" className={MENU_ITEM}>
                      <Trans>Name, colour and conditions</Trans>
                    </MenuItem>
                  )}
                  {queuePause === undefined ? (
                    <MenuItem id="pause" className={MENU_ITEM}>
                      <Trans>Pause the queue…</Trans>
                    </MenuItem>
                  ) : (
                    <MenuItem id="resume" className={MENU_ITEM}>
                      <Trans>Resume the queue</Trans>
                    </MenuItem>
                  )}
                  {choice && (
                    <MenuItem id="scheduler" className={MENU_ITEM}>
                      <Trans>Scheduler</Trans>
                    </MenuItem>
                  )}
                  {!manual && (
                    <MenuItem id="up" className={MENU_ITEM}>
                      <Trans>Move up</Trans>
                    </MenuItem>
                  )}
                  {!manual && (
                    <MenuItem id="down" className={MENU_ITEM}>
                      <Trans>Move down</Trans>
                    </MenuItem>
                  )}
                  {!manual && (
                    <MenuItem id="delete" className={`${MENU_ITEM} text-err`}>
                      <Trans>Delete the queue</Trans>
                    </MenuItem>
                  )}
                </Menu>
              </Popover>
            </MenuTrigger>
          )}
        </div>
      </div>
      {error !== null && <Alert tone="error">{error}</Alert>}
      {choosing && <QueueSchedulerDialog queue={queue} onClose={() => setChoosing(false)} />}
      {pausing !== null && (
        <PauseDialog
          kind={pausing.kind}
          targetId={pausing.id}
          title={pausing.title}
          what={pausing.what}
          onClose={() => setPausing(null)}
        />
      )}
      {adding !== null && (
        <AddToQueueDialog
          row={adding}
          queue={queue}
          catalog={catalog}
          onClose={() => setAdding(null)}
        />
      )}
      {splitting !== null && (
        <SplitDialog
          row={splitting}
          queue={queue}
          catalog={catalog}
          onClose={() => setSplitting(null)}
        />
      )}
      {groups.length === 0 ? (
        <p className="m-0 py-2 text-muted">
          {manual
            ? t`Empty. A plate put here is printed next.`
            : t`Empty. Add a print, or put an order into this queue from its page.`}
        </p>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0" aria-label={t`Rows of ${name(queue)}`}>
          {groups.map(({ group, rows }, groupIndex) => (
            <li
              key={group}
              className="flex gap-2 border-rule border-t py-1 first:border-t-0 desk:gap-3"
            >
              <div className="flex flex-col items-center gap-1 pt-4">
                <GroupNumber n={groupIndex + 1} />
                {rows.length > 1 && (
                  <span aria-hidden="true" className="w-px grow bg-control-edge" />
                )}
              </div>
              <ol className="m-0 flex min-w-0 grow list-none flex-col p-0">
                {rows.map((row, rowIndex) => (
                  <li key={row.id} className="border-rule border-t border-dashed first:border-t-0">
                    <RowLine
                      row={row}
                      catalog={catalog}
                      canChange={canRows}
                      first={groupIndex === 0 && rowIndex === 0}
                      last={groupIndex === groups.length - 1 && rowIndex === rows.length - 1}
                      onAction={(action) => void rowAction(row, action)}
                    />
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}
      {done.length > 0 && (
        <div className="flex flex-col">
          <Button variant="quiet" className="self-start" onPress={() => setShowDone((was) => !was)}>
            {showDone ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            <Trans>
              Done <span className="mono">{done.length}</span>
            </Trans>
          </Button>
          {showDone && (
            <ul className="m-0 flex list-none flex-col p-0 pl-10">
              {done.map((row) => (
                <li
                  key={row.id}
                  className="flex min-h-11 items-center justify-between gap-3 border-rule border-t first:border-t-0"
                >
                  <span className="text-muted">{rowTitle(row, catalog)}</span>
                  {canRows && (
                    <Button variant="quietDanger" onPress={() => setRemoving(row)}>
                      <Trans>Remove</Trans>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <ConfirmDialog
        title={t`Remove this row?`}
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        confirmLabel={t`Remove`}
        onConfirm={() => (removing === null ? Promise.resolve(null) : removeRow(removing))}
      >
        <Trans>What it printed still counts for its order.</Trans>
      </ConfirmDialog>
      <ConfirmDialog
        title={t`Delete the queue ${name(queue)}?`}
        isOpen={deleting}
        onClose={() => setDeleting(false)}
        confirmLabel={t`Delete`}
        onConfirm={deleteQueue}
      >
        <Trans>Its rows go with it. What they printed still counts for their orders.</Trans>
      </ConfirmDialog>
    </section>
  );
}
