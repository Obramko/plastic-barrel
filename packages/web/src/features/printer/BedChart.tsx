import { useLingui } from '@lingui/react/macro';
import { useDates } from '../../app/dates.ts';
import {
  BED_RANGES,
  type BedHistory,
  type BedKind,
  type BedPoint,
  type BedRange,
  deviationScale,
  pointsPath,
  timeAxis,
} from './bedChart.ts';
import { useWidth } from './TemperatureChart.tsx';

const HEIGHT = 220;
const MARGIN = { top: 14, right: 12, bottom: 24, left: 40 };
/** Below this a label would crowd its limit line's neighbour, so it moves to the other side. */
const LABEL_GAP = 16;

/** Formats a deviation or a limit in millimetres, as the panel does. */
export function useMillimetres() {
  const { i18n, t } = useLingui();
  return {
    /** A measured deviation: always two decimals, so values line up. */
    deviation(mm: number): string {
      const value = i18n.number(mm, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return t`${value} mm`;
    },
    /** A limit: as short as it can be, "0.5" or "1". */
    limit(mm: number): string {
      const value = i18n.number(mm, { maximumFractionDigits: 2 });
      return t`${value} mm`;
    },
  };
}

export interface BedChartProps {
  history: BedHistory;
  range: BedRange;
  /** The end of the time axis. */
  nowMs: number;
  /** The limits that apply, one line each; a kind without one has no line. */
  limits: Partial<Record<BedKind, number>>;
}

/**
 * Deviation over time. Controlled measurements are filled points joined by a line; quick meshes
 * are small hollow points with no line. Each series has its own dashed limit line. Decorative:
 * the table next to it carries every number.
 */
export function BedChart({ history, range, nowMs, limits }: BedChartProps) {
  const { i18n, t } = useLingui();
  const dates = useDates();
  const mm = useMillimetres();
  const { ref, width } = useWidth(640);
  const plotWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const startMs = nowMs - BED_RANGES[range] * 86_400_000;
  const scale = deviationScale([
    ...history.table.map((point) => point.deviationMm),
    ...Object.values(limits),
  ]);
  const x = (atMs: number) =>
    MARGIN.left + Math.min(1, Math.max(0, (atMs - startMs) / (nowMs - startMs))) * plotWidth;
  const y = (value: number) =>
    MARGIN.top + plotHeight - ((value - scale.min) / (scale.max - scale.min)) * plotHeight;
  const ticks = timeAxis(startMs, nowMs, width < 480 ? 3 : 5);
  const tickFormat: Intl.DateTimeFormatOptions =
    range === '365' ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' };

  // The labels sit at the old end of their lines: the newest points, at the right, stay uncovered.
  // The quick limit is the higher line; the controlled label drops below its line when they are close.
  const controlledLabelBelow =
    limits.controlled !== undefined &&
    limits.quick !== undefined &&
    Math.abs(y(limits.controlled) - y(limits.quick)) < LABEL_GAP;
  const labelled: Array<{ kind: BedKind; value: number; text: string; below: boolean }> = [];
  if (limits.controlled !== undefined) {
    const limit = mm.limit(limits.controlled);
    labelled.push({
      kind: 'controlled',
      value: limits.controlled,
      text: t`Limit ${limit}`,
      below: controlledLabelBelow,
    });
  }
  if (limits.quick !== undefined) {
    const quickLimit = mm.limit(limits.quick);
    labelled.push({
      kind: 'quick',
      value: limits.quick,
      text: t`Quick limit ${quickLimit}`,
      below: false,
    });
  }
  const stroke: Record<BedKind, string> = {
    controlled: 'stroke-series-2',
    quick: 'stroke-series-1',
  };

  const dot = (point: BedPoint, kind: BedKind) =>
    kind === 'controlled' ? (
      <circle
        key={point.id}
        data-mark="filled"
        cx={x(point.atMs)}
        cy={y(point.deviationMm)}
        r={4}
        strokeWidth={1}
        className="fill-series-2 stroke-ground"
      />
    ) : (
      <circle
        key={point.id}
        data-mark="hollow"
        cx={x(point.atMs)}
        cy={y(point.deviationMm)}
        r={3}
        strokeWidth={1.5}
        className="fill-ground stroke-series-1"
      />
    );

  return (
    <div ref={ref} className="min-w-0">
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
              {i18n.number(tick, { maximumFractionDigits: 2 })}
            </text>
          </g>
        ))}
        {ticks.map((tick, index) => (
          <text
            key={tick}
            x={x(tick)}
            y={HEIGHT - 6}
            textAnchor={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle'}
            className="mono fill-muted text-meta"
          >
            {dates.format(new Date(tick), tickFormat)}
          </text>
        ))}
        {labelled.map(({ kind, value, text, below }) => (
          <g key={kind}>
            <line
              data-limit={kind}
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={y(value)}
              y2={y(value)}
              strokeWidth={1.25}
              strokeDasharray="5 4"
              className={`${stroke[kind]} opacity-80`}
            />
            <text
              data-limit-label={kind}
              x={MARGIN.left + 4}
              y={y(value) + (below ? 13 : -5)}
              textAnchor="start"
              strokeWidth={3}
              className="mono fill-muted stroke-ground text-meta [paint-order:stroke]"
            >
              {text}
            </text>
          </g>
        ))}
        <g data-series="controlled">
          <path
            data-line="controlled"
            d={pointsPath(history.controlled, x, y)}
            fill="none"
            strokeWidth={2}
            strokeLinejoin="round"
            className="stroke-series-2"
          />
          {history.controlled.map((point) => dot(point, 'controlled'))}
        </g>
        <g data-series="quick">{history.quick.map((point) => dot(point, 'quick'))}</g>
      </svg>
    </div>
  );
}
