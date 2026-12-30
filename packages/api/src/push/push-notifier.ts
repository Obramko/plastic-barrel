import {
  type Clock,
  type FarmNotification,
  type FarmRuntime,
  isForPerson,
  NOW_JOIN_S,
  type NotificationRepeat,
  notificationDelivery,
  personRouting,
  quietSound,
  type Scheduler,
  sameCause,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  ChannelMessage,
  ChannelMessageRepository,
  NewChannelMessage,
  PushDevice,
  PushDeviceRepository,
} from '@plastic-barrel/db';
import { isHoldKind, isModeKind } from '@plastic-barrel/notification-texts';
import type { QuietHoursService } from '../quiet-hours.ts';
import type { SettingsService } from '../settings.ts';
import type { VisitCall } from '../visit-calls.ts';
import type { PushKeys } from './keys.ts';
import type { PushOptions, PushResult, PushSend } from './send.ts';
import { isApple } from './services.ts';
import {
  type CloseMessage,
  callOver,
  closing,
  pathOf,
  readElsewhere,
  type ShowMessage,
  timeToGo,
  turnedOn,
  wordsOf,
} from './text.ts';

/** The channel's name in settings and in the record of sent messages. */
export const PUSH_CHANNEL = 'push';

/** How long a push service keeps a message for a device that is away: news older than that is not. */
const TTL_S = 4 * 3600;
/** A call to a visit is about now. */
const CALL_TTL_S = 3600;
/** How long after a send that failed it is tried once more. */
const RETRY_MS = 10_000;
/** How far back a notification still on a device is looked for. */
const SHOWN_MS = 48 * 3_600_000;
/** How long after its `deliverAt` a notification still goes out when the server was away then. */
const LATE_MS = 10 * 60_000;

export interface PushNotifierDeps {
  clock: Clock;
  schedule: Scheduler;
  devices: PushDeviceRepository;
  record: ChannelMessageRepository;
  accounts: Pick<AccountRepository, 'getUser'>;
  settings: Pick<SettingsService, 'farm' | 'mine' | 'effective'>;
  quiet: Pick<QuietHoursService, 'ahead'>;
  farm: Pick<FarmRuntime, 'view' | 'locations' | 'onMyWay'>;
  keys: PushKeys;
  send: PushSend;
  onError: (error: unknown) => void;
}

/** What the notifier asks of the visits' calls (`VisitCalls`). */
export interface CallsSource {
  current(locationId: string): VisitCall | null;
  rings(call: VisitCall | null, userId: string): boolean;
  /** A pause the call is about already rang the person: the call comes without a sound. */
  heard(call: VisitCall | null, userId: string): boolean;
}

/**
 * Sends notifications to the devices people turned push on in (Web Push spec 5 and 6), by the rules
 * of a private chat: the people it is for, their choices for push, their quiet hours. Each
 * notification is a message of its own, and leaves the device when it closes. What was sent is kept
 * in `channel_messages`, so closings work after a restart.
 */
export class PushNotifier {
  readonly #deps: PushNotifierDeps;
  /** Notifications that wait for their `deliverAt`, by id, with what stops the wait. */
  readonly #waiting = new Map<string, () => void>();
  /** The work on each notification or call, one step at a time, by its tag. */
  readonly #work = new Map<string, Promise<void>>();
  /** What rang for each person in the last `NOW_JOIN_S`, by user id. */
  readonly #rang = new Map<string, Array<{ at: number; notification: FarmNotification }>>();
  /** Sends that wait to be tried once more; stopping ends the waits. */
  readonly #retries = new Set<() => void>();
  #calls: Promise<void> | null = null;
  #stopped = false;

  constructor(deps: PushNotifierDeps) {
    this.#deps = deps;
  }

