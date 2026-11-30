import { FakeClock, type Settings, type UserSettings } from '@plastic-barrel/core';
import type { SettingsRepository, UserSettingChanges } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { SettingsService } from './settings.ts';

/** A repository whose reads wait until the test lets them finish. */
class SlowRepository {
  farmValue: Partial<Settings> = {};
  userValue: Partial<UserSettings> = {};
  readonly #waiting: (() => void)[] = [];

  /** Finishes every read started so far, oldest first. */
  finishReads(): void {
    for (const finish of this.#waiting.splice(0)) finish();
  }

  #later<T>(read: () => T): Promise<T> {
    return new Promise((resolve) => this.#waiting.push(() => resolve(read())));
  }

  farm(): Promise<Partial<Settings>> {
    const value = { ...this.farmValue };
    return this.#later(() => value);
  }

  user(_userId: string): Promise<Partial<UserSettings>> {
    const value = { ...this.userValue };
    return this.#later(() => value);
  }

  async setFarm(changes: Partial<Settings>): Promise<void> {
    this.farmValue = { ...this.farmValue, ...changes };
  }

  async setUser(_userId: string, changes: UserSettingChanges): Promise<void> {
    this.userValue = { ...this.userValue, ...changes } as Partial<UserSettings>;
  }
}

function service(fromEnvironment: Partial<Settings> = {}) {
  const repository = new SlowRepository();
  const settings = new SettingsService(
    repository as unknown as SettingsRepository,
    new FakeClock(new Date('2026-10-26T03:00:00Z')),
    fromEnvironment,
  );
  return { repository, settings };
}

describe('SettingsService', () => {
  it('does not keep a farm read that started before a change', async () => {
    const { repository, settings } = service();
    const early = settings.farm();
    await settings.setFarm({ visitToleranceMin: 45 });
    repository.finishReads();
    expect(await early).toEqual({});

    const next = settings.farm();
    repository.finishReads();
    expect(await next).toEqual({ visitToleranceMin: 45 });
  });

  it('does not keep a personal read that started before a change', async () => {
    const { repository, settings } = service();
    const early = settings.mine('mittens');
    await settings.setMine('mittens', { visitIntervalMin: 60 });
    repository.finishReads();
    await early;

    const next = settings.mine('mittens');
    repository.finishReads();
    expect(await next).toEqual({ visitIntervalMin: 60 });
  });

  it('answers a value the environment sets over the stored one', async () => {
    const { repository, settings } = service({ publicUrl: 'https://farm.catfarm.example' });
    repository.farmValue = { publicUrl: 'https://old.catfarm.example', visitToleranceMin: 45 };
    const read = settings.farm();
    repository.finishReads();
    expect(await read).toEqual({
      publicUrl: 'https://farm.catfarm.example',
      visitToleranceMin: 45,
    });
    expect(settings.fromEnvironment()).toEqual(['publicUrl']);
  });
});
