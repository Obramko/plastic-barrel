import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import type { VisitForecast } from './events-client.ts';
import type { ChannelLink, LinkCache } from './links.ts';
import {
  endTime,
  type Language,
  noVisitText,
  type VisitNames,
  visitOffText,
  visitText,
} from './messages.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Visit = VisitForecast['locations'][number]['visits'][number];
/** What a person does at a printer on a visit, as the forecast names it. */
type WalkAction = Visit['printers'][number]['action'];
/** A message about the next visit due to a chat (`GET /api/channel-links/visit-notices`). */
export type VisitNotice =
  paths['/api/channel-links/visit-notices']['get']['responses'][200]['content']['application/json'][number];

/** `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat. */
export interface VisitAnnouncerOptions<Ref extends MessageRef = number> {
  client: Client;
  links: LinkCache;
  /** Sends one message to a chat and returns its message ref; throws the channel's error on failure. */
  send: (address: string, text: string) => Promise<Ref>;
  /** Replaces the text of a message sent before; throws the channel's error on failure. */
  edit: (address: string, messageId: Ref, text: string) => Promise<unknown>;
  /**
   * Whether an edit failed because the message can never be edited again (deleted, too old); such
   * a message is sent anew. Without it every failed edit counts as passing trouble.
   */
  cannotEdit?: (error: unknown) => boolean;
  /**
   * Whether the channel announces visits to the chat in its own way, such as a Google Chat space's
   * day thread (Google spec 8.2): such a chat gets no next-visit messages from here.
   */
  skips?: (link: ChannelLink) => boolean;
  /** How often the core is asked which next-visit messages are due, in ms; 30 seconds by default. */
  pollMs?: number;
  /** Where each message sent and edited is reported (notifications plan R2). */
  record?: ChannelRecord;
  onError?: (error: unknown) => void;
}

/** A message names at most this many printers of each kind; the rest are counted. */
const MAX_NAMES = 6;
const NOTIFICATIONS_VIEW = 'notifications.view';
const PRINTERS_VIEW = 'printers.view';

/** The announcement the bot sent to a chat for a location and may still edit. */
interface Sent<Ref extends MessageRef> {
  address: string;
  locationId: string;
  /**
   * When the visit began or begins, in ms; a visit whose time has passed is over. Minus infinity
   * for a message that said no visit was planned.
   */
  at: number;
  printerIds: Set<string>;
  messageId: Ref;
  /** The text it shows now, so an unchanged message is not edited again. */
  shown: string;
}

function namesOf(names: string[]): VisitNames {
  return { names: names.slice(0, MAX_NAMES), more: Math.max(0, names.length - MAX_NAMES) };
}

/**
 * The runout advice lines of a visit (scheduler spec 4.8, Task 6.4). The advice is not built yet, so
 * this says nothing; when it is, each line is added under the visit's text for the languages of the
 * chats, and a change in the advice edits the message like a change in the visit.
 */
function adviceLines(_forecast: VisitForecast, _visit: Visit, _language: Language): string[] {
  return [];
}

/**
 * Announces planned visits (spec 4.3.12, 4.8.10). The core says which chats should hear of the next
 * visit at a location (`GET /api/channel-links/visit-notices`): some minutes after the last visit or
 * print start there, the group chats and the people on shift. This asks every `pollMs` and sends each
 * one once, as a new message per chat and location, keyed by the work it follows; one that fails to
 * send is tried again at the next poll. What is due at the first poll counts as sent, so a restart
 * does not repeat it. A message names the visit's printers,
 * or, when no visit is planned, the printers that will wait.
 *
 * After that the message is edited in place, without a sound, from each forecast of the core's
 * `visits` message: the next visit at the location is the first whose time is not before the
 * forecast was made. It says "Visit now" when the visit is due, and its time and printers follow the
 * forecast while it is the same visit. A visit whose time has passed and whose printers are no
 * longer in the next visit is over: its message stays as it is, and the next one comes after the
 * next work at the printers. A message that cannot be edited any more is sent again. Times are
 * written in each chat's time zone and language; the location is named only when the farm has
 * several. Only chats whose user may see notifications and printers get them.
 *
 * While a clearing hold is in force the core lists no message, and the messages already sent say the
 * visit is called off until the hold ends.
 *
 * Forecasts are collected for the farm's grouping window (the farm value of `notificationGroupS`,
 * spec 4.8.5) and the latest one is applied, so a burst of changes edits once. Message ids are kept
 * in memory only: after a restart the messages sent before are left as they are.
 */
export class VisitAnnouncer<Ref extends MessageRef = number> {
  readonly #options: VisitAnnouncerOptions<Ref>;
  /** The messages sent, by chat and location. */
  readonly #sent = new Map<string, Sent<Ref>>();
  /** The work each chat and location last heard of, so a message goes out once per work. */
  readonly #told = new Map<string, string>();
  #primed = false;
  #latest: VisitForecast | null = null;
  #collecting = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #poller: ReturnType<typeof setInterval> | null = null;
  #chain: Promise<void> = Promise.resolve();