  /** Picks up what waited for its `deliverAt` when the server stopped. */
  async start(open: FarmNotification[]): Promise<void> {
    const now = this.#deps.clock.now().getTime();
    for (const notification of open) {
      const due = notification.deliverAt?.getTime();
      if (due === undefined || now - due > LATE_MS) continue;
      if (due <= now) {
        const sent = await this.#deps.record.sentSince(PUSH_CHANNEL, new Date(due));
        if (sent.some((message) => message.notificationIds.includes(notification.id))) continue;
      }
      void this.tell(notification);
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const cancel of this.#waiting.values()) cancel();
    this.#waiting.clear();
    for (const end of this.#retries) end();
    await this.idle();
  }

  /** Resolves once nothing is being sent. */
  async idle(): Promise<void> {
    while (this.#work.size > 0) await Promise.all(this.#work.values());
  }

  /** A notification was raised: sends it, at its `deliverAt` when it has one. */
  async tell(notification: FarmNotification): Promise<void> {
    if (notification.shelf === 'log') return;
    const waitMs = (notification.deliverAt?.getTime() ?? 0) - this.#deps.clock.now().getTime();
    if (waitMs > 0) {
      if (this.#stopped || this.#waiting.has(notification.id)) return;
      const cancel = this.#deps.schedule.after(waitMs, () => {
        this.#waiting.delete(notification.id);
        void this.#next(notification.id, () => this.#tell(notification, false));
      });
      this.#waiting.set(notification.id, cancel);
      return;
    }
    await this.#next(notification.id, () => this.#tell(notification, false));
  }

  /** A Now notification is still open: once more, to the people on site now (plan R17). */
  async repeat({ notification, privateChatIds }: NotificationRepeat): Promise<void> {
    await this.#next(notification.id, () => this.#tell({ ...notification, privateChatIds }, true));
  }

  /** A notification closed: it leaves the devices that show it, and is not sent if it waited. */
  async close(notification: FarmNotification): Promise<void> {
    this.#waiting.get(notification.id)?.();
    this.#waiting.delete(notification.id);
    await this.#next(notification.id, async () => {
      const shown = await this.#deps.record.about(PUSH_CHANNEL, notification.id);
      await this.#takeAway(shown, (language) => closing(language, notification));
    });
  }

