import { MisuseOutline, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { daysLeft, REMIND_MONTH_DAYS } from '@plastic-barrel/core';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';

/**
 * What a connection's card says of its key (AI key expiry spec): nothing without a date, the date
 * while it is far, in the colour of a check from a month before it, and in the colour of an error
 * once a check found the key rejected.
 */
export function KeyState({
  connection,
}: {
  connection: { keyValidUntil?: string | null; keyRejectedAt?: string | null };
}) {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow(60_000);
  const { keyValidUntil, keyRejectedAt } = connection;
  if (keyRejectedAt != null) {
    const since = dates.format(new Date(keyRejectedAt), { day: 'numeric', month: 'short' });
    return (
      <StatusMark
        icon={MisuseOutline}
        tone="text-err"
        truncate={false}
        className="text-meta"
        label={t`Key does not work since ${since}`}
      />
    );
  }
  if (keyValidUntil == null) return null;
  const date = dates.calendarDay(keyValidUntil, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const left = daysLeft(keyValidUntil, dates.day(now));
  if (left > REMIND_MONTH_DAYS) {
    return <span className="text-meta text-muted">{t`Key valid until ${date}`}</span>;
  }
  const label =
    left < 0
      ? t`Key expired on ${date}`
      : left === 0
        ? t`Key expires today`
        : left === 1
          ? t`Key expires tomorrow`
          : t`Key expires in ${plural(left, { one: '# day', other: '# days' })}`;
  return (
    <StatusMark
      icon={WarningAlt}
      tone="text-check"
      truncate={false}
      className="text-meta"
      label={label}
    />
  );
}
