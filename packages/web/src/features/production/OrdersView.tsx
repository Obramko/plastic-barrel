import { Add } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { madeQuantity, orderQuantity } from '@plastic-barrel/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Chip, LoadState, ROW, TH } from './bits.tsx';
import { OrderLate } from './OrderLate.tsx';
import { laterDates, nearestDeadline } from './orderDates.ts';
import {
  type Order,
  type OrderState,
  ordersQuery,
  type Part,
  type Product,
  partsQuery,
  productsQuery,
} from './queries.ts';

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
  const me = useMe().data;
  const manage = me != null && can(me, 'orders.manage');
  const orders = useQuery(ordersQuery(api));
  const products = useQuery(productsQuery(api));
  const parts = useQuery(partsQuery(api));
  const [tab, setTab] = useState<Tab>('active');
  const listed = (orders.data ?? [])
    .filter((order) => inTab(tab, order.state))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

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
                <Trans>Made</Trans>
              </th>
              <th className={`${TH} hidden md:table-cell`}>
                <Trans>Deadline</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((order) => {
              const total = orderQuantity(order);
              const made = madeQuantity(order);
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
                    </Link>
                    {/* In the name's cell, since the deadline's column is gone on a phone. */}
                    <OrderLate order={order} />
                  </td>
                  <td className="hidden px-3 py-2 sm:table-cell">
                    {targetName(order, products.data ?? [], parts.data ?? [])}
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex w-28 flex-col gap-1">
                      <ProgressBar
                        label={t`Made`}
                        value={total === 0 ? 0 : made / total}
                        valueText={t`${made} of ${total}`}
                      />
                      <span className="mono text-meta text-muted">{t`${made} of ${total}`}</span>
                    </span>
                  </td>
                  <td className="hidden px-3 py-2 md:table-cell">
                    <Deadline order={order} />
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

/** The nearest date of an order, with a plus that names the ones after it. */
function Deadline({ order }: { order: Order }) {
  const { t } = useLingui();
  const dates = useDates();
  const day = (at: string) => dates.format(new Date(at), { day: 'numeric', month: 'short' });
  const nearest = nearestDeadline(order);
  const later = laterDates(order)
    .map(({ deadline, quantity }) =>
      deadline === null
        ? t`${quantity} without a deadline`
        : t({ message: `${quantity} by ${day(deadline)}`, context: 'a quantity by a date' }),
    )
    .join(', ');
  const label = t`Later: ${later}`;
  const [isOpen, setOpen] = useState(false);
  return (
    <span className="flex min-h-11 items-center">
      {nearest === null ? '—' : day(nearest)}
      {later !== '' && (
        <TooltipTrigger
          isOpen={isOpen}
          onOpenChange={setOpen}
          delay={300}
          shouldCloseOnPress={false}
        >
          <Button
            variant="quiet"
            size="icon"
            aria-label={label}
            // A finger has no hover to open it by; under a mouse it is open already and stays.
            onPress={(event) =>
              event.pointerType === 'mouse' ? setOpen(true) : setOpen((open) => !open)
            }
          >
            <Add size={16} aria-hidden="true" />
          </Button>
          <Tooltip offset={4} className="surface max-w-72 px-3 py-2 text-meta shadow-surface">
            {label}
          </Tooltip>
        </TooltipTrigger>
      )}
    </span>
  );
}
