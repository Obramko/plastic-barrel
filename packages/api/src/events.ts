import websocket, { type WebsocketPluginOptions } from '@fastify/websocket';
import type {
  BlockWarning,
  Clock,
  FarmHooks,
  FarmNotification,
  FarmRuntime,
  PrinterView,
  RepackStatus,
} from '@plastic-barrel/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { AccountChanges } from './account-changes.ts';
import { type Principal, routesNotifications } from './auth/plugin.ts';
import { fail } from './errors.ts';
import type { Imagined } from './imagined.ts';
import { narrowFarm, type ShownPrinter, shownBy, showsPrinter } from './kiosk-shows.ts';
import { type DebugLog, NO_DEBUG_LOG } from './log-book.ts';
import type { NotificationChanges } from './notification-changes.ts';
import type { OutsideRequests } from './outside-requests.ts';
import type { PlayerRuntime } from './player-runtime.ts';
import type { PresenceInputs } from './presence-inputs.ts';
import type { PrintBlocks } from './print-blocks.ts';
import { readingsOf, stateKey } from './printer-readings.ts';
import { type HoldOut, holdOut } from './routes/hold.ts';
import { type SchedulerModeOut, schedulerModeOut } from './routes/scheduler-mode.ts';
import {
  type OnMyWayOut,
  onMyWayOut,
  type VisitBody,
  type VisitPresence,
  type VisitSettings,
  visitPlan,
  visitPlanKey,
  visitSettingsKey,
} from './routes/visit.ts';
import { currentForecast, type ForecastOut, forecastKey } from './routes/visits-forecast.ts';
import { type DecisionOut, decisionOut } from './scheduler-decisions.ts';
import type { SchedulerInputs } from './scheduler-input.ts';
import type { SchedulerModeSwitch } from './scheduler-mode.ts';
import type { SettingsService } from './settings.ts';
import { notifiedCause } from './stop-explanations.ts';
import type { VisitStartsDeps } from './visit-forecast-starts.ts';

/** At most one message per printer (and one visit) and client in this window; the latest wins. */
const THROTTLE_MS = 500;
const TAP = 'remote-api';
/** How often an open stream re-checks its session or token, so revoked access stops flowing. */
const DEFAULT_RECHECK_MS = 30_000;
/**
 * How long a client may take to answer the close of its stream before the connection is cut. The
 * `ws` default is 30 s, the whole stop grace of `docker-compose.yml`: a phone that went to sleep with
 * the app open never answers, and the stop that closed its stream was killed before it could record
 * itself as clean (spec 4.7.4).
 */
const CLOSE_TIMEOUT_MS = 1_000;
/**
 * How often what moves all the time goes out: the readings of printers a client watches live (a
 * printer page), of printers it shows (the farm page, the walk, a kiosk, or every printer for a
 * client that never said), and the visit forecast. A change of a printer's state does not wait for
 * these; it goes at `THROTTLE_MS`.
 */
export interface EventsPace {
  liveMs: number;
  shownMs: number;
  forecastMs: number;
}
export const DEFAULT_EVENTS_PACE: EventsPace = {
  liveMs: 1_000,
  shownMs: 10_000,
  forecastMs: 30_000,
};
/**
 * The largest message a client may send (a `watch` naming printers). The `ws` default is 100 MiB;
 * a watch of a thousand printers is under 100 KiB.
 */
const MAX_CLIENT_MESSAGE_BYTES = 1024 * 1024;
/**
 * Messages from this size on go compressed when the client offers permessage-deflate, as browsers
 * do: printer views and readings are repetitive JSON. Smaller ones are not worth the work.
 */
const DEFLATE_FROM_BYTES = 512;
/** `ws` 8.22 takes `closeTimeout`; `@types/ws` 8.18.2 does not declare it yet. */
const STREAM_OPTIONS: WebsocketPluginOptions['options'] & { closeTimeout: number } = {
  closeTimeout: CLOSE_TIMEOUT_MS,
  maxPayload: MAX_CLIENT_MESSAGE_BYTES,
  perMessageDeflate: { threshold: DEFLATE_FROM_BYTES },
};

/** What a client said it shows (docs/api/events.md, `watch`). */
interface Watch {
  live: Set<string>;
  /** Null for every printer. */
  shown: Set<string> | null;
  forecast: boolean;
}

type Pace = 'live' | 'shown';

