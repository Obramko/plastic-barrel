import { FakeClock } from '@plastic-barrel/core';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISTRIBUTION_KEY } from '../features/files/distribution.ts';
import { ONE_OFF_KEY } from '../features/files/queries.ts';
import { DETAILS_COUNT_KEY, DETAILS_KEY, PRINT_RUNS_KEY } from '../features/printing/queries.ts';
import { ORDERS_KEY } from '../features/production/queries.ts';
import { SCHEDULER_DECISIONS_KEY, SCHEDULER_MODE_KEY } from '../features/scheduler/queries.ts';
import { REPACK_KEY } from '../features/settings/repackQuery.ts';
import { FARM_LOCATION, printer, visitPlan, visitResponse } from '../test/fixtures.ts';
import type { PrinterView, VisitResponse } from './api.ts';
import { BuildWatch } from './build.ts';
import { CAMERA_FEEDS_KEY } from './cameraFeeds.ts';
import { backoffMs, type EventSocket, mergePrinter, useEvents } from './events.ts';
import { HOLD_KEY } from './hold.ts';
import {
  ARCHIVE_PRINTERS_KEY,
  connectionKey,
  lightsKey,
  PRINTERS_KEY,
  VISIT_KEY,
} from './printers.ts';
import { VISIT_FORECAST_KEY } from './visits.ts';
import { WatchRegistry } from './watch.ts';

describe('mergePrinter', () => {
  const mittens = printer();
  const socks = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });

  it('replaces the printer with the same id and keeps the order', () => {
    const printing = { ...mittens, state: 'printing' };
    expect(mergePrinter([mittens, socks], printing)).toEqual([printing, socks]);
  });

  it('appends a printer it has not seen', () => {
    expect(mergePrinter([mittens], socks)).toEqual([mittens, socks]);
  });

  it('leaves a list that has not loaded alone', () => {
    expect(mergePrinter(undefined, socks)).toBeUndefined();
  });
});

describe('backoffMs', () => {
  it('doubles up to a cap', () => {
    expect([1, 2, 3, 4, 10].map(backoffMs)).toEqual([1000, 2000, 4000, 8000, 30_000]);
  });
});

