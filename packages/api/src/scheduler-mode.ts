import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type SchedulerModeSetting,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  RecordedSchedulerMode,
  SchedulerModeChange,
  SchedulerModeChangeRepository,
} from '@plastic-barrel/db';
import type { SettingsService } from './settings.ts';

/** The scheduler's mode and who set it last (scheduler switch spec 5.3, 10.2). */
export interface SchedulerModeState {
  mode: SchedulerModeSetting;
  /** When the latest recorded change happened; null before the first. */
  changedAt: Date | null;
  /** Who made it, by username at the time; null before the first. */
  changedBy: string | null;
}

/** The person behind a change. */
export interface ModeActor {
  userId: string;
  username: string;
}

export interface SchedulerModeDeps {
  settings: Pick<SettingsService, 'farm' | 'setFarm'>;
  changes: Pick<SchedulerModeChangeRepository, 'record' | 'latest' | 'list'>;
  farm: Pick<FarmRuntime, 'announce'>;
  accounts: Pick<AccountRepository, 'listUsers'>;
  clock: Clock;
  onError: (error: unknown) => void;
}

/**
 * The scheduler switch (scheduler switch spec, rethink spec 11.4): sets the farm setting
 * `schedulerMode`, which holds `off` alone until a scheduler returns, and records and announces every
 * change of it, from the switch or the settings.
 */
export class SchedulerModeSwitch {
  readonly #deps: SchedulerModeDeps;
  readonly #listeners = new Set<(state: SchedulerModeState) => void>();

  constructor(deps: SchedulerModeDeps) {
    this.#deps = deps;
  }

  async mode(): Promise<SchedulerModeSetting> {
    return effectiveSettings(await this.#deps.settings.farm(), {}).schedulerMode;
  }

  async state(): Promise<SchedulerModeState> {
    const [mode, latest] = await Promise.all([this.mode(), this.#deps.changes.latest()]);
    return { mode, changedAt: latest?.at ?? null, changedBy: latest?.by ?? null };
  }

  /** The recorded changes, newest first. */
  changes(limit: number): Promise<SchedulerModeChange[]> {
    return this.#deps.changes.list(limit);
  }

  /** Hears every recorded change, with the state after it. */
  onChange(listener: (state: SchedulerModeState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Switches to a mode. The mode already in force changes nothing (scheduler switch spec 3.4). */
  async switchTo(to: SchedulerModeSetting, by: ModeActor): Promise<SchedulerModeState> {
    const from = await this.mode();
    if (from !== to) {
      await this.#deps.settings.setFarm({ schedulerMode: to });
      await this.changed(from, to, by);
    }
    return this.state();
  }

  /**
   * Records, announces and applies a change the farm setting already holds, such as one saved in
   * the farm settings (9.3).
   */
  async changed(
    from: RecordedSchedulerMode,
    to: RecordedSchedulerMode,
    by: ModeActor,
  ): Promise<void> {
    const { changes, clock, farm } = this.#deps;
    await changes.record({ from, to, byId: by.userId, by: by.username, at: clock.now() });
    const state = await this.state();
    for (const listener of this.#listeners) {
      try {
        listener(state);
      } catch (error) {
        this.#deps.onError(error);
      }
    }
    try {
      await farm.announce(
        'scheduler_mode_changed',
        to,
        {
          recipientIds: await this.#switchers(by.userId),
          toGroupChats: true,
          toPrivateChats: true,
        },
        { hold: { by: by.username, note: '', endsAt: null } },
      );
    } catch (error) {
      this.#deps.onError(error);
    }
  }

  /** Everyone who may switch, apart from the person who did (7.4). */
  async #switchers(except: string): Promise<string[]> {
    return (await this.#deps.accounts.listUsers())
      .filter((user) => user.id !== except && user.permissions.includes('scheduler.mode'))
      .map((user) => user.id);
  }
}
