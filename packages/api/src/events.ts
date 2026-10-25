import websocket from '@fastify/websocket';
import type { FarmHooks, FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { Principal } from './auth/plugin.ts';

/** At most one printer message per printer and client in this window; the latest state wins. */
const THROTTLE_MS = 500;
const TAP = 'remote-api';
/** How often an open stream re-checks its session or token, so revoked access stops flowing. */
const DEFAULT_RECHECK_MS = 30_000;

interface Client {
  socket: WebSocket;
  principal: Principal;
  pending: Map<string, { timer: ReturnType<typeof setTimeout> | null; latest: PrinterView | null }>;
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

function sendPrinter(client: Client, printer: PrinterView): void {
  const slot = client.pending.get(printer.id) ?? { timer: null, latest: null };
  client.pending.set(printer.id, slot);
  if (slot.timer !== null) {
    slot.latest = printer;
    return;
  }
  send(client, { type: 'printer', printer });
  slot.timer = setTimeout(function flush() {
    const latest = slot.latest;
    slot.latest = null;
    if (latest === null) {
      slot.timer = null;
      return;
    }
    send(client, { type: 'printer', printer: latest });
    slot.timer = setTimeout(flush, THROTTLE_MS);
  }, THROTTLE_MS);
}

/**
 * The bridge between core hooks and remote clients (spec 5.3.1): `GET /api/events` streams printer
 * views and notifications, each filtered by the client's permissions. A browser connection must come
 * from this server's own origin. Every `recheckMs` the stream checks its credentials again: revoked
 * access closes it with code 4401, and changed permissions apply from then on. Messages are
 * documented in docs/api/events.md.
 */
export async function registerEvents(
  app: FastifyInstance,
  deps: { farm: FarmRuntime; hooks: FarmHooks; eventsRecheckMs?: number },
): Promise<void> {
  const recheckMs = deps.eventsRecheckMs ?? DEFAULT_RECHECK_MS;
  await app.register(websocket);
  const clients = new Set<Client>();

  deps.hooks.printerUpdated.tapPromise(TAP, async (printer) => {
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) sendPrinter(client, printer);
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
      }
    },
  );
}