/** Reads a `watch` message; null for anything else or a malformed one. */
function parseWatch(data: unknown): Watch | null {
  let message: unknown;
  try {
    message = JSON.parse(String(data));
  } catch {
    return null;
  }
  const m = message as { type?: unknown; live?: unknown; shown?: unknown; forecast?: unknown };
  if (m === null || typeof m !== 'object' || m.type !== 'watch') return null;
  const ids = (value: unknown) =>
    Array.isArray(value) && value.every((id) => typeof id === 'string')
      ? new Set<string>(value)
      : null;
  const live = m.live === undefined ? new Set<string>() : ids(m.live);
  const shown = m.shown === null || m.shown === undefined ? null : ids(m.shown);
  if (live === null || (m.shown != null && shown === null)) return null;
  if (m.forecast !== undefined && typeof m.forecast !== 'boolean') return null;
  return { live, shown, forecast: m.forecast ?? true };
}

function paceOf(watch: Watch, printerId: string): Pace | null {
  if (watch.live.has(printerId)) return 'live';
  if (watch.shown === null || watch.shown.has(printerId)) return 'shown';
  return null;
}
type Message =
  | { type: 'printer'; printer: PrinterView }
  | { type: 'block_warnings'; warnings: BlockWarning[] }
  | { type: 'visit'; locationId: string; visit: VisitBody }
  | { type: 'presence'; locationId: string }
  | { type: 'visits'; forecast: ForecastOut }
  | { type: 'light.changed'; lightId: string; printerIds: string[] }
  | { type: 'camera_feeds.changed'; printerId: string }
  | { type: 'order_changed'; orderId: string }
  | { type: 'queue_changed'; queueId: string }
  | { type: 'upload_changed'; waiting: number }
  | { type: 'import_changed' }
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
  | { type: 'external_print_adopted'; runId: string; printerId: string }
  | { type: 'scheduler'; printerId: string; decision: DecisionOut | null }
  | { type: 'scheduler_mode'; state: SchedulerModeOut }
  | { type: 'scheduler_request'; schedulerId: string; requestId: string; printerIds: string[] }
  | { type: 'scheduler_imagine'; schedulerId: string; batchId: string; count: number }
  | { type: 'file_repack_changed'; status: RepackStatus };

/**
 * What a client would notice in the warnings: which print runs into which block, and the minute it
 * is expected to end. An estimate that moves by seconds keeps the same key.
 */
function warningsKey(warnings: BlockWarning[]): string {
  return JSON.stringify(
    warnings.map((w) => [w.printerId, w.blockId, Math.round(w.endsAt.getTime() / 60_000)]),
  );
}

function holdMessage(farm: FarmRuntime): { type: 'hold'; hold: HoldOut | null } {
  const hold = farm.hold();
  return { type: 'hold', hold: hold === null ? null : holdOut(hold) };
}

function onMyWayMessage(
  farm: FarmRuntime,
  locationId: string,
): { type: 'on_my_way'; locationId: string; onMyWay: OnMyWayOut | null } {
  return { type: 'on_my_way', locationId, onMyWay: onMyWayOut(farm.onMyWay(locationId)) };
}

interface Client {
  socket: WebSocket;
  /** The upgrade request, whose cookie or token is checked again while the stream is open. */
  request: FastifyRequest;
  principal: Principal;
  /** Throttle slots: one per printer id and one per location's visit. */
  pending: Map<string, { timer: ReturnType<typeof setTimeout> | null; latest: Message | null }>;
  /** The key of the last visit plan sent per location id, so an unchanged plan is not sent again. */
  visitKeys: Map<string, string>;
  /** The key of the last visit forecast sent, so an unchanged forecast is not sent again. */
  forecastKey: string | null;
  /** The key of the last list of block warnings sent, so an unchanged list is not sent again. */
  warningsKey: string | null;
  /** How many credential re-checks have started; only the latest one's answer is applied. */
  rechecks: number;
  /** What the client shows; every printer and the forecast until it says otherwise. */
  watch: Watch;
  /** The state key of the last whole view sent or held back per printer id. */
  stateKeys: Map<string, string>;
  /** Printers whose readings changed since their last batch, per pace, and the batch's timer. */
  due: Record<Pace, { ids: Set<string>; timer: ReturnType<typeof setTimeout> | null }>;
  /** A printer as the farm has it now, so a kiosk's stream can leave out what it does not show. */
  lookup: (printerId: string) => ShownPrinter | null;
}

/**
 * Whether a message must not reach this stream because it is about a printer the kiosk does not
 * show (kiosk design, section 13a). A printer that is gone is still announced as removed.
 */
