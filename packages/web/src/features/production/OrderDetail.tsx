import { Edit, Pause, Play } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { useStockFeature } from '../../app/settings.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { PrintForBatch } from '../printing/PrintForBatch.tsx';
import { BatchRuns } from '../printing/RunHistory.tsx';
import { BackLink, Chip, LoadState, ROW, TH } from './bits.tsx';
import { CloseBatchDialog } from './CloseBatchDialog.tsx';
import { closedQuantity, orderQuantity } from './OrdersView.tsx';
import {
  type Batch,
  customersQuery,
  namedColoursQuery,
  ORDERS_KEY,
  type Order,
  orderQuery,
  type Part,
  partsQuery,
  queuesQuery,
} from './queries.ts';

/** An order's page (spec 2.7): progress, its colour rules and its batches, oldest first. */
export function OrderDetail({ orderId }: { orderId: string }) {
  const api = useApi();
  const order = useQuery(orderQuery(api, orderId));
  if (order.data === undefined) {
    return (
      <>
        <BackLink to="/orders">
          <Trans>Orders</Trans>
        </BackLink>
        <LoadState failed={order.isError}>
          <Trans>Loading the order…</Trans>
        </LoadState>
      </>
    );
  }
  return <OrderView order={order.data} />;
}

function OrderView({ order }: { order: Order }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'orders.manage');
  const closer = me != null && can(me, 'batches.close');
  const starter = me != null && can(me, 'prints.start');
  const stockOn = useStockFeature();
  const parts = useQuery(partsQuery(api));
  const customers = useQuery(customersQuery(api));
  const queues = useQuery(queuesQuery(api));
  const named = useQuery(namedColoursQuery(api));
  const [closing, setClosing] = useState<Batch | null>(null);
  const [printing, setPrinting] = useState<Batch | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const partName = (partId: string) =>
    parts.data?.find((part) => part.id === partId)?.name ?? t`A removed part`;
  const kits = order.target.kind === 'product';
  const total = orderQuantity(order);
  const closed = closedQuantity(order);
  const openCount = order.batches.filter((batch) => batch.state !== 'closed').length;
  const notOpened = total - order.batches.reduce((sum, batch) => sum + batch.quantity, 0);
  const queue = queues.data?.find((candidate) => candidate.id === order.queueId)?.name;
  const customer = customers.data?.find((candidate) => candidate.id === order.customerId)?.name;
  const live = order.state === 'active' || order.state === 'paused';
  const stateLabel = {
    active: t({ message: 'Active', context: 'order state' }),
    paused: t({ message: 'Paused', context: 'order state' }),
    done: t({ message: 'Done', context: 'order state' }),
    cancelled: t({ message: 'Cancelled', context: 'order state' }),
  }[order.state];
  const batchSize = order.batchSize;
  const sizeText = kits
    ? t({ message: plural(batchSize, { one: '# kit', other: '# kits' }) })
    : t({ message: plural(batchSize, { one: '# part', other: '# parts' }) });
  const progress = [
    t`Batches of ${sizeText}.`,
    t({ message: plural(openCount, { one: '# is open.', other: '# are open.' }) }),
    ...(notOpened > 0
      ? [
          kits
            ? t({
                message: plural(notOpened, {
                  one: 'The last # kit is not opened yet.',
                  other: 'The last # kits are not opened yet.',
                }),
              })
            : t({
                message: plural(notOpened, {
                  one: 'The last # part is not opened yet.',
                  other: 'The last # parts are not opened yet.',
                }),
              }),
        ]
      : []),
  ].join(' ');

  async function act(action: 'pause' | 'resume' | 'cancel'): Promise<string | null> {
    setPending(true);
    setError(null);
    try {
      const path =
        action === 'pause'
          ? '/api/orders/{id}/pause'
          : action === 'resume'
            ? '/api/orders/{id}/resume'
            : '/api/orders/{id}/cancel';
      const { data, error: failure } = await api.POST(path, {
        params: { path: { id: order.id } },
      });
      if (data === undefined) return errorMessage(failure) ?? t`The order did not change.`;
      void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
      return null;
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <BackLink to="/orders">
        <Trans>Orders</Trans>
      </BackLink>
      <PageHeader
        title={order.name}
        summary={
          <span className="flex flex-wrap gap-2">
            <Chip tone="brass">{stateLabel}</Chip>
            {queue !== undefined && <Chip>{t`Queue ${queue}`}</Chip>}
            <Chip>{t`Priority ${order.priority}`}</Chip>
            {order.deadline !== null && (
              <Chip>
                {t`Deadline ${dates.format(new Date(order.deadline), { day: 'numeric', month: 'short' })}`}
              </Chip>
            )}
            {customer !== undefined && <Chip>{customer}</Chip>}
          </span>
        }
        actions={
          manage &&
          live && (
            <>
              <Button
                isPending={pending}
                onPress={() =>
                  void act(order.state === 'paused' ? 'resume' : 'pause').then(setError)
                }
              >
                {order.state === 'paused' ? (
                  <Play size={16} aria-hidden="true" />
                ) : (
                  <Pause size={16} aria-hidden="true" />
                )}
                {order.state === 'paused' ? <Trans>Resume</Trans> : <Trans>Pause</Trans>}
              </Button>
              <Link
                to="/orders/$orderId/edit"
                params={{ orderId: order.id }}
                className={`${buttonClass('plain')} no-underline`}
              >
                <Edit size={16} aria-hidden="true" />
                <Trans>Edit</Trans>
              </Link>
              <Button variant="danger" onPress={() => setCancelling(true)}>
                <Trans>Cancel order</Trans>
              </Button>
            </>
          )
        }
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
        <div className="flex w-64 flex-col gap-1.5">
          <span className="font-semibold">
            {kits ? t`${closed} of ${total} kits closed` : t`${closed} of ${total} parts closed`}
          </span>
          <ProgressBar label={t`Closed`} value={total === 0 ? 0 : closed / total} size="medium" />
        </div>
        {live && <p className="m-0 text-muted">{progress}</p>}
      </div>
      <Section title={t`Colours`}>
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {order.parts.flatMap((orderPart) => {
            const part = parts.data?.find((candidate) => candidate.id === orderPart.partId);
            return orderPart.rules.map((rule) => (
              <li key={`${orderPart.partId}-${rule.roleId}`}>
                <Chip>{ruleLine(part, orderPart.partId, rule)}</Chip>
              </li>
            ));
          })}
        </ul>
        {order.parts.every((part) => part.rules.length === 0) && (
          <p className="m-0 text-muted">
            <Trans>No colour rules: every colour accepts any filament.</Trans>
          </p>
        )}
      </Section>
      <Section title={t`Batches`}>
        {order.batches.length === 0 && (
          <p className="m-0 text-muted">
            <Trans>No batch is open yet.</Trans>
          </p>
        )}
        {[...order.batches]
          .sort((a, b) => a.number - b.number)
          .map((batch) => (
            <BatchCard
              key={batch.id}
              batch={batch}
              kits={kits}
              partName={partName}
              onClose={closer && live ? () => setClosing(batch) : undefined}
              onPrint={starter && order.state === 'active' ? () => setPrinting(batch) : undefined}
            />
          ))}
      </Section>
      {printing !== null && (
        <PrintForBatch
          orderId={order.id}
          orderName={order.name}
          batch={printing}
          onClose={() => setPrinting(null)}
        />
      )}
      {closing !== null && (
        <CloseBatchDialog
          order={order}
          batch={closing}
          partName={partName}
          stockOn={stockOn}
          isOpen
          onClose={() => setClosing(null)}
        />
      )}
      <ConfirmDialog
        title={t`Cancel this order?`}
        isOpen={cancelling}
        onClose={() => setCancelling(false)}
        confirmLabel={t`Cancel order`}
        onConfirm={() => act('cancel')}
      >
        <Trans>
          Nothing more is printed for it. Parts its open batches hold go back to free stock.
        </Trans>
      </ConfirmDialog>
    </>
  );

  /** "Laser mouse, body: black, grey (PLA)". */
  function ruleLine(
    part: Part | undefined,
    partId: string,
    rule: Order['parts'][number]['rules'][number],
  ): string {
    const role = part?.roles.find((candidate) => candidate.id === rule.roleId);
    const title =
      role === undefined || role.name === ''
        ? partName(partId)
        : `${partName(partId)}, ${role.name}`;
    const values =
      rule.mode === 'any'
        ? t`any`
        : rule.mode === 'named'
          ? rule.values
              .map((id) => named.data?.find((colour) => colour.id === id)?.name ?? '?')
              .join(', ')
          : rule.mode === 'hex'
            ? rule.values.join(', ')
            : t({
                message: plural(rule.values.length, {
                  one: '# exact filament',
                  other: '# exact filaments',
                }),
              });
    const materials = rule.materials === null ? '' : ` (${rule.materials.join(', ')})`;
    return `${title}: ${values}${materials}`;
  }
}

