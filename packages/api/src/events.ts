import websocket from '@fastify/websocket';
import type { Clock, FarmHooks, FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { Principal } from './auth/plugin.ts';
import {
  DEFAULT_VISIT_TOLERANCE_MIN,
  type VisitBody,
  visitPlan,
  visitPlanKey,
} from './routes/visit.ts';

/** At most one message per printer (and one visit) and client in this window; the latest wins. */
const THROTTLE_MS = 500;
const TAP = 'remote-api';
/** How often an open stream re-checks its session or token, so revoked access stops flowing. */
const DEFAULT_RECHECK_MS = 30_000;
const VISIT_SLOT = 'visit';

type Message = { type: 'printer'; printer: PrinterView } | { type: 'visit'; visit: VisitBody };

interface Client {
  socket: WebSocket;
  principal: Principal;
  /** Throttle slots: one per printer id and one for the visit. */
  pending: Map<string, { timer: ReturnType<typeof setTimeout> | null; latest: Message | null }>;
}

/** Whether a browser's Origin header names this server, so another site cannot ride the cookie. */
function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function send(client: Client, message: unknown): void {
  if (client.socket.readyState === client.socket.OPEN) client.socket.send(JSON.stringify(message));
}

/** Sends at once, then at most once per window for `key`, always with the latest message. */
function sendThrottled(client: Client, key: string, message: Message): void {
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
    slot.timer = setTimeout(flush, THROTTLE_MS);
  }, THROTTLE_MS);
}

/**
 * The bridge between core hooks and remote clients (spec 5.3.1): `GET /api/events` streams printer
 * views, the next visit and notifications, each filtered by the client's permissions. The visit is
 * sent when a printer update changes it, as `GET /api/visit` would return it. A browser connection must come
 * from this server's own origin. Every `recheckMs` the stream checks its credentials again: revoked
 * access closes it with code 4401, and changed permissions apply from then on. Messages are
 * documented in docs/api/events.md.
 */
export async function registerEvents(
  app: FastifyInstance,
  deps: {
    farm: FarmRuntime;
    hooks: FarmHooks;
    clock: Clock;
    eventsRecheckMs?: number;
    visitToleranceMin?: number;
  },
): Promise<void> {
  const recheckMs = deps.eventsRecheckMs ?? DEFAULT_RECHECK_MS;
  const toleranceMin = deps.visitToleranceMin ?? DEFAULT_VISIT_TOLERANCE_MIN;
  await app.register(websocket);
  const clients = new Set<Client>();
  let lastVisitKey: string | null = null;

  deps.hooks.printerUpdated.tapPromise(TAP, async (printer) => {
    const visit = visitPlan(deps.farm, deps.clock, toleranceMin);
    const key = visitPlanKey(visit);
    const visitChanged = key !== lastVisitKey;
    lastVisitKey = key;
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      sendThrottled(client, `printer:${printer.id}`, { type: 'printer', printer });
      if (visitChanged) sendThrottled(client, VISIT_SLOT, { type: 'visit', visit });
    }
  });
  deps.hooks.notification.tapPromise(TAP, async (notification) => {
    for (const client of clients) {
      if (client.principal.permissions.has('notifications.view')) {
        send(client, { type: 'notification', notification });
      }
    }
  });

  app.get(
    '/api/events',
    {
      websocket: true,
      config: { permission: 'authenticated', websocket: true },
      schema: { tags: ['events'] },
      preValidation: async (request, reply) => {
        if (request.principal === null) {
          await reply.code(401).send({ error: 'Authentication required' });
          return;
        }
        const origin = request.headers.origin;
        if (origin !== undefined && !sameOrigin(origin, request.headers.host)) {
          await reply.code(403).send({ error: 'Cross-origin connection refused' });
        }
      },
    },
    (socket, request) => {
      const principal = request.principal;
      if (principal === null) {
        socket.close(4401, 'Authentication required');
        return;
      }
      const client: Client = { socket, principal, pending: new Map() };
      clients.add(client);
      const recheck = setInterval(() => {
        app.authenticate(request).then(
          (fresh) => {
            if (fresh === null) socket.close(4401, 'Authentication expired');
            else client.principal = fresh;
          },
          (error: unknown) => request.log.warn({ error }, 'Could not re-check event stream access'),
        );
      }, recheckMs);
      socket.on('close', () => {
        clearInterval(recheck);
        clients.delete(client);
        for (const slot of client.pending.values())
          if (slot.timer !== null) clearTimeout(slot.timer);
      });
      if (principal.permissions.has('printers.view')) {
        for (const printer of deps.farm.views()) send(client, { type: 'printer', printer });
        send(client, { type: 'visit', visit: visitPlan(deps.farm, deps.clock, toleranceMin) });
      }
    },
  );
}