function hidden(client: Client, message: unknown): boolean {
  const shows = shownBy(client.principal);
  if (shows === null) return false;
  const shown = (id: unknown) => {
    if (typeof id !== 'string') return true;
    const printer = client.lookup(id);
    return printer !== null && showsPrinter(shows, printer);
  };
  const m = message as {
    type?: unknown;
    printerId?: unknown;
    printer?: { id?: unknown };
    printerIds?: unknown;
  };
  if (m.type === 'printer_removed') return false;
  // The farm-wide forecast names printers of every location; a narrowed kiosk does not read it.
  if (m.type === 'visits') return true;
  if (m.printerId !== undefined && !shown(m.printerId)) return true;
  if (m.printer?.id !== undefined && !shown(m.printer.id)) return true;
  if (Array.isArray(m.printerIds) && !m.printerIds.some(shown)) return true;
  return false;
}

/**
 * Whether a notification goes to this stream (H10): one for everyone, one that names the person,
 * or any notification for an extension's token (it can link chats), which routes them itself.
 */
function reaches(notification: FarmNotification, principal: Principal): boolean {
  if (notification.recipientIds === null) return true;
  if (routesNotifications(principal)) return true;
  return notification.recipientIds.includes(principal.userId);
}

/** Whether a browser's Origin header names this server, so another site cannot ride the cookie. */
export function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function send(client: Client, message: unknown): void {
  if (hidden(client, message)) return;
  if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
}

/** Forgets a throttled message not sent yet, such as an update of a printer that is gone. */
function dropThrottled(client: Client, key: string): void {
  const slot = client.pending.get(key);
  if (slot === undefined) return;
  if (slot.timer !== null) clearTimeout(slot.timer);
  client.pending.delete(key);
}

/** Whether a fresh check of the credentials gives the person other rights than before. */
function accessChanged(before: Principal, after: Principal): boolean {
  const same = (a: Iterable<string>, b: Iterable<string>) =>
    [...a].sort().join('\n') === [...b].sort().join('\n');
  return (
    before.username !== after.username ||
    JSON.stringify(shownBy(before)) !== JSON.stringify(shownBy(after)) ||
    !same(before.roles, after.roles) ||
    !same(before.permissions, after.permissions)
  );
}

/** Sends at once, then at most once per window for `key`, always with the latest message. */
function sendThrottled(
  client: Client,
  key: string,
  message: Message,
  windowMs: number = THROTTLE_MS,
): void {
  const slot = client.pending.get(key) ?? { timer: null, latest: null };
  client.pending.set(key, slot);
  if (slot.timer !== null) {
    slot.latest = message;
    return;
  }
  send(client, message);
  slot.timer = setTimeout(function flush() {
    const latest = slot.latest;
    slot.latest = null;
    if (latest === null) {
      slot.timer = null;
      return;
    }
    send(client, latest);
    slot.timer = setTimeout(flush, windowMs);
  }, windowMs);
}

/** Forgets the readings a client has not been sent yet, of one printer or of all. */
function dropDue(client: Client, printerId?: string): void {
  for (const due of Object.values(client.due)) {
    if (printerId !== undefined) {
      due.ids.delete(printerId);
      continue;
    }
    due.ids.clear();
    if (due.timer !== null) clearTimeout(due.timer);
    due.timer = null;
  }
}

/**
 * The bridge between core hooks and remote clients (spec 5.3.1): `GET /api/events` streams printer
 * views and removals, the clearing hold, who is on the way, the next visit, changes of presence,
 * the visit forecast and notifications, each filtered by the client's permissions. Each client
 * gets the visit planned with its user's settings, as `GET /api/visit` would return it to them, and
 * again whenever a printer update or a settings change alters it. When someone reads notifications,
 * their own streams hear `notifications_changed`; when notifications are deleted, everyone does; when
 * one closes because its state ended, the streams it reached hear `notification_closed`. A
 * browser connection must come from this server's own origin. Every `recheckMs`, and at once when
 * users, roles, tokens or sessions change, the stream checks its credentials again: revoked access closes it
 * with code 4401, and changed rights apply from then on and send `me_changed`. Messages are
 * documented in docs/api/events.md.
 */
