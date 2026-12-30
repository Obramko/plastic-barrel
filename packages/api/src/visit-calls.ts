import {
  type Clock,
  callAt,
  type FarmAction,
  type FarmHooks,
  firstWave,
  type OnMyWay,
  type VisitPlan,
} from '@plastic-barrel/core';
import type { ChannelMessage, ChannelPress } from '@plastic-barrel/db';

/** How long a finished visit stays in the feed, so channels can say it is done. */
const KEEP_DONE_MS = 2 * 3_600_000;
/** How far back a restart looks for the call it was in. */
const RESTORE_MS = 12 * 3_600_000;
/** Messages sent this close to the first of a call belong to its first wave. */
const SAME_WAVE_MS = 60_000;
/**
 * How long after a visit is done its record is read again: the farm may record a spool replacement
 * a moment after the print it ran out on resumed.
 */
const LATE_ACTION_MS = 2 * 60_000;
/** How long the message of a pause gets to reach the chats before a call asks whom it rang. */
const PAUSE_TOLD_MS = 10_000;
/** How often every location is looked at, by default. */
const DEFAULT_CHECK_MS = 30_000;

/** The values a location's call follows, those in force there (plan R9). */
export interface CallValues {
  gatherS: number;
  intervalS: number;
  idleAllowance: number;
  /** `visitCallTurnMin` in seconds. */
  turnS: number;
  /** `visitNextNearMin` in seconds. */
  nearS: number;
}

/** One visit's call at a location (notifications design 5.1 to 5.5, plan R11). */
export interface VisitCall {
  /** Stable while the call lasts: the location and when it was called. */
  id: string;
  locationId: string;
  calledAt: Date;
  /** The printers of the visit, in the order they joined; a printer ready after the call joins it. */
  printerIds: string[];
  /** Who was called and when, in turn; the first wave is the call itself. */
  waves: Array<{ at: Date; userIds: string[] }>;
  /** Who said "Not going" to this visit; they are not called again for it. */
  declined: string[];
  /** Everyone on site declined it (plan R11). */
  nobodyGoing: boolean;
  /** When none of its printers waited any more; null while it lasts. */
  doneAt: Date | null;
  /** What the visit did, from the farm's record; all zero while it lasts. */
  outcome: VisitOutcome;
  /**
   * Who the pauses this call is about had rung when it was made: a pause rings by itself, so the
   * call is no news to them. Nobody when another printer waits too, and in the call a person asked
   * for by putting the visit off.
   */
  heard: Heard;
}

/** The people, and the group chats as `channel/address`, that messages rang for. */
export interface Heard {
  userIds: string[];
  groups: string[];
}

const NOBODY: Heard = { userIds: [], groups: [] };

/** The open notification of a print that is paused. */
export interface OpenPause {
  id: string;
  printerId: string | null;
  createdAt: Date;
}

/**
 * What a visit did, counted in printers, for "Visit done at 11:06: 2 printers cleared, 1 spool
 * replaced". A printer counts once for each kind of action recorded on it during the visit; one
 * with none whose print runs again counts as resumed. A printer that stopped waiting any other way
 * counts nowhere, so the visit never claims what nobody did.
 */
export interface VisitOutcome {
  cleared: number;
  spoolsReplaced: number;
  checked: number;
  resumed: number;
}

const NOTHING: VisitOutcome = { cleared: 0, spoolsReplaced: 0, checked: 0, resumed: 0 };

