import { PauseOutline } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import { useNow } from './clock.ts';
import { useHold, useHoldSummary } from './hold.ts';

/**
 * A line at the top of every page while clearing is on hold (spec 4.2.15): until when, why and who
 * set it, as in "Clearing on hold until 17:00: visitors on site — set by whiskers". It is announced
 * once when it appears.
 */
export function HoldBanner() {
  const { t } = useLingui();
  const hold = useHold();
  const now = useNow();
  const summary = useHoldSummary();
  if (hold === null) return null;
  const by = hold.setBy;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-control border border-check bg-[color-mix(in_srgb,var(--color-check)_14%,var(--color-ground))] px-3 py-2.5 font-medium text-text"
    >
      <PauseOutline size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />
      <p className="m-0 min-w-0">
        {summary(hold, now)} <span className="text-muted">{t`— set by ${by}`}</span>
      </p>
    </div>
  );
}
