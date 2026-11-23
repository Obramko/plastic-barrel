import {
  type Clock,
  type EngineValues,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type FreeMark,
  localDate,
  type Presence,
  type Settings,
  type Span,
  type VisitValues,
  valuesInForce,
  windowsOf,
  zoneOf,
} from '@plastic-barrel/core';
import type { AccountRepository, ScheduleRepository } from '@plastic-barrel/db';
import { presenceAndFreeAt, WORKED_WITHIN_MS } from './presence.ts';
import type { SettingsService } from './settings.ts';

const TAP = 'presence-inputs';
const HOUR_MS = 3_600_000;
/** How far ahead presence is expanded (the same 48 hours `GET /api/presence` shows by default). */
const PRESENCE_SPAN_MS = 48 * HOUR_MS;
/**
 * How far back the stored presence reaches for the reminders: a person's shift that ended within
 * their tolerance (at most four hours, `visitToleranceMin`) still counts as on shift.
 */
const PRESENCE_LOOKBACK_MS = 24 * HOUR_MS;
/** The stored presence window slides forward at least this often, even when nothing changed. */
export const MAX_AGE_MS = 15 * 60_000;

/** What takes a database read: presence, the people on it and the farm settings. */
export interface StoredPresence {
  builtAt: Date;
  /** The locations the presence was read for; a new one makes it stale. */
  locationIds: string[];
  presence: Presence[];
  /** The same stretches and those that ended up to a day before `builtAt`: for the reminders. */
  recentPresence: Presence[];
  /** The breaks that cut those stretches (scheduler spec 4.1b), as spans away: for the greeting. */
  recentBreaks: Presence[];
  /** The free time people said they have (scheduler spec 17.4); only the engine's input reads it. */
  free: FreeMark[];
  /** The people on the presence with their visit values, by user id. */
  people: Record<string, Partial<EngineValues> & { name: string }>;
  farm: Settings;
  /** Days a location avoids runouts on (H31), as local dates, by location id. */
  avoidRunoutsOn: Record<string, string[]>;
}

/** Visit values in seconds, from a person's or the farm's settings. */
export function visitValuesOf(settings: Settings): EngineValues {
  return {
    intervalS: settings.visitIntervalMin * 60,
    toleranceS: settings.visitToleranceMin * 60,
    idleAllowance: settings.visitIdleAllowance,
    clearMinS: settings.clearMinS,
    clearMaxS: settings.clearMaxS,
    spoolChangeMaxS: settings.spoolChangeMaxS,
    visitCostS: settings.visitCostMin * 60,
  };
}

/** What `PresenceInputs` reads the farm from. */
export interface PresenceInputsDeps {
  farm: Pick<FarmRuntime, 'locations'>;
  hooks: Pick<FarmHooks, 'presenceChanged'>;
  clock: Clock;
  settings: SettingsService;
  schedules: ScheduleRepository;
  accounts: AccountRepository;
}

/**
 * Presence at every location as the visits, the reminders, the greetings and farewells and the
 * shift resolver read it (rethink spec 15.3): the stretches from now on and those of the last day,
 * the breaks in them, the people on them with their visit values, and the farm settings. None of
 * it is the scheduler's.
 *
 * The read is kept until presence, a setting on any level or the set of locations changes, or a
 * quarter of an hour has passed. Presence reaches 48 hours ahead.
 */
export class PresenceInputs {
  readonly #deps: PresenceInputsDeps;
  #stored: Promise<StoredPresence> | null = null;
  /** Counts changes, so a read that started before one is not kept. */
  #generation = 0;
  readonly #listeners = new Set<() => void>();
  readonly #stopSettings: () => void;
  readonly #stopOverrides: () => void;

