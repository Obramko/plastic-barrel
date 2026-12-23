import { Add, Edit, Pause, Play } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { madeQuantity, nearestDate, orderQuantity } from '@plastic-barrel/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { errorMessage, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { PageHeader } from '../../app/PageHeader.tsx';
import { can, useMe } from '../../app/session.ts';
import { Alert } from '../../ui/Alert.tsx';
import { Button, buttonClass } from '../../ui/Button.tsx';
import { ConfirmDialog } from '../../ui/ConfirmDialog.tsx';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { OrderRuns } from '../printing/RunHistory.tsx';
import { useQueueCatalog } from '../queues/catalog.ts';
import { PutIntoQueueDialog } from '../queues/PutIntoQueueDialog.tsx';
import { useQueueName } from '../queues/queueText.ts';
import { BackLink, Chip, LoadState, ROW, TH } from './bits.tsx';
import { useShownColours } from './deleted.ts';
import { useEffectsText } from './effects.ts';
import { MadeDialog } from './MadeDialog.tsx';
import { OrderDatesView } from './OrderDatesView.tsx';
import { OrderLate } from './OrderLate.tsx';
import { nearestDeadline } from './orderDates.ts';
import { storedOrderView, storeOrderView } from './orderViewMemory.ts';
import {
  customersQuery,
  ORDERS_KEY,
  type Order,
  orderQuery,
  type Part,
  partsQuery,
} from './queries.ts';

