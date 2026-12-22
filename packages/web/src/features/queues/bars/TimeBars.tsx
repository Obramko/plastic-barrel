import { ArrowLeft, ArrowRight, ChartLine, InProgress, ZoomIn, ZoomOut } from '@carbon/icons-react';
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
import { useQueueCatalog } from '../catalog.ts';
import { QUEUES_KEY, type Queue, type QueueRow } from '../queries.ts';
import { queueColourCss } from '../queueColour.ts';
import { useQueueName } from '../queueText.ts';
import { rowTitle } from '../RowLine.tsx';
import { atHour, dayStarts, hoursFrom } from './axis.ts';
import { dropMove, earlierMove, laterMove, type Move, undoMove } from './moves.ts';
import { type OpenedPlate, PlateSheet } from './PlateSheet.tsx';
import { type PlannedStart, type TimeBarsData, timeBarsQuery } from './queries.ts';
import { activePreset, type Preset, presetPx, stepHours, zoomPx } from './scale.ts';
import { ToleranceField, TolerancePreview } from './TolerancePreview.tsx';

/** A queue's colour on the bars: its stripe and the legend's. */
const queueColour = (queue: Pick<Queue, 'colour'> | undefined) => ({
  background: queueColourCss(queue?.colour),
});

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
 * start of today to the end of the forecast, a band per printer with the plates printed, printing
 * and forecast, presence behind them and planned visits above. Day, Week and Month preset the
 * scale, the zoom changes it; dragging a plate onto another of its queue moves its row in front.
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
  const [opened, setOpened] = useState<{ plate: OpenedPlate; trigger: HTMLElement } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef<TimeBarsData | undefined>(undefined);
  latest.current = bars.data;
  const rem = rootRem();

  const data = bars.data;
  const from = useMemo(() => (data === undefined ? null : new Date(data.from)), [data]);
  const stripHours = data === undefined || from === null ? 0 : hoursFrom(from, data.until);
  const width = px ?? 0;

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

  // Ctrl + wheel and a pinch zoom around the pointer; the browser would zoom the page otherwise.
  useEffect(() => {
    const element = box.current;
    if (element === null || px === null) return;
    const zoomAt = (clientX: number, factor: number) => {
      const offset =
        clientX - element.getBoundingClientRect().left - (names.current?.offsetWidth ?? 0);
      const next = zoomPx(px, factor, chartPx, stripHours);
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
  }, [px, chartPx, stripHours, rem, onPreset]);

  if (data === undefined || from === null) {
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
  const pauseCauses = {
    runout: t`filament ran out`,
    jam: t`filament stuck`,
    filament_change: t`filament change`,
  };
  const time = (at: Date | string) =>
    format(new Date(at), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const days = dayStarts(from, new Date(data.until), zone);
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
  const dayOf = (at: Date) => format(at, { weekday: 'short', day: 'numeric', month: 'short' });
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
  for (const [index, day] of days.entries()) {
    const left = x(day);
    const weekly = width < 3;
    if (!weekly || index % 7 === 0) {
      ticks.push(
        <span
          key={`d${index}`}
          className={`absolute top-0 whitespace-nowrap pl-1.5 font-medium text-meta ${index === 0 ? 'text-text' : 'text-muted'}`}
          style={{ left }}
        >
          {format(
            day,
            weekly
              ? { day: 'numeric', month: 'short' }
              : { weekday: 'short', day: 'numeric', month: index === 0 ? 'short' : undefined },
          )}
        </span>,
      );
    }
    if (width >= 30) {
      for (let hour = 3; hour < 24; hour += 3) {
        ticks.push(
          <span
            key={`h${index}-${hour}`}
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
      {data.presence.map((window) => (
        <span
          key={window.from}
          aria-hidden="true"
          className="absolute inset-y-0 bg-surface"
          style={{ left: x(window.from), width: x(window.to) - x(window.from) }}
        />
      ))}
      {days.slice(1).map((day) => (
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

  const sheet =
    opened === null ? null : (
      <PlateSheet
        opened={opened.plate}
        catalog={catalog}
        zone={zone}
        canMove={mayMove(opened.plate.queue)}
        pending={pending}
        onMove={(move) => {
          const { queue, row } = opened.plate;
          setOpened(null);
          void moveRow(move, queue, row);
        }}
        onOpenRow={() => {
          const { queue, row } = opened.plate;
          setOpened(null);
          onOpenRow(queue, row);
        }}
      />
    );

  return (
    <section className="flex flex-col gap-4" aria-label={t`Time bars`}>
      {data.off && (
        <p className="m-0 text-muted">
          <Trans>Auto starts are off, so the bars show no forecast.</Trans>
        </p>
      )}
      <Legend
        queues={queues}
        listOrder={starts.some((start) => start.listOrder)}
        measurements={data.measurements.length > 0}
      />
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
                  {data.runs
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
                        const span = t`paused ${time(pause.from)}–${time(to)}`;
                        const why = pause.cause === null ? null : pauseCauses[pause.cause];
                        return {
                          from: pause.from,
                          to,
                          label: why === null ? span : `${span}: ${why}`,
                        };
                      });
                      const endUnknown = printing && run.endsAt === null;
                      const began = time(run.startedAt);
                      const label = [
                        endUnknown
                          ? t`${run.plateName}, since ${began}, end unknown`
                          : `${run.plateName}, ${began}–${time(ends)}`,
                        ...paused.map((pause) => pause.label),
                      ].join(', ');
                      const bar = (
                        <span
                          key={run.runId}
                          role="img"
                          aria-label={printing ? t`Printing: ${label}` : t`Printed: ${label}`}
                          title={label}
                          className={`absolute inset-y-2 z-[2] flex min-w-1.5 items-center gap-1 overflow-hidden rounded-sm pr-1 text-meta ${printing ? 'border border-busy bg-surface-hover text-text' : 'bg-rule text-faint'}`}
                          style={{ left: x(run.startedAt), width: x(ends) - x(run.startedAt) }}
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
                          <span
                            aria-hidden="true"
                            className="relative h-full w-1 shrink-0"
                            style={queueColour(queue)}
                          />
                          {printing && (
                            <InProgress
                              size={14}
                              aria-hidden="true"
                              className="relative shrink-0 text-busy"
                            />
                          )}
                          <span className="relative truncate">{run.plateName}</span>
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
                    start.printerId !== printer.id ? null : (
                      <PlateBar
                        key={`${start.rowId}-${start.printAt}`}
                        index={index}
                        start={start}
                        queue={queueOf.get(start.queueId)}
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
                const next = zoomPx(width, way === 'in' ? 2 : 0.5, chartPx, stripHours);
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
        (device === 'phone' ? (
          <Modal
            title={opened.plate.start.plateName}
            isOpen
            onOpenChange={(open) => !open && setOpened(null)}
          >
            {sheet}
          </Modal>
        ) : (
          <Popover
            triggerRef={{ current: opened.trigger }}
            isOpen
            onOpenChange={(open) => !open && setOpened(null)}
            placement="bottom"
            className="surface w-96 p-4 shadow-surface"
          >
            <Dialog
              aria-label={opened.plate.start.plateName}
              className="flex flex-col gap-3 outline-none"
            >
              <span className="flex items-center gap-2 font-semibold text-heading">
                <span
                  aria-hidden="true"
                  className="inline-block h-5 w-1 rounded-full"
                  style={queueColour(opened.plate.queue)}
                />
                {opened.plate.start.plateName}
              </span>
              {sheet}
            </Dialog>
          </Popover>
        ))}
    </section>
  );
}

/** A plate of the forecast: a button that opens its sheet, and a handle to drag its row. */
function PlateBar({
  index,
  start,
  queue,
  queueLabel,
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
            ? t`${name}, ${queueLabel}, ${from}–${to}, in list order`
            : t`${name}, ${queueLabel}, ${from}–${to}`
        }
        title={`${name} · ${queueLabel} · ${from}–${to}`}
        onPointerDown={onPointerDown}
        onClick={(event) => onOpen(event.currentTarget)}
        className={`absolute inset-y-2 z-[2] flex min-w-1.5 cursor-pointer touch-pan-x items-center gap-1 overflow-hidden rounded-sm border border-control-edge bg-ground p-0 pr-1 text-left text-meta text-text outline-brass-hi focus-visible:outline-2 ${start.listOrder ? 'border-dotted' : 'border-dashed'} ${dim || held ? 'opacity-40' : ''}`}
        style={{ left, width: Math.max(0, right - left) }}
      >
        <span aria-hidden="true" className="h-full w-1 shrink-0" style={queueColour(queue)} />
        <span className="truncate">{wide ? `${name} · ${queueLabel}` : name}</span>
      </button>
    </>
  );
}

/** What the marks of the bars mean. */
function Legend({
  queues,
  listOrder,
  measurements,
}: {
  queues: Queue[];
  listOrder: boolean;
  measurements: boolean;
}) {
  const queueName = useQueueName();
  const seen = new Map<string, Queue>();
  for (const queue of queues) {
    const key = queue.preset ?? queue.id;
    if (!seen.has(key)) seen.set(key, queue);
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted">
      {[...seen.entries()].map(([key, queue]) => (
        <span key={key} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-1 rounded-full"
            style={queueColour(queue)}
          />
          {queueName(queue)}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="relative inline-block h-3 w-5 overflow-hidden rounded-sm border border-busy bg-surface-hover"
        >
          <span className="absolute inset-y-0 left-0 w-1/2 bg-busy/30" />
        </span>
        <Trans>printing now</Trans>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block h-3 w-5 rounded-sm border border-control-edge border-dashed"
        />
        <Trans>forecast</Trans>
      </span>
      {listOrder && (
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-3 w-5 rounded-sm border border-control-edge border-dotted"
          />
          <Trans>in list order: its scheduler gave no forecast</Trans>
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-3 w-5 rounded-sm bg-pause/40" />
        <Trans>paused</Trans>
      </span>
      {measurements && (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="caution-tape inline-block h-3 w-5 rounded-sm" />
          <Trans>bed measurement</Trans>
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-3 w-5 rounded-sm bg-rule" />
        <Trans>printed</Trans>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="inline-block w-5 border-faint border-t-2 border-dotted"
        />
        <Trans>waits for clearing</Trans>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-3 w-0.5 bg-brass-hi" />
        <Trans>planned visit</Trans>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="inline-block h-3 w-5 rounded-sm bg-surface" />
        <Trans>someone is here</Trans>
      </span>
    </div>
  );
}
