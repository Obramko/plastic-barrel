import {
  ArrowLeft,
  ArrowRight,
  ChartLine,
  InProgress,
  Repeat,
  ZoomIn,
  ZoomOut,
} from '@carbon/icons-react';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Fragment,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Popover } from 'react-aria-components';
import { useApi } from '../../../app/api.ts';
import { useDevice } from '../../../app/device.ts';
import { can, useMe } from '../../../app/session.ts';
import { useSettings } from '../../../app/settings.ts';
import { Button } from '../../../ui/Button.tsx';
import { Modal } from '../../../ui/Modal.tsx';
import { usePassWords } from '../../printing/PassBars.tsx';
import { useQueueCatalog } from '../catalog.ts';
import { QUEUES_KEY, type Queue, type QueueRow } from '../queries.ts';
import { queueColourCss } from '../queueColour.ts';
import { useQueueName } from '../queueText.ts';
import { rowTitle } from '../RowLine.tsx';
import { atHour, dayStarts, hoursFrom, midnightOf } from './axis.ts';
import { type Past, type PastRun, PIECE_MS, useHistory } from './history.ts';
import { Legend, type LegendMark } from './Legend.tsx';
import {
  type Joined,
  joinedClass,
  type LoopBar,
  type Loops,
  loopsOf,
  PASS_PX,
  startKey,
} from './loops.ts';
import { dropMove, earlierMove, laterMove, type Move, undoMove } from './moves.ts';
import { PastBand } from './PastBand.tsx';
import { type OpenedPast, PastSheet } from './PastSheet.tsx';
import { type OpenedPlate, PlateSheet } from './PlateSheet.tsx';
import { usePastText } from './pastText.ts';
import { type PlannedStart, type TimeBarsData, timeBarsQuery } from './queries.ts';
import { activePreset, type Preset, presetPx, stepHours, zoomPx } from './scale.ts';
import { ToleranceField, TolerancePreview } from './TolerancePreview.tsx';

/** A queue's colour on the bars: its stripe. */
const queueColour = (queue: Pick<Queue, 'colour'> | undefined) => ({
  background: queueColourCss(queue?.colour),
});

const HOUR_MS = 3_600_000;

const BAND = 'relative min-h-14 border-rule border-t';

interface Drag {
  start: PlannedStart;
  row: QueueRow;
  queue: Queue;
  x: number;
  y: number;
  originX: number;
  originY: number;
  moving: boolean;
  /** The plate under the pointer, and what a drop there does. */
  over: {
    start: PlannedStart;
    row: QueueRow;
    move: Move | { refused: 'other_queue' } | null;
  } | null;
}

interface Done {
  text: string;
  undo: () => Move | null;
}

