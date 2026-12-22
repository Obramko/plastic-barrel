import { ChartLine, WarningAlt } from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Fragment, type ReactNode, useState } from 'react';
import { type PrinterView, useApi } from '../../app/api.ts';
import { useClock } from '../../app/clock.ts';
import { useDates } from '../../app/dates.ts';
import { Button } from '../../ui/Button.tsx';
import { Modal } from '../../ui/Modal.tsx';
import { SegmentedControl } from '../../ui/SegmentedControl.tsx';
import { BedChart, useMillimetres } from './BedChart.tsx';
import { BedMeshPicture } from './BedMeshPicture.tsx';
import {
  type BedHistory,
  type BedKind,
  type BedRange,
  bedMeasurementsQuery,
  isEmpty,
  latestMeshesQuery,
  recordedLimits,
  shapeHistory,
} from './bedChart.ts';
import { type BedMesh, type MeshPoint, meshExtremes, useHeight } from './bedMesh.ts';
import { MeasureBed } from './MeasureBed.tsx';
import { Panel } from './panels.tsx';

/** How many rows of the table show before the rest is asked for. */
const ROWS_SHOWN = 12;

type Latest = PrinterView['bedLevel']['latest'][BedKind];

function useKindName(): (kind: BedKind) => string {
  const { t } = useLingui();
  return (kind) => (kind === 'controlled' ? t`Controlled measurement` : t`Quick mesh`);
}

