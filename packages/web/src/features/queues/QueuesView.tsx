import { Add, ArrowDown, ArrowUp } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { printersQuery } from '../../app/printers.ts';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button } from '../../ui/Button.tsx';
import { usePermissionLabel } from '../access/permissions.ts';
import { ordersQuery } from '../production/queries.ts';
import { DeleteQueueDialog, QueueDialog } from './QueueDialog.tsx';
import { useQueueLine } from './QueueServing.tsx';
import {
  openOrderCounts,
  printersServingNothing,
  QUEUES_KEY,
  type Queue,
  queuesQuery,
} from './queries.ts';

/**
 * The columns of the list once the list itself is wide enough for all five (a container query, since the
 * sidebar takes room the viewport width does not tell); narrower, each row stacks under its name.
 */
const COLUMNS =
  'grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 gap-y-2 @4xl:grid-cols-[4.5rem_minmax(0,1.2fr)_minmax(0,1.4fr)_9rem_13.5rem] @4xl:items-center @4xl:gap-x-4';

function QueueRow({
  queue,
  index,
  last,
  manage,
  busy,
  printerNames,
  openOrders,
  onMove,
  onChange,
}: {
  queue: Queue;
  index: number;
  last: boolean;
  manage: boolean;
  busy: boolean;
  /** The names of the printers that serve it; null while they are not known. */
  printerNames: string[] | null;
  openOrders: number | null;
  onMove: (direction: -1 | 1) => void;
  onChange: () => void;
}) {
  const { t } = useLingui();
  const line = useQueueLine();
  const name = queue.name;
  return (
    <li aria-label={name} className={`${COLUMNS} border-rule border-b py-3`}>
      <span className="font-semibold text-label">{index + 1}</span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="break-words font-semibold text-label">{name}</span>
        <span className="text-meta text-muted">{line(queue)}</span>
      </div>
      <div className="col-start-2 flex min-w-0 flex-col @4xl:col-auto">
        <span className="text-meta text-muted @4xl:hidden">
          <Trans>Printers</Trans>
        </span>
        <span className="break-words">
          {printerNames === null ? (
            t({
              message: plural(queue.printerIds.length, { one: '# printer', other: '# printers' }),
            })
          ) : printerNames.length === 0 ? (
            <span className="text-muted">
              <Trans>No printers</Trans>
            </span>
          ) : (
            printerNames.join(', ')
          )}
        </span>
      </div>
      <span className="col-start-2 text-muted @4xl:col-auto">
        {openOrders === null
          ? ''
          : t({
              message: plural(openOrders, {
                0: 'No open orders',
                one: '# open order',
                other: '# open orders',
              }),
            })}
      </span>
      {manage && (
        <div className="col-start-2 flex gap-2 @4xl:col-auto">
          <Button
            size="icon"
            aria-label={t`Move ${name} up`}
            isDisabled={index === 0 || busy}
            onPress={() => onMove(-1)}
          >
            <ArrowUp size={16} aria-hidden="true" />
          </Button>
          <Button
            size="icon"
            aria-label={t`Move ${name} down`}
            isDisabled={last || busy}
            onPress={() => onMove(1)}
          >
            <ArrowDown size={16} aria-hidden="true" />
          </Button>
          <Button aria-label={t`Change ${name}`} onPress={onChange}>
            <Trans>Change</Trans>
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * Production > Queues (M2c spec 3.3): the queues in priority order, which printers serve each and how
 * many orders it has open. People with `queues.manage` add, change, move and delete queues; everyone
 * else reads the list.
 */
export function QueuesView() {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'queues.manage');
  const permission = usePermissionLabel()('queues.manage').label;
  const canSeePrinters = me != null && can(me, 'printers.view');
  const queues = useQuery(queuesQuery(api));
  const printers = useQuery({ ...printersQuery(api), enabled: canSeePrinters });
  // Without orders.view the counts and batch names are left out (spec 6.2c).
  const orders = useQuery({ ...ordersQuery(api), enabled: me != null && can(me, 'orders.view') });
  const [dialog, setDialog] = useState<Queue | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Queue | null>(null);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = queues.data;
  const printerList = printers.data;
  const counts = orders.data === undefined ? null : openOrderCounts(orders.data);
  const unserved =
    list === undefined || printerList === undefined
      ? []
      : printersServingNothing(printerList, list);
  const unservedNames = new Intl.ListFormat(i18n.locale, { type: 'conjunction' }).format(
    unserved.map((printer) => printer.name),
  );

  async function move(from: number, direction: -1 | 1) {
    if (list === undefined) return;
    const ids = list.map((queue) => queue.id);
    const [id] = ids.splice(from, 1);
    if (id === undefined) return;
    ids.splice(from + direction, 0, id);
    setMoving(true);
    setError(null);
    try {
      const { data, error: refused } = await api.PUT('/api/queues/order', { body: { ids } });
      if (data === undefined) {
        setError(errorMessage(refused) ?? t`The server did not move the queue.`);
        await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
        return;
      }
      queryClient.setQueryData(QUEUES_KEY, data);
    } catch {
      setError(t`Could not reach the server. Try again in a moment.`);
    } finally {
      setMoving(false);
    }
  }

  const queueCount = list?.length ?? 0;
  const summary =
    list === undefined
      ? undefined
      : printerList === undefined
        ? t({ message: plural(queueCount, { one: '# queue', other: '# queues' }) })
        : (() => {
            const queuesText = t({
              message: plural(queueCount, { one: '# queue', other: '# queues' }),
            });
            const printersText = t({
              message: plural(printerList.length, { one: '# printer', other: '# printers' }),
            });
            return t`${queuesText}, ${printersText}`;
          })();

  return (
    <>
      <PageHeader
        title={t`Queues`}
        summary={summary}
        actions={
          manage && (
            <Button variant="brass" onPress={() => setDialog('new')}>
              <Add size={16} aria-hidden="true" />
              <Trans>New queue</Trans>
            </Button>
          )
        }
      />
      <div className="flex max-w-[62.5rem] flex-col gap-6">
        <Alert tone="info">
          <Trans>
            Printers take work from the top queue first. Until the scheduler starts prints by
            itself, the order decides only which batch a manual start offers first.
          </Trans>
        </Alert>
        {list === undefined ? (
          <p role={queues.isError ? 'alert' : 'status'} className="m-0 text-muted">
            {queues.isError ? (
              <Trans>Could not load the queues.</Trans>
            ) : (
              <Trans>Loading the queues…</Trans>
            )}
          </p>
        ) : list.length === 0 ? (
          <p className="m-0 max-w-prose text-muted">
            <Trans>There are no queues yet.</Trans>
          </p>
        ) : (
          <div className="@container flex flex-col">
            <div
              aria-hidden="true"
              className={`${COLUMNS} hidden border-rule border-t border-b py-2 text-meta text-muted @4xl:grid`}
            >
              <span>
                <Trans>Priority</Trans>
              </span>
              <span>
                <Trans>Queue</Trans>
              </span>
              <span>
                <Trans>Printers</Trans>
              </span>
              <span>
                <Trans>Orders</Trans>
              </span>
              <span />
            </div>
            <ol className="m-0 flex list-none flex-col p-0">
              {list.map((queue, index) => (
                <QueueRow
                  key={queue.id}
                  queue={queue}
                  index={index}
                  last={index === list.length - 1}
                  manage={manage}
                  busy={moving}
                  printerNames={
                    printerList === undefined
                      ? null
                      : printerList
                          .filter((printer) => queue.printerIds.includes(printer.id))
                          .map((printer) => printer.name)
                  }
                  openOrders={counts === null ? null : (counts.get(queue.id) ?? 0)}
                  onMove={(direction) => void move(index, direction)}
                  onChange={() => setDialog(queue)}
                />
              ))}
            </ol>
          </div>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        {unserved.length > 0 && (
          <Alert tone="warning">
            {t({
              message: plural(unserved.length, {
                one: `${unservedNames} serves no queue: the scheduler gives it no work, and it prints only when someone starts it.`,
                other: `${unservedNames} serve no queue: the scheduler gives them no work, and they print only when someone starts them.`,
              }),
            })}
          </Alert>
        )}
        {me != null && !manage && (
          <p className="m-0 text-muted">
            <Trans>Changing the queues needs the “{permission}” permission.</Trans>
          </p>
        )}
      </div>
      <QueueDialog
        target={dialog}
        queues={list ?? []}
        onClose={() => setDialog(null)}
        onDelete={(queue) => {
          setDialog(null);
          setDeleting(queue);
        }}
      />
      {deleting !== null && (
        <DeleteQueueDialog queue={deleting} queues={list ?? []} onClose={() => setDeleting(null)} />
      )}
    </>
  );
}
