import {
  type Clock,
  type Interval,
  type QuietHours,
  type QuietModes,
  type QuietWindow,
  quietAt,
  quietStretches,
  type ReportChannels,
  type ReportKind,
  reportMoments,
  untilMorning,
} from '@plastic-barrel/core';
import type { QuietHoursRepository, StoredQuietHours } from '@plastic-barrel/db';
import type { SettingsService } from './settings.ts';

const DAY_MS = 86_400_000;
/** How long after its time a report still goes out, for a channel that was away. */
export const REPORT_LATE_MS = 2 * 3_600_000;

/** A chat's quiet hours as a channel extension needs them (release spec 5.5). */
export interface LinkQuietValue {
  /** The quiet stretches that reach into the time ahead. */
  stretches: Interval[];
  dangerRings: boolean;
  modes: QuietModes;
  /** The reports of the chat due from `REPORT_LATE_MS` ago to the end of the time ahead. */
  reports: Array<{ kind: ReportKind; at: Date; from: Date; to: Date }>;
}

/**
 * A chat's quiet hours over the next `aheadMs` from `now`: its stretches, the danger switch, the
 * modes and the reports of `kinds` due, each with the stretch it opens or closes.
 */
export function linkQuiet(
  hours: QuietHours & { modes: QuietModes },
  kinds: readonly ReportKind[],
  zone: string,
  now: Date,
  aheadMs: number,
): LinkQuietValue {
  const end = new Date(now.getTime() + aheadMs);
  return {
    stretches: quietStretches(hours, zone, now, end),
    dangerRings: hours.dangerRings,
    modes: hours.modes,
    reports:
      kinds.length === 0
        ? []
        : reportMoments(
            hours.weekly,
            zone,
            new Date(now.getTime() - REPORT_LATE_MS),
            end,
            kinds,
          ).map((moment) => ({ kind: moment.kind, at: moment.at, ...moment.stretch })),
  };
}
/** How far ahead "do not disturb" may reach. */
export const QUIET_UNTIL_MAX_MS = 7 * DAY_MS;

/** A person's quiet hours with what they mean now (spec 4.8.3a). */
export interface QuietState {
  weekly: QuietWindow[];
  /** The one-off "do not disturb" end; null when there is none or it has passed. */
  until: Date | null;
  dangerRings: boolean;
  /** What each shelf does inside quiet hours. */
  modes: QuietModes;
  /** The channels that get each report. */
  reports: ReportChannels;
  /** The time zone the windows are read in: the person's own. */
  timeZone: string;
  /** When the quiet stretch in force ends; null when the person is not quiet now. */
  quietUntil: Date | null;
  /** The next quiet stretch to begin within a week; null for none. */
  next: Interval | null;
}

/** What "do not disturb" is set to: a time, until morning, or off (null). */
export type QuietUntilChoice = { until: Date | null } | { morning: true };

/**
 * Works out people's quiet hours in their own time zones: whether a person is quiet at a moment, the
 * stretches ahead for a channel extension, and the one-off "do not disturb". Whatever needs to know
 * whether a person may be rung, such as the turn of a visit call, asks here.
 */
export class QuietHoursService {
  readonly #repository: QuietHoursRepository;
  readonly #settings: SettingsService;
  readonly #clock: Clock;

  constructor(deps: { repository: QuietHoursRepository; settings: SettingsService; clock: Clock }) {
    this.#repository = deps.repository;
    this.#settings = deps.settings;
    this.#clock = deps.clock;
  }

  /** The person's quiet hours and what they mean now. */
  async state(userId: string): Promise<QuietState> {
    const now = this.#clock.now();
    const [hours, zone] = await Promise.all([this.#repository.get(userId), this.#zone(userId)]);
    const inForce = quietAt(hours, zone, now);
    const later = quietStretches(hours, zone, now, new Date(now.getTime() + 7 * DAY_MS)).find(
      (stretch) => stretch.from > now,
    );
    return {
      weekly: hours.weekly,
      until: hours.until !== null && hours.until > now ? hours.until : null,
      dangerRings: hours.dangerRings,
      modes: hours.modes,
      reports: hours.reports,
      timeZone: zone,
      quietUntil: inForce?.to ?? null,
      next: later ?? null,
    };
  }

  /** The quiet stretch the person is in at `at`, or null when they may be rung. */
  async quietAt(userId: string, at: Date): Promise<Interval | null> {
    const [hours, zone] = await Promise.all([this.#repository.get(userId), this.#zone(userId)]);
    return quietAt(hours, zone, at);
  }

  /**
   * Each person's quiet hours as their chats need them over the next `aheadMs` (`linkQuiet`), by
   * user id, with the channels their reports go to.
   */
  async ahead(
    userIds: readonly string[],
    aheadMs: number,
  ): Promise<
    Map<string, { quiet: Omit<LinkQuietValue, 'reports'>; hours: StoredQuietHours; zone: string }>
  > {
    const now = this.#clock.now();
    const all = await this.#repository.forUsers(userIds);
    const found = new Map<
      string,
      { quiet: Omit<LinkQuietValue, 'reports'>; hours: StoredQuietHours; zone: string }
    >();
    for (const [userId, hours] of all) {
      const zone = await this.#zone(userId);
      const { reports: _none, ...quiet } = linkQuiet(hours, [], zone, now, aheadMs);
      found.set(userId, { quiet, hours, zone });
    }
    return found;
  }

  async setWeek(
    userId: string,
    weekly: QuietWindow[],
    dangerRings: boolean,
    extra: { modes?: QuietModes; reports?: ReportChannels } = {},
  ): Promise<QuietState> {
    await this.#repository.setWeek(userId, weekly, dangerRings, this.#clock.now(), extra);
    return this.state(userId);
  }

  /**
   * Sets "do not disturb". Refuses (null) a time that is not ahead of now or lies more than a week
   * ahead.
   */
  async setUntil(userId: string, choice: QuietUntilChoice): Promise<QuietState | null> {
    const now = this.#clock.now();
    let until: Date | null;
    if ('morning' in choice) {
      const hours: QuietHours = await this.#repository.get(userId);
      until = untilMorning(hours, await this.#zone(userId), now);
    } else {
      until = choice.until;
      if (
        until !== null &&
        (until <= now || until.getTime() - now.getTime() > QUIET_UNTIL_MAX_MS)
      ) {
        return null;
      }
    }
    await this.#repository.setUntil(userId, until, now);
    return this.state(userId);
  }

  async #zone(userId: string): Promise<string> {
    return (await this.#settings.effective(userId)).timeZone;
  }
}
