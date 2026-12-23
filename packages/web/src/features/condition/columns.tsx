import { WarningAlt } from '@carbon/icons-react';
import { useLingui } from '@lingui/react/macro';
import type { ConditionColumn } from '@plastic-barrel/core';
import type { ReactNode } from 'react';
import { useDates } from '../../app/dates.ts';
import { StatusMark } from '../../ui/StatusMark.tsx';
import { FilamentMark, useFilamentSigns } from '../farm/FilamentMark.tsx';
import { FILAMENT_STATE_ORDER } from '../farm/filamentSigns.ts';
import { useCheckReason } from '../farm/states.tsx';
import { usePrinterStatus } from '../farm/status.ts';
import { useWarningSummary } from '../farm/WarningMark.tsx';
import { SpoolGramsSource } from '../spools/SpoolGrams.tsx';
import { useSpoolTitle } from '../spools/spoolTitle.ts';
import {
  bedOverLimit,
  type ConditionRow,
  concern,
  FAILED_SHARE_MARK,
  failedShare,
  idleShare,
  latestBed,
  REJECT_SHARE_MARK,
  rejectShare,
} from './condition.ts';
import { TimeBar } from './TimeBar.tsx';

export interface ConditionColumnText {
  id: ConditionColumn;
  group: string;
  label: string;
  /** What the column counts, under its box in the column menu. */
  hint: string;
  numeric: boolean;
  cell: (row: ConditionRow) => ReactNode;
  /** "Label value" for a phone's card; null when the printer has nothing to say there. */
  short: (row: ConditionRow) => string | null;
  /** What the column sorts by, ascending. */
  sortKey: (row: ConditionRow) => number | string;
}

/** Marked in the check colour with an icon, so colour is not the only sign. */
function Marked({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <span className="inline-flex items-center gap-1 text-check">
      <WarningAlt size={14} aria-hidden="true" className="shrink-0" />
      {children}
    </span>
  );
}

function None() {
  return <span className="text-faint">—</span>;
}

/**
 * Every column the table can show, in its order, with the words and the cells of each.
 */
