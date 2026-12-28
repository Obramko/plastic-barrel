import { type Clock, systemClock } from '@plastic-barrel/core';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  DISTRIBUTION_KEY,
  RECEIVING_KEY,
  type Receiving,
  withReport,
} from '../features/files/distribution.ts';
import { IMPORTS_KEY, ONE_OFF_KEY, UPLOADS_KEY } from '../features/files/queries.ts';
import {
  PRINT_RUNS_KEY,
  PRINT_START_KEY,
  UPLOAD_REPORTS_KEY,
} from '../features/printing/queries.ts';
import type { UploadReports } from '../features/printing/useOpenRuns.ts';
import {
  FILAMENT_PROFILES_KEY,
  ORDERS_FORECAST_KEY,
  ORDERS_KEY,
  PLATES_KEY,
  QUEUES_KEY,
  UNLINKED_PROFILES_KEY,
} from '../features/production/queries.ts';
import {
  SCHEDULER_DECISIONS_KEY,
  SCHEDULER_MODE_KEY,
  SCHEDULER_NEXT_KEY,
  type SchedulerModeState,
} from '../features/scheduler/queries.ts';
import { REPACK_KEY, type RepackStatus } from '../features/settings/repackQuery.ts';
import type {
  ClearingHold,
  HoldBody,
  Notification,
  PrinterView,
  VisitPlan,
  VisitResponse,
} from './api.ts';
import { BLOCK_WARNINGS_KEY, BLOCKS_KEY, type BlockWarning } from './blocks.ts';
import { type BuildWatch, buildWatch } from './build.ts';
import { CAMERA_FEEDS_KEY } from './cameraFeeds.ts';
import { HOLD_KEY } from './hold.ts';
import {
  ARCHIVE_PRINTERS_KEY,
  connectionKey,
  lightsKey,
  NOTIFICATIONS_KEY,
  PRINTERS_KEY,
  VISIT_KEY,
} from './printers.ts';
import { ME_KEY } from './session.ts';
import { VISIT_FORECAST_KEY, type VisitForecast } from './visits.ts';
import { type WatchRegistry, watchRegistry } from './watch.ts';

/**
 * `connecting`: an attempt is under way and nothing says the stream is down yet: the first one, or the
 * one made when the app comes back on screen. `live`: the stream is open. `reconnecting`: it dropped a
 * moment ago. `offline`: it stays down.
 */
export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface LiveState {
  status: LiveStatus;
  /**
   * When the last message arrived; the data shown is at least this fresh. While live it moves in
   * steps of a minute; once the stream drops it is the exact time of the last message.
   */
  lastMessageAt: Date | null;
}

