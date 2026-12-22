import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import WebSocket from 'ws';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** What a notification about a bed out of level says. */
export interface BedNotice {
  kind: 'quick' | 'controlled';
  deviationMm: number;
  limitMm: number;
}

/** The farm's planned visits, as `GET /api/visits/forecast` and the `visits` message carry them. */
export type VisitForecast =
  paths['/api/visits/forecast']['get']['responses'][200]['content']['application/json'];

/** What a notification about an uploaded file says: the file, its plate and why it waits. */
export interface UploadNotice {
  uploadId: string | null;
  fileName: string;
  plateId: string | null;
  plateName: string | null;
  versionNumber: number | null;
  slicer: string | null;
  reasons: string[];
  mismatch: { slicedFor: string; sentThrough: string } | null;
  printRequested: boolean;
}

/** A notification as the core's event stream and REST API carry it. */
export interface FarmEvent {
  id: string;
  kind: string;
  printerId: string | null;
  printerName: string;
  /**
   * Why it happened, for the kinds that say, such as the condition of a `printer_warning` or `token`
   * for `catalog_rate_limited`; missing from older servers.
   */
  reason?: string | null;
  /** What a `clearing_hold_*` notification says; null or missing for every other kind. */
  hold?: { by: string | null; note: string; endsAt: string | null } | null;
  /** The bed numbers of a `printer_warning` about a bed out of level; null or missing otherwise. */
  bed?: BedNotice | null;
  /**
   * The file of `upload_waiting`, `one_off_waiting`, `plate_version_added` and
   * `distribution_failed`; null or missing otherwise.
   */
  upload?: UploadNotice | null;
  /** The run a `run_needs_details` is about; null or missing for other kinds and older servers. */
  runId?: string | null;
  /** The people it is for; null or missing means everyone (H10). */
  recipientIds?: string[] | null;
  /** Whether the group chats get it too; missing from older servers means yes. */
  toGroupChats?: boolean;
  /** Whether private chats get it; missing from older servers means yes. */
  toPrivateChats?: boolean;
  /**
   * The people whose private chats get it, out of those it is for: those on shift when it was
   * created (spec 4.8.9). Null or missing means all of them.
   */
  privateChatIds?: string[] | null;
  /**
   * The locations it is about; a group chat that follows a location gets those of its own. Null or
   * missing means the whole farm.
   */
  locationIds?: string[] | null;
  /**
   * Where channels tell it (notifications design section 4): `now` at once with a sound, `visit`
   * with the next visit, `dispatcher` at once to the people who start prints, `log` never. Missing
   * from older servers, which channels treat as before routes.
   */
  shelf?: string;
  /** A `now` notification raised while nobody was on site, which waits for the next shift. */
  held?: boolean;
  /** When a channel may send it; one that closes before is never sent. Null or missing: at once. */
  deliverAt?: string | null;
  /** Klipper's own words for a failure, a cancel or a check its stop caused; null or missing otherwise. */
  detail?: string | null;
  /** Why the printer stopped, when the farm can explain it; null or missing otherwise. */
  stopCause?: string | null;
  createdAt: string;
  /** When it closed because its state ended; null or missing while it is open. */
  closedAt?: string | null;
  closedReason?: string | null;
}

/** A delivered notification that closed because its state ended. */
export interface ClosedEvent {
  id: string;
  closedReason: string;
  /** When it closed; missing from older servers. */
  closedAt?: string;
}

/** How long a delivered notification's closing is still handed over: the time a sent message stays editable. */
const CLOSABLE_MS = 48 * 3_600_000;

