import { WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Brand } from '../../app/Brand.tsx';
import { useNow } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';

export interface ScreenSaverProps {
  /** How many printers need someone; 0 shows no count. */
  needCount: number;
  onWake: () => void;
}

/**
 * The kiosk's screen saver (kiosk design, section 11): the logo, the clock and how many printers
 * need someone, over a dimmed page. The first touch only wakes the screen: the layer takes it, so
 * nothing under it is pressed.
 */
export function ScreenSaver({ needCount, onWake }: ScreenSaverProps) {
  const { t } = useLingui();
  const dates = useDates();
  const now = useNow(1_000);
  return (
    <button
      type="button"
      aria-label={t`Touch the screen to wake it`}
      data-testid="screen-saver"
      className="fixed inset-0 z-50 flex w-full cursor-pointer border-0 text-text flex-col items-center justify-center gap-6 bg-ground/85 backdrop-blur-md"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onWake();
      }}
      onClickCapture={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.preventDefault();
        onWake();
      }}
    >
      <Brand height={80} animate="loop" />
      <time dateTime={now.toISOString()} className="mono text-clock">
        {dates.time(now)}
      </time>
      {needCount > 0 && (
        <span className="flex items-center gap-2 text-label">
          <WarningAlt size={20} aria-hidden className="text-check" />
          {t`${plural(needCount, { one: '# printer needs you', other: '# printers need you' })}`}
        </span>
      )}
      <span className="text-muted">
        <Trans>Touch the screen to wake it</Trans>
      </span>
    </button>
  );
}