export async function registerEvents(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    hooks: FarmHooks;
    clock: Clock;
    eventsRecheckMs?: number;
    settings: SettingsService;
    presenceInputs: Pick<PresenceInputs, 'presenceFor' | 'onChange'>;
    /** The visit input of the visit forecast. */
    schedulerInputs: Pick<SchedulerInputs, 'visitInput'>;
    /** The queue player's starts in the visit forecast. */
    starts?: VisitStartsDeps;
    notificationChanges: NotificationChanges;
    accountChanges: AccountChanges;
    blocks: PrintBlocks;
    /** The scheduler switch, whose changes go out as `scheduler_mode` (scheduler switch spec 5.8). */
    schedulerMode?: Pick<SchedulerModeSwitch, 'onChange'>;
    /** The scheduler at work, whose changed decisions go out as `scheduler` (rethink spec 11.5). */
    player?: Pick<PlayerRuntime, 'onRun'>;
    /** The open requests of outside schedulers, each new one sent as `scheduler_request`. */
    outside?: Pick<OutsideRequests, 'onOpen'>;
    /** Imagined situations, each batch sent as `scheduler_imagine`. */
    imagined?: Pick<Imagined, 'onBatch'>;
    /** Where streams opening and closing go when the `notifications` category is on. */
    debug?: DebugLog;
    /** How often readings and the forecast go out; `DEFAULT_EVENTS_PACE` when not given. */
    pace?: EventsPace;
    /**
     * The id of the web build this server serves, or null without one. Every stream hears it first,
     * so an open screen of an older build finds out after a deploy.
     */
    buildId?: string | null;
  },
): Promise<{ streams: () => { clients: number; tokens: number } }> {
  const debug = deps.debug ?? NO_DEBUG_LOG;
  const recheckMs = deps.eventsRecheckMs ?? DEFAULT_RECHECK_MS;
  const pace = deps.pace ?? DEFAULT_EVENTS_PACE;
  await app.register(websocket, { options: STREAM_OPTIONS });
  const clients = new Set<Client>();
  /** The newest view of each printer, whose readings a batch carries. */
  const latestViews = new Map<string, PrinterView>();

  /** Sends the readings of these printers in one message, those the client may see. */
  function sendReadings(client: Client, printerIds: Iterable<string>): void {
    const printers = [];
    for (const id of printerIds) {
      const view = latestViews.get(id) ?? deps.farm.view(id);
      if (view === null || hidden(client, { printerId: id })) continue;
      printers.push(readingsOf(view));
    }
    if (printers.length > 0) send(client, { type: 'printer_readings', printers });
  }

  /** Puts a printer's changed readings into the client's next batch at the pace it watches it. */
  function queueReadings(client: Client, printerId: string): void {
    const which = paceOf(client.watch, printerId);
    if (which === null) return;
    const due = client.due[which];
    due.ids.add(printerId);
    if (due.timer !== null) return;
    due.timer = setTimeout(
      () => {
        due.timer = null;
        const ids = [...due.ids];
        due.ids.clear();
        sendReadings(client, ids);
      },
      which === 'live' ? pace.liveMs : pace.shownMs,
    );
  }

  /**
   * Applies a client's `watch`: printers it watches now and did not before get their readings at
   * once, since the client's copy of them may be old; readings of printers it stopped watching are
   * dropped. Asking for the forecast again sends it at once.
   */
  async function applyWatch(client: Client, watch: Watch): Promise<void> {
    const before = client.watch;
    client.watch = watch;
    for (const due of Object.values(client.due)) {
      for (const id of due.ids) if (paceOf(watch, id) === null) due.ids.delete(id);
    }
    if (!client.principal.permissions.has('printers.view')) return;
    const known =
      watch.shown === null || [...watch.live].some((id) => !watch.shown?.has(id))
        ? [...new Set([...latestViews.keys(), ...deps.farm.views().map((view) => view.id)])]
        : [...watch.shown];
    const fresh = known.filter((id) => {
      const now = paceOf(watch, id);
      const then = paceOf(before, id);
      return now !== null && (then === null || (now === 'live' && then !== 'live'));
    });
    sendReadings(client, fresh);
    if (watch.forecast !== before.forecast) {
      dropThrottled(client, 'visits');
      client.forecastKey = null;
      if (watch.forecast) await offerForecast([client]);
    }
  }

  /**
   * Plans each location's visit, with the note for each client's settings, and sends the plans
   * that changed. Clients with the same visit settings share one plan.
   */
  async function offerVisits(targets: Iterable<Client>): Promise<void> {
    const viewers = [...targets].filter((client) =>
      client.principal.permissions.has('printers.view'),
    );
    if (viewers.length === 0) return;
    const plans = new Map<string, VisitBody>();
    const locations = deps.farm.locations();
    const blocks = deps.blocks.inForce();
    const now = deps.clock.now();
    const presence = new Map<string, VisitPresence>();
    for (const location of locations) {
      presence.set(location.id, await deps.presenceInputs.presenceFor(location.id, now));
    }
    for (const client of viewers) {
      const settings: VisitSettings = await deps.settings.effective(client.principal.userId);
      const shows = shownBy(client.principal);
      const farm = narrowFarm(deps.farm, shows);
      // A kiosk that shows only part of the farm gets a plan of its own printers.
      const scope = shows === null ? '' : `${client.principal.userId}/`;
      for (const location of shows === null ? locations : farm.locations()) {
        const cacheKey = `${scope}${location.id}/${visitSettingsKey(settings)}`;
        let visit = plans.get(cacheKey);
        if (visit === undefined) {
          const known = presence.get(location.id) as VisitPresence;
          visit = visitPlan(farm, deps.clock, settings, location.id, blocks, known);
          plans.set(cacheKey, visit);
        }
        const key = visitPlanKey(visit);
        if (key === client.visitKeys.get(location.id)) continue;
        client.visitKeys.set(location.id, key);
        sendThrottled(client, `visit:${location.id}`, {
          type: 'visit',
          locationId: location.id,
          visit,
        });
      }
    }
  }

  /**
   * Sends the visit forecast to the clients it changed for, throttled like the visit. A forecast
   * that says the same as the last one sent is not sent again, whatever time it was made.
   */
  async function offerForecast(targets: Iterable<Client>): Promise<void> {
    const viewers = [...targets].filter(
      (client) => client.principal.permissions.has('printers.view') && client.watch.forecast,
    );
    if (viewers.length === 0) return;
    const forecast = await currentForecast(deps);
    const key = forecastKey(forecast);
    for (const client of viewers) {
      if (key === client.forecastKey) continue;
      client.forecastKey = key;
      sendThrottled(client, 'visits', { type: 'visits', forecast }, pace.forecastMs);
    }
  }

  /**
   * Sends the running prints that will not end before a print block, to the clients whose last
   * list differs. The list is the same for everyone who sees printers.
   */
  function offerWarnings(targets: Iterable<Client>): void {
    const viewers = [...targets].filter((client) =>
      client.principal.permissions.has('printers.view'),
    );
    if (viewers.length === 0) return;
    const all = deps.blocks.warnings();
    for (const client of viewers) {
      const shows = shownBy(client.principal);
      const warnings = all.filter((warning) => {
        const printer = shows === null ? null : deps.farm.view(warning.printerId);
        return shows === null || (printer !== null && showsPrinter(shows, printer));
      });
      const key = warningsKey(warnings);
      if (key === client.warningsKey) continue;
      client.warningsKey = key;
      sendThrottled(client, 'block_warnings', { type: 'block_warnings', warnings });
    }
  }

  // Someone switched the scheduler: every screen shows the new mode at once.
  const stopWatchingMode = deps.schedulerMode?.onChange((state) => {
    const message = { type: 'scheduler_mode' as const, state: schedulerModeOut(state) };
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) send(client, message);
    }
  });

  // An outside scheduler is asked: its token hears it at once (rethink spec 11.6d).
  const stopWatchingRequests = deps.outside?.onOpen((request) => {
    const message = {
      type: 'scheduler_request' as const,
      schedulerId: request.schedulerId,
      requestId: request.id,
      printerIds: request.printers.map((printer) => printer.printerId),
    };
    for (const client of clients) {
      if (client.principal.permissions.has('scheduler.decide')) send(client, message);
    }
  });

  // An outside scheduler is asked about the forecast: its token hears it at once (11.6i).
  const stopWatchingImagined = deps.imagined?.onBatch((batch) => {
    const message = {
      type: 'scheduler_imagine' as const,
      schedulerId: batch.schedulerId,
      batchId: batch.id,
      count: batch.situations.length,
    };
    for (const client of clients) {
      if (client.principal.permissions.has('scheduler.decide')) send(client, message);
    }
  });

  // A printer's decision changed: the tile, the printer page and the bots show it at once.
  const sentDecisions = new Map<string, string>();
  const stopWatchingPlayer = deps.player?.onRun((run) => {
    const decided = new Set<string>();
    const messages: Array<{ type: 'scheduler'; printerId: string; decision: DecisionOut | null }> =
      run.decisions.flatMap((decision) => {
        decided.add(decision.printerId);
        const key = `${decision.outcome}|${decision.sentence}`;
        if (sentDecisions.get(decision.printerId) === key || run.input === null) return [];
        sentDecisions.set(decision.printerId, key);
        return [
          {
            type: 'scheduler' as const,
            printerId: decision.printerId,
            decision: decisionOut(decision, run.input),
          },
        ];
      });
    for (const printerId of [...sentDecisions.keys()]) {
      if (decided.has(printerId)) continue;
      sentDecisions.delete(printerId);
      messages.push({ type: 'scheduler', printerId, decision: null });
    }
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      for (const message of messages) send(client, message);
    }
    // Each run plays the queues forward again, which moves the visits of the plates it will start.
    offerForecast(clients).catch((error: unknown) =>
      app.log.warn({ error }, 'Could not send the visits after a scheduler run'),
    );
  });

  /** The window after a pass over the printer updates, and whether an update waits for its end. */
  let updatePass: { timer: ReturnType<typeof setTimeout>; again: boolean } | null = null;

  /**
   * Offers what a printer update can move, which takes a look at every printer. Printers report
   * several times a second, so this runs at once and then at most once per throttle window, the
   * pace at which clients get these messages anyway; an update inside a window is seen at its end.
   */
  async function offerAfterUpdate(): Promise<void> {
    if (clients.size === 0) return;
    if (updatePass !== null) {
      updatePass.again = true;
      return;
    }
    const pass = {
      again: false,
      timer: setTimeout(() => {
        updatePass = null;
        if (!pass.again) return;
        offerAfterUpdate().catch((error: unknown) =>
          app.log.warn({ error }, 'Could not send the visits after printer updates'),
        );
      }, THROTTLE_MS),
    };
    updatePass = pass;
    offerWarnings(clients);
    await offerVisits(clients);
    await offerForecast(clients);
  }

  // A change of state goes whole and at once; a change of readings alone waits for the client's
  // next batch, or rides on a whole view that is being held back anyway.
  deps.hooks.printerUpdated.tapPromise(TAP, async (printer) => {
    latestViews.set(printer.id, printer);
    const key = stateKey(printer);
    const message: Message = { type: 'printer', printer };
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      const slotKey = `printer:${printer.id}`;
      const held = client.pending.get(slotKey);
      if (client.stateKeys.get(printer.id) !== key) {
        client.stateKeys.set(printer.id, key);
        dropDue(client, printer.id);
        sendThrottled(client, slotKey, message);
      } else if (held !== undefined && held.latest !== null) {
        held.latest = message;
      } else {
        queueReadings(client, printer.id);
      }
    }
    await offerAfterUpdate();
  });
  deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
    latestViews.delete(id);
    for (const client of clients) {
      dropThrottled(client, `printer:${id}`);
      dropDue(client, id);
      client.stateKeys.delete(id);
      if (!client.principal.permissions.has('printers.view')) continue;
      send(client, { type: 'printer_removed', printerId: id });
    }
    await offerVisits(clients);
    await offerForecast(clients);
  });
  /**
   * Checks a stream's credentials again. Revoked access closes it with 4401; changed rights apply at
   * once, held-back printer updates and visits are dropped when printers.view went, and the client
   * hears `me_changed` so it can fetch who it is again. Re-checks can overlap (the periodic one and
   * one after an account change); an answer is dropped when a newer re-check has started, since it
   * may have read the rights from before the change.
   */
  async function recheck(client: Client): Promise<void> {
    client.rechecks += 1;
    const started = client.rechecks;
    const fresh = await app.authenticate(client.request);
    if (started !== client.rechecks) return;
    if (fresh === null) {
      client.socket.close(4401, 'Authentication expired');
      return;
    }
    const before = client.principal;
    if (!accessChanged(before, fresh)) return;
    client.principal = fresh;
    // What a kiosk shows may have changed: its visits go out again for what it shows now.
    client.visitKeys.clear();
    client.warningsKey = null;
    if (!fresh.permissions.has('printers.view')) {
      for (const key of client.pending.keys()) dropThrottled(client, key);
      dropDue(client);
      client.stateKeys.clear();
      // Should printers.view come back, the visits go out again even if they have not changed.
      client.visitKeys.clear();
      client.forecastKey = null;
      client.warningsKey = null;
    }
    send(client, { type: 'me_changed' });
    if (fresh.permissions.has('printers.view') && !before.permissions.has('printers.view')) {
      offerWarnings([client]);
      await offerVisits([client]);
      await offerForecast([client]);
    }
  }

  const stopWatchingAccounts = deps.accountChanges.onChange(() => {
    for (const client of clients) {
      recheck(client).catch((error: unknown) =>
        client.request.log.warn({ error }, 'Could not re-check event stream access'),
      );
    }
  });
  // A hold calls nobody, so it changes every plan.
  deps.hooks.holdChanged.tapPromise(TAP, async () => {
    const message = holdMessage(deps.farm);
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) send(client, message);
    }
    await offerVisits(clients);
    await offerForecast(clients);
  });
  // A print block was set, changed or lifted: clients fetch the blocks again, and every plan and
  // warning may have changed with it.
  deps.hooks.blockChanged.tapPromise(TAP, async ({ blockId }) => {
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) {
        send(client, { type: 'blocks', blockId });
      }
    }
    offerWarnings(clients);
    await offerVisits(clients);
    await offerForecast(clients);
  });
  // Who is on the way is part of the location's plan.
  deps.hooks.onMyWayChanged.tapPromise(TAP, async ({ locationId }) => {
    const message = onMyWayMessage(deps.farm, locationId);
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) send(client, message);
    }
    await offerVisits(clients);
  });
  // Someone's schedule, the staffed hours or an announced change moved: clients fetch presence again.
  deps.hooks.presenceChanged.tapPromise(TAP, async ({ locationId }) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      sendThrottled(client, `presence:${locationId}`, { type: 'presence', locationId });
    }
  });
  // A light's mode, state or health changed: clients read the light again.
  deps.hooks.lightChanged.tapPromise(TAP, async ({ lightId, printerIds }) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      send(client, { type: 'light.changed', lightId, printerIds });
    }
  });
  // The list of cameras for other apps changed for a printer: who manages lights reads it again.
  deps.hooks.cameraFeedsChanged.tapPromise(TAP, async ({ printerId }) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('lights.manage')) continue;
      sendThrottled(client, `camera_feeds:${printerId}`, {
        type: 'camera_feeds.changed',
        printerId,
      });
    }
  });
  // An order changed: clients read it again (M2a spec 6).
  deps.hooks.orderChanged.tapPromise(TAP, async ({ orderId }) => {
    for (const client of clients) {
      sendThrottled(client, `order:${orderId}`, { type: 'order_changed', orderId });
    }
  });
  // A queue, its place in the order or the printers that serve it changed (M2c spec 3.4).
  deps.hooks.queueChanged.tapPromise(TAP, async ({ queueId }) => {
    for (const client of clients) {
      sendThrottled(client, `queue:${queueId}`, { type: 'queue_changed', queueId });
    }
  });
  // How many uploads wait for a person: the menu badge of the people who confirm them (M2b 2.4).
  deps.hooks.uploadChanged.tapPromise(TAP, async ({ waiting }) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('files.confirm')) continue;
      send(client, { type: 'upload_changed', waiting });
    }
  });
  // A file from a printer got further or ended: the people who import read the list again.
  deps.hooks.importChanged.tapPromise(TAP, async () => {
    for (const client of clients) {
      if (!client.principal.permissions.has('files.upload')) continue;
      sendThrottled(client, 'import', { type: 'import_changed' });
    }
  });
  // A repack got further: the storage settings follow. Its start and end are not held back.
  deps.hooks.fileRepackChanged.tapPromise(TAP, async ({ status }) => {
    const message: Message = { type: 'file_repack_changed', status };
    for (const client of clients) {
      if (status.state === 'running') {
        sendThrottled(client, 'file_repack', message);
      } else {
        dropThrottled(client, 'file_repack');
        send(client, message);
      }
    }
  });
  // A distribution moved on, or a file got further: the plate page and the farm follow (M2b 3.3).
  deps.hooks.distributionChanged.tapPromise(TAP, async ({ plateId, printerId, upload }) => {
    const message: Message = {
      type: 'distribution_changed',
      plateId,
      ...(printerId === undefined ? {} : { printerId }),
      ...(upload === undefined ? {} : { upload }),
    };
    for (const client of clients) {
      const key = `distribution:${printerId}`;
      if (upload === undefined) {
        // A report held back would arrive after this and show a file that is no longer coming.
        dropThrottled(client, key);
        send(client, message);
      } else if (client.principal.permissions.has('printers.view')) {
        sendThrottled(client, key, message);
      }
    }
  });
  // A run moved on or changed its spools: the printer page, the tile and the table read it again.
  deps.hooks.runChanged.tapPromise(TAP, async ({ runId, printerId, upload }) => {
    for (const client of clients) {
      send(client, {
        type: 'run_changed',
        runId,
        printerId,
        ...(upload === undefined ? {} : { upload }),
      });
    }
  });
  // A print nobody started from the manager was found and given a run, live or in the history.
  deps.hooks.externalPrintAdopted.tapPromise(TAP, async ({ runId, printerId }) => {
    for (const client of clients) {
      send(client, { type: 'external_print_adopted', runId, printerId });
    }
  });
  // Presence and settings both move the visits; the inputs have dropped what they stored by now.
  const stopWatchingInputs = deps.presenceInputs.onChange(() => {
    offerVisits(clients).catch((error: unknown) =>
      app.log.warn({ error }, 'Could not send the visit after a change'),
    );
    offerForecast(clients).catch((error: unknown) =>
      app.log.warn({ error }, 'Could not send the visits after a change'),
    );
  });
  const stopWatchingNotifications = deps.notificationChanges.onChange((change) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('notifications.view')) continue;
      if (change.userId !== null && client.principal.userId !== change.userId) continue;
      send(client, { type: 'notifications_changed' });
    }
  });
  app.addHook('onClose', async () => {
    if (updatePass !== null) clearTimeout(updatePass.timer);
    stopWatchingInputs();
    stopWatchingNotifications();
    stopWatchingAccounts();
    stopWatchingMode?.();
    stopWatchingPlayer?.();
    stopWatchingRequests?.();
    stopWatchingImagined?.();
  });
  deps.hooks.notification.tapPromise(TAP, async (raised) => {
    const notification = { ...raised, stopCause: notifiedCause(raised) };
    for (const client of clients) {
      if (!client.principal.permissions.has('notifications.view')) continue;
      if (!reaches(notification, client.principal)) continue;
      send(client, { type: 'notification', notification });
    }
  });
  // A notification closed because its state ended: the same streams that got it hear about it.
  deps.hooks.notificationClosed.tapPromise(TAP, async (notification) => {
    if (notification.closedAt === null || notification.closedReason === null) return;
    const message = {
      type: 'notification_closed',
      id: notification.id,
      closedAt: notification.closedAt,
      closedReason: notification.closedReason,
    };
    for (const client of clients) {
      if (!client.principal.permissions.has('notifications.view')) continue;
      if (!reaches(notification, client.principal)) continue;
      send(client, message);
    }
  });

  // A Now notification is sent once more (notifications plan R17): the same streams that got it.
  deps.hooks.notificationRepeat.tapPromise(TAP, async ({ notification, privateChatIds }) => {
    const message = {
      type: 'notification_repeat',
      notification: { ...notification, stopCause: notifiedCause(notification) },
      privateChatIds,
    };
    for (const client of clients) {
      if (!client.principal.permissions.has('notifications.view')) continue;
      if (!reaches(notification, client.principal)) continue;
      send(client, message);
    }
  });

  app.get(
    '/api/events',
    {
      websocket: true,
      config: { permission: 'authenticated', websocket: true, kiosk: true },
      schema: { tags: ['events'] },
      preValidation: async (request, reply) => {
        if (request.principal === null) {
          await reply.code(401).send(fail('authentication_required', 'Authentication required'));
          return;
        }
        const origin = request.headers.origin;
        if (origin !== undefined && !sameOrigin(origin, request.headers.host)) {
          await reply.code(403).send(fail('cross_origin', 'Cross-origin connection refused'));
        }
      },
    },
    (socket, request) => {
      const principal = request.principal;
      if (principal === null) {
        socket.close(4401, 'Authentication required');
        return;
      }
      const client: Client = {
        socket,
        request,
        principal,
        pending: new Map(),
        visitKeys: new Map(),
        forecastKey: null,
        warningsKey: null,
        rechecks: 0,
        watch: { live: new Set(), shown: null, forecast: true },
        stateKeys: new Map(),
        due: { live: { ids: new Set(), timer: null }, shown: { ids: new Set(), timer: null } },
        lookup: (printerId) => deps.farm.view(printerId),
      };
      clients.add(client);
      send(client, { type: 'build', id: deps.buildId ?? null });
      debug.write('notifications', 'Event stream opened', {
        userId: principal.userId,
        via: principal.via,
        tokenName: principal.tokenName,
        kiosk: principal.kiosk !== null,
        clients: clients.size,
      });
      const timer = setInterval(() => {
        recheck(client).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not re-check event stream access'),
        );
      }, recheckMs);
      socket.on('close', () => {
        clearInterval(timer);
        clients.delete(client);
        debug.write('notifications', 'Event stream closed', {
          userId: principal.userId,
          clients: clients.size,
        });
        for (const slot of client.pending.values())
          if (slot.timer !== null) clearTimeout(slot.timer);
        dropDue(client);
      });
      socket.on('message', (data) => {
        const watch = parseWatch(data);
        if (watch === null) return;
        applyWatch(client, watch).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not apply what an event stream watches'),
        );
      });
      if (principal.permissions.has('printers.view')) {
        for (const printer of deps.farm.views()) {
          client.stateKeys.set(printer.id, stateKey(printer));
          send(client, { type: 'printer', printer });
        }
        send(client, holdMessage(deps.farm));
        offerWarnings([client]);
        for (const location of deps.farm.locations()) {
          send(client, onMyWayMessage(deps.farm, location.id));
        }
        offerVisits([client]).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not send the visit to a new event stream'),
        );
        offerForecast([client]).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not send the visits to a new event stream'),
        );
      }
    },
  );
  return {
    streams: () => {
      let tokens = 0;
      for (const client of clients) if (client.principal.via === 'token') tokens += 1;
      return { clients: clients.size, tokens };
    },
  };
}