function BatchCard({
  batch,
  kits,
  partName,
  onClose,
  onPrint,
}: {
  batch: Batch;
  kits: boolean;
  partName: (partId: string) => string;
  onClose: (() => void) | undefined;
  onPrint: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const number = batch.number;
  const quantity = batch.quantity;
  const state = {
    closed: t({ message: 'Closed', context: 'batch state' }),
    complete: t({ message: 'Complete', context: 'batch state' }),
    open: t({ message: 'Open', context: 'batch state' }),
  }[batch.state];
  return (
    <article
      aria-label={t`Batch ${number}`}
      className="flex flex-col gap-3 rounded-surface border border-rule bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 flex items-center gap-2 font-semibold text-label">
          <Trans>Batch {number}</Trans>
          <Chip tone={batch.state === 'closed' ? 'plain' : 'brass'}>{state}</Chip>
        </h3>
        {onPrint !== undefined && batch.state === 'open' && (
          <Button variant="brass" aria-label={t`Print for batch ${number}`} onPress={onPrint}>
            <Trans>Print for this batch</Trans>
          </Button>
        )}
        {onClose !== undefined && batch.state === 'complete' && (
          <Button variant="brass" aria-label={t`Close batch ${number}`} onPress={onClose}>
            <Trans>Close batch</Trans>
          </Button>
        )}
        {onClose !== undefined && batch.state === 'open' && (
          <Button variant="quiet" aria-label={t`Close batch ${number} anyway…`} onPress={onClose}>
            <Trans>Close anyway…</Trans>
          </Button>
        )}
      </div>
      {batch.state === 'closed' ? (
        <p className="m-0 text-muted">
          {kits
            ? t({
                message: plural(quantity, {
                  one: 'Closed: # kit boxed.',
                  other: 'Closed: # kits boxed.',
                }),
              })
            : t({
                message: plural(quantity, {
                  one: 'Closed: # part boxed.',
                  other: 'Closed: # parts boxed.',
                }),
              })}
        </p>
      ) : (
        <>
          {batch.state === 'complete' && (
            <p className="m-0 text-muted">
              <Trans>
                Every part has its required count. It asks for nothing more, and waits for you to
                close it.
              </Trans>
            </p>
          )}
          <div className="overflow-x-auto">
            <table aria-label={t`Batch ${number}`} className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={TH}>
                    <Trans>Part</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Required</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Spare</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Have</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Running</Trans>
                  </th>
                  <th className={`${TH} text-right`}>
                    <Trans>Remaining</Trans>
                  </th>
                </tr>
              </thead>
              <tbody>
                {batch.parts.map((part) => (
                  <tr key={part.partId} className={ROW}>
                    <td className="px-3 py-2 font-medium">{partName(part.partId)}</td>
                    <td className="mono px-3 py-2 text-right">{part.required}</td>
                    <td className="mono px-3 py-2 text-right">{part.margin}</td>
                    <td className="mono px-3 py-2 text-right">{part.have}</td>
                    <td className="mono px-3 py-2 text-right">{part.running}</td>
                    <td
                      className={`mono px-3 py-2 text-right font-semibold ${part.remaining === 0 ? 'text-done' : 'text-brass-hi'}`}
                    >
                      {part.remaining}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <BatchRuns batchId={batch.id} folded={batch.state !== 'open'} />
    </article>
  );
}
