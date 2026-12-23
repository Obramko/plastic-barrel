import { WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { type Order, type OrderForecast, ordersForecastQuery } from './queries.ts';

/** What a late mark says: the day the forecast ends it, or why there is none. */
export function useLateLabel(): (late: Pick<OrderForecast, 'at' | 'noEnd'>) => string {
  const { t } = useLingui();
  const dates = useDates();
  return ({ at, noEnd }) => {
    if (at !== null) {
      const end = dates.format(new Date(at), { day: 'numeric', month: 'short' });
      return t`Late: the forecast ends it ${end}`;
    }
    if (noEnd === 'caps') return t`Late: the queues print fewer than it needs`;
    if (noEnd === 'unknown') return t`Late: the end is not known`;
    return t`Late: not done within four weeks`;
  };
}

/**
 * A mark on an order the forecast ends after its deadline (scheduler rethink spec 9.5): when the
 * queued rows end, or why the forecast gives no end. With several dates it names the
 * first late one. Nothing for an order on time or one the forecast cannot say about.
 */
export function OrderLate({
  order,
  className = '',
}: {
  order: Pick<Order, 'id' | 'dates'>;
  className?: string;
}) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const forecast = useQuery(ordersForecastQuery(api));
  const lateLabel = useLateLabel();
  const mine = forecast.data?.find((one) => one.orderId === order.id);
  if (mine === undefined || !mine.late) return null;
  const day = (at: string) => dates.format(new Date(at), { day: 'numeric', month: 'short' });
  const date = order.dates.length > 1 ? mine.dates.find((one) => one.late) : undefined;
  const at = date === undefined ? mine.at : date.at;
  const noEnd = date === undefined ? mine.noEnd : date.noEnd;
  let label = lateLabel({ at, noEnd });
  if (date?.deadline != null) {
    const due = day(date.deadline);
    if (at !== null) {
      const end = day(at);
      label = t`${due} will be late: the forecast ends it ${end}`;
    } else if (noEnd === 'caps')
      label = t`${due} will be late: the queues print fewer than it needs`;
    else if (noEnd === 'unknown') label = t`${due} will be late: the end is not known`;
    else label = t`${due} will be late: not done within four weeks`;
  }
  return (
    <StatusMark
      icon={WarningAlt}
      tone="text-check"
      truncate={false}
      label={label}
      className={`text-meta ${className}`}
    />
  );
}