export interface EventsClientOptions {
  /** The core's HTTP address, for example `http://127.0.0.1:18080`. */
  baseUrl: string;
  /** API token with `notifications.view`. */
  token: string;
  client: Client;
  onNotification: (event: FarmEvent) => void;
  /** A notification it delivered closed; called once per notification. */
  onClosed?: (closed: ClosedEvent) => void;
  /**
   * A Now notification is still open after 15 minutes with someone on site: send it once more to the
   * private chats of `privateChatIds` (`notification_repeat`, notifications plan R17).
   */
  onRepeat?: (event: FarmEvent, privateChatIds: string[]) => void;
  /**
   * Someone said they are on the way to a location of the farm or stopped being on it
   * (`on_my_way`, spec 4.8.6a). Also called once per location on every (re)connect, which sends
   * the current state. Needs `printers.view`.
   */
  onOnMyWay?: () => void;
  /**
   * The forecast of the visits changed (`visits`, scheduler spec 2.3). Also called once on every
   * (re)connect with the current forecast. Needs `printers.view`.
   */
  onVisits?: (forecast: VisitForecast) => void;
  onError?: (error: unknown) => void;
  backoffInitialMs?: number;
  backoffMaxMs?: number;
  /** How long delivered ids are remembered to drop repeats. */
  rememberMs?: number;
  /**
   * How often the connection is pinged. A connection that has not answered the previous ping is
   * dropped and reconnected, so a silently dead link (NAT timeout, lost host) cannot stall delivery.
   */
  pingMs?: number;
}

const BACKFILL_LIMIT = 100;

/**
 * Follows `GET /api/events` and hands every notification to `onNotification` exactly once, and the
 * closing of one it delivered to `onClosed` once. On every (re)connect it also reads the latest
 * notifications over REST and delivers those it missed while the stream was down, and the closings
 * of those it delivered. Notifications from before the first connection are never delivered, nor is
 * one that had closed by the time the client learnt of it.
 */
export class EventsClient {
  readonly #options: Required<
    Omit<EventsClientOptions, 'onError' | 'onOnMyWay' | 'onVisits' | 'onClosed' | 'onRepeat'>
  > &
    Pick<EventsClientOptions, 'onError' | 'onOnMyWay' | 'onVisits' | 'onClosed' | 'onRepeat'>;
  readonly #seen = new Map<string, number>();
  /**
   * Notifications delivered whose closing has not been handed over, by when they were delivered.
   * Kept for the 48 hours a sent message stays editable, longer than repeats are remembered.
   */
  readonly #closable = new Map<string, number>();
  /** Server time of the newest notification known; null until the first REST read succeeds. */
  #since: string | null = null;
  #socket: WebSocket | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #stopped = false;

