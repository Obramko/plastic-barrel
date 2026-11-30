import type { Clock } from '@plastic-barrel/core';
import {
  effectiveSettings,
  type KioskOwnSettings,
  type PrinterSettings,
  type SettingContext,
  type SettingKey,
  type Settings,
  type SettingValues,
  type UserSettings,
} from '@plastic-barrel/core';
import type {
  OverrideLevel,
  PrinterSettingChanges,
  SettingsRepository,
  UserSettingChanges,
} from '@plastic-barrel/db';

/** Who a settings change affects: one person, or everyone when the farm value changed. */
export type SettingsChange = { userId: string } | { userId: null };

/**
 * Settings as the server uses them. The server is the only writer, so it keeps both layers in memory
 * after the first read: computing a visit for every client on every printer update needs no query.
 */
export class SettingsService {
  readonly #repository: SettingsRepository;
  readonly #clock: Clock;
  #farm: Partial<Settings> | null = null;
  readonly #users = new Map<string, Partial<UserSettings & KioskOwnSettings>>();
  /** Counts changes, so a read that started before one is not cached. */
  #farmGeneration = 0;
  #usersGeneration = 0;
  readonly #listeners = new Set<(change: SettingsChange) => void>();
  readonly #overrideListeners = new Set<() => void>();
  readonly #fromEnvironment: Partial<Settings>;

  /**
   * `fromEnvironment` holds the farm values the server's environment sets, such as the public
   * address from `PB_WEB_URL`. They win over what is stored, and the settings routes refuse to
   * change them.
   */
  constructor(
    repository: SettingsRepository,
    clock: Clock,
    fromEnvironment: Partial<Settings> = {},
  ) {
    this.#repository = repository;
    this.#clock = clock;
    this.#fromEnvironment = fromEnvironment;
  }

  /** The farm settings whose value comes from the server's environment. */
  fromEnvironment(): SettingKey[] {
    return Object.keys(this.#fromEnvironment) as SettingKey[];
  }

  async farm(): Promise<Partial<Settings>> {
    if (this.#farm !== null) return this.#farm;
    const generation = this.#farmGeneration;
    const stored = { ...(await this.#repository.farm()), ...this.#fromEnvironment };
    // A change made while this read was on its way makes it stale: answer it, but do not keep it.
    if (generation === this.#farmGeneration) this.#farm = stored;
    return stored;
  }

  async mine(userId: string): Promise<Partial<UserSettings & KioskOwnSettings>> {
    const cached = this.#users.get(userId);
    if (cached !== undefined) return cached;
    const generation = this.#usersGeneration;
    const stored = await this.#repository.user(userId);
    if (generation === this.#usersGeneration) this.#users.set(userId, stored);
    return stored;
  }

  async effective(userId: string): Promise<Settings> {
    return effectiveSettings(await this.farm(), await this.mine(userId));
  }

  async setFarm(changes: Partial<Settings>): Promise<void> {
    await this.#repository.setFarm(changes, this.#clock.now());
    this.#farmGeneration += 1;
    this.#farm = null;
    this.#emit({ userId: null });
  }

  async setMine(userId: string, changes: UserSettingChanges): Promise<void> {
    await this.#repository.setUser(userId, changes);
    this.#usersGeneration += 1;
    this.#users.delete(userId);
    this.#emit({ userId });
  }

  /**
   * A printer model's or a printer's own values (ADR 0013). Not cached: the farm runtime keeps
   * what printers use, and the routes that change them refresh it.
   */
  overrides(level: OverrideLevel, targetId: string): Promise<Partial<PrinterSettings>> {
    return this.#repository.overrides(level, targetId);
  }

  /** Every stored value a context reaches, for `resolveSetting`. Not cached, like `overrides`. */
  valuesFor(context: SettingContext): Promise<SettingValues> {
    return this.#repository.valuesFor(context);
  }

  /** What `valuesFor` gives for each of `contexts`, in their order, from one read of the database. */
  valuesForMany(contexts: readonly SettingContext[]): Promise<SettingValues[]> {
    return this.#repository.valuesForMany(contexts);
  }

  async setOverrides(
    level: OverrideLevel,
    targetId: string,
    changes: PrinterSettingChanges,
  ): Promise<void> {
    await this.#repository.setOverrides(level, targetId, changes, this.#clock.now());
    this.overridesChanged();
  }

  /**
   * Tells the listeners that a level's own values changed. Whoever fills values in outside
   * `setOverrides`, as an import or a first file does for a profile, calls it after the write.
   */
  overridesChanged(): void {
    for (const listener of this.#overrideListeners) listener();
  }

  /**
   * Calls `listener` after a model's, a profile's or a printer's own values changed; returns a
   * function that stops it.
   */
  onOverridesChange(listener: () => void): () => void {
    this.#overrideListeners.add(listener);
    return () => this.#overrideListeners.delete(listener);
  }

  /** Calls `listener` after every change; returns a function that stops it. */
  onChange(listener: (change: SettingsChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(change: SettingsChange): void {
    for (const listener of this.#listeners) listener(change);
  }
}