function useWhen(): (atMs: number) => string {
  const dates = useDates();
  return (atMs) =>
    dates.format(new Date(atMs), {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
}

function OverLimit() {
  return (
    <span className="inline-flex items-center gap-1">
      <WarningAlt size={16} aria-hidden="true" className="shrink-0 text-check" />
      <Trans>Over the limit</Trans>
    </span>
  );
}

/** The latest value of one kind against its limit. The numbers come from the printer's view. */
function Latest({ kind, latest }: { kind: BedKind; latest: Latest }) {
  const name = useKindName()(kind);
  const mm = useMillimetres();
  const dates = useDates();
  const limit = latest === null ? '' : mm.limit(latest.limitMm);
  const measured =
    latest === null ? '' : dates.format(new Date(latest.at), { day: 'numeric', month: 'short' });
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0">
      <legend className="float-left mb-0.5 w-full p-0 text-meta text-muted">{name}</legend>
      {latest === null ? (
        <p className="m-0 text-muted">
          <Trans>No measurement yet</Trans>
        </p>
      ) : (
        <>
          <p className="mono m-0 font-semibold text-heading">{mm.deviation(latest.deviationMm)}</p>
          <p className="m-0 text-meta text-muted">
            <Trans>Limit {limit}</Trans>
          </p>
          <p className="m-0 text-meta text-muted">
            <Trans>Measured {measured}</Trans>
          </p>
          {latest.deviationMm > latest.limitMm && (
            <p className="m-0 font-medium text-label">
              <OverLimit />
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

function Key() {
  const { t } = useLingui();
  return (
    <ul
      aria-label={t`Chart key`}
      className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta text-muted"
    >
      <li className="inline-flex items-center gap-2">
        <svg aria-hidden="true" width="24" height="10" className="shrink-0">
          <line x1="0" x2="24" y1="5" y2="5" strokeWidth="2" className="stroke-series-2" />
          <circle cx="12" cy="5" r="4" className="fill-series-2 stroke-ground" />
        </svg>
        {t`Controlled measurement: filled points, joined`}
      </li>
      <li className="inline-flex items-center gap-2">
        <svg aria-hidden="true" width="10" height="10" className="shrink-0">
          <circle cx="5" cy="5" r="3" strokeWidth="1.5" className="fill-ground stroke-series-1" />
        </svg>
        {t`Quick mesh: hollow points`}
      </li>
      <li className="inline-flex items-center gap-2">
        <span
          aria-hidden="true"
          className="inline-block w-4 border-current border-t-2 border-dashed"
        />
        {t`Dashed line: limit`}
      </li>
    </ul>
  );
}

function MeasurementsTable({ history }: { history: BedHistory }) {
  const { t } = useLingui();
  const kindName = useKindName();
  const when = useWhen();
  const mm = useMillimetres();
  const [all, setAll] = useState(false);
  const total = history.table.length;
  const shown = all ? history.table : history.table.slice(0, ROWS_SHOWN);
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full border-collapse text-left">
        <caption className="sr-only">{t`Bed deviation measurements, newest first`}</caption>
        <thead>
          <tr className="text-meta text-muted">
            <th scope="col" className="py-1 pr-3 font-medium">
              <Trans>Measured</Trans>
            </th>
            <th scope="col" className="py-1 pr-3 font-medium">
              <Trans>Kind</Trans>
            </th>
            <th scope="col" className="py-1 pr-3 text-right font-medium">
              <Trans>Deviation</Trans>
            </th>
            <th scope="col" className="py-1 pr-3 text-right font-medium">
              <Trans>Limit</Trans>
            </th>
            <th scope="col" className="py-1 font-medium">
              <Trans>Result</Trans>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((point) => (
            <Fragment key={point.id}>
              <tr className="border-rule border-t">
                <th scope="row" className="mono py-1.5 pr-3 font-normal">
                  {when(point.atMs)}
                </th>
                <td className="py-1.5 pr-3">{kindName(point.kind)}</td>
                <td className="mono py-1.5 pr-3 text-right">{mm.deviation(point.deviationMm)}</td>
                <td className="mono py-1.5 pr-3 text-right text-muted">
                  {point.limitMm === null ? '—' : mm.limit(point.limitMm)}
                </td>
                <td className="py-1.5">
                  {point.over ? (
                    <OverLimit />
                  ) : (
                    <span className="sr-only">
                      <Trans>Within the limit</Trans>
                    </span>
                  )}
                </td>
              </tr>
              {point.error !== null && (
                <tr>
                  <td colSpan={5} className="break-words pb-1.5 text-muted">
                    {point.error}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {total > ROWS_SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="min-h-11 cursor-pointer self-start border-0 bg-transparent px-0 text-muted hover:text-text"
        >
          {all
            ? t`Show fewer`
            : t({
                message: plural(total, {
                  one: 'Show all # measurement',
                  other: 'Show all # measurements',
                }),
              })}
        </button>
      )}
    </div>
  );
}

/** Runs that stopped without a result: named and explained, never drawn. */
function Unfinished({ history }: { history: BedHistory }) {
  const { t } = useLingui();
  const kindName = useKindName();
  const when = useWhen();
  if (history.unfinished.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 font-semibold text-label">
        <Trans>Runs that did not finish</Trans>
      </h3>
      <ul aria-label={t`Runs that did not finish`} className="m-0 flex list-none flex-col p-0">
        {history.unfinished.map((one) => (
          <li key={one.id} className="flex flex-col gap-0.5 border-rule border-t py-1.5">
            <span className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium">
                {one.outcome === 'failed'
                  ? t({ context: 'bed measurement run', message: 'Failed' })
                  : t({ context: 'bed measurement run', message: 'Interrupted' })}
              </span>
              <span>{kindName(one.kind)}</span>
              <span className="mono text-muted">{when(one.atMs)}</span>
            </span>
            {one.error !== null && <span className="break-words text-muted">{one.error}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface BedLevelHistoryProps {
  printerId: string;
  range: BedRange;
  /**
   * The limits that apply now. Without them the chart draws the limits the measurements were
   * judged by.
   */
  limits?: Partial<Record<BedKind, number>>;
  /** Where the period ends, for a printer whose measurements stopped; now by default. */
  until?: Date;
  /** What to say when the period has no measurement; for a printer that takes no more. */
  empty?: ReactNode;
}

/**
 * The chart of deviation over time, the table of measurements and the runs that did not finish, for
 * one period. The printer page and the page of an archived printer both show it.
 */
export function BedLevelHistory({ printerId, range, limits, until, empty }: BedLevelHistoryProps) {
  const api = useApi();
  const clock = useClock();
  const query = useQuery(bedMeasurementsQuery(api, printerId, range, clock, until));
  const history = query.data === undefined ? null : shapeHistory(query.data.items);

  if (history === null) {
    return (
      <p className="m-0 text-muted">
        {query.isError ? (
          <Trans>Could not load the bed measurements.</Trans>
        ) : (
          <Trans>Loading the bed measurements…</Trans>
        )}
      </p>
    );
  }
  return (
    <>
      {isEmpty(history) ? (
        <p className="m-0 text-muted">
          {empty !== undefined ? (
            empty
          ) : range === '30' ? (
            <Trans>No measurements in the last 30 days.</Trans>
          ) : (
            <Trans>
              No measurements yet. They appear after the next quick mesh or controlled measurement.
            </Trans>
          )}
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <p className="m-0 text-meta text-muted">
              <Trans>Deviation, mm</Trans>
            </p>
            <BedChart
              history={history}
              range={range}
              nowMs={(until ?? clock.now()).getTime()}
              limits={limits ?? recordedLimits(history)}
            />
            <Key />
          </div>
          <MeasurementsTable history={history} />
        </>
      )}
      <Unfinished history={history} />
    </>
  );
}

/** The highest and the lowest point of the mesh drawn, and how it was taken. */
function MeshFacts({ mesh }: { mesh: BedMesh }) {
  const { t } = useLingui();
  const height = useHeight();
  const { highest, lowest, columns, rows } = meshExtremes(mesh);
  const place = (point: MeshPoint) =>
    point.x === null || point.y === null
      ? height(point.z)
      : t({
          context: 'bed mesh point',
          message: `${height(point.z)} mm at X ${point.x}, Y ${point.y}`,
        });
  const facts: Array<[string, string]> = [
    [t`Highest point`, place(highest)],
    [t`Lowest point`, place(lowest)],
    [
      t`Mesh`,
      mesh.bedTemperatureC === null
        ? `${columns} × ${rows}`
        : t`${columns} × ${rows}, bed ${Math.round(mesh.bedTemperatureC)} °C`,
    ],
  ];
  return (
    <dl className="m-0 flex flex-col">
      {facts.map(([name, value]) => (
        <div
          key={name}
          className="flex flex-wrap items-baseline justify-between gap-x-4 border-rule border-b py-2"
        >
          <dt className="text-muted">{name}</dt>
          <dd className="mono m-0 text-right">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The newest mesh, controlled first, as a picture; a line when there is none or it is loading. */
function LatestMesh({ printerId }: { printerId: string }) {
  const kindName = useKindName();
  const when = useWhen();
  const meshes = useQuery(latestMeshesQuery(useApi(), printerId));
  if (meshes.data === undefined) {
    return meshes.isError ? (
      <p role="alert" className="m-0 text-muted">
        <Trans>Could not load the bed mesh.</Trans>
      </p>
    ) : (
      <p role="status" className="m-0 text-muted">
        <Trans>Loading the bed mesh…</Trans>
      </p>
    );
  }
  const mesh = meshes.data.controlled ?? meshes.data.quick;
  if (mesh === null) {
    return (
      <p className="m-0 text-muted">
        <Trans>No mesh yet. It appears after the next quick mesh or controlled measurement.</Trans>
      </p>
    );
  }
  const taken = when(Date.parse(mesh.startedAt));
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="m-0 text-meta text-muted">{`${kindName(mesh.kind)}, ${taken}`}</p>
      <BedMeshPicture mesh={mesh} />
      <MeshFacts mesh={mesh} />
    </div>
  );
}

/** The chart and the table of every measurement, in a dialog: seldom needed, so off the page. */
function HistoryDialog({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<BedRange>('365');
  const { bedLevel } = printer;
  return (
    <>
      <Button variant="plain" className="self-start" onPress={() => setOpen(true)}>
        <ChartLine size={16} aria-hidden="true" />
        <Trans>History and chart</Trans>
      </Button>
      <Modal title={t`Bed level of ${printer.name}`} isOpen={open} onOpenChange={setOpen} wide>
        <SegmentedControl
          label={t`Period`}
          labelHidden
          options={[
            { id: '30', label: t`30 days` },
            { id: '365', label: t`1 year` },
          ]}
          value={range}
          onChange={setRange}
        />
        <BedLevelHistory
          printerId={printer.id}
          range={range}
          limits={{ controlled: bedLevel.limitMm, quick: bedLevel.quickLimitMm }}
        />
      </Modal>
    </>
  );
}

function BedLevelContent({ printer }: { printer: PrinterView }) {
  const { t } = useLingui();
  const { bedLevel } = printer;

  let body: ReactNode;
  if (bedLevel.availability === 'no_probe') {
    body = (
      <p className="m-0 text-muted">
        <Trans>This printer has no probe, so its bed cannot be measured.</Trans>
      </p>
    );
  } else if (bedLevel.availability === 'no_bed_mesh') {
    body = (
      <p className="m-0 text-muted">
        <Trans>This printer has no bed mesh set up, so its bed cannot be measured.</Trans>
      </p>
    );
  } else {
    // Two columns: the mesh on the left, the latest values and the way to the history on the right.
    body = (
      <div className="grid items-start gap-6 desk:grid-cols-2">
        <LatestMesh printerId={printer.id} />
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Latest kind="controlled" latest={bedLevel.latest.controlled} />
            <Latest kind="quick" latest={bedLevel.latest.quick} />
          </div>
          <MeasureBed printer={printer} />
          <HistoryDialog printer={printer} />
        </div>
      </div>
    );
  }

  return <Panel title={t`Bed level`}>{body}</Panel>;
}

/**
 * The bed level check on the printer page (spec 8.2): the latest controlled and quick values
 * against their limits, their deviation over time with a limit line for each, and the runs that
 * failed. The numbers at the top are the printer's own (`bedLevel.latest`), not a warning's text.
 * Shown only while the check is on.
 */
export function BedLevelPanel({ printer }: { printer: PrinterView }) {
  if (!printer.bedLevel.enabled) return null;
  return <BedLevelContent printer={printer} />;
}
