import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';

export interface CodeRingProps {
  /** When the code stops working. */
  expiresAt: Date;
  /** How long the code works in all, so the ring knows how much is left. */
  lifetimeMs: number;
  now: Date;
  className?: string;
}

/**
 * How long a code still works, as an authenticator app shows it: a brass arc that shrinks as the
 * code ages, with no numbers (kiosk design, section 3). Its name says the minutes left.
 */
export function CodeRing({ expiresAt, lifetimeMs, now, className = 'size-6' }: CodeRingProps) {
  const { t } = useLingui();
  const leftMs = Math.max(0, expiresAt.getTime() - now.getTime());
  const share = lifetimeMs > 0 ? Math.min(1, leftMs / lifetimeMs) : 0;
  const minutes = Math.max(1, Math.ceil(leftMs / 60_000));
  const label = t`The code changes in ${plural(minutes, { one: '# minute', other: '# minutes' })}`;
  const length = 2 * Math.PI * 10;
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 24" className={`shrink-0 ${className}`}>
      <circle cx="12" cy="12" r="10" fill="none" strokeWidth="3" className="stroke-rule" />
      <circle
        cx="12"
        cy="12"
        r="10"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={`${share * length} ${length}`}
        transform="rotate(-90 12 12)"
        className="stroke-brass"
      />
    </svg>
  );
}
