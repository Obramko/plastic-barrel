import { CheckmarkOutline, WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { ProgressBar } from '../../ui/ProgressBar.tsx';
import { Section } from '../../ui/Section.tsx';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { useLateLabel } from './OrderLate.tsx';
import { type Order, type OrderForecast, ordersForecastQuery } from './queries.ts';

/** Every date of an order with how much of it is made and what the forecast says (order dates spec). */
export function OrderDatesView({ order }: { order: Order }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const forecast = useQuery(ordersForecastQuery(api)).data?.find((one) => one.orderId === order.id);
  return (
    <Section title={t`Dates`} divider={false}>
      <ul className="m-0 flex max-w-[62.5rem] list-none flex-col p-0">
        {order.dates.map((date) => {
          const name =
            date.deadline === null
              ? t`No deadline`
              : dates.format(new Date(date.deadline), { day: 'numeric', month: 'long' });
          const { made, quantity: total } = date;
          const count = t`${made} of ${total}`;
          return (
            <li
              key={date.deadline ?? 'open'}
              className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 border-rule border-b py-3 last:border-b-0 desk:grid-cols-[9rem_1fr_7rem]"
            >
              <span className="font-medium">{name}</span>
              <span className="mono text-right desk:order-last">{count}</span>
              <span className="col-span-2 desk:col-span-1">
                <ProgressBar label={name} value={made / total} valueText={count} size="medium" />
              </span>
              <span className="order-last col-span-2 text-meta empty:hidden desk:col-start-2">
                <DateForecast
                  covered={date.covered}
                  forecast={forecast?.dates.find((one) => one.deadline === date.deadline)}
                />
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function DateForecast({
  covered,
  forecast,
}: {
  covered: boolean;
  forecast: OrderForecast['dates'][number] | undefined;
}) {
  const { t } = useLingui();
  const dates = useDates();
  const lateLabel = useLateLabel();
  if (covered) return <StatusMark icon={CheckmarkOutline} tone="text-done" label={t`Ready`} />;
  if (forecast === undefined) return null;
  const end =
    forecast.at === null
      ? null
      : dates.format(new Date(forecast.at), { day: 'numeric', month: 'short' });
  if (forecast.late) {
    return (
      <StatusMark
        icon={WarningAlt}
        tone="text-check"
        truncate={false}
        label={lateLabel(forecast)}
      />
    );
  }
  return (
    <span className="text-muted">
      {end === null
        ? forecast.noEnd === 'caps'
          ? t`The queues print fewer than it needs`
          : t`Not done within four weeks`
        : forecast.deadline === null
          ? t`The forecast ends it ${end}`
          : t`On time: the forecast ends it ${end}`}
    </span>
  );
}