/** The part of `WebSocket` the hook uses, so tests can hand in a fake. */
export interface EventSocket {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

type Snapshot = PrinterView['snapshot'];

/**
 * What moves all the time on a printer: its temperatures, the print's progress and the time it has
 * left (docs/api/events.md, `printer_readings`). They come in batches over the printer's last view.
 */
export interface PrinterReadings {
  id: string;
  heaters: Snapshot['heaters'];
  sensors: Snapshot['sensors'];
  drivers: Snapshot['health']['drivers'];
  cpuTemperature: number | null;
  job: Pick<Snapshot['job'], 'progress' | 'printDurationS' | 'estimatedTotalS' | 'filamentUsedMm'>;
  remainingS: PrinterView['remainingS'];
  endsAt: PrinterView['endsAt'];
  spoolRunout: NonNullable<PrinterView['spoolRunout']> | null;
  passes: NonNullable<PrinterView['passes']> | null;
}

export type EventMessage =
  | { type: 'build'; id: string | null }
  | { type: 'printer'; printer: PrinterView }
  | { type: 'printer_readings'; printers: PrinterReadings[] }
  | { type: 'printer_removed'; printerId: string }
  | { type: 'visit'; locationId: string; visit: VisitPlan }
  | { type: 'on_my_way'; locationId: string; onMyWay: VisitPlan['onMyWay'] }
  | { type: 'hold'; hold: ClearingHold | null }
  | { type: 'notification'; notification: { id: string } }
  | { type: 'notifications_changed' }
  | {
      type: 'notification_closed';
      id: string;
      closedAt: string;
      closedReason: Notification['closedReason'];
    }
  | { type: 'me_changed' }
  | { type: 'light.changed'; lightId: string; printerIds: string[] }
  | { type: 'camera_feeds.changed'; printerId: string }
  | { type: 'order_changed'; orderId: string }
  | { type: 'queue_changed'; queueId: string }
  | { type: 'upload_changed'; waiting: number }
  | { type: 'import_changed' }
  | { type: 'file_repack_changed'; status: RepackStatus }
  | {
      type: 'distribution_changed';
      plateId: string;
      printerId?: string;
      upload?: { sentBytes: number; totalBytes: number };
    }
  | {
      type: 'run_changed';
      runId: string;
      printerId: string | null;
      upload?: { sentBytes: number; totalBytes: number };
    }
  | { type: 'visits'; forecast: VisitForecast }
  | { type: 'presence'; locationId: string }
  | { type: 'blocks'; blockId: string }
  | { type: 'block_warnings'; warnings: BlockWarning[] }
  | { type: 'scheduler'; printerId: string }
  | { type: 'scheduler_mode'; state: SchedulerModeState };

const TYPES = new Set<unknown>([
  'build',
  'printer',
  'printer_readings',
  'printer_removed',
  'visit',
  'on_my_way',
  'hold',
  'notification',
  'notifications_changed',
  'notification_closed',
  'me_changed',
  'light.changed',
  'camera_feeds.changed',
  'order_changed',
  'queue_changed',
  'upload_changed',
  'import_changed',
  'distribution_changed',
  'run_changed',
  'file_repack_changed',
  'visits',
  'presence',
  'blocks',
  'block_warnings',
  'scheduler',
  'scheduler_mode',
]);

/**
 * How long a change of what the screens show waits before the stream hears it, so a screen giving
 * way to another sends one `watch` rather than one per step.
 */
const WATCH_SETTLE_MS = 50;

/** Failed attempts after which the stream counts as offline rather than reconnecting. */
const OFFLINE_AFTER = 3;
const BACKOFF_INITIAL_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/**
 * An attempt that has not opened by then is given up and counts as a failed one. Without it an attempt
 * a suspended phone left hanging keeps the stream down until the page is reloaded.
 */
const CONNECT_TIMEOUT_MS = 10_000;
/**
 * A page hidden at least this long gets a new stream when it comes back: a phone suspends a page in the
 * background, and its socket can die without a close. A shorter look at another tab keeps a live one.
 */
const RESUME_AFTER_HIDDEN_MS = 10_000;
/**
 * After the app comes back, the new stream has this long, retries included, before it counts as down.
 * It is the five seconds the connection banner gives any drop, spent under the quiet line instead.
 */
export const RESUME_GRACE_MS = 5000;
/**
 * While live, the time of the last message reaches the state at most this often; the screen shows
 * minutes, and every state change re-renders the whole signed-in shell.
 */
const FRESHNESS_STEP_MS = 60_000;

/**
 * Puts a printer update into the printer list: replaces the printer with the same id or appends a new
 * one. A list that has not loaded yet stays unloaded; the first fetch brings the whole farm.
 */
export function mergePrinter(
  list: PrinterView[] | undefined,
  printer: PrinterView,
): PrinterView[] | undefined {
  if (list === undefined) return undefined;
  const index = list.findIndex((existing) => existing.id === printer.id);
  if (index === -1) return [...list, printer];
  return list.map((existing, i) => (i === index ? printer : existing));
}

/** A printer's view with newer readings in place of its own. */
export function withReadings(view: PrinterView, readings: PrinterReadings): PrinterView {
  const { snapshot } = view;
  return {
    ...view,
    remainingS: readings.remainingS,
    endsAt: readings.endsAt,
    spoolRunout: readings.spoolRunout,
    passes: readings.passes,
    snapshot: {
      ...snapshot,
      heaters: readings.heaters,
      sensors: readings.sensors,
      job: { ...snapshot.job, ...readings.job },
      health: {
        ...snapshot.health,
        drivers: readings.drivers,
        host:
          snapshot.health.host === null
            ? null
            : { ...snapshot.health.host, cpuTemperature: readings.cpuTemperature },
      },
    },
  };
}

/**
 * Puts a batch of readings into the printer list in one change: one render of the screens that show
 * printers, however many printers moved. Printers the list does not have are left out.
 */
export function mergeReadings(
  list: PrinterView[] | undefined,
  batch: PrinterReadings[],
): PrinterView[] | undefined {
  if (list === undefined) return undefined;
  const byId = new Map(batch.map((readings) => [readings.id, readings]));
  return list.map((view) => {
    const readings = byId.get(view.id);
    return readings === undefined ? view : withReadings(view, readings);
  });
}

/**
 * Puts a location's plan into the visit response: replaces the plan of that location. A response that
 * has not loaded yet stays unloaded; the first fetch brings every location. A location the response
 * does not know (just added) returns null: the caller fetches it again to learn its name.
 */
export function mergeVisit(
  current: VisitResponse | undefined,
  locationId: string,
  change: (plan: VisitPlan) => VisitPlan,
): VisitResponse | undefined | null {
  if (current === undefined) return undefined;
  if (!current.locations.some((entry) => entry.location.id === locationId)) return null;
  return {
    locations: current.locations.map((entry) =>
      entry.location.id === locationId ? { ...entry, plan: change(entry.plan) } : entry,
    ),
  };
}

export function backoffMs(failures: number): number {
  return Math.min(BACKOFF_INITIAL_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);
}

function parse(data: unknown): EventMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const message = JSON.parse(data) as { type?: unknown };
    return TYPES.has(message.type) ? (message as EventMessage) : null;
  } catch {
    return null;
  }
}

function eventsUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/api/events`;
}

export interface UseEventsOptions {
  connect?: (url: string) => EventSocket;
  clock?: Clock;
  /** Where screens say what they show; the app's own by default. */
  registry?: WatchRegistry;
  /** Where the build the server serves goes; the app's own by default. */
  build?: BuildWatch;
}

/**
 * Follows `GET /api/events` and keeps the query cache live: the build message tells `build` which
 * build of the app the server serves, printer messages update the
 * `['printers']` list and printer_removed messages take a printer out of it, visit and on_my_way
 * messages replace one location's plan in `['visit']`, hold messages replace `['hold']`, visits
 * messages replace the forecast, queue_changed messages make `['queues']` stale, scheduler messages
 * make the scheduler's decisions stale, presence messages
 * make a location's presence stale, notification,
 * notifications_changed and notification_closed messages (someone read or deleted notifications, or
 * the state one was about ended) make `['notifications']` stale, and me_changed (the
 * user's roles or permissions changed) makes everything stale, and light.changed makes the lights of
 * the printers it names stale. The first connection refetches the printer list, since a printer removed
 * before it opened sends nothing; every later one makes everything stale, since the messages missed
 * while the stream was down are gone. A dropped stream reconnects with backoff and re-checks the
 * session, so an expired one leads back to sign-in.
 *
 * When the app comes back on screen after a while away, or from the browser's page cache, the old
 * stream is dropped and a new one opens at once with the backoff started over. The state says
 * `connecting` while it does, and turns to `reconnecting` or `offline` only if the stream is not back
 * within `RESUME_GRACE_MS`. Mount it once, in the signed-in shell.
 */
export function useEvents(options: UseEventsOptions = {}): LiveState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<LiveState>({ status: 'connecting', lastMessageAt: null });
  /** What the state holds now, read without waiting for a render. */
  const shown = useRef(state);
  /** When the last message arrived, exactly; the state may hold an older time. */
  const lastMessageAt = useRef<Date | null>(null);
  const show = (next: LiveState) => {
    shown.current = next;
    setState(next);
  };
  const connect = options.connect ?? ((url: string) => new WebSocket(url));
  const clock = options.clock ?? systemClock;
  const registry = options.registry ?? watchRegistry;
  const build = options.build ?? buildWatch;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream opens once per mount
  useEffect(() => {
    let socket: EventSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** Gives up the attempt in `socket` while it has not opened. */
    let opening: ReturnType<typeof setTimeout> | null = null;
    /** Ends the quiet time after a return; set while it runs. */
    let resuming: ReturnType<typeof setTimeout> | null = null;
    /** The stream while it is open, which hears what the screens show. */
    let live: EventSocket | null = null;
    /** Sends a changed `watch` once changes settle; set while it waits. */
    let watching: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let opened = false;
    let stopped = false;
    let hiddenAt: Date | null = document.visibilityState === 'hidden' ? clock.now() : null;

    const downStatus = (): LiveStatus =>
      failures > OFFLINE_AFTER || navigator.onLine === false ? 'offline' : 'reconnecting';

    const stopOpening = () => {
      if (opening !== null) clearTimeout(opening);
      opening = null;
    };

    const stopResuming = () => {
      if (resuming !== null) clearTimeout(resuming);
      resuming = null;
    };

    const sendWatch = () => {
      if (watching !== null) clearTimeout(watching);
      watching = null;
      live?.send(JSON.stringify(registry.message()));
    };

    /** Lets go of a stream: nothing it does from now on reaches the state. */
    const forget = (current: EventSocket) => {
      if (live === current) live = null;
      stopOpening();
      current.onopen = null;
      current.onmessage = null;
      current.onclose = null;
      current.close(1000, 'Replaced');
    };

    const fail = () => {
      socket = null;
      live = null;
      failures += 1;
      // After a return the drop is not shown until the quiet time is over, unless the device is offline.
      if (resuming === null || navigator.onLine === false) {
        stopResuming();
        show({ status: downStatus(), lastMessageAt: lastMessageAt.current });
      }
      // A refused upgrade looks like any other drop; asking who we are tells an expired session apart.
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      timer = setTimeout(open, backoffMs(failures));
    };

    const open = () => {
      timer = null;
      const current = connect(eventsUrl());
      socket = current;
      opening = setTimeout(() => {
        forget(current);
        fail();
      }, CONNECT_TIMEOUT_MS);
      current.onopen = () => {
        stopOpening();
        stopResuming();
        failures = 0;
        lastMessageAt.current = clock.now();
        show({ status: 'live', lastMessageAt: lastMessageAt.current });
        if (opened) {
          void queryClient.invalidateQueries();
        } else {
          void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
          void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
        }
        opened = true;
        live = current;
        sendWatch();
      };
      current.onmessage = (event) => {
        const message = parse(event.data);
        if (message === null) return;
        const now = clock.now();
        lastMessageAt.current = now;
        const { status, lastMessageAt: shownAt } = shown.current;
        if (
          status !== 'live' ||
          shownAt === null ||
          now.getTime() - shownAt.getTime() >= FRESHNESS_STEP_MS
        ) {
          show({ status: 'live', lastMessageAt: now });
        }
        if (message.type === 'build') {
          build.setServer(typeof message.id === 'string' ? message.id : null);
        } else if (message.type === 'printer_readings') {
          queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
            mergeReadings(list, message.printers),
          );
        } else if (message.type === 'printer') {
          // A printer the list does not have yet may be one that was just restored.
          const listed = queryClient.getQueryData<PrinterView[]>(PRINTERS_KEY);
          if (listed !== undefined && !listed.some((known) => known.id === message.printer.id)) {
            void queryClient.invalidateQueries({ queryKey: ARCHIVE_PRINTERS_KEY });
          }
          queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
            mergePrinter(list, message.printer),
          );
        } else if (message.type === 'printer_removed') {
          queryClient.removeQueries({ queryKey: connectionKey(message.printerId) });
          // A removed printer may be an archived one now.
          void queryClient.invalidateQueries({ queryKey: ARCHIVE_PRINTERS_KEY });
          void dropPrinter(message.printerId);
        } else if (message.type === 'me_changed') {
          // What the user may see has changed: who they are, and every answer made for them.
          void queryClient.invalidateQueries();
        } else if (message.type === 'light.changed') {
          // A light's mode, state or health changed: every printer it serves asks again.
          for (const printerId of message.printerIds) {
            void queryClient.invalidateQueries({ queryKey: lightsKey(printerId) });
          }
        } else if (message.type === 'camera_feeds.changed') {
          // A printer's cameras for other apps changed: the list is read again.
          void queryClient.invalidateQueries({ queryKey: CAMERA_FEEDS_KEY });
        } else if (message.type === 'visit' || message.type === 'on_my_way') {
          const replaced = mergeVisit(
            queryClient.getQueryData<VisitResponse>(VISIT_KEY),
            message.locationId,
            (plan) =>
              message.type === 'visit' ? message.visit : { ...plan, onMyWay: message.onMyWay },
          );
          if (replaced === null) void queryClient.invalidateQueries({ queryKey: VISIT_KEY });
          else queryClient.setQueryData<VisitResponse>(VISIT_KEY, replaced);
        } else if (message.type === 'upload_changed') {
          // A file came in, was linked or discarded: the list and the badge read again, and so do
          // the runs, whose Repeat follows a one-off file and whose plate follows a link.
          void queryClient.invalidateQueries({ queryKey: UPLOADS_KEY });
          // The file may have brought a filament profile the farm has not seen.
          void queryClient.invalidateQueries({ queryKey: FILAMENT_PROFILES_KEY });
          void queryClient.invalidateQueries({ queryKey: PLATES_KEY });
          void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
        } else if (message.type === 'import_changed') {
          void queryClient.invalidateQueries({ queryKey: IMPORTS_KEY });
        } else if (message.type === 'distribution_changed') {
          const { printerId, upload } = message;
          if (upload === undefined || printerId === undefined) {
            void queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
            void queryClient.invalidateQueries({ queryKey: RECEIVING_KEY });
          } else {
            queryClient.setQueryData<Record<string, Receiving>>(RECEIVING_KEY, (receiving) =>
              withReport(receiving, printerId, upload, performance.now()),
            );
          }
        } else if (message.type === 'file_repack_changed') {
          queryClient.setQueryData(REPACK_KEY, message.status);
        } else if (message.type === 'run_changed') {
          const { upload, runId } = message;
          if (upload === undefined) {
            void queryClient.invalidateQueries({ queryKey: PRINT_RUNS_KEY });
            void queryClient.invalidateQueries({ queryKey: PRINT_START_KEY });
            // A start sends its plate's file to the printer: the plate's page lists who holds it.
            void queryClient.invalidateQueries({ queryKey: DISTRIBUTION_KEY });
            // A one-off file's row says what its runs did.
            void queryClient.invalidateQueries({ queryKey: ONE_OFF_KEY });
          } else {
            queryClient.setQueryData<UploadReports>(UPLOAD_REPORTS_KEY, (reports) => ({
              ...reports,
              [runId]: [
                ...(reports?.[runId] ?? []),
                { sentBytes: upload.sentBytes, at: performance.now() },
              ],
            }));
          }
        } else if (message.type === 'order_changed') {
          void queryClient.invalidateQueries({ queryKey: ORDERS_KEY });
          // A new deadline moves the order's mark.
          void queryClient.invalidateQueries({ queryKey: ORDERS_FORECAST_KEY });
        } else if (message.type === 'queue_changed') {
          // A queue was added, renamed, moved, deleted or given other printers.
          void queryClient.invalidateQueries({ queryKey: QUEUES_KEY });
        } else if (message.type === 'visits') {
          queryClient.setQueryData(VISIT_FORECAST_KEY, message.forecast);
        } else if (message.type === 'presence') {
          void queryClient.invalidateQueries({ queryKey: ['presence', message.locationId] });
        } else if (message.type === 'blocks') {
          void queryClient.invalidateQueries({ queryKey: BLOCKS_KEY });
        } else if (message.type === 'block_warnings') {
          queryClient.setQueryData(BLOCK_WARNINGS_KEY, message.warnings);
        } else if (message.type === 'scheduler') {
          // A printer's decision changed, a printing printer's likely one included; one message
          // carries one printer, and the list is read again whole.
          void queryClient.invalidateQueries({ queryKey: SCHEDULER_DECISIONS_KEY });
          void queryClient.invalidateQueries({ queryKey: SCHEDULER_NEXT_KEY });
          // Links someone made or a plate someone archived change decisions, and have no message.
          void queryClient.invalidateQueries({ queryKey: UNLINKED_PROFILES_KEY });
        } else if (message.type === 'scheduler_mode') {
          queryClient.setQueryData<SchedulerModeState>(SCHEDULER_MODE_KEY, message.state);
          // The decisions and the history begin with `['scheduler']`: both change with the mode.
          void queryClient.invalidateQueries({
            queryKey: ['scheduler'],
            predicate: (query) => query.queryKey[1] !== 'mode',
          });
        } else if (message.type === 'hold') {
          queryClient.setQueryData<HoldBody>(HOLD_KEY, { hold: message.hold });
        } else {
          void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
        }
      };
      current.onclose = () => {
        if (stopped || socket !== current) return;
        stopOpening();
        fail();
      };
    };

    /**
     * Takes a removed printer out of the list. A list fetch already under way may have read it before
     * the removal, so that fetch is cancelled first and made again afterwards.
     */
    const dropPrinter = async (printerId: string) => {
      await queryClient.cancelQueries({ queryKey: PRINTERS_KEY, exact: true });
      queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
        list?.filter((printer) => printer.id !== printerId),
      );
      void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY, exact: true });
    };

    const retryNow = () => {
      if (socket !== null || stopped) return;
      if (timer !== null) clearTimeout(timer);
      open();
    };

    /** Back on screen: whatever the stream was doing, a new one opens now. */
    const resume = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (socket !== null) forget(socket);
      failures = 0;
      stopResuming();
      resuming = setTimeout(() => {
        resuming = null;
        if (shown.current.status === 'connecting') {
          show({ status: downStatus(), lastMessageAt: lastMessageAt.current });
        }
      }, RESUME_GRACE_MS);
      show({ status: 'connecting', lastMessageAt: lastMessageAt.current });
      open();
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt ??= clock.now();
        return;
      }
      const awayMs = hiddenAt === null ? 0 : clock.now().getTime() - hiddenAt.getTime();
      hiddenAt = null;
      if (awayMs >= RESUME_AFTER_HIDDEN_MS || shown.current.status !== 'live') resume();
    };

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) resume();
    };

    // A screen that shows the visit forecast reads its query; the stream sends it while one does.
    const forecastShown = () =>
      registry.setForecast(
        (queryClient
          .getQueryCache()
          .find({ queryKey: VISIT_FORECAST_KEY, exact: true })
          ?.getObserversCount() ?? 0) > 0,
      );
    forecastShown();
    const stopForecast = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'observerAdded' && event.type !== 'observerRemoved') return;
      if (event.query.queryHash === JSON.stringify(VISIT_FORECAST_KEY)) forecastShown();
    });
    const stopWatch = registry.subscribe(() => {
      if (live === null || watching !== null) return;
      watching = setTimeout(sendWatch, WATCH_SETTLE_MS);
    });

    open();
    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      stopped = true;
      stopForecast();
      stopWatch();
      if (watching !== null) clearTimeout(watching);
      window.removeEventListener('online', retryNow);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      if (timer !== null) clearTimeout(timer);
      stopOpening();
      stopResuming();
      socket?.close(1000, 'Signed out');
    };
  }, []);

  return state;
}

export const LiveContext = createContext<LiveState>({ status: 'offline', lastMessageAt: null });

/** The event stream's state, for headers and anything that must not pass stale data off as live. */
export function useLive(): LiveState {
  return useContext(LiveContext);
}