  constructor(options: EventsClientOptions) {
    this.#options = {
      backoffInitialMs: 1000,
      backoffMaxMs: 30_000,
      rememberMs: 3_600_000,
      pingMs: 30_000,
      ...options,
    };
  }

  /**
   * Resolves once the first connection is open and has read what came before it. A notification
   * stored after that reaches the client only over the stream or the next reconnect's read.
   */
  async start(): Promise<void> {
    await this.#backfill().catch((error: unknown) => this.#options.onError?.(error));
    await new Promise<void>((resolve) => this.#connect(resolve));
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    const socket = this.#socket;
    if (socket === null || socket.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      socket.once('close', () => resolve());
      socket.close();
    });
  }

  #connect(onOpen?: () => void): void {
    if (this.#stopped) return;
    const url = `${this.#options.baseUrl.replace(/^http/, 'ws')}/api/events`;
    const socket = new WebSocket(url, {
      headers: { authorization: `Bearer ${this.#options.token}` },
    });
    this.#socket = socket;
    let answered = true;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    socket.on('pong', () => {
      answered = true;
    });
    socket.on('open', () => {
      this.#attempt = 0;
      heartbeat = setInterval(() => {
        if (!answered) {
          this.#options.onError?.(new Error('Event stream stopped answering; reconnecting'));
          socket.terminate();
          return;
        }
        answered = false;
        socket.ping();
      }, this.#options.pingMs);
      const caughtUp = this.#backfill().catch((error: unknown) => this.#options.onError?.(error));
      if (onOpen !== undefined) void caughtUp.then(onOpen);
    });
    socket.on('message', (data) => {
      let message: {
        type?: string;
        notification?: FarmEvent;
        forecast?: VisitForecast;
        id?: string;
        closedReason?: string;
        closedAt?: string;
        privateChatIds?: string[];
      };
      try {
        message = JSON.parse(String(data));
      } catch (error) {
        this.#options.onError?.(error);
        return;
      }
      if (message.type === 'notification' && message.notification !== undefined) {
        this.#emit(message.notification);
      } else if (
        message.type === 'notification_closed' &&
        message.id !== undefined &&
        message.closedReason !== undefined
      ) {
        this.#emitClosed({
          id: message.id,
          closedReason: message.closedReason,
          ...(message.closedAt === undefined ? {} : { closedAt: message.closedAt }),
        });
      } else if (
        message.type === 'notification_repeat' &&
        message.notification !== undefined &&
        message.privateChatIds !== undefined
      ) {
        try {
          this.#options.onRepeat?.(message.notification, message.privateChatIds);
        } catch (error) {
          this.#options.onError?.(error);
        }
      } else if (message.type === 'on_my_way') {
        try {
          this.#options.onOnMyWay?.();
        } catch (error) {
          this.#options.onError?.(error);
        }
      } else if (message.type === 'visits' && message.forecast !== undefined) {
        try {
          this.#options.onVisits?.(message.forecast);
        } catch (error) {
          this.#options.onError?.(error);
        }
      }
    });
    socket.on('error', (error) => this.#options.onError?.(error));
    socket.on('close', () => {
      if (heartbeat !== null) clearInterval(heartbeat);
      if (this.#stopped) return;
      const delay = Math.min(
        this.#options.backoffInitialMs * 2 ** this.#attempt,
        this.#options.backoffMaxMs,
      );
      this.#attempt += 1;
      this.#timer = setTimeout(() => this.#connect(onOpen), delay);
    });
  }

  async #backfill(): Promise<void> {
    const { data } = await this.#options.client.GET('/api/notifications', {
      params: { query: { limit: BACKFILL_LIMIT } },
    });
    if (data === undefined) throw new Error('Could not read notifications');
    const oldestFirst = [...data].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (this.#since === null) {
      // First read: everything that exists now happened before we started.
      for (const event of oldestFirst) this.#remember(event);
      this.#since = oldestFirst.at(-1)?.createdAt ?? '';
      return;
    }
    const since = this.#since;
    for (const event of oldestFirst) {
      if (event.createdAt >= since) this.#emit(event);
      if (event.closedAt != null && event.closedReason != null) {
        this.#emitClosed({
          id: event.id,
          closedReason: event.closedReason,
          closedAt: event.closedAt,
        });
      }
    }
  }

  #remember(event: FarmEvent): void {
    const now = performance.now();
    this.#seen.set(event.id, now);
    for (const [id, at] of this.#seen) {
      if (now - at > this.#options.rememberMs) this.#seen.delete(id);
    }
    for (const [id, at] of this.#closable) {
      if (now - at > CLOSABLE_MS) this.#closable.delete(id);
    }
    if (this.#since === null || event.createdAt > this.#since) this.#since = event.createdAt;
  }

  #emit(event: FarmEvent): void {
    if (this.#seen.has(event.id)) return;
    this.#remember(event);
    // One that had closed before the client learnt of it is not news, and has no closing to tell.
    if (event.closedAt != null) return;
    this.#closable.set(event.id, performance.now());
    try {
      this.#options.onNotification(event);
    } catch (error) {
      this.#options.onError?.(error);
    }
  }

  #emitClosed(closed: ClosedEvent): void {
    if (!this.#closable.delete(closed.id)) return;
    try {
      this.#options.onClosed?.(closed);
    } catch (error) {
      this.#options.onError?.(error);
    }
  }
}