export interface VisitCallsDeps {
  clock: Clock;
  locations: () => string[];
  /** The location's visit plan and the values in force there. */
  plan: (locationId: string, now: Date) => Promise<{ plan: VisitPlan; values: CallValues }>;
  /** The printers of the location that wait for a person now. */
  waiting: (locationId: string, now: Date) => Promise<string[]>;
  lastVisitAt: (locationId: string) => Date | null;
  onMyWay: (locationId: string) => OnMyWay | null;
  onSite: (locationId: string, at: Date) => Promise<string[]>;
  /** The location's actions since the start of its own day. */
  actionsToday: (locationId: string, now: Date) => Promise<FarmAction[]>;
  /** The location's actions since `from`. */
  actionsSince: (locationId: string, from: Date) => Promise<FarmAction[]>;
  /** Whether the printer's print runs now. */
  printing: (printerId: string) => boolean;
  /** Whether the person is in quiet hours now. */
  quiet: (userId: string, at: Date) => Promise<boolean>;
  /** What channels sent and what people pressed since `from`, to rebuild the calls after a restart. */
  history?: (from: Date) => Promise<{ messages: ChannelMessage[]; presses: ChannelPress[] }>;
  /** The open notifications of paused prints. */
  openPauses: () => Promise<OpenPause[]>;
  /** Ends a postponed answer whose time has come: its person is called again. */
  cancelPostponed: (way: OnMyWay) => Promise<void>;
  /**
   * The call has nothing left: none of its printers waits. Whoever is on the way came or is not
   * needed now (`FarmRuntime.visitDone`).
   */
  visitDone: (locationId: string) => Promise<void>;
  /** Everyone on site declined the call: tell the dispatchers (plan R11). */
  declinedByAll: (call: VisitCall) => Promise<void>;
  onError: (error: unknown) => void;
  /** Hears that every location was looked at, so whoever tells people of calls can follow them. */
  afterPass?: () => void;
  checkMs?: number;
}

/**
 * The call of each location's next visit (notifications design 5.2 to 5.5, plan R9 to R11). A
 * visit calls once a first group of its printers is ready (`callAt`); it calls the person on site
 * who acted there last today, or everyone on site, and everyone else on site after
 * `visitCallTurnMin` or at once when the first wave declined or is in quiet hours. An answer ends
 * the turn; everyone on site declining ends it as "nobody is going". A postponed answer calls its
 * person again at the next visit's time. A call about nothing but prints whose pause already rang
 * a person is `heard` by them and needs no sound. The call is done when none of its printers waits
 * any more. Calls are kept in memory and rebuilt after a restart from the record of what channels sent
 * and what people pressed.
 */
export class VisitCalls {
  readonly #deps: VisitCallsDeps;
  readonly #calls = new Map<string, VisitCall>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(deps: VisitCallsDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#timer = setInterval(() => void this.refresh(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** The location's call, live or done within the last two hours; null without one. */
  current(locationId: string): VisitCall | null {
    return this.#calls.get(locationId) ?? null;
  }

  /**
   * Whether the call rings the person now: they were called in a wave, did not decline and are not
   * in quiet hours. Quiet hours are judged when the wave was called.
   */
  rings(call: VisitCall | null, userId: string): boolean {
    if (call === null || call.declined.includes(userId)) return false;
    return call.waves.some(
      (wave) => wave.userIds.includes(userId) && !this.#silenced(call, userId),
    );
  }

  /** Whether the person was called at all, rung or not. */
  called(call: VisitCall | null, userId: string): boolean {
    return call?.waves.some((wave) => wave.userIds.includes(userId)) ?? false;
  }

  /** Whether a pause the call is about already rang the person, so the call needs no sound. */
  heard(call: VisitCall | null, userId: string): boolean {
    return call?.heard.userIds.includes(userId) ?? false;
  }

  /** The same for a group chat. */
  heardInGroup(call: VisitCall | null, channel: string, address: string): boolean {
    return call?.heard.groups.includes(`${channel}/${address}`) ?? false;
  }

  /**
   * The people who answered the visit the printer is in: whoever is on the way to the location or
   * goes later, and those who said "Not going" to a live call the printer is part of.
   */
  answered(locationId: string, printerId: string): string[] {
    const call = this.#calls.get(locationId);
    const declined =
      call !== undefined && call.doneAt === null && call.printerIds.includes(printerId)
        ? call.declined
        : [];
    const going = this.#deps.onMyWay(locationId)?.userId ?? null;
    return unique([...declined, ...(going === null ? [] : [going])]);
  }

  readonly #quietWhenCalled = new Map<string, Set<string>>();