  constructor(deps: PresenceInputsDeps) {
    this.#deps = deps;
    deps.hooks.presenceChanged.tapPromise(TAP, async () => this.#changed());
    this.#stopSettings = deps.settings.onChange(() => this.#changed());
    // A value set on a location, a place, a model, a profile or a printer.
    this.#stopOverrides = deps.settings.onOverridesChange(() => this.#changed());
  }

  /** Stops listening to settings changes, the farm's and every level's. */
  close(): void {
    this.#stopSettings();
    this.#stopOverrides();
  }

  /**
   * Calls `listener` after presence or a setting changed and the stored read was dropped, so the
   * next read takes them again; returns a function that stops it.
   */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #changed(): void {
    this.#generation += 1;
    this.#stored = null;
    for (const listener of this.#listeners) listener();
  }

  /** The stored read as of `now`, read again when it is stale. */
  async read(now: Date): Promise<StoredPresence> {
    const locationIds = this.#deps.farm.locations().map((location) => location.id);
    if (this.#stored !== null) {
      const stored = await this.#stored;
      const age = now.getTime() - stored.builtAt.getTime();
      if (age >= 0 && age < MAX_AGE_MS && stored.locationIds.join() === locationIds.join()) {
        return stored;
      }
    }
    const generation = this.#generation;
    const reading = this.#load(now, locationIds);
    // A change made while this read was on its way makes it stale: answer it, but do not keep it.
    if (generation === this.#generation) this.#stored = reading;
    try {
      return await reading;
    } catch (error) {
      if (this.#stored === reading) this.#stored = null;
      throw error;
    }
  }

  async #load(now: Date, locationIds: string[]): Promise<StoredPresence> {
    const { farm: runtime, settings, schedules, accounts, clock } = this.#deps;
    await schedules.pruneChanges(new Date(now.getTime() - WORKED_WITHIN_MS));
    const farm = effectiveSettings(await settings.farm(), {});
    const presence: Presence[] = [];
    const recentPresence: Presence[] = [];
    const recentBreaks: Presence[] = [];
    const free: FreeMark[] = [];
    const names = new Map<string, string>();
    const avoidRunoutsOn: Record<string, string[]> = {};
    for (const location of runtime.locations().filter((l) => locationIds.includes(l.id))) {
      const zone = zoneOf(location, farm.timeZone);
      const exceptions = await schedules.exceptions(
        location.id,
        localDate(new Date(now.getTime() - PRESENCE_LOOKBACK_MS), zone),
        localDate(new Date(now.getTime() + PRESENCE_SPAN_MS), zone),
      );
      avoidRunoutsOn[location.id] = exceptions
        .filter((exception) => exception.userId === null && exception.avoidRunouts)
        .map((exception) => exception.date);
      const {
        stretches,
        breaks,
        free: marks,
      } = await presenceAndFreeAt(
        { accounts, schedules, settings, clock },
        location,
        new Date(now.getTime() - PRESENCE_LOOKBACK_MS),
        new Date(now.getTime() + PRESENCE_SPAN_MS),
      );
      free.push(...marks);
      for (const away of breaks) {
        recentBreaks.push({
          locationId: location.id,
          userId: away.userId,
          from: away.from,
          to: away.to,
        });
      }
      for (const stretch of stretches) {
        const one: Presence = {
          locationId: location.id,
          userId: stretch.userId,
          from: stretch.from,
          to: stretch.to,
          ...(stretch.latestEnd === undefined ? {} : { latestEnd: stretch.latestEnd }),
        };
        recentPresence.push(one);
        if (stretch.to <= now) continue;
        presence.push(one);
        if (stretch.userId !== null && stretch.username !== null) {
          names.set(stretch.userId, stretch.username);
        }
      }
    }
    const people: StoredPresence['people'] = {};
    for (const [userId, name] of names) {
      people[userId] = { name, ...visitValuesOf(await settings.effective(userId)) };
    }
    return {
      builtAt: now,
      locationIds,
      presence,
      recentPresence,
      recentBreaks,
      free,
      people,
      farm,
      avoidRunoutsOn,
    };
  }

  /**
   * Presence at every location for the reminders: the stretches from now on and those that ended
   * up to a day ago, so a person whose shift ended within their tolerance is still found. A
   * location without presence data has none (H5); the staffed hours are stretches of nobody.
   */
  async recentPresence(): Promise<Presence[]> {
    return (await this.read(this.#deps.clock.now())).recentPresence;
  }

  /**
   * The breaks (scheduler spec 4.1b) of the stretches `recentPresence` gives: the spans a person
   * is away and comes back, so a stretch after one is known as the same day's work going on.
   */
  async recentBreaks(): Promise<Presence[]> {
    return (await this.read(this.#deps.clock.now())).recentBreaks;
  }

  /**
   * What the next visit of a location knows of presence (ADR 0017): the stretches from
   * `now` on as windows, null without presence data, and the values of the people on shift at
   * `now`, the farm's when nobody is.
   */
  async presenceFor(
    locationId: string,
    now: Date,
  ): Promise<{ windows: Span[] | null; inForce: VisitValues }> {
    const { presence: stored, people, farm } = await this.read(now);
    const presence = stored.filter((p) => p.locationId === locationId && p.to > now);
    return {
      windows: presence.length === 0 ? null : windowsOf(presence),
      inForce: valuesInForce({ presence, farmValues: visitValuesOf(farm), people }, now),
    };
  }
}
