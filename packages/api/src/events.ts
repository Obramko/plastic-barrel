import websocket from '@fastify/websocket';
import type { Clock, FarmHooks, FarmRuntime, PrinterView } from '@plastic-barrel/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { AccountChanges } from './account-changes.ts';
import type { Principal } from './auth/plugin.ts';
import { fail } from './errors.ts';
import type { NotificationChanges } from './notification-changes.ts';
import { type HoldOut, holdOut } from './routes/hold.ts';
import {
  type OnMyWayOut,
  onMyWayOut,
  type VisitBody,
  type VisitSettings,
  visitPlan,
  visitPlanKey,
  visitSettingsKey,
} from './routes/visit.ts';
import type { SettingsService } from './settings.ts';

/** At most one message per printer (and one visit) and client in this window; the latest wins. */
const THROTTLE_MS = 500;
const TAP = 'remote-api';
/** How often an open stream re-checks its session or token, so revoked access stops flowing. */
const DEFAULT_RECHECK_MS = 30_000;
const VISIT_SLOT = 'visit';

type Message = { type: 'printer'; printer: PrinterView } | { type: 'visit'; visit: VisitBody };

function holdMessage(farm: FarmRuntime): { type: 'hold'; hold: HoldOut | null } {
  const hold = farm.hold();
  return { type: 'hold', hold: hold === null ? null : holdOut(hold) };
}

function onMyWayMessage(farm: FarmRuntime): { type: 'on_my_way'; onMyWay: OnMyWayOut | null } {
  return { type: 'on_my_way', onMyWay: onMyWayOut(farm.onMyWay()) };
}

interface Client {
  socket: WebSocket;
  /** The upgrade request, whose cookie or token is checked again while the stream is open. */
  request: FastifyRequest;
  principal: Principal;
  /** Throttle slots: one per printer id and one for the visit. */
  pending: Map<string, { timer: ReturnType<typeof setTimeout> | null; latest: Message | null }>;
  /** The key of the last visit plan sent, so an unchanged plan is not sent again. */
  visitKey: string | null;
  /** How many credential re-checks have started; only the latest one's answer is applied. */
  rechecks: number;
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
    !same(before.roles, after.roles) ||
    !same(before.permissions, after.permissions)
  );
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
 * views and removals, the clearing hold, who is on the way, the next visit and notifications, each filtered by the
 * client's permissions. Each client
 * gets the visit planned with its user's settings, as `GET /api/visit` would return it to them, and
 * again whenever a printer update or a settings change alters it. When someone reads notifications,
 * their own streams hear `notifications_changed`; when notifications are deleted, everyone does. A
 * browser connection must come from this server's own origin. Every `recheckMs`, and at once when
 * users, roles or tokens change, the stream checks its credentials again: revoked access closes it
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
    notificationChanges: NotificationChanges;
    accountChanges: AccountChanges;
  },
): Promise<void> {
  const recheckMs = deps.eventsRecheckMs ?? DEFAULT_RECHECK_MS;
  await app.register(websocket);
  const clients = new Set<Client>();

  /**
   * Plans the visit with each client's settings and sends it to those whose plan changed. Clients
   * with the same visit settings share one plan.
   */
  async function offerVisits(targets: Iterable<Client>): Promise<void> {
    const plans = new Map<string, VisitBody>();
    for (const client of targets) {
      if (!client.principal.permissions.has('printers.view')) continue;
      const settings: VisitSettings = await deps.settings.effective(client.principal.userId);
      const cacheKey = visitSettingsKey(settings);
      let visit = plans.get(cacheKey);
      if (visit === undefined) {
        visit = visitPlan(deps.farm, deps.clock, settings);
        plans.set(cacheKey, visit);
      }
      const key = visitPlanKey(visit);
      if (key === client.visitKey) continue;
      client.visitKey = key;
      sendThrottled(client, VISIT_SLOT, { type: 'visit', visit });
    }
  }

  deps.hooks.printerUpdated.tapPromise(TAP, async (printer) => {
    for (const client of clients) {
      if (!client.principal.permissions.has('printers.view')) continue;
      sendThrottled(client, `printer:${printer.id}`, { type: 'printer', printer });
    }
    await offerVisits(clients);
  });
  deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
    for (const client of clients) {
      dropThrottled(client, `printer:${id}`);
      if (!client.principal.permissions.has('printers.view')) continue;
      send(client, { type: 'printer_removed', printerId: id });
    }
    await offerVisits(clients);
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
    if (!fresh.permissions.has('printers.view')) {
      for (const key of client.pending.keys()) dropThrottled(client, key);
      // Should printers.view come back, the visit goes out again even if it has not changed.
      client.visitKey = null;
    }
    send(client, { type: 'me_changed' });
    if (fresh.permissions.has('printers.view') && !before.permissions.has('printers.view')) {
      await offerVisits([client]);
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
  });
  // Who is on the way is part of every plan.
  deps.hooks.onMyWayChanged.tapPromise(TAP, async () => {
    const message = onMyWayMessage(deps.farm);
    for (const client of clients) {
      if (client.principal.permissions.has('printers.view')) send(client, message);
    }
    await offerVisits(clients);
  });
  const stopWatchingSettings = deps.settings.onChange((change) => {
    const affected = [...clients].filter(
      (client) => change.userId === null || client.principal.userId === change.userId,
    );
    offerVisits(affected).catch((error: unknown) =>
      app.log.warn({ error }, 'Could not send the visit after a settings change'),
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
    stopWatchingSettings();
    stopWatchingNotifications();
    stopWatchingAccounts();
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
        visitKey: null,
        rechecks: 0,
      };
      clients.add(client);
      const timer = setInterval(() => {
        recheck(client).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not re-check event stream access'),
        );
      }, recheckMs);
      socket.on('close', () => {
        clearInterval(timer);
        clients.delete(client);
        for (const slot of client.pending.values())
          if (slot.timer !== null) clearTimeout(slot.timer);
      });
      if (principal.permissions.has('printers.view')) {
        for (const printer of deps.farm.views()) send(client, { type: 'printer', printer });
        send(client, holdMessage(deps.farm));
        send(client, onMyWayMessage(deps.farm));
        offerVisits([client]).catch((error: unknown) =>
          request.log.warn({ error }, 'Could not send the visit to a new event stream'),
        );
      }
    },
  );
}
