import { TemperatureHot } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { HeatedBedIcon, NozzleIcon } from '../../ui/heaterIcons.tsx';
import { useHeaterName } from './heaterName.ts';

/** The ring around a heater's icon: its circumference in the 60-unit box, at radius 26. */
const RING = 2 * Math.PI * 26;

/**
 * An icon in a ring whose arc shows a share, such as a heater's power or a fan's speed. The icon
 * takes the active colour while `active` and is grey otherwise; null draws no arc.
 */
export function GaugeRing({
  share,
  active,
  children,
}: {
  share: number | null;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={`relative inline-flex size-15 shrink-0 items-center justify-center ${active ? 'text-busy' : 'text-faint'}`}
    >
      <svg aria-hidden="true" viewBox="0 0 60 60" className="absolute inset-0 size-full -rotate-90">
        <circle cx="30" cy="30" r="26" fill="none" strokeWidth="4" className="stroke-rule" />
        {share !== null && (
          <circle
            data-power={share}
            cx="30"
            cy="30"
            r="26"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
            // A sliver stays visible at the lowest share, so a heater that holds still shows its ring.
            strokeDasharray={`${Math.max(0.04, share) * RING} ${RING}`}
          />
        )}
      </svg>
      {children}
    </span>
  );
}

/**
 * One heater (spec 4.1): its icon in a ring, the temperature and the target. The icon takes the
 * heating colour while the heater has a target and is grey without one; the ring's arc is the power,
 * roughly, as the owner asked, so there is no bar that jumps with every reading. `as` is the element
 * it is drawn as: a list item in the heaters panel, a block elsewhere.
 */
export function HeaterGauge({
  heater,
  as: Element = 'li',
}: {
  heater: PrinterView['snapshot']['heaters'][number];
  as?: 'li' | 'div';
}) {
  const { i18n, t } = useLingui();
  const name = useHeaterName()(heater);
  const degrees = (value: number, digits: number) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const temperature = degrees(heater.temperature, 1);
  const target = degrees(heater.target, 0);
  const heating = heater.target > 0;
  const share =
    !heating || heater.power === null || heater.maxPower === null || heater.maxPower === 0
      ? null
      : Math.min(1, Math.max(0, heater.power / heater.maxPower));
  const percent = share === null ? 0 : Math.round(share * 100);
  const Icon =
    heater.kind === 'extruder'
      ? NozzleIcon
      : heater.kind === 'bed'
        ? HeatedBedIcon
        : TemperatureHot;
  return (
    <Element data-heating={heating} className="flex min-w-0 items-center gap-3">
      <GaugeRing share={share} active={heating}>
        <Icon size={24} aria-hidden="true" />
      </GaugeRing>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-muted">{name}</span>
        <span className="mono font-semibold text-heading">{t`${temperature} °C`}</span>
        <span className="mono text-meta text-muted">
          {heating ? t`target ${target} °C` : <Trans>off</Trans>}
          {share !== null && <span className="sr-only">{`, ${t`power ${percent}%`}`}</span>}
        </span>
      </span>
    </Element>
  );
}
