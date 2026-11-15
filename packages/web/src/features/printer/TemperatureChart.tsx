import { ViewOff } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useDates } from '../../app/dates.ts';
import { mergePrinter } from '../../app/events.ts';
import { PRINTERS_KEY } from '../../app/printers.ts';
import { Alert } from '../../ui/Alert.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { Panel } from './panels.tsx';
import {
  linePath,
  summarise,
  type TemperatureHistory,
  type TemperatureSeries,
  temperatureScale,
  temperaturesQuery,
  timeTicks,
} from './temperatures.ts';

type Period = '30' | '60';

/** A row of the table: a grid of four numbers under the sensor on a phone, a table row on a computer. */
const ROW = 'grid grid-cols-4 gap-x-3 desk:table-row';
/** A number cell, and its column's header: right-aligned, spaced from the next on a computer. */
const NUMBER = 'block text-right desk:table-cell desk:pr-3';

/** One colour per line, in order; the classes are spelled out so Tailwind finds them. */
const STROKES = [
  'stroke-series-1',
  'stroke-series-2',
  'stroke-series-3',
  'stroke-series-4',
  'stroke-series-5',
  'stroke-series-6',
];
const SWATCHES = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
];

const KIND_ORDER: Record<TemperatureSeries['kind'], number> = {
  extruder: 0,
  bed: 1,
  heater: 2,
  mcu: 3,
  host: 4,
  sensor: 5,
};

const PREFIXES = ['heater_generic ', 'temperature_sensor ', 'temperature_fan '];

/** Nozzles first, then beds, other heaters and sensors, so colours stay put between printers. */
function ordered(series: readonly TemperatureSeries[]): TemperatureSeries[] {
  return [...series].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id),
  );
}

function useSeriesName(): (series: TemperatureSeries) => string {
  const { t } = useLingui();
  return (series) => {
    if (series.id === 'heater_bed') return t`Bed`;
    if (series.id === 'extruder') return t`Nozzle`;
    const extruder = /^extruder(\d+)$/.exec(series.id);
    if (extruder !== null) {
      const number = Number(extruder[1]) + 1;
      return t`Nozzle ${number}`;
    }
    const prefix = PREFIXES.find((candidate) => series.id.startsWith(candidate));
    return prefix === undefined ? series.id : series.id.slice(prefix.length);
  };
}

/** The width the element has on screen, so the chart draws at its real size and text stays legible. */
export function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const HEIGHT = 220;
const MARGIN = { top: 12, right: 12, bottom: 24, left: 36 };

/**
 * The lines: one per shown series, its target dashed in the same colour. Decorative; the table
 * reads. Every series keeps the colour of its place among all of them, hidden ones included, so
 * hiding a line never recolours the others.
 */
function Lines({
  history,
  series,
  hidden,
  width,
  minutes,
}: {
  history: TemperatureHistory;
  series: TemperatureSeries[];
  hidden: ReadonlySet<string>;
  width: number;
  minutes: number;
}) {
  const dates = useDates();
  const shown = series.filter((one) => !hidden.has(one.id));
  const count = series[0]?.temperatures.length ?? 0;
  const intervalMs = history.intervalS * 1000;
  const startMs = Date.parse(history.from);
  const endMs = startMs + Math.max(0, count - 1) * intervalMs;
  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const scale = temperatureScale(shown);
  const windowStart = endMs - minutes * 60_000;
  const x = (ms: number) => MARGIN.left + ((ms - windowStart) / (endMs - windowStart)) * plotWidth;
  const xi = (index: number) => x(startMs + index * intervalMs);
  const y = (value: number) =>
    MARGIN.top + plotHeight - ((value - scale.min) / (scale.max - scale.min)) * plotHeight;
  const ticks = timeTicks(windowStart, endMs, minutes <= 30 ? 5 : 10);
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={HEIGHT}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      className="block overflow-visible"
    >
      {scale.ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={MARGIN.left}
            x2={width - MARGIN.right}
            y1={y(tick)}
            y2={y(tick)}
            className="stroke-rule"
          />
          <text
            x={MARGIN.left - 6}
            y={y(tick)}
            textAnchor="end"
            dominantBaseline="middle"
            className="mono fill-muted text-meta"
          >
            {tick}
          </text>
        </g>
      ))}
      {ticks.map((tick) => (
        <text
          key={tick}
          x={x(tick)}
          y={HEIGHT - 6}
          textAnchor="middle"
          className="mono fill-muted text-meta"
        >
          {dates.time(new Date(tick))}
        </text>
      ))}
      {series.map((one, index) => {
        if (hidden.has(one.id)) return null;
        const stroke = STROKES[index % STROKES.length];
        return (
          <g key={one.id} data-series={one.id}>
            {one.targets !== null && (
              <path
                data-line="target"
                d={linePath(one.targets, xi, y, true)}
                fill="none"
                strokeWidth={1.25}
                strokeDasharray="5 4"
                className={`${stroke} opacity-70`}
              />
            )}
            <path
              data-line="temperature"
              d={linePath(one.temperatures, xi, y)}
              fill="none"
              strokeWidth={2}
              strokeLinejoin="round"
              className={stroke}
            />
          </g>
        );
      })}
    </svg>
  );
}

