import type { createPlasticBarrelClient } from '@plastic-barrel/sdk';
import type { Bot } from 'grammy';
import type { VisitForecast } from './events-client.ts';
import type { LinkCache, TelegramLink } from './links.ts';
import { endTime, type Language, type VisitNames, visitOffText, visitText } from './messages.ts';
import { cannotEdit } from './reminders.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;
type Visit = VisitForecast['locations'][number]['visits'][number];

export interface VisitAnnouncerOptions {
  client: Client;
  links: LinkCache;
  /** Sends one message to a chat and returns its message id; throws a Bot API error on failure. */
  send: (address: string, text: string) => Promise<number>;
  /** Replaces the text of a message sent before; throws a Bot API error on failure. */
  edit: (address: string, messageId: number, text: string) => Promise<unknown>;
  onError?: (error: unknown) => void;
}

/** `send` and `edit` through a grammY bot. */
export function plainOutbox(api: Bot['api']): Pick<VisitAnnouncerOptions, 'send' | 'edit'> {
  return {
    send: async (address, message) => (await api.sendMessage(address, message)).message_id,
    edit: (address, messageId, message) => api.editMessageText(address, messageId, message),
  };
}

/** A message names at most this many printers of each kind; the rest are counted. */
const MAX_NAMES = 6;
const NOTIFICATIONS_VIEW = 'notifications.view';
const PRINTERS_VIEW = 'printers.view';

/** The announcement the bot sent to a chat for a location and may still edit. */
interface Sent {
  /** When the visit began or begins, in ms; a visit whose time has passed is over. */
  at: number;
  printerIds: Set<string>;
  messageId: number;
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
 * Announces planned visits (spec 4.3.12, scheduler spec 4.9). Each forecast of the core's `visits`
 * message gives, per location, the next visit: the first whose time is not before the forecast was
 * made. The bot sends one message for it to the private chats of the people on shift and to the group
 * chats; a visit of nobody (the staffed hours) goes to the group chats only. A chat gets a visit
 * once, as "Visit now" when it is due. When the visit's time or printers change, or the advice
 * does, the message is edited in place; when it cannot be edited any more a new one is sent. A visit whose time has passed and
 * whose printers are no longer in the next visit is over, and the next visit is a message of its
 * own. Times are written in each chat's time zone and language; the location is named only when
 * the farm has several. Only chats whose user may see notifications and printers get them.
 *
 * While a clearing hold is in force no visit is announced, and the messages already sent say the
 * visit is called off until the hold ends.
 *
 * Forecasts are collected for the farm's grouping window (the farm value of `notificationGroupS`, spec 4.8.5) and the
 * latest one is announced, so a burst of changes sends one message. Message ids are kept in memory
 * only: after a restart the current visits are announced again as new messages.
 */
export class VisitAnnouncer {
  readonly #options: VisitAnnouncerOptions;
  readonly #sent = new Map<string, Sent>();
  #latest: VisitForecast | null = null;
  #collecting = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #chain: Promise<void> = Promise.resolve();

  constructor(options: VisitAnnouncerOptions) {
    this.#options = options;
  }

  /** Takes a forecast; it is announced when the grouping window has passed, the latest winning. */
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

  /** Drops forecasts still collected and waits for the announcement in progress. */
  async stop(): Promise<void> {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#collecting = false;
    this.#latest = null;
    await this.#chain;
  }

  #flush(): void {
    const forecast = this.#latest;
    this.#latest = null;
    this.#timer = null;
    this.#collecting = false;
    if (forecast === null) return;
    this.announce(forecast).catch((error: unknown) => this.#options.onError?.(error));
  }