  #silenced(call: VisitCall, userId: string): boolean {
    return this.#quietWhenCalled.get(call.id)?.has(userId) ?? false;
  }

  /** Looks at every location now, one pass at a time; a call during a pass runs one more. */
  refresh(): Promise<void> {
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          for (const locationId of this.#deps.locations()) {
            await this.#refresh(locationId).catch((error: unknown) => this.#deps.onError(error));
          }
          this.#deps.afterPass?.();
        } while (this.#again);
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  /**
   * A person said "Not going" to the location's call (plan R11): they are not called again for it,
   * the next wave is called at once when the whole current wave declined, and when everyone on site
   * declined, nobody is going. False when there is no live call.
   */
  async decline(locationId: string, userId: string): Promise<boolean> {
    const call = this.#calls.get(locationId);
    if (call === undefined || call.doneAt !== null) return false;
    if (!call.declined.includes(userId)) call.declined.push(userId);
    await this.#turn(call, this.#deps.clock.now());
    return true;
  }

  /** Rebuilds the calls from the record after a restart (plan R11). */
  async restore(): Promise<void> {
    if (this.#deps.history === undefined) return;
    const now = this.#deps.clock.now();
    const { messages, presses } = await this.#deps.history(new Date(now.getTime() - RESTORE_MS));
    const locationOf = new Map(messages.map((message) => [message.id, message.locationId]));
    for (const locationId of this.#deps.locations()) {
      const calls = messages
        .filter(
          (message) =>
            message.locationId === locationId &&
            message.state === 'time_to_go' &&
            message.shelf === 'visit',
        )
        .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
      const waiting = new Set(await this.#deps.waiting(locationId, now));
      // The call that still has a printer waiting: its first message is the call.
      const live = calls.filter((message) => message.printerIds.some((id) => waiting.has(id)));
      const first = live[0];
      if (first === undefined) continue;
      const calledAt = first.sentAt;
      const printerIds = unique(live.flatMap((message) => message.printerIds));
      const pauses = await this.#pausesOf(printerIds.filter((id) => waiting.has(id)));
      const heard = await this.#heardOf(pauses);
      // A call its person had heard of came without a sound, and is their call all the same.
      const told = live.filter(
        (message) =>
          message.userId !== null && (message.rang || heard.userIds.includes(message.userId)),
      );
      const firstWave = told.filter(
        (message) => message.sentAt.getTime() - calledAt.getTime() < SAME_WAVE_MS,
      );
      const later = told.filter((message) => !firstWave.includes(message));
      const waves = [
        { at: calledAt, userIds: unique(firstWave.map((message) => message.userId as string)) },
      ];
      const secondAt = later[0]?.sentAt;
      if (secondAt !== undefined) {
        waves.push({ at: secondAt, userIds: unique(later.map((m) => m.userId as string)) });
      }
      const declined = unique(
        presses
          .filter(
            (press) =>
              press.action === 'decline' &&
              press.userId !== null &&
              press.at >= calledAt &&
              // The button may have been under the visit message of another location.
              (locationOf.get(press.messageId ?? '') ?? locationId) === locationId,
          )
          .map((press) => press.userId as string),
      );
      this.#calls.set(locationId, {
        id: `${locationId}@${calledAt.toISOString()}`,
        locationId,
        calledAt,
        printerIds,
        waves,
        declined,
        nobodyGoing: false,
        doneAt: null,
        outcome: NOTHING,
        heard,
      });
    }
  }

  async #refresh(locationId: string): Promise<void> {
    const now = this.#deps.clock.now();
    let call = this.#calls.get(locationId);
    if (call?.doneAt != null && now.getTime() - call.doneAt.getTime() > KEEP_DONE_MS) {
      this.#calls.delete(locationId);
      this.#quietWhenCalled.delete(call.id);
      this.#settling.delete(call.id);
      call = undefined;
    }
    if (call !== undefined) await this.#settleLate(call, now);
    const waiting = await this.#deps.waiting(locationId, now);
    const way = this.#deps.onMyWay(locationId);
    // A postponed answer whose time has come calls its person again, with every printer (5.3).
    if (
      way?.kind === 'postponed' &&
      way.callAt != null &&
      way.callAt <= now &&
      way.userId !== null
    ) {
      await this.#deps.cancelPostponed(way);
      const printerIds = unique([...(call?.doneAt === null ? call.printerIds : []), ...waiting]);
      if (printerIds.length > 0) {
        await this.#open(locationId, now, printerIds, [way.userId], NOBODY);
        return;
      }
    }
    if (call !== undefined && call.doneAt === null) {
      for (const id of waiting) if (!call.printerIds.includes(id)) call.printerIds.push(id);
      const still = call.printerIds.filter((id) => waiting.includes(id));
      if (still.length === 0) {
        const last = this.#deps.lastVisitAt(locationId);
        call.doneAt = last !== null && last >= call.calledAt ? last : now;
        const running = call.printerIds.filter((id) => this.#deps.printing(id));
        this.#settling.set(call.id, { until: now.getTime() + LATE_ACTION_MS, running });
        await this.#settle(call);
        await this.#deps.visitDone(locationId);
        return;
      }
      if (way === null) await this.#turn(call, now);
      return;
    }
    if (way?.kind === 'postponed') return;
    const { plan, values } = await this.#deps.plan(locationId, now);
    const due = callAt(plan, {
      gatherS: values.gatherS,
      intervalS: values.intervalS,
      idleAllowance: values.idleAllowance,
      lastVisitAt: this.#deps.lastVisitAt(locationId),
    });
    if (due === null || due > now) return;
    const ready = (plan.next?.printers ?? [])
      .filter((entry) => entry.readyAt <= now)
      .map((entry) => entry.printer.id);
    const printerIds = unique([...ready, ...waiting]);
    if (printerIds.length === 0) return;
    const pauses = await this.#pausesOf(printerIds);
    // The next pass calls: by then the record says whom the pause rang.
    if (pauses.some((pause) => now.getTime() - pause.createdAt.getTime() < PAUSE_TOLD_MS)) return;
    const onSite = await this.#deps.onSite(locationId, now);
    const first = firstWave(onSite, await this.#deps.actionsToday(locationId, now));
    await this.#open(locationId, now, printerIds, first, await this.#heardOf(pauses));
  }

  /** The open pauses the printers wait for a person with; none when one of them waits otherwise. */
  async #pausesOf(printerIds: string[]): Promise<OpenPause[]> {
    const open = await this.#deps.openPauses();
    const pauses = printerIds.map((id) => open.find((pause) => pause.printerId === id));
    return pauses.every((pause) => pause !== undefined) ? pauses : [];
  }

  /**
   * Who the messages of these pauses rang for. One is enough: a pause that follows another within
   * a minute joins its message, and the record names only the first.
   */
  async #heardOf(pauses: OpenPause[]): Promise<Heard> {
    if (pauses.length === 0 || this.#deps.history === undefined) return NOBODY;
    const ids = pauses.map((pause) => pause.id);
    const since = Math.min(...pauses.map((pause) => pause.createdAt.getTime()));
    const { messages } = await this.#deps.history(new Date(since));
    const rang = messages.filter(
      (message) => message.rang && message.notificationIds.some((id) => ids.includes(id)),
    );
    return {
      userIds: unique(
        rang.flatMap(({ chatKind, userId }) =>
          chatKind === 'private' && userId !== null ? [userId] : [],
        ),
      ),
      groups: unique(
        rang.flatMap(({ chatKind, channel, address }) =>
          chatKind === 'group' ? [`${channel}/${address}`] : [],
        ),
      ),
    };
  }

  /**
   * Done calls whose record is still read, by call id, with the printers whose print ran when the
   * call was done.
   */
  readonly #settling = new Map<string, { until: number; running: string[] }>();

  /** Reads a done call's record again while an action may still land late. */
  async #settleLate(call: VisitCall, now: Date): Promise<void> {
    const settling = this.#settling.get(call.id);
    if (call.doneAt === null || settling === undefined) return;
    await this.#settle(call);
    if (now.getTime() >= settling.until) this.#settling.delete(call.id);
  }

  /** Counts what the visit did from the actions recorded on its printers since the call. */
  async #settle(call: VisitCall): Promise<void> {
    const settling = this.#settling.get(call.id);
    const until = settling?.until ?? Number.POSITIVE_INFINITY;
    const actions = (await this.#deps.actionsSince(call.locationId, call.calledAt)).filter(
      (action) =>
        action.printerId !== null &&
        call.printerIds.includes(action.printerId) &&
        action.at.getTime() <= until,
    );
    const did = (kind: FarmAction['kind']) =>
      new Set(actions.filter((action) => action.kind === kind).map((action) => action.printerId));
    const acted = new Set(actions.map((action) => action.printerId));
    call.outcome = {
      cleared: did('plate_cleared').size,
      spoolsReplaced: did('spool_replaced').size,
      checked: did('check_confirmed').size,
      resumed: (settling?.running ?? []).filter((id) => !acted.has(id)).length,
    };
  }

  /** Starts a call with its first wave; a wave all in quiet hours passes the turn on at once. */
  async #open(
    locationId: string,
    now: Date,
    printerIds: string[],
    first: string[],
    heard: Heard,
  ): Promise<void> {
    const before = this.#calls.get(locationId);
    if (before !== undefined) this.#settling.delete(before.id);
    const call: VisitCall = {
      id: `${locationId}@${now.toISOString()}`,
      locationId,
      calledAt: now,
      printerIds,
      waves: [],
      declined: [],
      nobodyGoing: false,
      doneAt: null,
      outcome: NOTHING,
      heard,
    };
    this.#calls.set(locationId, call);
    await this.#wave(call, now, first);
    if (this.#deps.onMyWay(locationId) === null) await this.#turn(call, now);
  }

  async #wave(call: VisitCall, now: Date, userIds: string[]): Promise<void> {
    const quiet = this.#quietWhenCalled.get(call.id) ?? new Set<string>();
    for (const userId of userIds) {
      if (await this.#deps.quiet(userId, now)) quiet.add(userId);
    }
    this.#quietWhenCalled.set(call.id, quiet);
    call.waves.push({ at: now, userIds });
  }

  /**
   * Moves the turn on (5.4): everyone else on site once `turnS` passed after the last wave, or at
   * once when every person of it declined or is in quiet hours; nobody is going once everyone on
   * site declined.
   */
  async #turn(call: VisitCall, now: Date): Promise<void> {
    if (call.nobodyGoing || this.#deps.onMyWay(call.locationId) !== null) return;
    const onSite = await this.#deps.onSite(call.locationId, now);
    const calledSoFar = new Set(call.waves.flatMap((wave) => wave.userIds));
    const others = onSite.filter((userId) => !calledSoFar.has(userId));
    const last = call.waves.at(-1);
    if (last !== undefined && others.length > 0) {
      const { values } = await this.#deps.plan(call.locationId, now);
      const passed = now.getTime() - last.at.getTime() >= values.turnS * 1000;
      const silent = last.userIds.every(
        (userId) => call.declined.includes(userId) || this.#silenced(call, userId),
      );
      if (passed || silent) await this.#wave(call, now, others);
    }
    if (onSite.length > 0 && onSite.every((userId) => call.declined.includes(userId))) {
      call.nobodyGoing = true;
      await this.#deps.declinedByAll(call);
    }
  }
}

/**
 * Refreshes the calls whenever someone's "on my way" changes, without waiting for the pass. The
 * farm tells its listeners from inside its queue of changes, and a pass can make a change of its
 * own (`cancelPostponed`, `visitDone`) that waits in that queue: a listener that waited for the pass
 * would hold both until the hook's timeout, and keep the person who answered waiting as long.
 * `refresh` runs one pass at a time and runs one more after a change during a pass, so the last
 * pass sees the latest answer.
 */
export function refreshOnMyWayChanges(
  hooks: Pick<FarmHooks, 'onMyWayChanged'>,
  calls: VisitCalls,
  onError: (error: unknown) => void,
): void {
  hooks.onMyWayChanged.tapPromise('visit-calls', async () => {
    calls.refresh().catch(onError);
  });
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}