function Chart({
  history,
  minutes,
  hidden,
  onToggle,
}: {
  history: TemperatureHistory;
  minutes: number;
  hidden: ReadonlySet<string>;
  /** Hides or shows one series; without it the names are only shown. */
  onToggle: ((id: string) => void) | null;
}) {
  const { i18n, t } = useLingui();
  const name = useSeriesName();
  const { ref, width } = useWidth(640);
  const series = ordered(history.series);
  const degrees = (value: number | null) => {
    if (value === null) return '—';
    const temperature = i18n.number(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return t`${temperature} °C`;
  };

  return (
    <div className="flex flex-col gap-4">
      <div ref={ref} className="flex min-w-0 flex-col gap-2">
        <Lines history={history} series={series} hidden={hidden} width={width} minutes={minutes} />
        <ul
          aria-label={t`Line styles`}
          className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta text-muted"
        >
          <li className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="inline-block w-4 border-current border-t-2" />
            {t`Solid: temperature`}
          </li>
          {series.some((one) => one.targets !== null) && (
            <li className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block w-4 border-current border-t-2 border-dashed"
              />
              {t`Dashed: target`}
            </li>
          )}
          {onToggle !== null && <li>{t`Press a sensor below to hide or show its line.`}</li>}
        </ul>
      </div>
      {/* On a phone a row takes two lines, the sensor above its four numbers (style guide, Table). */}
      <table className="block w-full border-collapse text-left desk:table">
        <caption className="sr-only">
          {t({
            message: plural(minutes, {
              one: 'Temperatures over the last # minute',
              other: 'Temperatures over the last # minutes',
            }),
          })}
        </caption>
        <thead className="block desk:table-header-group">
          <tr className={`${ROW} text-meta text-muted`}>
            <th scope="col" className="hidden py-1 pr-3 font-medium desk:table-cell">
              <Trans>Sensor</Trans>
            </th>
            <th scope="col" className={`${NUMBER} py-1 font-medium`}>
              <Trans>Now</Trans>
            </th>
            <th scope="col" className={`${NUMBER} py-1 font-medium`}>
              <Trans>Target</Trans>
            </th>
            <th scope="col" className={`${NUMBER} py-1 font-medium`}>
              <Trans>Lowest</Trans>
            </th>
            <th scope="col" className={`${NUMBER} py-1 font-medium desk:pr-0`}>
              <Trans>Highest</Trans>
            </th>
          </tr>
        </thead>
        <tbody className="block desk:table-row-group">
          {series.map((one, index) => {
            const summary = summarise(one);
            const off = hidden.has(one.id);
            const label = (
              <>
                <span
                  aria-hidden="true"
                  className={`inline-block h-0.5 w-4 shrink-0 rounded-full ${SWATCHES[index % SWATCHES.length]} ${off ? 'opacity-30' : ''}`}
                />
                {name(one)}
                {off && <ViewOff size={16} aria-hidden="true" className="shrink-0" />}
              </>
            );
            return (
              <tr
                key={one.id}
                data-hidden={off || undefined}
                className={`${ROW} border-rule border-t ${off ? 'text-muted' : ''}`}
              >
                <th
                  scope="row"
                  className="col-span-4 pt-1.5 pr-3 font-normal desk:table-cell desk:pb-1.5"
                >
                  {onToggle === null ? (
                    <span className="inline-flex items-center gap-2">
                      {label}
                      {off && <span className="sr-only">{t`Not on the chart`}</span>}
                    </span>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={!off}
                      title={off ? t`Not on the chart` : undefined}
                      onClick={() => onToggle(one.id)}
                      className="-mx-2 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-control border-0 bg-transparent px-2 text-left text-inherit"
                    >
                      {label}
                    </button>
                  )}
                </th>
                <td className={`${NUMBER} mono py-1.5`}>{degrees(summary.now)}</td>
                <td className={`${NUMBER} mono py-1.5 text-muted`}>
                  {summary.target === null ? (
                    '—'
                  ) : summary.target === 0 ? (
                    <Trans>off</Trans>
                  ) : (
                    degrees(summary.target)
                  )}
                </td>
                <td className={`${NUMBER} mono py-1.5 text-muted`}>{degrees(summary.lowest)}</td>
                <td className={`${NUMBER} mono py-1.5 text-muted desk:pr-0`}>
                  {degrees(summary.highest)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Which series the printer leaves off its chart, and a way to change that for everyone
 * (`PUT /api/printers/{id}/hidden-temperature-series`). A change shows at once and stays unless the
 * server refuses it; a newer list from the server, such as someone else's change, replaces it.
 */
function useHiddenSeries(printer: PrinterView) {
  const { t } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const stored = printer.hiddenTemperatureSeries;
  const [local, setLocal] = useState<{ from: readonly string[]; hidden: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hidden = local !== null && local.from === stored ? local.hidden : stored;

  async function toggle(id: string) {
    const next = hidden.includes(id) ? hidden.filter((one) => one !== id) : [...hidden, id];
    setLocal({ from: stored, hidden: next });
    setError(null);
    try {
      const { data, error: failure } = await api.PUT(
        '/api/printers/{id}/hidden-temperature-series',
        {
          params: { path: { id: printer.id } },
          body: { series: next },
        },
      );
      if (data === undefined) {
        setLocal(null);
        setError(failure?.error ?? t`The server did not change the chart.`);
        return;
      }
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) => mergePrinter(list, data));
    } catch {
      setLocal(null);
      setError(t`Could not reach the server. Try again in a moment.`);
    }
  }

  return { hidden: new Set(hidden), toggle, error };
}

export interface TemperaturePanelProps {
  printer: PrinterView;
  /** Whether the user may hide and show series for everyone (`printers.operate`). */
  canOperate: boolean;
}

/**
 * Heaters and temperature sensors over the last half hour or hour, in the spirit of Fluidd's graph:
 * one line per heater or sensor, its target dashed. The table under it carries the same facts in
 * words, for screen readers and for anyone who wants the numbers. Its sensor names double as the
 * legend: pressing one hides or shows that line for everyone who looks at the printer.
 */
export function TemperaturePanel({ printer, canOperate }: TemperaturePanelProps) {
  const { t } = useLingui();
  const [period, setPeriod] = useState<Period>('30');
  const minutes = Number(period);
  const history = useQuery({
    ...temperaturesQuery(useApi(), printer.id, minutes),
    placeholderData: (previous) => previous,
  });
  const { hidden, toggle, error } = useHiddenSeries(printer);

  return (
    <Panel
      title={t`Temperatures`}
      aside={
        <SegmentedControl
          label={t`Period`}
          options={[
            { id: '30', label: t`30 min` },
            { id: '60', label: t`60 min` },
          ]}
          value={period}
          onChange={setPeriod}
        />
      }
    >
      {history.data === undefined ? (
        <p className="m-0 text-muted">
          {history.isError ? (
            <Trans>Could not load the temperatures.</Trans>
          ) : (
            <Trans>Loading the temperatures…</Trans>
          )}
        </p>
      ) : history.data.series.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No temperatures yet. They appear once the printer is connected.</Trans>
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {error !== null && <Alert tone="error">{error}</Alert>}
          <Chart
            history={history.data}
            minutes={minutes}
            hidden={hidden}
            onToggle={canOperate ? (id) => void toggle(id) : null}
          />
        </div>
      )}
    </Panel>
  );
}