class FakeSocket implements EventSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  closed = false;
  url: string;

  constructor(url: string) {
    this.url = url;
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.(new Event('open'));
  }

  /** What the hook sent to the server. */
  sent: unknown[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  /** A message from the server. */
  deliver(message: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  drop(): void {
    this.onclose?.(new CloseEvent('close', { code: 1006 }));
  }
}

describe('useEvents', () => {
  let sockets: FakeSocket[];
  let queryClient: QueryClient;
  const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function mountHook(options: { registry?: WatchRegistry; build?: BuildWatch } = {}) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return renderHook(
      () =>
        useEvents({
          clock,
          registry: options.registry ?? new WatchRegistry(),
          build: options.build ?? new BuildWatch(null),
          connect: (url) => {
            const socket = new FakeSocket(url);
            sockets.push(socket);
            return socket;
          },
        }),
      { wrapper },
    );
  }

  it('opens the stream on this origin and merges printer messages into the list', () => {
    const mittens = printer();
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens]);
    const { result } = mountHook();
    expect(sockets[0]?.url).toBe(`ws://${location.host}/api/events`);
    expect(result.current.status).toBe('connecting');

    act(() => sockets[0]?.open());
    expect(result.current).toEqual({ status: 'live', lastMessageAt: clock.now() });

    act(() => sockets[0]?.deliver({ type: 'printer', printer: { ...mittens, state: 'printing' } }));
    expect(queryClient.getQueryData<PrinterView[]>(PRINTERS_KEY)?.[0]?.state).toBe('printing');
  });

  it('tells the build watch which build the server serves, again after a restart', () => {
    const build = new BuildWatch('whiskers-1');
    mountHook({ build });
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.deliver({ type: 'build', id: 'whiskers-1' }));
    expect(build.isNewer()).toBe(false);
    act(() => sockets[0]?.drop());
    act(() => vi.advanceTimersByTime(1000));
    act(() => sockets[1]?.open());
    act(() => sockets[1]?.deliver({ type: 'build', id: 'whiskers-2' }));
    expect(build.server).toBe('whiskers-2');
    expect(build.isNewer()).toBe(true);
  });

  it('keeps the repack state from the stream', () => {
    mountHook();
    act(() => sockets[0]?.open());
    const status = { state: 'running', pending: { files: 3 }, run: null };
    act(() => sockets[0]?.deliver({ type: 'file_repack_changed', status }));
    expect(queryClient.getQueryData(REPACK_KEY)).toEqual(status);
  });

  it('drops a removed printer from the list and forgets its connection', async () => {
    const mittens = printer();
    const socks = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens, socks]);
    queryClient.setQueryData(connectionKey(mittens.id), { adapter: 'moonraker' });
    mountHook();
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.deliver({ type: 'printer_removed', printerId: mittens.id }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(queryClient.getQueryData<PrinterView[]>(PRINTERS_KEY)).toEqual([socks]);
    expect(queryClient.getQueryData(connectionKey(mittens.id))).toBeUndefined();
  });

  it('keeps a removed printer out when a list fetch under way still has it', async () => {
    const mittens = printer();
    const socks = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens, socks]);
    mountHook();
    act(() => sockets[0]?.open());
    const { promise: oldList, resolve: answer } = Promise.withResolvers<PrinterView[]>();
    const fetching = queryClient
      .fetchQuery({ queryKey: PRINTERS_KEY, queryFn: () => oldList })
      .catch(() => undefined);
    act(() => sockets[0]?.deliver({ type: 'printer_removed', printerId: mittens.id }));
    answer([mittens, socks]);
    await act(async () => {
      await fetching;
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(queryClient.getQueryData<PrinterView[]>(PRINTERS_KEY)).toEqual([socks]);
    // The cancelled fetch is made again, so the list does not miss other changes.
    expect(queryClient.getQueryState(PRINTERS_KEY)?.isInvalidated).toBe(true);
  });

  it('makes the archive list stale when a printer is removed', () => {
    const mittens = printer();
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens]);
    mountHook();
    act(() => sockets[0]?.open());
    // Opening refetches the printers; only the message may make the fresh archive list stale.
    queryClient.setQueryData(ARCHIVE_PRINTERS_KEY, []);
    expect(queryClient.getQueryState(ARCHIVE_PRINTERS_KEY)?.isInvalidated).toBe(false);
    act(() => sockets[0]?.deliver({ type: 'printer_removed', printerId: mittens.id }));
    expect(queryClient.getQueryState(ARCHIVE_PRINTERS_KEY)?.isInvalidated).toBe(true);
  });

  it('makes the archive list stale for a printer the list does not have yet, and no other', () => {
    const mittens = printer();
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens]);
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(ARCHIVE_PRINTERS_KEY, []);
    act(() => sockets[0]?.deliver({ type: 'printer', printer: { ...mittens, state: 'printing' } }));
    expect(queryClient.getQueryState(ARCHIVE_PRINTERS_KEY)?.isInvalidated).toBe(false);
    // A restored printer reaches the stream before it is in the list.
    const socks = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });
    act(() => sockets[0]?.deliver({ type: 'printer', printer: socks }));
    expect(queryClient.getQueryState(ARCHIVE_PRINTERS_KEY)?.isInvalidated).toBe(true);
  });

  const yard = { id: '00000000-0000-4000-8000-0000000000a2', name: 'Yard' };
  const sooner = visitPlan({
    next: {
      canGoAt: '2026-10-26T23:43:00.000Z',
      shouldGoAt: '2026-10-26T23:43:00.000Z',
      printers: [{ id: 'a', name: 'Luna', action: 'clear', readyAt: '2026-10-26T23:43:00.000Z' }],
    },
  });

  it('puts the plan from a visit message into its location of the visit query', () => {
    queryClient.setQueryData<VisitResponse>(VISIT_KEY, {
      locations: [
        { location: FARM_LOCATION, plan: visitPlan() },
        { location: yard, plan: visitPlan() },
      ],
    });
    mountHook();
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.deliver({ type: 'visit', locationId: yard.id, visit: sooner }));
    expect(queryClient.getQueryData<VisitResponse>(VISIT_KEY)).toEqual({
      locations: [
        { location: FARM_LOCATION, plan: visitPlan() },
        { location: yard, plan: sooner },
      ],
    });
  });

  it('puts who is on the way into the plan of its location', () => {
    queryClient.setQueryData<VisitResponse>(VISIT_KEY, visitResponse());
    mountHook();
    act(() => sockets[0]?.open());
    const onMyWay = {
      locationId: FARM_LOCATION.id,
      userId: null,
      username: 'socks',
      since: '2026-10-26T23:40:00.000Z',
      until: '2026-10-27T00:10:00.000Z',
      setBy: null,
    };
    act(() => sockets[0]?.deliver({ type: 'on_my_way', locationId: FARM_LOCATION.id, onMyWay }));
    expect(queryClient.getQueryData<VisitResponse>(VISIT_KEY)).toEqual(
      visitResponse(visitPlan({ onMyWay })),
    );
  });

  it('fetches the visits again for a location it does not know', () => {
    queryClient.setQueryData<VisitResponse>(VISIT_KEY, visitResponse());
    mountHook();
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.deliver({ type: 'visit', locationId: yard.id, visit: sooner }));
    expect(queryClient.getQueryData<VisitResponse>(VISIT_KEY)).toEqual(visitResponse());
    expect(queryClient.getQueryState(VISIT_KEY)?.isInvalidated).toBe(true);
  });

  it('puts the clearing hold from a hold message into the hold query', () => {
    mountHook();
    act(() => sockets[0]?.open());
    const hold = {
      id: 'h1',
      note: 'visitors on site',
      setBy: 'whiskers',
      startedAt: '2026-10-26T23:00:00.000Z',
      endsAt: null,
    };
    act(() => sockets[0]?.deliver({ type: 'hold', hold }));
    expect(queryClient.getQueryData(HOLD_KEY)).toEqual({ hold });
    act(() => sockets[0]?.deliver({ type: 'hold', hold: null }));
    expect(queryClient.getQueryData(HOLD_KEY)).toEqual({ hold: null });
  });

  it('a scheduler_mode message replaces the mode and makes the decisions stale (scheduler switch spec 5.8)', () => {
    queryClient.setQueryData(SCHEDULER_DECISIONS_KEY, { mode: 'on', decisions: [] });
    mountHook();
    act(() => sockets[0]?.open());
    const state = { mode: 'off', changedAt: '2026-11-16T19:30:00.000Z', changedBy: 'tiger' };
    act(() => sockets[0]?.deliver({ type: 'scheduler_mode', state }));
    expect(queryClient.getQueryData(SCHEDULER_MODE_KEY)).toEqual(state);
    expect(queryClient.getQueryState(SCHEDULER_DECISIONS_KEY)?.isInvalidated).toBe(true);
  });

  it('a visits message replaces the forecast', () => {
    mountHook();
    act(() => sockets[0]?.open());
    const forecast = {
      locations: [],
      advice: { luna: { advice: 'change_now', idleS: 3600, runoutAt: '2026-10-27T01:30:00.000Z' } },
      onHold: false,
      computedAt: '2026-10-26T23:43:00.000Z',
    };
    act(() => sockets[0]?.deliver({ type: 'visits', forecast }));
    expect(queryClient.getQueryData(VISIT_FORECAST_KEY)).toEqual(forecast);
  });

  it('makes the presence of one location stale on a presence message', () => {
    const yard = ['presence', 'yard', 'ahead'];
    const farm = ['presence', 'farm', 'ahead'];
    queryClient.setQueryData(yard, []);
    queryClient.setQueryData(farm, []);
    mountHook();
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.deliver({ type: 'presence', locationId: 'yard' }));
    expect(queryClient.getQueryState(yard)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(farm)?.isInvalidated).toBe(false);
  });

  it('a visits message leaves presence alone', () => {
    const key = ['presence', 'yard', 'ahead'];
    queryClient.setQueryData(key, []);
    mountHook();
    act(() => sockets[0]?.open());
    const forecast = {
      locations: [],
      advice: {},
      onHold: false,
      computedAt: '2026-10-26T23:43:00.000Z',
    };
    act(() => sockets[0]?.deliver({ type: 'visits', forecast }));
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('makes notifications stale on a notification message', () => {
    queryClient.setQueryData(['notifications'], []);
    mountHook();
    act(() => sockets[0]?.open());
    act(() =>
      sockets[0]?.deliver({
        type: 'notification',
        notification: { id: 'n1', kind: 'needs_check' },
      }),
    );
    expect(queryClient.getQueryState(['notifications'])?.isInvalidated).toBe(true);
  });

  it('makes notifications stale when someone read or deleted some', () => {
    mountHook();
    act(() => sockets[0]?.open());
    // Opening refetches everything; only the message may make the fresh data stale again.
    queryClient.setQueryData(['notifications'], []);
    expect(queryClient.getQueryState(['notifications'])?.isInvalidated).toBe(false);
    act(() => sockets[0]?.deliver({ type: 'notifications_changed' }));
    expect(queryClient.getQueryState(['notifications'])?.isInvalidated).toBe(true);
  });

  it('makes notifications stale when one is closed', () => {
    mountHook();
    act(() => sockets[0]?.open());
    // Opening refetches everything; only the message may make the fresh data stale again.
    queryClient.setQueryData(['notifications'], []);
    expect(queryClient.getQueryState(['notifications'])?.isInvalidated).toBe(false);
    act(() =>
      sockets[0]?.deliver({
        type: 'notification_closed',
        id: 'n1',
        closedAt: '2026-10-26T23:50:00.000Z',
        closedReason: 'plate_cleared',
      }),
    );
    expect(queryClient.getQueryState(['notifications'])?.isInvalidated).toBe(true);
  });

  it('makes the queues stale when a queue changes', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(['queues'], []);
    queryClient.setQueryData(['parts'], []);
    act(() => sockets[0]?.deliver({ type: 'queue_changed', queueId: 'queue-1' }));
    expect(queryClient.getQueryState(['queues'])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['parts'])?.isInvalidated).toBe(false);
    // A queue change is not a notification.
    expect(queryClient.getQueryState(['notifications'])).toBeUndefined();
  });

  it('makes the scheduler decisions stale when a printer’s decision changes', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(SCHEDULER_DECISIONS_KEY, { mode: 'on', decisions: [] });
    queryClient.setQueryData(['parts'], []);
    act(() => sockets[0]?.deliver({ type: 'scheduler', printerId: 'printer-1', decision: null }));
    expect(queryClient.getQueryState(SCHEDULER_DECISIONS_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['parts'])?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(['notifications'])).toBeUndefined();
  });

  it('makes the runs that need details and their count stale when a run changes', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(DETAILS_KEY, []);
    queryClient.setQueryData(DETAILS_COUNT_KEY, { count: 0 });
    queryClient.setQueryData(['parts'], []);
    act(() => sockets[0]?.deliver({ type: 'run_changed', runId: 'run-1', printerId: 'printer-1' }));
    expect(queryClient.getQueryState(DETAILS_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(DETAILS_COUNT_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(['parts'])?.isInvalidated).toBe(false);
  });

  it('makes the one-off files stale when a run changes or a file comes or goes', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(ONE_OFF_KEY, []);
    act(() => sockets[0]?.deliver({ type: 'run_changed', runId: 'run-1', printerId: 'printer-1' }));
    expect(queryClient.getQueryState(ONE_OFF_KEY)?.isInvalidated).toBe(true);
    queryClient.setQueryData(ONE_OFF_KEY, []);
    act(() => sockets[0]?.deliver({ type: 'upload_changed', waiting: 0 }));
    expect(queryClient.getQueryState(ONE_OFF_KEY)?.isInvalidated).toBe(true);
  });

  it('makes the plate pages’ printer files stale when a run moves on, since a start sends its file', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData([...DISTRIBUTION_KEY, 'plate-1'], { printers: [] });
    act(() => sockets[0]?.deliver({ type: 'run_changed', runId: 'run-1', printerId: 'printer-1' }));
    expect(queryClient.getQueryState([...DISTRIBUTION_KEY, 'plate-1'])?.isInvalidated).toBe(true);
  });

  it('makes the runs stale when a file is linked or deleted, so Repeat follows its file', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData([...PRINT_RUNS_KEY, 'printer-1'], []);
    act(() => sockets[0]?.deliver({ type: 'upload_changed', waiting: 0 }));
    expect(queryClient.getQueryState([...PRINT_RUNS_KEY, 'printer-1'])?.isInvalidated).toBe(true);
  });

  it('makes the lights of the printers a light serves stale, and no others', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(lightsKey('p1'), []);
    queryClient.setQueryData(lightsKey('p2'), []);
    queryClient.setQueryData(lightsKey('p3'), []);
    act(() =>
      sockets[0]?.deliver({ type: 'light.changed', lightId: 'p1:Frame', printerIds: ['p1', 'p2'] }),
    );
    expect(queryClient.getQueryState(lightsKey('p1'))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(lightsKey('p2'))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(lightsKey('p3'))?.isInvalidated).toBe(false);
  });

  it('makes the cameras for other apps stale when a printer reports a change', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(CAMERA_FEEDS_KEY, { rows: [], leftovers: [], publicUrlSet: true });
    act(() => sockets[0]?.deliver({ type: 'camera_feeds.changed', printerId: 'p1' }));
    expect(queryClient.getQueryState(CAMERA_FEEDS_KEY)?.isInvalidated).toBe(true);
  });

  it('re-renders for a burst of messages at most once a minute, and keeps the exact last time', () => {
    const start = new FakeClock(new Date('2026-10-26T23:43:00Z'));
    let renders = 0;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => {
        renders += 1;
        return useEvents({
          clock: start,
          connect: (url) => {
            const socket = new FakeSocket(url);
            sockets.push(socket);
            return socket;
          },
        });
      },
      { wrapper },
    );
    act(() => sockets[0]?.open());
    const afterOpen = renders;
    for (let i = 0; i < 10; i++) {
      start.advance(1000);
      act(() => sockets[0]?.deliver({ type: 'notifications_changed' }));
    }
    expect(renders).toBe(afterOpen);
    expect(result.current.lastMessageAt).toEqual(new Date('2026-10-26T23:43:00Z'));

    start.advance(50_000);
    act(() => sockets[0]?.deliver({ type: 'notifications_changed' }));
    expect(renders).toBe(afterOpen + 1);
    expect(result.current.lastMessageAt).toEqual(start.now());

    start.advance(5000);
    act(() => sockets[0]?.deliver({ type: 'notifications_changed' }));
    const last = start.now();
    start.advance(20_000);
    act(() => sockets[0]?.drop());
    expect(result.current).toEqual({ status: 'reconnecting', lastMessageAt: last });
  });

  it('says it reconnects only once a first attempt has failed', () => {
    const { result } = mountHook();
    expect(result.current).toEqual({ status: 'connecting', lastMessageAt: null });
    act(() => sockets[0]?.drop());
    expect(result.current.status).toBe('reconnecting');
  });

  it('reconnects with backoff and reports offline when the stream stays down', () => {
    const { result } = mountHook();
    act(() => sockets[0]?.open());
    act(() => sockets[0]?.drop());
    expect(result.current.status).toBe('reconnecting');
    expect(sockets).toHaveLength(1);

    act(() => vi.advanceTimersByTime(1000));
    expect(sockets).toHaveLength(2);
    act(() => sockets[1]?.drop());
    act(() => vi.advanceTimersByTime(2000));
    act(() => sockets[2]?.drop());
    act(() => vi.advanceTimersByTime(4000));
    act(() => sockets[3]?.drop());
    expect(result.current.status).toBe('offline');

    act(() => vi.advanceTimersByTime(8000));
    act(() => sockets[4]?.open());
    expect(result.current.status).toBe('live');
  });

  it('refreshes every answer when the stream comes back, since it missed what changed meanwhile', () => {
    mountHook();
    act(() => sockets[0]?.open());
    queryClient.setQueryData(ORDERS_KEY, []);
    act(() => sockets[0]?.drop());
    act(() => vi.advanceTimersByTime(1000));
    expect(queryClient.getQueryState(ORDERS_KEY)?.isInvalidated).toBe(false);
    act(() => sockets[1]?.open());
    expect(queryClient.getQueryState(ORDERS_KEY)?.isInvalidated).toBe(true);
  });

  it('gives up an attempt that does not open and tries again', () => {
    const { result } = mountHook();
    act(() => vi.advanceTimersByTime(9999));
    expect(sockets).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(sockets[0]?.closed).toBe(true);
    expect(result.current.status).toBe('reconnecting');
    act(() => vi.advanceTimersByTime(1000));
    expect(sockets).toHaveLength(2);
    // The given-up attempt has no say any more.
    act(() => sockets[0]?.drop());
    act(() => sockets[1]?.open());
    expect(result.current.status).toBe('live');
  });

  describe('back on screen', () => {
    let visibility: DocumentVisibilityState;

    beforeEach(() => {
      visibility = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function setVisibility(state: DocumentVisibilityState) {
      visibility = state;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }

    /** Hides the page for a while, moving the clock and the timers on together. */
    function away(ms: number) {
      setVisibility('hidden');
      act(() => {
        clock.advance(ms);
        vi.advanceTimersByTime(ms);
      });
      setVisibility('visible');
    }

    it('opens a new stream at once after the app was away a while, and keeps the data quiet', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      const last = result.current.lastMessageAt;

      away(10 * 60_000);
      // The old stream may have died without a word; it is dropped and a new one opens now.
      expect(sockets[0]?.closed).toBe(true);
      expect(sockets).toHaveLength(2);
      expect(result.current).toEqual({ status: 'connecting', lastMessageAt: last });

      // An answer from before the return; an unused one would have been collected while away.
      queryClient.setQueryData(ORDERS_KEY, []);
      act(() => sockets[1]?.open());
      expect(result.current.status).toBe('live');
      expect(queryClient.getQueryState(ORDERS_KEY)?.isInvalidated).toBe(true);
    });

    it('keeps a live stream after a short look away', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      away(5000);
      expect(sockets).toHaveLength(1);
      expect(result.current.status).toBe('live');
    });

    it('does not wait out the backoff of a stream that went down while away', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      setVisibility('hidden');
      for (let i = 0; i < 4; i++) {
        act(() => sockets.at(-1)?.drop());
        act(() => vi.advanceTimersByTime(backoffMs(i + 1)));
      }
      act(() => sockets.at(-1)?.drop());
      expect(result.current.status).toBe('offline');
      const before = sockets.length;

      setVisibility('visible');
      expect(sockets).toHaveLength(before + 1);
      expect(result.current.status).toBe('connecting');
      act(() => sockets.at(-1)?.open());
      expect(result.current.status).toBe('live');
    });

    it('ignores the old stream once a new one is open', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      away(60_000);
      act(() => sockets[1]?.open());
      act(() => sockets[0]?.drop());
      expect(result.current.status).toBe('live');
      act(() => vi.advanceTimersByTime(60_000));
      expect(sockets).toHaveLength(2);
    });

    it('keeps retrying quietly for a few seconds before it says the stream is down', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      away(60_000);
      act(() => sockets[1]?.drop());
      expect(result.current.status).toBe('connecting');
      // The backoff starts over: the next attempt comes a second later.
      act(() => vi.advanceTimersByTime(1000));
      expect(sockets).toHaveLength(3);
      act(() => sockets[2]?.drop());
      act(() => vi.advanceTimersByTime(3999));
      expect(result.current.status).toBe('connecting');
      act(() => vi.advanceTimersByTime(1));
      expect(result.current.status).toBe('reconnecting');
    });

    it('reconnects when the browser brings the page back from its cache', () => {
      const { result } = mountHook();
      act(() => sockets[0]?.open());
      const shown = new Event('pageshow');
      Object.defineProperty(shown, 'persisted', { value: true });
      act(() => {
        window.dispatchEvent(shown);
      });
      expect(sockets).toHaveLength(2);
      expect(result.current.status).toBe('connecting');
    });

    it('stops listening once unmounted', () => {
      const { unmount } = mountHook();
      act(() => sockets[0]?.open());
      unmount();
      away(60_000);
      expect(sockets).toHaveLength(1);
    });
  });

  it('puts readings over the printers they name and leaves the rest of each view', () => {
    const mittens = printer({ state: 'printing', remainingS: 600 });
    const socks = printer({ id: '00000000-0000-4000-8000-000000000002', name: 'Socks' });
    queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, [mittens, socks]);
    mountHook();
    act(() => sockets[0]?.open());
    const heaters = [
      {
        id: 'extruder',
        kind: 'extruder',
        temperature: 214.6,
        target: 215,
        power: 0.4,
        maxPower: 1,
      },
    ];
    const passes = {
      number: 3,
      planned: 5,
      progress: 0.5,
      remainingS: 60,
      endsAt: '2026-10-26T23:00:00.000Z',
      printProgress: 0.5,
      clearsItself: false,
    };
    act(() =>
      sockets[0]?.deliver({
        type: 'printer_readings',
        printers: [
          {
            id: mittens.id,
            heaters,
            sensors: [],
            drivers: [],
            cpuTemperature: 51,
            job: {
              progress: 0.5,
              printDurationS: 1200,
              estimatedTotalS: 2400,
              filamentUsedMm: 900,
            },
            remainingS: 599,
            endsAt: '2026-10-27T00:00:00.000Z',
            spoolRunout: null,
            passes,
          },
        ],
      }),
    );
    const [merged, untouched] = queryClient.getQueryData<PrinterView[]>(PRINTERS_KEY) ?? [];
    expect(untouched).toBe(socks);
    expect(merged).toMatchObject({
      name: mittens.name,
      state: 'printing',
      remainingS: 599,
      endsAt: '2026-10-27T00:00:00.000Z',
      passes,
      snapshot: {
        heaters,
        job: {
          ...mittens.snapshot.job,
          progress: 0.5,
          printDurationS: 1200,
          estimatedTotalS: 2400,
          filamentUsedMm: 900,
        },
      },
    });
  });

  it('tells the stream what the screens show when it opens and when that changes', () => {
    const registry = new WatchRegistry();
    const remove = registry.add({ shown: 'all' });
    mountHook({ registry });
    act(() => sockets[0]?.open());
    expect(sockets[0]?.sent).toEqual([{ type: 'watch', live: [], shown: null, forecast: false }]);

    act(() => {
      remove();
      registry.add({ live: ['mittens'] });
      registry.add({ shown: ['socks', 'luna'] });
      vi.advanceTimersByTime(100);
    });
    // A screen that gives way to another sends one message, not one per step.
    expect(sockets[0]?.sent).toEqual([
      { type: 'watch', live: [], shown: null, forecast: false },
      { type: 'watch', live: ['mittens'], shown: ['luna', 'socks'], forecast: false },
    ]);

    act(() => sockets[0]?.drop());
    act(() => vi.advanceTimersByTime(backoffMs(1)));
    act(() => sockets[1]?.open());
    expect(sockets[1]?.sent).toEqual([
      { type: 'watch', live: ['mittens'], shown: ['luna', 'socks'], forecast: false },
    ]);
  });

  it('asks for the visit forecast while a screen reads it', () => {
    const registry = new WatchRegistry();
    mountHook({ registry });
    act(() => sockets[0]?.open());
    const observer = new QueryObserver(queryClient, {
      queryKey: VISIT_FORECAST_KEY,
      queryFn: () => new Promise(() => {}),
    });
    let stop = () => {};
    act(() => {
      stop = observer.subscribe(() => {});
      vi.advanceTimersByTime(100);
    });
    expect(sockets[0]?.sent.at(-1)).toMatchObject({ forecast: true });
    act(() => {
      stop();
      vi.advanceTimersByTime(100);
    });
    expect(sockets[0]?.sent.at(-1)).toMatchObject({ forecast: false });
  });

  it('closes the stream when unmounted and does not reconnect', () => {
    const { unmount } = mountHook();
    act(() => sockets[0]?.open());
    unmount();
    expect(sockets[0]?.closed).toBe(true);
    act(() => vi.advanceTimersByTime(60_000));
    expect(sockets).toHaveLength(1);
  });
});
