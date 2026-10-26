import { type Clock, systemClock } from '@plastic-barrel/core';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import type { PrinterView, VisitPlan } from './api.ts';
import { NOTIFICATIONS_KEY, PRINTERS_KEY, VISIT_KEY } from './printers.ts';
import { ME_KEY } from './session.ts';

/**
 * `connecting`: the first attempt has not opened yet. `live`: the stream is open. `reconnecting`: it
 * dropped a moment ago. `offline`: it stays down.
 */
export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface LiveState {
  status: LiveStatus;
  /** When the last message arrived; the data shown is at least this fresh. */
  lastMessageAt: Date | null;
}

/** The part of `WebSocket` the hook uses, so tests can hand in a fake. */
export interface EventSocket {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  close(code?: number, reason?: string): void;
}

export type EventMessage =
  | { type: 'printer'; printer: PrinterView }
  | { type: 'visit'; visit: VisitPlan }
  | { type: 'notification'; notification: { id: string } }
  | { type: 'notifications_changed' };

const TYPES = new Set<unknown>(['printer', 'visit', 'notification', 'notifications_changed']);

/** Failed attempts after which the stream counts as offline rather than reconnecting. */
const OFFLINE_AFTER = 3;
const BACKOFF_INITIAL_MS = 1000;
const BACKOFF_MAX_MS = 30_000;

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
}

/**
 * Follows `GET /api/events` and keeps the query cache live: printer messages update the
 * `['printers']` list, visit messages replace `['visit']`, notification and notifications_changed
 * messages (someone read or deleted notifications) make `['notifications']` stale. Every new connection refetches the printer list, since the stream does
 * not report deleted printers. A dropped stream
 * reconnects with backoff and re-checks the session, so an expired one leads back to sign-in.
 * Mount it once, in the signed-in shell.
 */
export function useEvents(options: UseEventsOptions = {}): LiveState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<LiveState>({ status: 'connecting', lastMessageAt: null });
  const connect = options.connect ?? ((url: string) => new WebSocket(url));
  const clock = options.clock ?? systemClock;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the stream opens once per mount
  useEffect(() => {
    let socket: EventSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let stopped = false;

    const open = () => {
      timer = null;
      const current = connect(eventsUrl());
      socket = current;
      current.onopen = () => {
        failures = 0;
        setState({ status: 'live', lastMessageAt: clock.now() });
        void queryClient.invalidateQueries({ queryKey: PRINTERS_KEY });
        void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
      };
      current.onmessage = (event) => {
        const message = parse(event.data);
        if (message === null) return;
        setState({ status: 'live', lastMessageAt: clock.now() });
        if (message.type === 'printer') {
          queryClient.setQueryData<PrinterView[]>(PRINTERS_KEY, (list) =>
            mergePrinter(list, message.printer),
          );
        } else if (message.type === 'visit') {
          queryClient.setQueryData<VisitPlan>(VISIT_KEY, message.visit);
        } else {
          void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY });
        }
      };
      current.onclose = () => {
        if (stopped || socket !== current) return;
        socket = null;
        failures += 1;
        const offline = failures > OFFLINE_AFTER || navigator.onLine === false;
        setState((previous) => ({ ...previous, status: offline ? 'offline' : 'reconnecting' }));
        // A refused upgrade looks like any other drop; asking who we are tells an expired session apart.
        void queryClient.invalidateQueries({ queryKey: ME_KEY });
        timer = setTimeout(open, backoffMs(failures));
      };
    };

    const retryNow = () => {
      if (socket !== null || stopped) return;
      if (timer !== null) clearTimeout(timer);
      open();
    };

    open();
    window.addEventListener('online', retryNow);
    return () => {
      stopped = true;
      window.removeEventListener('online', retryNow);
      if (timer !== null) clearTimeout(timer);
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
