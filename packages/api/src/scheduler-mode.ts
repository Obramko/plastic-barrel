import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type SchedulerModeSetting,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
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

/** The switch refuses to move a scheduler that is off: only the farm settings turn it on (4.3). */
export class SchedulerOffError extends Error {
  constructor() {
    super('The scheduler is off; turn it on in the farm settings');
    this.name = 'SchedulerOffError';
  }
}

export interface SchedulerModeDeps {
  settings: Pick<SettingsService, 'farm' | 'setFarm'>;
  changes: Pick<SchedulerModeChangeRepository, 'record' | 'latest' | 'list'>;
  farm: Pick<FarmRuntime, 'announce'>;
  accounts: Pick<AccountRepository, 'listUsers'>;
  clock: Clock;
  /**
   * Makes the scheduler loop take the new mode and waits for the decision run that saw it, so a
   * start that was heating is withdrawn when the answer goes out (3.1).
   */
  syncLoop: () => Promise<void>;
  onError: (error: unknown) => void;
}

/**
 * The scheduler switch (scheduler switch spec): moves the farm setting `schedulerMode` between `on`
 * and `shadow`, and records and announces every change of it, from the switch or the settings.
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

  /**
   * Switches between Auto (`on`) and Shadow (`shadow`). The mode already in force changes nothing
   * (3.4); a scheduler that is off is refused (4.3).
   */
  async switchTo(to: 'on' | 'shadow', by: ModeActor): Promise<SchedulerModeState> {
    const from = await this.mode();
    if (from === 'off') throw new SchedulerOffError();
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
    from: SchedulerModeSetting,
    to: SchedulerModeSetting,
    by: ModeActor,
  ): Promise<void> {
    const { changes, clock, farm } = this.#deps;
    await changes.record({ from, to, byId: by.userId, by: by.username, at: clock.now() });
    await this.#deps.syncLoop();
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