function rootRem(): number {
  if (typeof window === 'undefined') return 16;
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/** How long the tolerance field waits after the last change before the bars play it. */
const PREVIEW_DELAY_MS = 600;

/**
 * The time bars of a location (scheduler rethink spec 14.2, owner 24 November): one strip from the
 * location's first print (print history spec) to the end of the forecast, a band per printer with
 * the plates printed, printing and forecast, presence behind them and planned visits above. Day,
 * Week and Month preset the scale, the zoom changes it; dragging a plate onto another of its queue
 * moves its row in front.
 */
export function TimeBars({
  locationId,
  preset,
  onPreset,
  onOpenRow,
}: {
  locationId: string;
  preset: Preset | null;
  onPreset: (preset: Preset | null) => void;
  onOpenRow: (queue: Queue, row: QueueRow) => void;
}) {
  const { t, i18n } = useLingui();
  const api = useApi();
  const queryClient = useQueryClient();
  const me = useMe().data;
  const device = useDevice();
  const catalog = useQueueCatalog();
  const queueName = useQueueName();
  const passWords = usePassWords();
  const farmTolerance = useSettings().data?.farm.visitToleranceMin;
  // A tolerance the bars play instead of the farm's, until it is saved or put back; null for none.
  const [previewMin, setPreviewMin] = useState<number | null>(null);
  // What the field holds while the person is still changing it; the bars play it once they stop.
  const [typedMin, setTypedMin] = useState<number | null>(null);
  useEffect(() => {
    if (typedMin === null) return;
    const timer = setTimeout(
      () => setPreviewMin(typedMin === farmTolerance ? null : typedMin),
      PREVIEW_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [typedMin, farmTolerance]);
  const bars = useQuery(timeBarsQuery(api, locationId, previewMin));
  const box = useRef<HTMLDivElement | null>(null);
  const [boxElement, setBoxElement] = useState<HTMLDivElement | null>(null);
  const names = useRef<HTMLDivElement>(null);
  const [chartPx, setChartPx] = useState(0);
  const [px, setPx] = useState<number | null>(null);
  const [scroll, setScroll] = useState(0);
  const anchor = useRef<{ hour: number; offset: number } | null>(null);
  const placed = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragged = useRef(false);
  const [opened, setOpened] = useState<
    (({ plate: OpenedPlate } | { past: OpenedPast }) & { trigger: HTMLElement }) | null
  >(null);
  const [done, setDone] = useState<Done | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef<TimeBarsData | undefined>(undefined);
  latest.current = bars.data;
  const rem = rootRem();

  const data = bars.data;
  // The midnight before the first print once the past has said when that was; today until then.
  const [firstDay, setFirstDay] = useState<number | null>(null);
  const from = useMemo(
    () =>
      data === undefined
        ? null
        : new Date(Math.min(firstDay ?? Number.POSITIVE_INFINITY, Date.parse(data.from))),
    [data, firstDay],
  );
  const stripHours = data === undefined || from === null ? 0 : hoursFrom(from, data.until);
  const forecastHours = data === undefined ? 0 : hoursFrom(new Date(data.from), data.until);
  const width = px ?? 0;
  // The time on the screen, and with a screen to each side the time that is drawn.
  const view =
    data === undefined || from === null
      ? null
      : width === 0
        ? { from: Date.parse(data.from), to: Date.parse(data.until) }
        : {
            from: from.getTime() + (scroll / width) * HOUR_MS,
            to: from.getTime() + ((scroll + chartPx) / width) * HOUR_MS,
          };
  const drawn =
    view === null ? null : { from: view.from * 2 - view.to, to: view.to * 2 - view.from };
  const history = useHistory(
    locationId,
    data === undefined || from === null || drawn === null || view === null
      ? null
      : {
          from: width === 0 ? view.from : drawn.from,
          to: width === 0 ? view.to : drawn.to,
          first: from.getTime(),
          now: Date.parse(data.now),
        },
  );

  // The chart's width follows the box; the names column keeps its own.
  useLayoutEffect(() => {
    const element = boxElement;
    if (element === null) return;
    const measure = () =>
      setChartPx(Math.max(0, element.clientWidth - (names.current?.offsetWidth ?? 0)));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [boxElement]);

  // A preset picked on the switch sets the scale. Now stays where it is on the screen while it is
  // on it; else the middle of the screen does.
  const nowHourRef = useRef(0);
  useEffect(() => {
    if (preset === null || chartPx === 0) return;
    const next = presetPx(preset, chartPx, rem);
    setPx((current) => {
      if (current !== null && Math.abs(current - next) < 0.001) return current;
      if (current !== null) {
        const nowOffset = nowHourRef.current * current - scroll;
        const offset = nowOffset >= 0 && nowOffset <= chartPx ? nowOffset : chartPx / 2;
        anchor.current = { hour: (scroll + offset) / current, offset };
      }
      return next;
    });
  }, [preset, chartPx, rem, scroll]);

  // After a change of scale, the hour under the anchor stays where it was.
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || px === null || data === undefined || from === null) return;
    if (!placed.current) {
      // Opened: now at a quarter of the screen, never before the start of today.
      placed.current = true;
      element.scrollLeft = Math.max(0, hoursFrom(from, data.now) * px - chartPx / 4);
    } else if (anchor.current !== null) {
      element.scrollLeft = anchor.current.hour * px - anchor.current.offset;
    }
    anchor.current = null;
    setScroll(element.scrollLeft);
  }, [px, data, from, chartPx]);

  // The first print is known: the strip grows to the left under a screen that stays where it is, or
  // shows now where Today puts it if it stood there.
  const oldestAt = history.oldestAt;
  useEffect(() => {
    if (data === undefined || from === null || oldestAt === null) return;
    const first = midnightOf(new Date(oldestAt), data.zone).getTime();
    if (first === firstDay || (firstDay === null && first >= from.getTime())) return;
    const grown = new Date(Math.min(first, Date.parse(data.from)));
    if (px !== null) {
      const home = (origin: Date) => Math.max(0, hoursFrom(origin, data.now) * px - chartPx / 4);
      const left =
        Math.abs(scroll - home(from)) <= 1
          ? home(grown)
          : Math.max(0, scroll + hoursFrom(grown, from) * px);
      anchor.current = { hour: left / px, offset: 0 };
      setScroll(left);
    }
    setFirstDay(first);
  }, [oldestAt, firstDay, data, from, px, chartPx, scroll]);

  // Ctrl + wheel and a pinch zoom around the pointer; the browser would zoom the page otherwise.
  useEffect(() => {
    const element = box.current;
    if (element === null || px === null) return;
    const zoomAt = (clientX: number, factor: number) => {
      const offset =
        clientX - element.getBoundingClientRect().left - (names.current?.offsetWidth ?? 0);
      const next = zoomPx(px, factor, chartPx, forecastHours);
      anchor.current = { hour: (element.scrollLeft + offset) / px, offset };
      setPx(next);
      onPreset(activePreset(next, chartPx, rem));
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoomAt(event.clientX, event.deltaY < 0 ? 1.25 : 0.8);
    };
    let pinch: { distance: number; px: number } | null = null;
    const spread = (touches: TouchList) => {
      const [a, b] = [touches[0], touches[1]];
      if (a === undefined || b === undefined) return null;
      return {
        distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        centre: (a.clientX + b.clientX) / 2,
      };
    };
    const touchStart = (event: TouchEvent) => {
      const two = spread(event.touches);
      pinch = two === null ? null : { distance: two.distance, px };
    };
    const touchMove = (event: TouchEvent) => {
      const two = spread(event.touches);
      if (pinch === null || two === null || pinch.distance === 0) return;
      event.preventDefault();
      zoomAt(two.centre, (pinch.px * (two.distance / pinch.distance)) / px);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('touchstart', touchStart, { passive: true });
    element.addEventListener('touchmove', touchMove, { passive: false });
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('touchmove', touchMove);
    };
  }, [px, chartPx, forecastHours, rem, onPreset]);

  const text = usePastText(
    data?.zone ?? 'UTC',
    history.past.runs.some((run) => run.spoolChanges.length > 0),
  );

  if (data === undefined || from === null || view === null || drawn === null) {
    return (
      <p role={bars.isError ? 'alert' : 'status'} className="m-0 text-muted">
        {bars.isError ? (
          <Trans>Could not load the time bars.</Trans>
        ) : (
          <Trans>Playing the queues forward…</Trans>
        )}
      </p>
    );
  }

  const queues = data.queues as Queue[];
  const queueOf = new Map(queues.map((queue) => [queue.id, queue]));
  const rowOf = new Map(queues.flatMap((queue) => queue.rows.map((row) => [row.id, row] as const)));
  const printerName = new Map(data.printers.map((printer) => [printer.id, printer.name]));
  const now = new Date(data.now);
  const nowHour = hoursFrom(from, now);
  nowHourRef.current = nowHour;
  const x = (at: Date | string) => hoursFrom(from, at) * width;
  const zone = data.zone;
  const format = (at: Date, options: Intl.DateTimeFormatOptions) =>
    i18n.date(at, { ...options, timeZone: zone });
  const { time } = text;
  const today = Date.parse(data.from);
  const within = (window: { from: number; to: number }, since: string, until: string) =>
    Date.parse(since) <= window.to && Date.parse(until) >= window.from;
  const near = (since: string, until: string) => within(drawn, since, until);
  const days = dayStarts(
    midnightOf(new Date(Math.max(from.getTime(), drawn.from)), zone),
    new Date(Math.min(Date.parse(data.until), drawn.to)),
    zone,
  );
  // An ended print is told by the past, with how it ended; one that just ended, by the bars.
  const told = new Set(history.past.runs.map((run) => run.runId));
  const barRuns = data.runs.filter((run) => !told.has(run.runId));
  const pastEnd = (run: PastRun) => (run.waiting ? data.now : (run.clearedAt ?? run.endedAt));
  const past: Past = {
    runs: history.past.runs.filter((run) => near(run.startedAt, pastEnd(run))),
    checks: history.past.checks.filter((check) => near(check.from, check.to ?? data.now)),
    offline: history.past.offline.filter((one) => near(one.from, one.to ?? data.now)),
    restarts: history.past.restarts.filter((restart) => near(restart.at, restart.at)),
    // The forecast holds the presence from now on.
    presence: history.past.presence.filter(
      (window) =>
        near(window.from, window.to) && !data.presence.some((one) => one.from === window.from),
    ),
  };
  const mayMove = (queue: Queue) =>
    me != null &&
    (can(me, 'queues.rows') || (queue.owner.kind === 'printer' && can(me, 'prints.start')));

  async function place(move: Move): Promise<void> {
    setPending(true);
    try {
      await api.PUT('/api/queue-rows/{id}/place', {
        params: { path: { id: move.rowId } },
        body: move.place,
      });
      await queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
    } finally {
      setPending(false);
    }
  }

  async function moveRow(move: Move, queue: Queue, row: QueueRow): Promise<void> {
    const undo = undoMove(queues, row.id);
    await place(move);
    const title = rowTitle(row, catalog);
    const name = queueName(queue);
    setDone({
      text: t`«${title}» moved in ${name}.`,
      undo: () => undo((latest.current?.queues ?? []) as Queue[]),
    });
  }

  function openPlate(start: PlannedStart, trigger: HTMLElement) {
    const queue = queueOf.get(start.queueId);
    const row = rowOf.get(start.rowId);
    if (queue === undefined || row === undefined) return;
    const earlier = earlierMove(queues, row.id);
    const sharing = queue.rows.some((other) => other.group === row.group && other.id !== row.id);
    const inFrontOf =
      earlier === null || sharing
        ? null
        : (queue.rows.find((other) => other.group === row.group - 1) ?? null);
    setOpened({
      trigger,
      plate: {
        start,
        loop: loops.get(start.printerId)?.totals.get(startKey(start)) ?? null,
        printerName: printerName.get(start.printerId) ?? '',
        queue,
        row,
        earlier,
        later: laterMove(queues, row.id),
        inFrontOf,
      },
    });
  }

  // A plate pressed with a mouse becomes a drag once it moves a few pixels.
  function pressPlate(event: ReactPointerEvent<HTMLButtonElement>, start: PlannedStart) {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const queue = queueOf.get(start.queueId);
    const row = rowOf.get(start.rowId);
    if (queue === undefined || row === undefined || !mayMove(queue)) return;
    dragged.current = false;
    const origin = { x: event.clientX, y: event.clientY };
    let current: Drag = {
      start,
      row,
      queue,
      x: origin.x,
      y: origin.y,
      originX: origin.x,
      originY: origin.y,
      moving: false,
      over: null,
    };
    // What lies under the pointer, and what a drop there does.
    const look = (clientX: number, clientY: number) => {
      const hit = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-start]');
      const target =
        hit === null || hit === undefined ? undefined : starts[Number(hit.dataset.start)];
      const targetRow = target === undefined ? undefined : rowOf.get(target.rowId);
      current = {
        ...current,
        x: clientX,
        y: clientY,
        moving: true,
        over:
          target === undefined || targetRow === undefined || target.rowId === row.id
            ? null
            : { start: target, row: targetRow, move: dropMove(queues, row.id, targetRow.id) },
      };
      setDrag(current);
    };
    // Held near an edge of the strip, the plate scrolls it, so a row can reach a plate off screen.
    let frame = 0;
    const edge = () => {
      const element = box.current;
      if (element !== null && current.moving) {
        const rect = element.getBoundingClientRect();
        const left = rect.left + (names.current?.offsetWidth ?? 0);
        const reach = 3 * rem;
        const speed =
          current.x < left + reach
            ? -Math.ceil((left + reach - current.x) / 4)
            : current.x > rect.right - reach
              ? Math.ceil((current.x - rect.right + reach) / 4)
              : 0;
        if (speed !== 0) {
          element.scrollLeft += speed;
          look(current.x, current.y);
        }
      }
      frame = requestAnimationFrame(edge);
    };
    const move = (moved: PointerEvent) => {
      const moving =
        current.moving || Math.hypot(moved.clientX - origin.x, moved.clientY - origin.y) > 4;
      if (!moving) return;
      if (!current.moving) frame = requestAnimationFrame(edge);
      dragged.current = true;
      look(moved.clientX, moved.clientY);
    };
    const up = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDrag(null);
      const over = current.over;
      if (current.moving && over !== null && over.move !== null && !('refused' in over.move)) {
        void moveRow(over.move, queue, row);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // The background dragged with a mouse scrolls the strip.
  function pressBackground(event: ReactPointerEvent<HTMLDivElement>) {
    const element = box.current;
    if (element === null || event.pointerType !== 'mouse' || event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button') !== null) return;
    const startX = event.clientX;
    const startLeft = element.scrollLeft;
    const move = (moved: PointerEvent) => {
      element.scrollLeft = startLeft - (moved.clientX - startX);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const starts = data.starts;
  const visibleHours = width === 0 ? 0 : chartPx / width;
  const leftHour = width === 0 ? 0 : scroll / width;
  const homeLeft = Math.max(0, nowHour * width - chartPx / 4);
  const atStart = scroll <= 1;
  const atEnd = scroll + chartPx >= stripHours * width - 1;
  const step = width === 0 ? 0 : stepHours(width, chartPx, rem);
  const scrollBy = (hours: number) =>
    box.current?.scrollTo({ left: box.current.scrollLeft + hours * width, behavior: 'smooth' });

  const rangeFrom = atHour(from, leftHour);
  const rangeTo = atHour(from, leftHour + visibleHours);
  const sameDay =
    format(rangeFrom, { day: 'numeric', month: 'numeric' }) ===
    format(new Date(rangeTo.getTime() - 1), { day: 'numeric', month: 'numeric' });
  const thisYear = format(now, { year: 'numeric' });
  const dayOf = (at: Date) =>
    format(at, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(format(at, { year: 'numeric' }) === thisYear ? {} : { year: 'numeric' }),
    });
  const lastDay = dayOf(new Date(rangeTo.getTime() - 1));
  // A day or two on screen says the times too; a longer span only the days.
  const range = sameDay
    ? `${dayOf(rangeFrom)}, ${time(rangeFrom)}–${time(rangeTo)}`
    : visibleHours <= 48
      ? `${dayOf(rangeFrom)}, ${time(rangeFrom)} – ${lastDay}, ${time(rangeTo)}`
      : `${dayOf(rangeFrom)} – ${lastDay}`;

  // The visits the forecast plays: those that clear the plates on the printers now and its own.
  const visits = [
    ...new Set(
      data.visits
        .map((visit) => visit.at)
        .filter((at) => data.presence.some((window) => window.from <= at && at <= window.to))
        .map((at) => Math.round(Date.parse(at) / 60_000) * 60_000),
    ),
  ];

  const ticks: ReactNode[] = [];
  for (const day of days) {
    const left = x(day);
    const weekly = width < 3;
    // Counted from today, so a month shows the weeks before and after it.
    const daysOff = Math.round((day.getTime() - today) / (24 * HOUR_MS));
    if (!weekly || daysOff % 7 === 0) {
      ticks.push(
        <span
          key={`d${daysOff}`}
          className={`absolute top-0 whitespace-nowrap pl-1.5 font-medium text-meta ${daysOff === 0 ? 'text-text' : 'text-muted'}`}
          style={{ left }}
        >
          {format(
            day,
            weekly
              ? { day: 'numeric', month: 'short' }
              : { weekday: 'short', day: 'numeric', month: daysOff === 0 ? 'short' : undefined },
          )}
        </span>,
      );
    }
    if (width >= 30) {
      for (let hour = 3; hour < 24; hour += 3) {
        ticks.push(
          <span
            key={`h${daysOff}-${hour}`}
            className="absolute top-0 mono pl-1 text-meta text-faint"
            style={{ left: left + hour * width }}
          >
            {time(atHour(day, hour))}
          </span>,
        );
      }
    }
  }

  const background = (
    <>
      {[...past.presence, ...data.presence].map((window) => (
        <span
          key={window.from}
          aria-hidden="true"
          className="absolute inset-y-0 bg-surface"
          style={{ left: x(window.from), width: x(window.to) - x(window.from) }}
        />
      ))}
      {days
        .filter((day) => day > from)
        .map((day) => (
          <span
            key={day.toISOString()}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-rule"
            style={{ left: x(day) }}
          />
        ))}
      <span
        aria-hidden="true"
        className="absolute inset-y-0 z-[3] w-0.5 bg-text"
        style={{ left: nowHour * width }}
      />
    </>
  );

  // The files that repeat their plate, by printer: each is one bar over its passes.
  const loops = new Map(
    data.printers.map((printer) => [
      printer.id,
      loopsOf(
        past.runs.filter((run) => run.printerId === printer.id),
        barRuns.filter((run) => run.printerId === printer.id),
        starts.filter((start) => start.printerId === printer.id),
        data.now,
      ),
    ]),
  );

  /** "pass 3 of 7, all until 16:00", for a pass of a loop; null for any other print. */
  const passText = (loop: { pass: number } | null, on: Loops | undefined, key: string) => {
    const totals = on?.totals.get(key);
    if (loop === null || totals === undefined) return null;
    const words = passWords({ number: loop.pass, planned: totals.passes });
    if (totals.endsAt === null || totals.passes === loop.pass) return words;
    const last = time(totals.endsAt);
    return t`${words}, all until ${last}`;
  };

  const seen = (since: string, until: string) => within(view, since, until);
  const marks = new Set<LegendMark>();
  const mark = (name: LegendMark, shown: boolean) => {
    if (shown) marks.add(name);
  };
  const queueOfRow = (rowId: string | null) => {
    const row = rowId === null ? undefined : rowOf.get(rowId);
    return row === undefined ? undefined : queueOf.get(row.queueId);
  };
  const seenQueues = new Set<string>();
  const queueSeen = (rowId: string | null) => {
    const queue = queueOfRow(rowId);
    if (queue !== undefined) seenQueues.add(queue.id);
  };
  const openPast = (run: PastRun, printerName: string, trigger: HTMLElement) => {
    const queue = queueOfRow(run.rowId);
    const row = queue?.rows.find((one) => one.id === run.rowId);
    setOpened({
      past: {
        run,
        printerName,
        loop: loops.get(run.printerId)?.totals.get(run.runId) ?? null,
        place:
          queue === undefined || row === undefined
            ? null
            : { queue: queueName(queue), row: rowTitle(row, catalog) },
        // The printer asks for a check a moment after the print ended, so a minute is allowed.
        checks: history.past.checks.filter(
          (check) =>
            check.printerId === run.printerId &&
            check.from >= run.startedAt &&
            Date.parse(check.from) <= Date.parse(pastEnd(run)) + 60_000,
        ),
      },
      trigger,
    });
  };
  for (const run of past.runs) {
    mark('waits', run.endedAt < pastEnd(run) && seen(run.endedAt, pastEnd(run)));
    if (!seen(run.startedAt, run.endedAt)) continue;
    queueSeen(run.rowId);
    mark(run.outcome, true);
    mark('rejects', run.parts !== null && run.parts.good < run.parts.total);
    for (const pause of run.pauses) mark('paused', seen(pause.from, pause.to));
    for (const change of run.spoolChanges) mark('spool', seen(change.at, change.at));
  }
  for (const run of barRuns) {
    const ends = run.endsAt ?? data.now;
    if (!seen(run.startedAt, ends)) continue;
    queueSeen(run.rowId);
    mark(run.ended ? 'complete' : 'printing', true);
    for (const pause of run.pauses) mark('paused', seen(pause.from, pause.to ?? data.now));
  }
  for (const start of data.starts) {
    const cleared = start.clearedAt ?? data.until;
    mark('waits', start.endsAt < cleared && seen(start.endsAt, cleared));
    if (!seen(start.printAt, start.endsAt)) continue;
    seenQueues.add(start.queueId);
    mark(start.listOrder ? 'listOrder' : 'forecast', true);
  }
  for (const { bars: loopBarsOn } of loops.values()) {
    for (const loop of loopBarsOn) mark('repeats', seen(loop.from, loop.endsAt ?? loop.to));
  }
  for (const check of past.checks) mark('check', seen(check.from, check.to ?? data.now));
  for (const one of past.offline) mark('offline', seen(one.from, one.to ?? data.now));
  for (const restart of past.restarts) mark('restart', seen(restart.at, restart.at));
  for (const one of data.measurements) mark('measurement', seen(one.from, one.to));
  for (const at of visits) mark('visit', view.from <= at && at <= view.to);
  for (const window of [...past.presence, ...data.presence]) {
    mark('presence', seen(window.from, window.to));
  }
  const pastSeen = (pieces: number[]) =>
    pieces.some((piece) => piece < view.to && piece + PIECE_MS > view.from);

  // When each printer started its plates, for the end of a wait that nobody recorded.
  const begun = Map.groupBy(
    [...history.past.runs, ...barRuns].map(({ printerId, startedAt }) => ({
      printerId,
      startedAt,
    })),
    (run) => run.printerId,
  );

  const over = drag?.over ?? null;
  const sentence = (() => {
    if (drag === null || !drag.moving) return null;
    const title = rowTitle(drag.row, catalog);
    const name = queueName(drag.queue);
    if (over === null)
      return t`Drop it on a plate of ${name} to put «${title}» in front of its row.`;
    if (over.move !== null && 'refused' in over.move) {
      return t`Only within ${name}. To move a row to another queue, change its queue in the row.`;
    }
    const target = rowTitle(over.row, catalog);
    if (over.move === null) return t`«${title}» already stands in front of «${target}».`;
    return t`«${title}» goes in front of «${target}» in ${name}.`;
  })();

  const dialog = (() => {
    if (opened === null) return null;
    if ('past' in opened) {
      const { run } = opened.past;
      return {
        title: run.plateName,
        queue: queueOfRow(run.rowId),
        body: <PastSheet opened={opened.past} now={data.now} text={text} />,
      };
    }
    const { plate } = opened;
    return {
      title: plate.start.plateName,
      queue: plate.queue,
      body: (
        <PlateSheet
          opened={plate}
          catalog={catalog}
          zone={zone}
          canMove={mayMove(plate.queue)}
          pending={pending}
          onMove={(move) => {
            setOpened(null);
            void moveRow(move, plate.queue, plate.row);
          }}
          onOpenRow={() => {
            setOpened(null);
            onOpenRow(plate.queue, plate.row);
          }}
        />
      ),
    };
  })();

  return (
    <section className="flex flex-col gap-4" aria-label={t`Time bars`}>
      {data.off && (
        <p className="m-0 text-muted">
          <Trans>Auto starts are off, so the bars show no forecast.</Trans>
        </p>
      )}
      <Legend queues={queues.filter((queue) => seenQueues.has(queue.id))} marks={marks} />
      <div className="flex items-center gap-4">
        <span className="flex shrink-0 items-center gap-2">
          <Button
            size="icon"
            aria-label={t`Earlier`}
            isDisabled={atStart}
            onPress={() => scrollBy(-step)}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </Button>
          <Button
            isDisabled={Math.abs(scroll - homeLeft) <= 1}
            onPress={() => box.current?.scrollTo({ left: homeLeft, behavior: 'smooth' })}
          >
            <Trans>Today</Trans>
          </Button>
          <Button
            size="icon"
            aria-label={t`Later`}
            isDisabled={atEnd}
            onPress={() => scrollBy(step)}
          >
            <ArrowRight size={16} aria-hidden="true" />
          </Button>
        </span>
        <span className="min-w-0 font-medium">{width === 0 ? null : range}</span>
        {pastSeen(history.failed) ? (
          <span role="alert" className="min-w-0 text-muted">
            <Trans>Could not load the past.</Trans>
          </span>
        ) : (
          pastSeen(history.loading) && (
            <span role="status" className="min-w-0 text-muted">
              <Trans>Loading the past…</Trans>
            </span>
          )
        )}
      </div>
      {farmTolerance !== undefined && (
        <div className="flex max-w-md flex-col gap-2">
          <ToleranceField value={typedMin ?? previewMin ?? farmTolerance} onChange={setTypedMin} />
        </div>
      )}
      {previewMin !== null && farmTolerance !== undefined && (
        <TolerancePreview
          preview={previewMin}
          farm={farmTolerance}
          mayManage={me != null && can(me, 'settings.manage')}
          onSaved={() => {
            setTypedMin(null);
            setPreviewMin(null);
            void queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
          }}
          onBack={() => {
            setTypedMin(null);
            setPreviewMin(null);
          }}
        />
      )}
      {done !== null && (
        <p role="status" className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted">
          <span>{done.text}</span>
          <Button
            variant="quiet"
            isDisabled={pending}
            onPress={() => {
              const move = done.undo();
              setDone(null);
              if (move !== null) void place(move);
            }}
          >
            <Trans>Undo</Trans>
          </Button>
        </p>
      )}
      {data.printers.length === 0 ? (
        <p className="m-0 text-muted">
          <Trans>No printers at this location.</Trans>
        </p>
      ) : (
        <div
          ref={(element) => {
            box.current = element;
            setBoxElement(element);
          }}
          onPointerDown={pressBackground}
          onScroll={(event) => setScroll(event.currentTarget.scrollLeft)}
          className="overflow-x-auto overscroll-x-contain rounded-control pb-1 [scrollbar-color:var(--color-control-edge)_var(--color-field)]"
        >
          <div
            className="grid w-max min-w-full"
            style={{ gridTemplateColumns: `auto ${Math.max(stripHours * width, 0)}px` }}
          >
            <div
              ref={names}
              className="sticky left-0 z-10 w-26 bg-ground desk:w-36"
              aria-hidden="true"
            />
            <div className="relative h-6">{ticks}</div>
            <span className="sticky left-0 z-10 bg-ground" />
            <div className="relative h-5">
              {background}
              {visits.map((at) => {
                const visitTime = time(new Date(at));
                return (
                  <span
                    key={at}
                    title={t`Visit ${visitTime}`}
                    className="absolute top-1 bottom-0 w-0.5 bg-brass-hi"
                    style={{ left: x(new Date(at)) }}
                  />
                );
              })}
              <span
                className="absolute -top-0.5 z-[3] -translate-x-1/2 rounded-full bg-text px-1.5 mono text-meta text-ground"
                style={{ left: nowHour * width }}
              >
                {time(now)}
              </span>
            </div>
            {data.printers.map((printer) => (
              <div key={printer.id} className="contents">
                <div className="sticky left-0 z-10 flex w-26 flex-col justify-center border-rule border-t bg-ground py-1 pr-2 desk:w-36">
                  <span className="break-words font-medium">{printer.name}</span>
                  <span className="text-meta text-muted">
                    {printer.mode === 'auto' ? (
                      <Trans>in auto</Trans>
                    ) : printer.mode === 'manual' ? (
                      <Trans>by hand</Trans>
                    ) : (
                      <Trans>out of service</Trans>
                    )}
                  </span>
                </div>
                <div className={BAND}>
                  {background}
                  {data.blocks
                    .filter((block) => block.printerId === printer.id)
                    .map((block) => (
                      <span
                        key={block.from}
                        title={t`Print block`}
                        className="absolute inset-y-1 z-[1] rounded-sm border border-control-edge"
                        style={{
                          left: x(block.from),
                          width: x(block.to ?? data.until) - x(block.from),
                          backgroundImage:
                            'repeating-linear-gradient(135deg, var(--color-rule) 0 0.25rem, transparent 0.25rem 0.5rem)',
                        }}
                      />
                    ))}
                  {data.measurements
                    .filter((one) => one.printerId === printer.id)
                    .map((one) => {
                      const span = `${time(one.from)}–${time(one.to)}`;
                      const label = one.forced
                        ? t`Forced bed measurement, ${span}`
                        : t`Bed measurement, ${span}`;
                      const across = x(one.to) - x(one.from);
                      return (
                        <span
                          key={one.from}
                          role="img"
                          aria-label={label}
                          title={label}
                          className="caution-tape absolute inset-y-2 z-[2] flex min-w-1.5 items-center justify-center overflow-hidden rounded-sm"
                          style={{ left: x(one.from), width: across }}
                        >
                          {/* The mark only where its plate fits whole; a narrower tape is the same thing. */}
                          {across >= 1.75 * rem && (
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-chrome text-caution">
                              <ChartLine size={14} aria-hidden="true" />
                            </span>
                          )}
                        </span>
                      );
                    })}
                  <PastBand
                    {...ofPrinter(past, printer.id)}
                    now={data.now}
                    x={x}
                    text={text}
                    stripe={(run) => queueColour(queueOfRow(run.rowId))}
                    joined={(run) => loops.get(printer.id)?.joined.get(run.runId)}
                    passOf={(run) => passText(run.loop, loops.get(printer.id), run.runId)}
                    onOpen={(run, trigger) => openPast(run, printer.name, trigger)}
                    nextStart={(after) =>
                      (begun.get(printer.id) ?? [])
                        .map((run) => run.startedAt)
                        .filter((startedAt) => startedAt >= after)
                        .sort()[0] ?? null
                    }
                  />
                  {barRuns
                    .filter((run) => run.printerId === printer.id)
                    .map((run) => {
                      const ends = run.endsAt ?? data.now;
                      const printing = !run.ended;
                      const share = printing
                        ? Math.min(
                            1,
                            Math.max(
                              0,
                              (x(now) - x(run.startedAt)) / Math.max(1, x(ends) - x(run.startedAt)),
                            ),
                          )
                        : 1;
                      const row = run.rowId === null ? undefined : rowOf.get(run.rowId);
                      const queue = row === undefined ? undefined : queueOf.get(row.queueId);
                      const paused = run.pauses.map((pause) => {
                        const to = pause.to ?? (run.ended ? ends : data.now);
                        return { from: pause.from, to, label: text.pause(pause, to) };
                      });
                      const place = loops.get(printer.id)?.joined.get(run.runId);
                      const whole = printing && place?.after === false ? run.loop : null;
                      const endUnknown =
                        printing &&
                        (run.endsAt === null || (whole !== null && whole.endsAt === null));
                      const began = time(run.startedAt);
                      const pass = passText(run.loop, loops.get(printer.id), run.runId);
                      const across = x(ends) - x(run.startedAt);
                      const label = [
                        printing && run.endsAt === null
                          ? t`${run.plateName}, since ${began}, end unknown`
                          : `${run.plateName}, ${began}–${time(ends)}`,
                        ...(pass === null ? [] : [pass]),
                        ...paused.map((pause) => pause.label),
                      ].join(', ');
                      const bar = (
                        <span
                          key={run.runId}
                          role="img"
                          aria-label={printing ? t`Printing: ${label}` : t`Printed: ${label}`}
                          title={label}
                          className={`absolute inset-y-2 z-[2] flex items-center gap-1 overflow-hidden rounded-sm text-meta ${place === undefined ? 'pr-1' : ''} ${printing ? 'border border-busy bg-surface-hover text-text' : `bg-rule text-faint ${place?.before === true ? 'border-ground border-l' : ''}`} ${joinedClass(place, across)} ${whole !== null && (whole.planned ?? 0) > whole.pass ? 'rounded-r-none border-r-0' : ''}`}
                          style={{ left: x(run.startedAt), width: across }}
                        >
                          {printing && (
                            <span
                              aria-hidden="true"
                              className="absolute inset-y-0 left-0 bg-busy/30"
                              style={{ width: `${share * 100}%` }}
                            />
                          )}
                          {paused.map((pause) => (
                            <span
                              key={pause.from}
                              aria-hidden="true"
                              title={pause.label}
                              className="absolute inset-y-0 bg-pause/40"
                              style={{
                                left: x(pause.from) - x(run.startedAt),
                                width: Math.max(2, x(pause.to) - x(pause.from)),
                              }}
                            />
                          ))}
                          {place?.before !== true && (
                            <span
                              aria-hidden="true"
                              className="relative h-full w-1 shrink-0"
                              style={queueColour(queue)}
                            />
                          )}
                          {printing && place === undefined && (
                            <InProgress
                              size={14}
                              aria-hidden="true"
                              className="relative shrink-0 text-busy"
                            />
                          )}
                          {place === undefined && (
                            <span className="relative truncate">{run.plateName}</span>
                          )}
                        </span>
                      );
                      if (!endUnknown) return bar;
                      // Busy with no end known: the forecast starts nothing here, and the bars say why.
                      return (
                        <Fragment key={run.runId}>
                          {bar}
                          <span
                            aria-hidden="true"
                            className="absolute top-1/2 border-faint border-t-2 border-dotted"
                            style={{ left: x(ends), width: x(data.until) - x(ends) }}
                          />
                          <span
                            aria-hidden="true"
                            className="absolute inset-y-0 flex items-center text-meta text-muted"
                            style={{ left: x(ends) }}
                          >
                            <span className="ml-2 whitespace-nowrap bg-ground px-1">
                              <Trans>end unknown</Trans>
                            </span>
                          </span>
                        </Fragment>
                      );
                    })}
                  {starts.map((start, index) =>
                    start.printerId !== printer.id ||
                    // A file may have hundreds of passes, so only those near the screen are drawn.
                    (start.loop !== null && !near(start.printAt, start.endsAt)) ? null : (
                      <PlateBar
                        key={`${start.rowId}-${start.printAt}`}
                        index={index}
                        start={start}
                        queue={queueOf.get(start.queueId)}
                        joined={loops.get(printer.id)?.joined.get(startKey(start))}
                        pass={passText(start.loop, loops.get(printer.id), startKey(start))}
                        x={x}
                        time={time}
                        queueLabel={queueName(
                          queueOf.get(start.queueId) ?? { name: null, preset: null },
                        )}
                        wide={width >= 30}
                        dim={drag?.moving === true && drag.queue.id !== start.queueId}
                        held={drag?.moving === true && drag.row.id === start.rowId}
                        marked={
                          over !== null &&
                          over.start === start &&
                          over.move !== null &&
                          !('refused' in over.move)
                        }
                        until={data.until}
                        onPointerDown={(event) => pressPlate(event, start)}
                        onOpen={(trigger) => {
                          if (dragged.current) {
                            dragged.current = false;
                            return;
                          }
                          openPlate(start, trigger);
                        }}
                      />
                    ),
                  )}
                  {loops.get(printer.id)?.bars.map((loop) => (
                    <LoopMark
                      key={`${loop.id} ${loop.from}`}
                      loop={loop}
                      queueLabel={(() => {
                        const queue = queueOfRow(loop.rowId);
                        return width < 30 || queue === undefined ? null : queueName(queue);
                      })()}
                      x={x}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {sentence !== null && (
        <p role="status" className="m-0 text-muted">
          {sentence}
        </p>
      )}
      {drag?.moving && (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-30 flex items-center gap-1 rounded-sm border-2 border-brass-hi bg-surface-hover px-2 py-1 text-meta shadow-surface"
          style={{ left: drag.x + 8, top: drag.y - 14 }}
        >
          <span className="h-3 w-1 rounded-full" style={queueColour(drag.queue)} />
          {drag.start.plateName}
        </span>
      )}
      <div className="flex items-center gap-3">
        <span className="min-w-0 grow text-meta text-muted">
          {device === 'phone' ? (
            <Trans>Zoom: pinch</Trans>
          ) : (
            <Trans>Zoom: Ctrl + mouse wheel</Trans>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {(['out', 'in'] as const).map((way) => (
            <Button
              key={way}
              size="icon"
              aria-label={way === 'in' ? t`Zoom in` : t`Zoom out`}
              isDisabled={width === 0}
              onPress={() => {
                const element = box.current;
                if (element === null || width === 0) return;
                const next = zoomPx(width, way === 'in' ? 2 : 0.5, chartPx, forecastHours);
                anchor.current = {
                  hour: (element.scrollLeft + chartPx / 2) / width,
                  offset: chartPx / 2,
                };
                setPx(next);
                onPreset(activePreset(next, chartPx, rem));
              }}
            >
              {way === 'in' ? (
                <ZoomIn size={16} aria-hidden="true" />
              ) : (
                <ZoomOut size={16} aria-hidden="true" />
              )}
            </Button>
          ))}
        </span>
      </div>
      {opened !== null &&
        dialog !== null &&
        (device === 'phone' ? (
          <Modal title={dialog.title} isOpen onOpenChange={(open) => !open && setOpened(null)}>
            {dialog.body}
          </Modal>
        ) : (
          <Popover
            triggerRef={{ current: opened.trigger }}
            isOpen
            onOpenChange={(open) => !open && setOpened(null)}
            placement="bottom"
            className="popup w-96 p-4"
          >
            <Dialog aria-label={dialog.title} className="flex flex-col gap-3 outline-none">
              <span className="flex items-center gap-2 font-semibold text-heading">
                <span
                  aria-hidden="true"
                  className="inline-block h-5 w-1 rounded-full"
                  style={queueColour(dialog.queue)}
                />
                {dialog.title}
              </span>
              {dialog.body}
            </Dialog>
          </Popover>
        ))}
    </section>
  );
}

/** What of the past stands on one printer's band. */
function ofPrinter(past: Past, printerId: string): Omit<Past, 'presence'> {
  const mine = (one: { printerId: string }) => one.printerId === printerId;
  return {
    runs: past.runs.filter(mine),
    checks: past.checks.filter(mine),
    offline: past.offline.filter(mine),
    restarts: past.restarts.filter(mine),
  };
}

/** A plate of the forecast: a button that opens its sheet, and a handle to drag its row. */
function PlateBar({
  index,
  start,
  queue,
  queueLabel,
  joined,
  pass,
  x,
  time,
  wide,
  dim,
  held,
  marked,
  until,
  onPointerDown,
  onOpen,
}: {
  index: number;
  start: PlannedStart;
  queue: Queue | undefined;
  queueLabel: string;
  /** How it stands in the bar of its loop, which says its name; undefined for any other plate. */
  joined: Joined | undefined;
  /** Which pass of how many it is, in words; null for any other plate. */
  pass: string | null;
  x: (at: Date | string) => number;
  time: (at: Date | string) => string;
  wide: boolean;
  dim: boolean;
  held: boolean;
  marked: boolean;
  until: string;
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onOpen: (trigger: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const left = x(start.printAt);
  const right = x(start.endsAt);
  const cleared = x(start.clearedAt ?? until);
  const name = start.plateName;
  const from = time(start.printAt);
  const to = time(start.endsAt);
  const span = pass === null ? `${from}–${to}` : `${from}–${to}, ${pass}`;
  const edge = joined?.printing
    ? 'border-busy bg-surface-hover'
    : `border-control-edge bg-ground ${start.listOrder ? 'border-dotted' : 'border-dashed'}`;
  return (
    <>
      <span
        aria-hidden="true"
        className="absolute top-1/2 border-faint border-t-2 border-dotted"
        style={{ left: right, width: Math.max(0, cleared - right) }}
      />
      {marked && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 z-[4] w-1 -translate-x-1/2 rounded-full bg-brass-hi"
          style={{ left }}
        />
      )}
      <button
        type="button"
        data-start={index}
        aria-label={
          start.listOrder
            ? t`${name}, ${queueLabel}, ${span}, in list order`
            : `${name}, ${queueLabel}, ${span}`
        }
        title={`${name} · ${queueLabel} · ${span}`}
        onPointerDown={onPointerDown}
        onClick={(event) => onOpen(event.currentTarget)}
        className={`absolute inset-y-2 z-[2] flex cursor-pointer touch-pan-x items-center gap-1 overflow-hidden rounded-sm border p-0 text-left text-meta text-text outline-brass-hi focus-visible:outline-2 ${edge} ${joined === undefined ? 'pr-1' : ''} ${joinedClass(joined, right - left)} ${dim || held ? 'opacity-40' : ''}`}
        style={{ left, width: Math.max(0, right - left) }}
      >
        {joined?.before !== true && (
          <span aria-hidden="true" className="h-full w-1 shrink-0" style={queueColour(queue)} />
        )}
        {joined === undefined && (
          <span className="truncate">{wide ? `${name} · ${queueLabel}` : name}</span>
        )}
      </button>
    </>
  );
}

/** The mark of a loop with the room around it: a bar narrower than this shows no part of it. */
const MARK_PX = 30;

/**
 * What stands over the passes of a file that repeats its plate (repeated G-code design 5.7): the
 * mark and the words of the whole bar, and the passes to come of a print a person started, which
 * the forecast has no plates for.
 */
function LoopMark({
  loop,
  queueLabel,
  x,
}: {
  loop: LoopBar;
  queueLabel: string | null;
  x: (at: Date | string) => number;
}) {
  const { t } = useLingui();
  const passWords = usePassWords();
  const { now, passes, plateName, tail } = loop;
  const left = x(loop.from);
  const known = x(loop.to);
  const right = x(loop.endsAt ?? loop.to);
  const pass = (right - known) / Math.max(1, tail);
  const words =
    now !== null
      ? passWords({ number: now, planned: passes })
      : t({ message: plural(passes ?? 0, { one: '# pass', other: '# passes' }) });
  return (
    <>
      {tail > 0 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2 z-[2] rounded-r-sm border border-busy bg-surface-hover"
          style={{
            left: known,
            width: right - known,
            ...(pass < PASS_PX
              ? { borderLeftWidth: 0 }
              : {
                  backgroundImage: `repeating-linear-gradient(90deg, transparent 0 ${pass - 1}px, var(--color-busy) ${pass - 1}px ${pass}px)`,
                }),
          }}
        />
      )}
      {right - left >= MARK_PX && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-2 z-[3] flex items-center overflow-clip pl-2 text-meta"
          style={{ left, width: Math.max(0, right - left) }}
        >
          {/* It stays in sight beside the names while a long bar scrolls by. */}
          <span className="sticky left-28 flex min-w-0 items-center gap-1 rounded-sm bg-ground/80 px-1 text-text desk:left-38">
            <Repeat size={14} className={`shrink-0 ${now === null ? 'text-muted' : 'text-busy'}`} />
            <span className="truncate">
              {[plateName, words, queueLabel].filter((part) => part !== null).join(' · ')}
            </span>
          </span>
        </span>
      )}
    </>
  );
}
