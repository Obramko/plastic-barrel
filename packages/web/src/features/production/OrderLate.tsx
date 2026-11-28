import { WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { ordersForecastQuery } from './queries.ts';

/**
 * A mark on an order the forecast ends after its deadline (scheduler rethink spec 9.5): when the
 * queued rows end, or that they are not done within the forecast. Nothing for an order on time or
 * one the forecast cannot say about.
 */
export function OrderLate({ orderId, className = '' }: { orderId: string; className?: string }) {
  const { t } = useLingui();
  const api = useApi();
  const dates = useDates();
  const forecast = useQuery(ordersForecastQuery(api));
  const mine = forecast.data?.find((one) => one.orderId === orderId);
  if (mine === undefined || !mine.late) return null;
  const label =
    mine.at === null
      ? t`Late: not done within four weeks`
      : t`Late: the forecast ends it ${dates.format(new Date(mine.at), { day: 'numeric', month: 'short' })}`;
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