  /**
   * A person read notifications in the app: they leave their other devices. The device they were
   * read on takes its own off the screen.
   */
  async read(userId: string, ids: string[], sessionId: string | null): Promise<void> {
    await this.#next(`read ${userId}`, async () => {
      const devices = await this.#deps.devices.ofUser(userId);
      if (devices.length === 0) return;
      const now = this.#deps.clock.now();
      const read = new Set(ids);
      const shown = (
        await this.#deps.record.editable(PUSH_CHANNEL, new Date(now.getTime() - SHOWN_MS))
      ).filter((message) => message.userId === userId && read.has(message.ref));
      const here = devices.find((device) => device.sessionId === sessionId)?.id;
      if (here !== undefined) {
        const refs = shown.filter((message) => message.address === here).map(({ ref }) => ref);
        await this.#deps.record.markRemoved(PUSH_CHANNEL, here, refs, now);
      }
      await this.#takeAway(
        shown.filter((message) => message.address !== here),
        readElsewhere,
      );
    });
  }

  /** The first message to a device just turned on; its result says whether push works there. */
  async greet(device: PushDevice): Promise<PushResult> {
    const { language } = await this.#deps.settings.effective(device.userId);
    return this.#send(device, turnedOn(language), { ttlS: 60, urgency: 'high' });
  }

  /**
   * Brings the devices in step with the visits' calls: "Time to go" once per call to each person it
   * rings, and away again once someone is on the way, the visit is done or the person declined it.
   */
  async followCalls(calls: CallsSource): Promise<void> {
    // A pass on its way has yet to look at some calls, or the next one will, half a minute later.
    this.#calls ??= this.#next('calls', () => this.#followCalls(calls)).finally(() => {
      this.#calls = null;
    });
    await this.#calls;
  }

  async #followCalls(calls: CallsSource): Promise<void> {
    const devices = await this.#deps.devices.all();
    if (devices.length === 0) return;
    const now = this.#deps.clock.now();
    const told = (
      await this.#deps.record.sentSince(PUSH_CHANNEL, new Date(now.getTime() - SHOWN_MS))
    ).filter((message) => message.state === 'time_to_go');
    const people = [...new Set(devices.map((device) => device.userId))];
    const locations = this.#deps.farm.locations();
    for (const location of locations) {
      const call = calls.current(location.id);
      const tag = `visit-${location.id}`;
      const live =
        call !== null && call.doneAt === null && this.#deps.farm.onMyWay(location.id) === null;
      const here = told.filter((message) => message.locationId === location.id);
      const over = here.filter(
        (message) =>
          message.removedAt === null &&
          (!live || message.sentAt < call.calledAt || call.declined.includes(message.userId ?? '')),
      );
      await this.#takeAway(over, (language) => callOver(language, tag));
      if (!live) continue;
      for (const userId of people) {
        if (!calls.rings(call, userId)) continue;
        if (here.some((m) => m.userId === userId && m.sentAt >= call.calledAt)) continue;
        const user = await this.#deps.accounts.getUser(userId);
        if (
          user === null ||
          !['notifications.view', 'printers.view'].every((name) => user.permissions.includes(name))
        ) {
          continue;
        }
        const { language } = await this.#deps.settings.effective(userId);
        const message = timeToGo(language, {
          tag,
          printers: call.printerIds.flatMap((id) => this.#deps.farm.view(id)?.name ?? []),
          location: locations.length > 1 ? location.name : null,
          silent: calls.heard(call, userId),
        });
        await this.#show(
          devices.filter((device) => device.userId === userId),
          message,
          { ttlS: CALL_TTL_S, urgency: 'high', topic: topicOf(location.id) },
          {
            shelf: 'visit',
            state: 'time_to_go',
            locationId: location.id,
            printerIds: call.printerIds,
            notificationIds: [],
          },
        );
      }
    }
  }

  async #tell(notification: FarmNotification, again: boolean): Promise<void> {
    const devices = await this.#deps.devices.all();
    if (devices.length === 0) return;
    const people = [...new Set(devices.map((device) => device.userId))].filter((userId) =>
      isForPerson(notification, userId),
    );
    await Promise.all(
      people.map((userId) =>
        this.#tellPerson(
          userId,
          devices.filter((device) => device.userId === userId),
          notification,
          again,
        ).catch(this.#deps.onError),
      ),
    );
  }

  async #tellPerson(
    userId: string,
    devices: PushDevice[],
    notification: FarmNotification,
    again: boolean,
  ): Promise<void> {
    const { kind, reason } = notification;
    // An announcement goes to everyone it names whatever they chose (spec 4.2.15).
    const announced = isHoldKind(kind) || isModeKind(kind);
    const user = await this.#deps.accounts.getUser(userId);
    const may = (name: string) => user?.permissions.includes(name) ?? false;
    if (!may('notifications.view') && !(isHoldKind(kind) && may('printers.operate'))) return;
    const [farm, mine, ahead] = await Promise.all([
      this.#deps.settings.farm(),
      this.#deps.settings.mine(userId),
      this.#deps.quiet.ahead([userId], 60_000),
    ]);
    const delivery = notificationDelivery(personRouting(PUSH_CHANNEL, farm, mine), notification);
    if (delivery === 'off') return;
    const now = this.#deps.clock.now();
    const quiet = ahead.get(userId)?.quiet;
    const sound =
      quiet === undefined
        ? 'day'
        : quietSound(
            {
              inStretch: quiet.stretches.some(({ from, to }) => from <= now && now < to),
              modes: quiet.modes,
              dangerRings: quiet.dangerRings,
            },
            { kind, reason, shelf: notification.shelf },
          );
    // It waits for the morning report, which goes to chats; the app lists it meanwhile.
    if (sound === 'report' && !announced) return;
    const silent =
      delivery === 'silent' ||
      sound === 'silent' ||
      sound === 'report' ||
      (!again && this.#rangAlready(userId, notification));
    if (!silent) this.#remember(userId, notification);
    const { language, timeZone } = await this.#deps.settings.effective(userId);
    await this.#show(
      devices,
      {
        type: 'show',
        tag: notification.id,
        ...wordsOf(language, notification, timeZone),
        path: pathOf(notification, may('printers.view')),
        silent,
        renotify: again && !silent,
        lang: language,
      },
      { ttlS: TTL_S, urgency: silent ? 'normal' : 'high', topic: topicOf(notification.id) },
      {
        shelf: notification.shelf ?? 'now',
        state: null,
        locationId: null,
        printerIds: notification.printerId === null ? [] : [notification.printerId],
        notificationIds: [notification.id],
      },
    );
  }

  /** Whether the person's devices rang about the same trouble within `NOW_JOIN_S` (spec 5). */
  #rangAlready(userId: string, notification: FarmNotification): boolean {
    if (notification.shelf !== 'now') return false;
    const since = this.#deps.clock.now().getTime() - NOW_JOIN_S * 1000;
    return (this.#rang.get(userId) ?? []).some(
      (rang) => rang.at > since && sameCause(rang.notification, notification),
    );
  }

  #remember(userId: string, notification: FarmNotification): void {
    const at = this.#deps.clock.now().getTime();
    const recent = (this.#rang.get(userId) ?? []).filter(
      (rang) => rang.at > at - NOW_JOIN_S * 1000,
    );
    this.#rang.set(userId, [...recent, { at, notification }]);
  }

  /** Shows a message on a person's devices and records it where the service took it. */
  async #show(
    devices: PushDevice[],
    message: ShowMessage,
    options: PushOptions,
    about: Pick<
      NewChannelMessage,
      'shelf' | 'state' | 'locationId' | 'printerIds' | 'notificationIds'
    >,
  ): Promise<void> {
    await Promise.all(
      devices.map(async (device) => {
        if ((await this.#send(device, message, options)) !== 'sent') return;
        await this.#deps.record.add({
          ...about,
          channel: PUSH_CHANNEL,
          address: device.id,
          chatKind: 'private',
          userId: device.userId,
          rang: !message.silent,
          ref: message.tag,
          sentAt: this.#deps.clock.now(),
        });
      }),
    );
  }

  /** Takes shown messages off their devices, one message to each device. */
  async #takeAway(
    shown: ChannelMessage[],
    say: (language: ShowMessage['lang'], tags: string[]) => CloseMessage,
  ): Promise<void> {
    if (shown.length === 0) return;
    const devices = new Map((await this.#deps.devices.all()).map((device) => [device.id, device]));
    const tags = new Map<string, Set<string>>();
    for (const { address, ref } of shown) {
      tags.set(address, (tags.get(address) ?? new Set()).add(ref));
    }
    await Promise.all(
      [...tags].map(async ([address, refs]) => {
        const device = devices.get(address);
        if (device !== undefined && !isApple(device.endpoint)) {
          const { language } = await this.#deps.settings.effective(device.userId);
          const message = { ...say(language, [...refs]), tags: [...refs] };
          const only = refs.size === 1 ? [...refs][0]?.replace(/^visit-/, '') : undefined;
          await this.#send(device, message, {
            ttlS: TTL_S,
            urgency: 'normal',
            // It takes the place of the notification itself on a device that has yet to get it.
            ...(only === undefined ? {} : { topic: topicOf(only) }),
          });
        }
        await this.#deps.record.markRemoved(
          PUSH_CHANNEL,
          address,
          [...refs],
          this.#deps.clock.now(),
        );
      }),
    );
  }

  /** Sends a message to a device, once more when it failed; a subscription that ended goes. */
  async #send(
    device: PushDevice,
    message: ShowMessage | CloseMessage,
    options: PushOptions,
  ): Promise<PushResult> {
    const keys = await this.#deps.keys.pair();
    const payload = JSON.stringify(message);
    let result = await this.#deps.send(keys, device, payload, options);
    if (result === 'failed' && !this.#stopped) {
      await this.#pause(RETRY_MS);
      // Its person may have signed out or been blocked while it waited.
      const kept = await this.#deps.devices.ofUser(device.userId);
      if (!kept.some((each) => each.id === device.id)) return 'gone';
      if (!this.#stopped) result = await this.#deps.send(keys, device, payload, options);
    }
    if (result === 'sent') await this.#deps.devices.markSent(device.id, this.#deps.clock.now());
    if (result === 'gone') await this.#deps.devices.remove(device.id);
    if (result === 'refused' || result === 'failed') {
      this.#deps.onError(new Error(`The push service ${result} a message for device ${device.id}`));
    }
    return result;
  }

  /** Waits, unless the notifier stops first. */
  async #pause(ms: number): Promise<void> {
    let end = () => {};
    const over = new Promise<void>((resolve) => {
      end = resolve;
    });
    const cancel = this.#deps.schedule.after(ms, end);
    this.#retries.add(end);
    await over;
    this.#retries.delete(end);
    cancel();
  }

  /** Does `step` after the work already under way for `key`, so a closing never passes its sending. */
  #next(key: string, step: () => Promise<void>): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    const work = (this.#work.get(key) ?? Promise.resolve()).then(step).catch(this.#deps.onError);
    this.#work.set(key, work);
    return work.finally(() => {
      if (this.#work.get(key) === work) this.#work.delete(key);
    });
  }
}

/** A push service's topic takes 32 characters: a UUID without its dashes. */
function topicOf(id: string): string {
  return id.replaceAll('-', '');
}