  constructor(options: VisitAnnouncerOptions<Ref>) {
    this.#options = options;
  }

  /** Polls once now, remembering what is already due, and then every `pollMs`. */
  async start(): Promise<void> {
    await this.#pollSafely();
    this.#poller = setInterval(() => void this.#pollSafely(), this.#options.pollMs ?? 30_000);
  }

  /** Takes a forecast; it is applied when the grouping window has passed, the latest winning. */
  async push(forecast: VisitForecast): Promise<void> {
    this.#latest = forecast;
    if (this.#collecting) return;
    this.#collecting = true;
    let windowMs = 0;
    try {
      windowMs = (await this.#options.links.farmGroupS()) * 1000;
    } catch (error) {
      this.#options.onError?.(error);
    }
    this.#timer = setTimeout(() => this.#flush(), windowMs);
  }

  /** Stops polling, drops forecasts still collected and waits for the message in progress. */
  async stop(): Promise<void> {
    if (this.#poller !== null) clearInterval(this.#poller);
    this.#poller = null;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#collecting = false;
    this.#latest = null;
    await this.#chain;
  }

  async #pollSafely(): Promise<void> {
    try {
      await this.poll();
    } catch (error) {
      this.#options.onError?.(error);
    }
  }

  /** Asks for the messages due now and sends those not sent yet; the first poll sends none. */
  async poll(): Promise<void> {
    const { data } = await this.#options.client.GET('/api/channel-links/visit-notices', {
      params: { query: { channel: this.#options.links.channel } },
    });
    if (data === undefined) throw new Error('Could not read the next-visit messages');
    if (!this.#primed) {
      this.#primed = true;
      for (const notice of data)
        this.#told.set(keyOf(notice.address, notice.location.id), notice.workAt);
      return;
    }
    await this.notify(data);
  }

  /** Sends each message about the next visit that its chat has not had for that work yet. */
  notify(notices: VisitNotice[]): Promise<void> {
    const run = this.#chain.then(() => this.#notify(notices));
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #notify(notices: VisitNotice[]): Promise<void> {
    for (const notice of notices) {
      const key = keyOf(notice.address, notice.location.id);
      if (this.#told.get(key) === notice.workAt) continue;
      const link = await this.#options.links.get(notice.address);
      if (link === null || !mayHear(link) || this.#options.skips?.(link) === true) {
        this.#told.set(key, notice.workAt);
        continue;
      }
      const location = notice.severalLocations ? notice.location.name : null;
      const { visit } = notice;
      const message =
        visit === null
          ? noVisitText(link.language, location, namesOf(notice.waiting.map((p) => p.name)))
          : visitText(link.language, {
              time:
                Date.parse(visit.at) <= Date.parse(notice.computedAt)
                  ? null
                  : endTime(link.language, link.timeZone, visit.at, notice.computedAt),
              location,
              clear: namesOf(named(visit.printers, 'clear')),
              spool: namesOf(named(visit.printers, 'spool_change')),
              look: namesOf(named(visit.printers, 'look')),
            });
      try {
        const messageId = await this.#options.send(link.address, message);
        this.#options.record?.sent(link.address, messageId, {
          shelf: 'visit',
          state: visit === null ? null : 'planned',
          locationId: notice.location.id,
          printerIds: (visit?.printers ?? notice.waiting).map((printer) => printer.id),
        });
        // Only a message that went out counts: one the channel refused is tried again next poll.
        this.#told.set(key, notice.workAt);
        this.#sent.set(key, {
          address: link.address,
          locationId: notice.location.id,
          at: visit === null ? Number.NEGATIVE_INFINITY : Date.parse(visit.at),
          printerIds: new Set((visit?.printers ?? notice.waiting).map((printer) => printer.id)),
          messageId,
          shown: message,
        });
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  #flush(): void {
    const forecast = this.#latest;
    this.#latest = null;
    this.#timer = null;
    this.#collecting = false;
    if (forecast === null) return;
    this.announce(forecast).catch((error: unknown) => this.#options.onError?.(error));
  }

  /** Brings the messages sent up to date with the forecast, one at a time. */
  announce(forecast: VisitForecast): Promise<void> {
    const run = this.#chain.then(() => this.#announce(forecast));
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #announce(forecast: VisitForecast): Promise<void> {
    if (forecast.onHold) {
      await this.#callOff();
      return;
    }
    if (this.#sent.size === 0) return;
    const reference = Date.parse(forecast.computedAt);
    const upcoming = new Map(
      forecast.locations.flatMap(({ locationId, visits }) => {
        const visit = visits.find(
          (one) => Date.parse(one.at) >= reference && one.printers.length > 0,
        );
        return visit === undefined ? [] : [[locationId, visit] as const];
      }),
    );
    const [printers, locations] = await Promise.all([
      this.#options.client.GET('/api/printers'),
      this.#options.client.GET('/api/locations'),
    ]);
    if (printers.data === undefined || locations.data === undefined) {
      throw new Error('Could not read printers and locations for the visits');
    }
    const printerNames = new Map(printers.data.map((printer) => [printer.id, printer.name]));
    const locationNames = new Map(locations.data.map((place) => [place.id, place.name]));
    const several = locations.data.length > 1;
    for (const [key, sent] of [...this.#sent]) {
      const visit = upcoming.get(sent.locationId);
      // Nothing planned there yet: the message stands until a visit is.
      if (visit === undefined) continue;
      const printerIds = new Set(visit.printers.map((printer) => printer.printerId));
      const same = sent.at >= reference || [...printerIds].some((id) => sent.printerIds.has(id));
      if (!same) {
        // That visit is over; the next work at the printers brings the next message.
        this.#sent.delete(key);
        continue;
      }
      const link = await this.#options.links.get(sent.address);
      if (link === null || !mayHear(link)) continue;
      try {
        const location = several ? (locationNames.get(visit.locationId) ?? null) : null;
        const message = this.#text(forecast, visit, link, printerNames, location);
        await this.#show(key, sent, link, visit, message);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  /**
   * A clearing hold calls nobody to the farm: the visit messages sent say the visit is off. They
   * are kept, so when the hold ends the same messages show the visit again.
   */
  async #callOff(): Promise<void> {
    for (const [key, sent] of this.#sent) {
      const link = await this.#options.links.get(sent.address);
      if (link === null) continue;
      const message = visitOffText(link.language);
      if (sent.shown === message) continue;
      try {
        await this.#options.edit(link.address, sent.messageId, message);
        this.#options.record?.edited(link.address, sent.messageId);
        this.#sent.set(key, { ...sent, shown: message });
      } catch (error) {
        if (!this.#cannotEdit(error)) this.#options.onError?.(error);
      }
    }
  }

  #cannotEdit(error: unknown): boolean {
    return this.#options.cannotEdit?.(error) ?? false;
  }

  #text(
    forecast: VisitForecast,
    visit: Visit,
    link: ChannelLink,
    printerNames: Map<string, string>,
    location: string | null,
  ): string {
    const named = (action: WalkAction) =>
      visit.printers
        .filter((printer) => printer.action === action)
        .flatMap((printer) => printerNames.get(printer.printerId) ?? []);
    const lines = [
      visitText(link.language, {
        // A visit that is due moves with the clock; a time would change the text every minute.
        time:
          Date.parse(visit.at) <= Date.parse(forecast.computedAt)
            ? null
            : endTime(link.language, link.timeZone, visit.at, forecast.computedAt),
        location,
        clear: namesOf(named('clear')),
        spool: namesOf(named('spool_change')),
        look: namesOf(named('look')),
      }),
      ...adviceLines(forecast, visit, link.language),
    ];
    return lines.join('\n');
  }

  /**
   * Edits the message to show the visit, which may have a new time and printers; a message that
   * cannot be edited any more is sent again.
   */
  async #show(
    key: string,
    sent: Sent<Ref>,
    link: ChannelLink,
    visit: Visit,
    message: string,
  ): Promise<void> {
    const at = Date.parse(visit.at);
    const printerIds = new Set(visit.printers.map((printer) => printer.printerId));
    let messageId = sent.messageId;
    if (sent.shown !== message) {
      try {
        await this.#options.edit(link.address, sent.messageId, message);
        this.#options.record?.edited(link.address, sent.messageId, {
          printerIds: [...printerIds],
        });
      } catch (error) {
        if (!this.#cannotEdit(error)) throw error;
        messageId = await this.#options.send(link.address, message);
        this.#options.record?.sent(link.address, messageId, {
          shelf: 'visit',
          state: 'planned',
          locationId: sent.locationId,
          printerIds: [...printerIds],
        });
      }
    }
    this.#sent.set(key, { ...sent, at, printerIds, messageId, shown: message });
  }
}

function keyOf(address: string, locationId: string): string {
  return `${address}|${locationId}`;
}

/** Whether the chat's user may see notifications and printers. */
/** Whether the chat hears of visits: it has notifications on and its user may see the printers. */
function mayHear(link: ChannelLink): boolean {
  return (
    link.notify &&
    link.permissions.includes(NOTIFICATIONS_VIEW) &&
    link.permissions.includes(PRINTERS_VIEW)
  );
}

function named(
  printers: Array<{ name: string; action: WalkAction }>,
  action: WalkAction,
): string[] {
  return printers.filter((printer) => printer.action === action).map((printer) => printer.name);
}