/** An order's page: progress, what it needs of each part and has made, and its colour rules. */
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
  const effectsText = useEffectsText();
  const api = useApi();
  const dates = useDates();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const manage = me != null && can(me, 'orders.manage');
  const parts = useQuery(partsQuery(api));
  const customers = useQuery(customersQuery(api));
  const named = useShownColours();
  const [correcting, setCorrecting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [putting, setPutting] = useState(false);
  const mayQueue = me != null && (can(me, 'queues.rows') || can(me, 'prints.start'));
  const catalog = useQueueCatalog();
  const [view, setView] = useState(storedOrderView);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const partName = (partId: string) =>
    parts.data?.find((part) => part.id === partId)?.name ?? t`A removed part`;
  const kits = order.target.kind === 'product';
  const total = orderQuantity(order);
  const made = madeQuantity(order);
  const customer = customers.data?.find((candidate) => candidate.id === order.customerId)?.name;
  const day = (at: string) => dates.format(new Date(at), { day: 'numeric', month: 'short' });
  const deadline = nearestDeadline(order);
  const split = order.dates.length > 1;
  const byDates = split && view === 'dates';
  /** The date the parts table says what is missing for, in the view by dates. */
  const nearest = byDates ? nearestDate(order.dates) : null;
  const missingFor = nearest?.deadline == null ? null : day(nearest.deadline);
  const live = order.state === 'active' || order.state === 'paused';
  const stateLabel = {
    active: t({ message: 'Active', context: 'order state' }),
    paused: t({ message: 'Paused', context: 'order state' }),
    done: t({ message: 'Done', context: 'order state' }),
    cancelled: t({ message: 'Cancelled', context: 'order state' }),
  }[order.state];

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
            {deadline !== null && <Chip>{t`Deadline ${day(deadline)}`}</Chip>}
            {customer !== undefined && <Chip>{customer}</Chip>}
            {/* By dates each row says it itself. */}
            {!byDates && <OrderLate order={order} />}
          </span>
        }
        actions={
          live &&
          (manage || mayQueue) && (
            <>
              {mayQueue && (
                <Button variant="brass" onPress={() => setPutting(true)}>
                  <Add size={16} aria-hidden="true" />
                  <Trans>Put into queue</Trans>
                </Button>
              )}
              {manage && (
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
              )}
            </>
          )
        }
      />
      {error !== null && <Alert tone="error">{error}</Alert>}
      {split && (
        <SegmentedControl
          label={t`View`}
          labelHidden
          fill
          options={[
            { id: 'short', label: t`In short` },
            { id: 'dates', label: t`By dates` },
          ]}
          value={view}
          onChange={(next) => {
            setView(next);
            storeOrderView(next);
          }}
        />
      )}
      <div className="flex w-64 flex-col gap-1.5">
        <span className="font-semibold">
          {kits ? t`${made} of ${total} kits made` : t`${made} of ${total} parts made`}
        </span>
        {!byDates && (
          <ProgressBar label={t`Made`} value={total === 0 ? 0 : made / total} size="medium" />
        )}
      </div>
      {byDates && <OrderDatesView order={order} />}
      <Section
        title={t`Parts`}
        aside={
          manage &&
          order.state !== 'cancelled' && (
            <Button variant="quiet" onPress={() => setCorrecting(true)}>
              <Edit size={16} aria-hidden="true" />
              <Trans>Correct the parts made</Trans>
            </Button>
          )
        }
      >
        <div className="overflow-x-auto">
          <table aria-label={t`Parts`} className="w-full border-collapse">
            <thead>
              <tr>
                <th className={TH}>
                  <Trans>Part</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Needed</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Made</Trans>
                </th>
                <th className={`${TH} hidden text-right desk:table-cell`}>
                  <Trans>Printing</Trans>
                </th>
                <th className={`${TH} text-right`}>
                  <Trans>Left</Trans>
                </th>
                {missingFor !== null && (
                  <th className={`${TH} hidden text-right text-brass-hi desk:table-cell`}>
                    <Trans>Missing for {missingFor}</Trans>
                  </th>
                )}
                <th className={`${TH} hidden desk:table-cell`}>
                  <Trans>Queue</Trans>
                </th>
              </tr>
            </thead>
            <tbody>
              {order.needs.map((need) => {
                const missing = nearest?.left[need.partId] ?? 0;
                return (
                  <tr key={need.partId} className={ROW}>
                    <td className="px-3 py-2">
                      <span className="font-medium">{partName(need.partId)}</span>
                      {/* On a phone the printing count, the missing one and the queues go under the name. */}
                      <span className="flex flex-col desk:hidden">
                        {missingFor !== null && missing > 0 && (
                          <span className="text-brass-hi text-meta">
                            {t`${missing} missing for ${missingFor}`}
                          </span>
                        )}
                        {need.printing > 0 && (
                          <span className="text-meta text-busy">{t`${need.printing} printing`}</span>
                        )}
                        <QueueLinks places={need.queues} />
                      </span>
                    </td>
                    <td className="mono whitespace-nowrap px-3 py-2 text-right">
                      {need.margin === 0 ? need.required : `${need.required} + ${need.margin}`}
                    </td>
                    <td className="mono px-3 py-2 text-right">{need.made}</td>
                    <td
                      className={`mono hidden px-3 py-2 text-right desk:table-cell ${need.printing > 0 ? 'text-busy' : 'text-muted'}`}
                    >
                      {need.printing}
                    </td>
                    <td
                      className={`mono px-3 py-2 text-right ${missingFor !== null ? '' : need.left === 0 ? 'font-semibold text-done' : 'font-semibold text-brass-hi'}`}
                    >
                      {need.left}
                    </td>
                    {missingFor !== null && (
                      <td
                        className={`mono hidden px-3 py-2 text-right font-semibold desk:table-cell ${missing === 0 ? 'text-done' : 'text-brass-hi'}`}
                      >
                        {missing}
                      </td>
                    )}
                    <td className="hidden px-3 py-2 desk:table-cell">
                      <QueueLinks places={need.queues} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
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
      <OrderRuns orderId={order.id} folded={!live} />
      <MadeDialog
        order={order}
        partName={partName}
        isOpen={correcting}
        onClose={() => setCorrecting(false)}
      />
      {putting && (
        <PutIntoQueueDialog order={order} catalog={catalog} onClose={() => setPutting(false)} />
      )}
      <ConfirmDialog
        title={t`Cancel this order?`}
        isOpen={cancelling}
        onClose={() => setCancelling(false)}
        confirmLabel={t`Cancel order`}
        onConfirm={() => act('cancel')}
      >
        <Trans>Nothing more is printed for it.</Trans>
      </ConfirmDialog>
    </>
  );

  /** "Laser mouse, body: black, grey · matte (PLA)". */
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
              .map((id) => named?.find((colour) => colour.id === id)?.name ?? '?')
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
    const effects = effectsText(rule.effects);
    return `${title}: ${values}${effects === '' ? '' : ` · ${effects}`}${materials}`;
  }
}

/**
 * The queues where the order's rows make a part, each a link to the queue's page with the row's
 * cap where it has one (shared order counter spec 8.1).
 */
export function QueueLinks({ places }: { places: Order['needs'][number]['queues'] }) {
  const name = useQueueName();
  const { t } = useLingui();
  if (places.length === 0) return <span className="text-muted">{t`not in a queue`}</span>;
  return (
    <span className="flex flex-col">
      {places.map((place) => (
        <Link
          key={place.rowId}
          {...(place.owner.kind === 'printer'
            ? {
                to: '/printers/$printerId',
                params: { printerId: place.owner.id },
                search: { tab: 'queues' as const },
              }
            : { to: '/queues' })}
          className="inline-flex min-h-11 min-w-11 items-center text-brass-hi"
        >
          {place.cap === null ? name(place) : t`${name(place)} (not more than ${place.cap})`}
        </Link>
      ))}
    </span>
  );
}
