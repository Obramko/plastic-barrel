import { WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { type Order, ordersForecastQuery } from './queries.ts';

/**
 * A mark on an order the forecast ends after its deadline (scheduler rethink spec 9.5): when the
 * queued rows end, or that they are not done within the forecast. With several dates it names the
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
  const mine = forecast.data?.find((one) => one.orderId === order.id);
  if (mine === undefined || !mine.late) return null;
  const day = (at: string) => dates.format(new Date(at), { day: 'numeric', month: 'short' });
  const date = order.dates.length > 1 ? mine.dates.find((one) => one.late) : undefined;
  const at = date === undefined ? mine.at : date.at;
  const end = at === null ? null : day(at);
  let label =
    end === null ? t`Late: not done within four weeks` : t`Late: the forecast ends it ${end}`;
  if (date?.deadline != null) {
    const due = day(date.deadline);
    label =
      end === null
        ? t`${due} will be late: not done within four weeks`
        : t`${due} will be late: the forecast ends it ${end}`;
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
