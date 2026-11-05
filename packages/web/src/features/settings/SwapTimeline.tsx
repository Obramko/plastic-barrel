import { Information } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import type { SwapStrategy } from '@plastic-barrel/core';

/** A plate that could go next, with how long its printer then waits for someone to clear it. */
export interface ExamplePlate {
  name: string;
  idleMin: number;
}

/**
 * Which of `plates` (in the order of priority) the strategy prints (scheduler spec 6.5): step by
 * step walks down while each step saves the threshold against the one before; cheapest saving takes
 * the cheapest plate that saves the threshold against the top one; priority only keeps the top one.
 */
export function pickExample(
  plates: ExamplePlate[],
  strategy: SwapStrategy,
  thresholdMin: number,
): number {
  if (plates.length === 0 || strategy === 'priority_only') return 0;
  const top = plates[0]?.idleMin ?? 0;
  if (strategy === 'cheapest_saving') {
    let best = 0;
    plates.forEach((plate, index) => {
      const cheaper = plate.idleMin < (plates[best]?.idleMin ?? Number.POSITIVE_INFINITY);
      if (top - plate.idleMin >= thresholdMin && (best === 0 || cheaper)) best = index;
    });
    return best;
  }
  let chosen = 0;
  for (let index = 1; index < plates.length; index++) {
    const saving = (plates[chosen]?.idleMin ?? 0) - (plates[index]?.idleMin ?? 0);
    if (saving < thresholdMin) break;
    chosen = index;
  }
  return chosen;
}

/** The plates of the spec's worked example (6.5): the illustration while no queue can be shown. */
function useIllustration(): { plate: ExamplePlate; detail: string }[] {
  const { t } = useLingui();
  return [
    { plate: { name: t`Wand handles`, idleMin: 480 }, detail: t`priority 1.1` },
    { plate: { name: t`Laser mice`, idleMin: 360 }, detail: t`priority 2.1` },
    { plate: { name: t`Scratching post base`, idleMin: 300 }, detail: t`priority 2.2` },
  ];
}

/** "2 h 20 min", "8 h", "45 min". */
function useDuration(): (minutes: number) => string {
  const { t } = useLingui();
  return (minutes) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return t`${rest} min`;
    if (rest === 0) return t`${hours} h`;
    return t`${hours} h ${rest} min`;
  };
}

export interface SwapTimelineProps {
  strategy: SwapStrategy;
  thresholdMin: number;
}

/**
 * How the chosen strategy picks the next plate, drawn as bars of idle time (plan Task 1.2). The
 * owner wants it on the live queue of a printer (README rule 2); that needs the scheduler's
 * candidates, which arrive with its wiring (plan Phase 7), so until then it shows the spec's worked
 * example under a label that says so.
 */
export function SwapTimeline({ strategy, thresholdMin }: SwapTimelineProps) {
  const { t } = useLingui();
  const duration = useDuration();
  const rows = useIllustration();
  const plates = rows.map((row) => row.plate);
  const chosen = pickExample(plates, strategy, thresholdMin);
  const top = plates[0]?.idleMin ?? 1;
  const winner = plates[chosen]?.name ?? '';
  const threshold = duration(thresholdMin);
  const saved = (index: number) => duration(top - (plates[index]?.idleMin ?? 0));

  let verdict: string;
  if (strategy === 'priority_only' || chosen === 0) {
    verdict =
      strategy === 'priority_only'
        ? t`Prints the ${winner}. The top-ranked plate always goes first, whatever it costs in idle time.`
        : t`Prints the ${winner}. No other plate saves the threshold against it.`;
  } else if (strategy === 'cheapest_saving') {
    const saving = saved(chosen);
    verdict = t`Prints the ${winner}. It is the cheapest plate that saves at least the threshold against the top one (it saves ${saving}).`;
  } else {
    const saving = saved(chosen);
    const next = plates[chosen + 1];
    const more =
      next === undefined ? null : duration((plates[chosen]?.idleMin ?? 0) - next.idleMin);
    verdict =
      more === null
        ? t`Prints the ${winner}. It saves ${saving} against the top plate.`
        : t`Prints the ${winner}. They save ${saving} against the top plate; the next one saves only ${more} more, which is below the threshold, so the walk stops.`;
  }

  return (
    <figure className="m-0 flex flex-col gap-4 rounded-surface border border-rule bg-surface p-4">
      <figcaption className="flex flex-col gap-3">
        <span className="font-semibold">
          <Trans>Example with a threshold of {threshold}</Trans>
        </span>
        <span className="flex items-start gap-2 rounded-control border border-check/50 bg-check/10 px-3 py-2 text-text">
          <Information size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-check" />
          <Trans>
            This is an illustration, not your queue. Once the scheduler places plates, the example
            runs on the queue of the printer that finishes next.
          </Trans>
        </span>
      </figcaption>
      <ul
        aria-label={t`Legend`}
        className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-meta text-muted"
      >
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-5 rounded-sm bg-busy" />
          <Trans>idle time after the print</Trans>
        </li>
        {strategy !== 'priority_only' && (
          <li className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-2.5 w-5 rounded-sm border border-muted border-dashed"
            />
            <Trans>idle time saved against the top plate</Trans>
          </li>
        )}
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-5 rounded-sm bg-brass" />
          <Trans>the plate that gets printed</Trans>
        </li>
      </ul>
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((row, index) => {
          const share = (row.plate.idleMin / top) * 100;
          const printed = index === chosen;
          return (
            <li
              key={row.plate.name}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 desk:grid-cols-[11rem_minmax(0,1fr)_10rem]"
            >
              <span className="flex flex-col">
                <span className="font-medium">{row.plate.name}</span>
                <span className="text-meta text-muted">{row.detail}</span>
              </span>
              <span className="col-span-2 row-start-2 flex h-5 desk:col-span-1 desk:row-start-auto">
                <span
                  aria-hidden="true"
                  className={`h-full rounded-l-sm ${printed ? 'bg-brass' : 'bg-busy'} ${share === 100 ? 'rounded-r-sm' : ''}`}
                  style={{ width: `${share}%` }}
                />
                {share < 100 && strategy !== 'priority_only' && (
                  <span
                    aria-hidden="true"
                    className="h-full grow rounded-r-sm border border-muted/70 border-dashed border-l-0"
                  />
                )}
              </span>
              <span className="col-start-2 row-start-1 flex flex-col items-end text-right desk:col-start-3">
                <span className="mono font-semibold">{duration(row.plate.idleMin)}</span>
                <span className="text-meta text-muted">
                  {index === 0 ? (
                    <Trans>top-ranked</Trans>
                  ) : strategy === 'priority_only' ? null : (
                    <Trans>{saved(index)} saved</Trans>
                  )}
                </span>
                {printed && (
                  <span className="text-meta text-brass-hi">
                    <Trans>gets printed</Trans>
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="m-0 flex items-start gap-2 rounded-control bg-brass-tint px-3 py-2 text-brass-hi">
        <Information size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>{verdict}</span>
      </p>
    </figure>
  );
}
