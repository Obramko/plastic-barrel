import {
  type Clock,
  effectiveSettings,
  type FarmRuntime,
  type Presence,
  type PrinterView,
  runoutAhead,
  type ShiftResolver,
  spoolChangeDetail,
} from '@plastic-barrel/core';
import type { PrintRunRepository } from '@plastic-barrel/db';
import { aboutTime } from './planned-visits.ts';
import { runoutSettings } from './runout-settings.ts';
import type { SettingsService } from './settings.ts';

/** How often running prints are looked at, by default. */
const DEFAULT_CHECK_MS = 60_000;

export interface SpoolChangeWatchDeps {
  clock: Clock;
  farm: Pick<FarmRuntime, 'views' | 'announceOnce'>;
  runs: Pick<PrintRunRepository, 'open'>;
  settings: Pick<SettingsService, 'farm' | 'mine' | 'valuesForMany'>;
  presence: () => Promise<readonly Presence[]>;
  onSite: ShiftResolver;
  onError: (error: unknown) => void;
  checkMs?: number;
}

/** When someone next comes to the location at or after `at`; null when nobody is expected. */
function nextComer(presence: readonly Presence[], locationId: string, at: Date): Date | null {
  return presence
    .filter(
      (stretch) =>
        stretch.userId !== null && stretch.locationId === locationId && stretch.from >= at,
    )
    .reduce<Date | null>((next, { from }) => (next === null || from < next ? from : next), null);
}

/**
 * Says "Change the spool now" while someone is still there (spool runout warning design): when the
 * spool of a running print will likely run out with nobody at the location, and the printer would
 * then wait for the next person longer than `runoutIdleMaxMin`. It goes to the people on site who
 * chose `at_once`, and to group chats where the location chose it, once per print. With nobody on
 * site it waits: someone may still come before the spool ends.
 */
export class SpoolChangeWatch {
  readonly #deps: SpoolChangeWatchDeps;
  /** The run told of last, by printer. */
  readonly #told = new Map<string, string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;

  constructor(deps: SpoolChangeWatchDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#timer = setInterval(() => void this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  tick(): Promise<void> {
    this.#running ??= this.#check()
      .catch((error: unknown) => this.#deps.onError(error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #check(): Promise<void> {
    const now = this.#deps.clock.now();
    const short = this.#deps.farm.views().flatMap((view) => {
      const at = runoutAhead(view, now);
      return at === null ? [] : [{ view, at }];
    });
    if (short.length === 0) return;
    const { runoutIdleMaxMin } = effectiveSettings(await this.#deps.settings.farm(), {});
    const presence = await this.#deps.presence();
    const choice = await runoutSettings(this.#deps.settings, [
      ...new Set(short.map(({ view }) => view.location.id)),
    ]);
    for (const { view, at } of short) {
      const locationId = view.location.id;
      const here = await this.#deps.onSite(locationId, now);
      if (here.length === 0 || (await this.#deps.onSite(locationId, at)).length > 0) continue;
      const until = nextComer(presence, locationId, at);
      if (until !== null && until.getTime() - at.getTime() <= runoutIdleMaxMin * 60_000) continue;
      const people: string[] = [];
      for (const userId of here) {
        if ((await choice(locationId, userId)).away === 'at_once') people.push(userId);
      }
      const toGroupChats = (await choice(locationId, null)).away === 'at_once';
      if (people.length > 0 || toGroupChats)
        await this.#tell(view, at, until, people, toGroupChats);
    }
  }

  async #tell(
    { id, name }: PrinterView,
    at: Date,
    until: Date | null,
    recipientIds: string[],
    toGroupChats: boolean,
  ): Promise<void> {
    const run = await this.#deps.runs.open(id);
    if (run === null || this.#told.get(id) === run.id) return;
    await this.#deps.farm.announceOnce(
      'spool_change_now',
      { id, name },
      null,
      { recipientIds, toGroupChats },
      null,
      spoolChangeDetail({ at: aboutTime(at), until }),
    );
    this.#told.set(id, run.id);
  }
}