export function useConditionColumns(now: Date): ConditionColumnText[] {
  const { t, i18n } = useLingui();
  const spoolTitle = useSpoolTitle();
  const dates = useDates();
  const status = usePrinterStatus();
  const signsOf = useFilamentSigns();
  const reason = useCheckReason();
  const warnings = useWarningSummary();
  const n = (value: number, digits = 0) =>
    i18n.number(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const percent = (share: number) => {
    const value = n(share * 100, 1);
    return t`${value} %`;
  };
  /** A share in whole percent, where the column has no room for more. */
  const wholePercent = (share: number) => {
    const value = n(share * 100);
    return t`${value} %`;
  };
  const mm = (value: number) => {
    const shown = n(value, 2);
    return t`${shown} mm`;
  };
  /** A change in millimetres with its sign, so "+0.09 mm" reads as a bed that got worse. */
  const drift = (value: number) => {
    const shown = i18n.number(Math.abs(value), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    const sign = value > 0 ? '+' : value < 0 ? '−' : '';
    return t`${sign}${shown} mm`;
  };
  /** A short span to the second: "4 min 10 s", "1 hr 2 min 5 s". */
  const span = (seconds: number) => {
    const unit = (value: number, name: 'hour' | 'minute' | 'second') =>
      i18n.number(value, { style: 'unit', unit: name, unitDisplay: 'short' });
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return [
      h > 0 ? unit(h, 'hour') : null,
      h > 0 || m > 0 ? unit(m, 'minute') : null,
      unit(s, 'second'),
    ]
      .filter((part) => part !== null)
      .join(' ');
  };
  const bedDrift = ({ stats }: ConditionRow) =>
    stats.bed.firstMm === null || stats.bed.lastMm === null
      ? null
      : stats.bed.lastMm - stats.bed.firstMm;
  const days = (at: Date) => Math.max(0, Math.floor((now.getTime() - at.getTime()) / 86_400_000));
  const ago = (iso: string | null) => {
    if (iso === null) return null;
    const count = days(new Date(iso));
    return count === 0 ? t`today` : t({ message: `${count} d ago`, comment: 'days ago, short' });
  };
  const date = (iso: string) => dates.format(new Date(iso), { day: 'numeric', month: 'short' });
  const host = (row: ConditionRow) => row.printer.snapshot.health.host;
  const G = {
    state: t({ context: 'condition columns', message: 'State' }),
    bed: t({ context: 'condition columns', message: 'Bed' }),
    quality: t({ context: 'condition columns', message: 'Quality in the period' }),
    time: t({ context: 'condition columns', message: 'Time in the period' }),
    mileage: t({ context: 'condition columns', message: 'Mileage' }),
    material: t({ context: 'condition columns', message: 'Nozzle and filament' }),
    host: t({ context: 'condition columns', message: 'Host and hardware' }),
  };
  return [
    {
      id: 'state',
      group: G.state,
      label: t`State`,
      hint: t`Printing, idle, needs a check; it always shows`,
      numeric: false,
      cell: (row) => {
        const look = status(row.printer, now).look;
        return <StatusMark icon={look.icon} tone={look.tone} label={look.label} truncate={false} />;
      },
      short: () => null,
      // Ascending puts the worst first.
      sortKey: (row) => -concern(row),
    },
    {
      id: 'check',
      group: G.state,
      label: t`Why check`,
      hint: t`What made the printer wait for a check`,
      numeric: false,
      cell: ({ printer }) =>
        printer.needsCheck === null ? (
          <None />
        ) : (
          <span className="text-check">{reason(printer.needsCheck.reason)}</span>
        ),
      short: ({ printer }) =>
        printer.needsCheck === null ? null : reason(printer.needsCheck.reason),
      sortKey: ({ printer }) => (printer.needsCheck === null ? 1 : 0),
    },
    {
      id: 'warnings',
      group: G.state,
      label: t`Warnings`,
      hint: t`The host, the drivers, Klipper and Moonraker, the bed`,
      numeric: false,
      cell: ({ printer }) => {
        const summary = warnings(printer);
        return summary === null ? <None /> : <Marked on>{summary.names}</Marked>;
      },
      short: ({ printer }) => warnings(printer)?.text ?? null,
      sortKey: ({ printer }) => -printer.warnings.length,
    },
    {
      id: 'checked',
      group: G.state,
      label: t`Last checked`,
      hint: t`When a person last marked a check as done`,
      numeric: false,
      cell: ({ stats }) => ago(stats.lastCheckedAt) ?? <None />,
      short: () => null,
      sortKey: ({ stats }) => (stats.lastCheckedAt === null ? 0 : Date.parse(stats.lastCheckedAt)),
    },
    {
      id: 'bed',
      group: G.bed,
      label: t`Bed level`,
      hint: t`The newest measurement: the highest point minus the lowest`,
      numeric: true,
      cell: ({ printer }) => {
        const bed = latestBed(printer);
        return bed === null ? (
          <None />
        ) : (
          <Marked on={bedOverLimit(printer)}>{mm(bed.deviationMm)}</Marked>
        );
      },
      short: ({ printer }) => {
        const bed = latestBed(printer);
        if (bed === null) return null;
        const value = mm(bed.deviationMm);
        return t({ context: 'condition card', message: `bed ${value}` });
      },
      sortKey: ({ printer }) => -(latestBed(printer)?.deviationMm ?? -1),
    },
    {
      id: 'bedAt',
      group: G.bed,
      label: t`Bed measured`,
      hint: t`When the newest bed measurement ran`,
      numeric: false,
      cell: ({ printer }) => {
        const bed = latestBed(printer);
        return bed === null ? <None /> : date(bed.at);
      },
      short: () => null,
      sortKey: ({ printer }) => Date.parse(latestBed(printer)?.at ?? '1970-01-01'),
    },
    {
      id: 'bedTime',
      group: G.bed,
      label: t`Bed measurement`,
      hint: t`How long the farm’s own measurement takes: the middle of the last five`,
      numeric: true,
      cell: ({ stats }) => (stats.bed.measureS === null ? <None /> : span(stats.bed.measureS)),
      short: () => null,
      sortKey: ({ stats }) => -(stats.bed.measureS ?? -1),
    },
    {
      id: 'bedDrift',
      group: G.bed,
      label: t`Bed drift`,
      hint: t`How far the bed level moved in the period: the newest measurement minus the oldest`,
      numeric: true,
      cell: (row) => {
        const value = bedDrift(row);
        return value === null ? <None /> : drift(value);
      },
      short: () => null,
      sortKey: (row) => -(bedDrift(row) ?? Number.NEGATIVE_INFINITY),
    },
    {
      id: 'nozzle',
      group: G.material,
      label: t`Nozzle`,
      hint: t`From the printer’s model and profile`,
      numeric: false,
      cell: ({ profile }) => {
        const size = profile?.nozzleDiameters[0];
        if (size === undefined) return <None />;
        const value = n(size, 1);
        return profile?.nozzleType == null ? t`${value} mm` : t`${value} mm, ${profile.nozzleType}`;
      },
      short: ({ profile }) => {
        const size = profile?.nozzleDiameters[0];
        if (size === undefined) return null;
        const value = n(size, 1);
        return t({ context: 'condition card', message: `nozzle ${value} mm` });
      },
      sortKey: ({ profile }) => profile?.nozzleDiameters[0] ?? 0,
    },
    {
      id: 'spool',
      group: G.material,
      label: t`Spool`,
      hint: t`Material, colour and what is left`,
      numeric: false,
      cell: ({ printer }) => {
        const spool = printer.spool;
        if (spool === null) return <None />;
        const name = spoolTitle(spool);
        const left = spool.remainingG === null ? null : Math.round(spool.remainingG);
        return (
          <span className="flex min-w-0 items-baseline gap-2">
            <span>{name}</span>
            {left !== null && (
              <span className="inline-flex shrink-0 items-center gap-1 text-muted">
                <span className="mono">{t`${left} g`}</span>
                <SpoolGramsSource spool={spool} printerId={printer.id} />
              </span>
            )}
          </span>
        );
      },
      short: ({ printer }) => {
        const spool = printer.spool;
        if (spool === null) return null;
        const title = spoolTitle(spool);
        if (spool.remainingG === null) return title;
        const left = Math.round(spool.remainingG);
        return t`${title} ${left} g`;
      },
      sortKey: ({ printer }) => printer.spool?.remainingG ?? -1,
    },
    {
      id: 'rejects',
      group: G.quality,
      label: t`Rejects`,
      hint: t`Rejected parts out of all the period’s finished parts`,
      numeric: true,
      cell: ({ stats }) => {
        const share = rejectShare(stats);
        return share === null ? (
          <None />
        ) : (
          <Marked on={share >= REJECT_SHARE_MARK}>{percent(share)}</Marked>
        );
      },
      short: ({ stats }) => {
        const share = rejectShare(stats);
        if (share === null) return null;
        const value = percent(share);
        return t({ context: 'condition card', message: `rejects ${value}` });
      },
      sortKey: ({ stats }) => -(rejectShare(stats) ?? -1),
    },
    {
      id: 'failed',
      group: G.quality,
      label: t`Failed prints`,
      hint: t`Prints that stopped with an error or were cancelled, the printer’s own history included`,
      numeric: true,
      cell: ({ stats }) =>
        stats.ended === 0 ? (
          <None />
        ) : (
          <Marked on={(failedShare(stats) ?? 0) >= FAILED_SHARE_MARK}>
            {t`${stats.failed} of ${stats.ended}`}
          </Marked>
        ),
      short: ({ stats }) =>
        stats.failed === 0
          ? null
          : t({ context: 'condition card', message: `failed ${stats.failed} of ${stats.ended}` }),
      sortKey: ({ stats }) => -(failedShare(stats) ?? -1),
    },
    {
      id: 'time',
      group: G.time,
      label: t`Time in the period`,
      hint: t`Printing, waiting for a person, idle and unavailable; the number is the idle share, waits included`,
      numeric: true,
      cell: ({ stats }) => {
        const share = idleShare(stats);
        if (share === null) return <None />;
        return (
          <span className="inline-flex flex-col items-end gap-1">
            <span className="mono">{wholePercent(share)}</span>
            <TimeBar time={stats.time} />
          </span>
        );
      },
      short: ({ stats }) => {
        const share = idleShare(stats);
        if (share === null) return null;
        const value = percent(share);
        return t({ context: 'condition card', message: `idle ${value}` });
      },
      // Ascending puts the most idle first.
      sortKey: ({ stats }) => -(idleShare(stats) ?? -1),
    },
    {
      id: 'hours',
      group: G.mileage,
      label: t`Print hours`,
      hint: t`Since the printer’s first print, from its own history before the farm`,
      numeric: true,
      cell: ({ stats }) => {
        const hours = n(stats.printedS / 3600);
        return t`${hours} h`;
      },
      short: () => null,
      sortKey: ({ stats }) => -stats.printedS,
    },
    {
      id: 'prints',
      group: G.mileage,
      label: t`Prints`,
      hint: t`Finished prints, from the printer’s own history before the farm too`,
      numeric: true,
      cell: ({ stats }) => n(stats.prints),
      short: () => null,
      sortKey: ({ stats }) => -stats.prints,
    },
    {
      id: 'filament',
      group: G.mileage,
      label: t`Filament used`,
      hint: t`Metres of filament the prints used, from the printer’s own history too`,
      numeric: true,
      cell: ({ stats }) => {
        const metres = n(stats.filamentMm / 1000);
        return t`${metres} m`;
      },
      short: () => null,
      sortKey: ({ stats }) => -stats.filamentMm,
    },
    {
      id: 'cpu',
      group: G.host,
      label: t`Host CPU`,
      hint: t`The temperature of the printer’s computer now`,
      numeric: true,
      cell: (row) => {
        const c = host(row)?.cpuTemperature ?? null;
        if (c === null) return <None />;
        const hot = row.printer.warnings.some((w) => w.condition === 'host_overheating');
        const value = n(c, 1);
        return <Marked on={hot}>{t`${value} °C`}</Marked>;
      },
      short: () => null,
      sortKey: (row) => -(host(row)?.cpuTemperature ?? -1),
    },
    {
      id: 'uptime',
      group: G.host,
      label: t`Up for`,
      hint: t`How long the printer’s computer has run since it started`,
      numeric: true,
      cell: (row) => {
        const booted = host(row)?.bootedAtS ?? null;
        if (booted === null) return <None />;
        const hours = Math.max(0, (now.getTime() / 1000 - booted) / 3600);
        const d = Math.floor(hours / 24);
        const h = Math.floor(hours % 24);
        return d > 0 ? t`${d} d ${h} h` : t`${h} h`;
      },
      short: () => null,
      sortKey: (row) => host(row)?.bootedAtS ?? Number.MAX_SAFE_INTEGER,
    },
    {
      id: 'config',
      group: G.host,
      label: t`Config changed`,
      hint: t`When a configuration file last changed after the farm first saw it`,
      numeric: false,
      cell: ({ stats }) => ago(stats.configChangedAt) ?? <None />,
      short: () => null,
      sortKey: ({ stats }) =>
        -(stats.configChangedAt === null ? 0 : Date.parse(stats.configChangedAt)),
    },
    {
      id: 'sensor',
      group: G.host,
      label: t`Filament sensor`,
      hint: t`Whether it is on and sees filament`,
      numeric: false,
      cell: ({ printer }) => {
        if (printer.snapshot.filamentSensors.length === 0) return <None />;
        return <FilamentMark printer={printer} />;
      },
      short: () => null,
      // The worst sign of any head counts; printers without a sensor come last.
      sortKey: ({ printer }) =>
        Math.min(
          ...signsOf(printer).map(({ state }) => FILAMENT_STATE_ORDER.indexOf(state)),
          FILAMENT_STATE_ORDER.length,
        ),
    },
    {
      id: 'cameras',
      group: G.host,
      label: t`Cameras`,
      hint: t`How many cameras the printer has`,
      numeric: true,
      cell: ({ printer }) => n(printer.cameras.length),
      short: () => null,
      sortKey: ({ printer }) => -printer.cameras.length,
    },
    {
      id: 'power',
      group: G.host,
      label: t`Power`,
      hint: t`The power source the printer takes`,
      numeric: false,
      cell: ({ printer }) => printer.power?.sourceName ?? <None />,
      short: () => null,
      sortKey: ({ printer }) => printer.power?.sourceName ?? '',
    },
  ];
}