  /** Announces the forecast now, one at a time; rejects when the core cannot be read. */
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
    const reference = Date.parse(forecast.computedAt);
    const upcoming = forecast.locations
      .map(({ visits }) => visits.find((visit) => Date.parse(visit.at) >= reference))
      .filter((visit): visit is Visit => visit !== undefined && visit.printers.length > 0);
    const touched = new Set<string>();
    if (upcoming.length > 0) {
      const [links, printers, locations] = await Promise.all([
        this.#options.links.all(),
        this.#options.client.GET('/api/printers'),
        this.#options.client.GET('/api/locations'),
      ]);
      if (printers.data === undefined || locations.data === undefined) {
        throw new Error('Could not read printers and locations for the visits');
      }
      const printerNames = new Map(printers.data.map((printer) => [printer.id, printer.name]));
      const locationNames = new Map(locations.data.map((place) => [place.id, place.name]));
      const several = locations.data.length > 1;
      for (const visit of upcoming) {
        const location = several ? (locationNames.get(visit.locationId) ?? null) : null;
        for (const link of links) {
          if (!this.#addressed(visit, link)) continue;
          const key = `${link.address}|${visit.locationId}`;
          touched.add(key);
          try {
            const message = this.#text(forecast, visit, link, printerNames, location);
            await this.#show(key, link, visit, reference, message);
          } catch (error) {
            this.#options.onError?.(error);
          }
        }
      }
    }
    // What is not announced now is forgotten: the next visit at that place is a new message.
    for (const key of this.#sent.keys()) if (!touched.has(key)) this.#sent.delete(key);
  }

  /**
   * A clearing hold calls nobody to the farm: the visit messages sent say the visit is off, and no
   * new one goes out. They are kept, so when the hold ends the same messages show the visit again.
   */
  async #callOff(): Promise<void> {
    if (this.#sent.size === 0) return;
    for (const link of await this.#options.links.all()) {
      const message = visitOffText(link.language);
      for (const [key, sent] of this.#sent) {
        if (!key.startsWith(`${link.address}|`) || sent.shown === message) continue;
        try {
          await this.#options.edit(link.address, sent.messageId, message);
          this.#sent.set(key, { ...sent, shown: message });
        } catch (error) {
          if (!cannotEdit(error)) this.#options.onError?.(error);
        }
      }
    }
  }

  /**
   * Whether the visit is for this chat: a group chat always; a private chat when its user is on
   * shift, and never for a visit of the staffed hours, which names nobody (H33).
   */
  #addressed(visit: Visit, link: TelegramLink): boolean {
    if (
      !link.permissions.includes(NOTIFICATIONS_VIEW) ||
      !link.permissions.includes(PRINTERS_VIEW)
    ) {
      return false;
    }
    return link.chatKind === 'group' || visit.userIds.includes(link.userId);
  }

  #text(
    forecast: VisitForecast,
    visit: Visit,
    link: TelegramLink,
    printerNames: Map<string, string>,
    location: string | null,
  ): string {
    const named = (action: 'clear' | 'spool_change') =>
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
      }),
      ...adviceLines(forecast, visit, link.language),
    ];
    return lines.join('\n');
  }

  /**
   * Sends the visit to the chat, or edits the message it got for this location before. The message
   * stands for the same visit, whose time and printers may have changed, while that visit is still
   * ahead at `reference` or some of its printers are still in the visit; otherwise it is over.
   */
  async #show(
    key: string,
    link: TelegramLink,
    visit: Visit,
    reference: number,
    message: string,
  ): Promise<void> {
    const at = Date.parse(visit.at);
    const printerIds = new Set(visit.printers.map((printer) => printer.printerId));
    const last = this.#sent.get(key);
    const same =
      last !== undefined &&
      (last.at >= reference || [...printerIds].some((id) => last.printerIds.has(id)));
    if (same) {
      if (last.shown !== message) {
        try {
          await this.#options.edit(link.address, last.messageId, message);
        } catch (error) {
          if (!cannotEdit(error)) throw error;
          const messageId = await this.#options.send(link.address, message);
          this.#sent.set(key, { at, printerIds, messageId, shown: message });
          return;
        }
      }
      this.#sent.set(key, { at, printerIds, messageId: last.messageId, shown: message });
      return;
    }
    const messageId = await this.#options.send(link.address, message);
    this.#sent.set(key, { at, printerIds, messageId, shown: message });
  }
}
