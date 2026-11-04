import { Add, ChevronRight } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { buttonClass } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Chip, LoadState, ROW, TH } from './bits.tsx';
import {
  type Order,
  type OrderState,
  ordersQuery,
  type Part,
  type Product,
  partsQuery,
  productsQuery,
  queuesQuery,
} from './queries.ts';

/** The kits or parts an order asks for. */
export function orderQuantity(order: Order): number {
  return order.target.kind === 'product' ? order.target.kits : order.target.count;
}

/** The kits or parts of the order's closed batches. */
export function closedQuantity(order: Order): number {
  return order.batches
    .filter((batch) => batch.state === 'closed')
    .reduce((sum, batch) => sum + batch.quantity, 0);
}

/** What the order makes, such as "Cat wand ×20". */
export function targetName(order: Order, products: Product[], parts: Part[]): string {
  const name =
    order.target.kind === 'product'
      ? products.find((product) => product.id === (order.target as { productId: string }).productId)
          ?.name
      : parts.find((part) => part.id === (order.target as { partId: string }).partId)?.name;
  return `${name ?? '?'} ×${orderQuantity(order)}`;
}

type Tab = 'active' | 'paused' | 'done' | 'cancelled';

/** Which orders a tab lists: a paused order is still open work, so Active lists it too. */
function inTab(tab: Tab, state: OrderState): boolean {
  return tab === 'active' ? state === 'active' || state === 'paused' : state === tab;
}

/** The orders list (spec 2.6): by state, with what each makes and how far it got. */
export function OrdersView() {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const me = useMe().data;
  const manage = me != null && can(me, 'orders.manage');
  const orders = useQuery(ordersQuery(api));
  const products = useQuery(productsQuery(api));
  const parts = useQuery(partsQuery(api));
  const queues = useQuery(queuesQuery(api));
  const [tab, setTab] = useState<Tab>('active');
  const listed = (orders.data ?? [])
    .filter((order) => inTab(tab, order.state))
    .sort((a, b) => a.priority - b.priority);

  return (
    <>
      <PageHeader
        title={t`Orders`}
        actions={
          manage && (
            <Link to="/orders/new" className={`${buttonClass('brass')} no-underline`}>
              <Add size={16} aria-hidden="true" />
              <Trans>New order</Trans>
            </Link>
          )
        }
      />
      <SegmentedControl
        label={t`Orders`}
        labelHidden
        options={[
          { id: 'active', label: t({ message: 'Active', context: 'order state' }) },
          { id: 'paused', label: t({ message: 'Paused', context: 'order state' }) },
          { id: 'done', label: t({ message: 'Done', context: 'order state' }) },
          { id: 'cancelled', label: t({ message: 'Cancelled', context: 'order state' }) },
        ]}
        value={tab}
        onChange={setTab}
      />
      {orders.data === undefined ? (
        <LoadState failed={orders.isError}>
          <Trans>Loading the orders…</Trans>
        </LoadState>
      ) : listed.length === 0 ? (
        <p className="m-0 max-w-prose text-muted">
          {tab === 'active' && manage ? (
            <Trans>
              No orders in work. A new order says what to make, by when and in which colours.
            </Trans>
          ) : (
            <Trans>No orders here.</Trans>
          )}
        </p>
      ) : (
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>
                <Trans>Order</Trans>
              </th>
              <th className={`${TH} hidden sm:table-cell`}>
                <Trans>Target</Trans>
              </th>
              <th className={TH}>
                <Trans>Closed</Trans>
              </th>
              <th className={`${TH} hidden md:table-cell`}>
                <Trans>Deadline</Trans>
              </th>
              <th className={`${TH} hidden text-right sm:table-cell`}>
                <Trans>Priority</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((order) => {
              const total = orderQuantity(order);
              const closed = closedQuantity(order);
              const queue = queues.data?.find((candidate) => candidate.id === order.queueId)?.name;
              return (
                <tr key={order.id} className={ROW}>
                  <td className="px-3 py-2">
                    <Link
                      to="/orders/$orderId"
                      params={{ orderId: order.id }}
                      className="flex min-h-11 flex-col justify-center text-text no-underline hover:text-brass-hi"
                    >
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        {order.name}
                        {order.state === 'paused' && tab === 'active' && (
                          <Chip tone="brass">
                            {t({ message: 'Paused', context: 'order state' })}
                          </Chip>
                        )}
                      </span>
                      {queue !== undefined && (
                        <span className="text-meta text-muted">{t`Queue ${queue}`}</span>
                      )}
                    </Link>
                  </td>
                  <td className="hidden px-3 py-2 sm:table-cell">
                    {targetName(order, products.data ?? [], parts.data ?? [])}
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex w-28 flex-col gap-1">
                      <ProgressBar
                        label={t`Closed`}
                        value={total === 0 ? 0 : closed / total}
                        valueText={t`${closed} of ${total}`}
                      />
                      <span className="mono text-meta text-muted">{t`${closed} of ${total}`}</span>
                    </span>
                  </td>
                  <td className="hidden px-3 py-2 md:table-cell">
                    {order.deadline === null
                      ? '—'
                      : dates.format(new Date(order.deadline), { day: 'numeric', month: 'short' })}
                  </td>
                  <td className="hidden px-3 py-2 text-right sm:table-cell">
                    <span className="flex items-center justify-end gap-3">
                      <span className="mono">{order.priority}</span>
                      <ChevronRight size={16} aria-hidden="true" className="text-muted" />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </>
  );
}
