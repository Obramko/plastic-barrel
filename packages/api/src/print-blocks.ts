import {
  type BlockedStretch,
  BlockSchedule,
  type BlockWarning,
  type Clock,
  callSafely,
  effectiveSettings,
  type FarmHooks,
  type FarmRuntime,
  type PrintBlock,
  printsPastOverrun,
  stretchAt,
  zoneOf,
} from '@plastic-barrel/core';
import type { PrintBlockRepository } from '@plastic-barrel/db';
import type { SettingsService } from './settings.ts';

/** How far ahead the blocks are shown and the warnings looked for. */
export const BLOCK_HORIZON_MS = 8 * 86_400_000;

/**
 * The print blocks as the running server uses them (scheduler spec 5): the open blocks and the
 * farm's time zone are kept in memory so a visit plan or a warning for every printer update needs
 * no query. Whoever writes a block calls `changed`, which reads the blocks again and tells the
 * listeners.
 */
export class PrintBlocks {
  readonly #repository: PrintBlockRepository;
  readonly #farm: Pick<FarmRuntime, 'views' | 'chains' | 'locations' | 'setOpenBlocks'>;
  readonly #settings: SettingsService;
  readonly #clock: Clock;
  readonly #hooks: FarmHooks;
  readonly #onError: (error: unknown, tap: string) => void;
  #blocks: PrintBlock[] = [];
  /** The blocks that hold anything back: none while the print blocks feature is off. */
  #active: PrintBlock[] = [];
  #featureOn = true;
  #farmZone = 'UTC';
  #margin = { share: 0.05, minS: 600 };
  #loading: Promise<void> = Promise.resolve();
  /** The same schedule the scheduler loop and the bed level runner can listen to. */
  readonly schedule: BlockSchedule;

  constructor(deps: {
    repository: PrintBlockRepository;
    farm: Pick<FarmRuntime, 'views' | 'chains' | 'locations' | 'setOpenBlocks'>;
    settings: SettingsService;
    clock: Clock;
    hooks: FarmHooks;
    onError: (error: unknown, tap: string) => void;
  }) {
    this.#repository = deps.repository;
    this.#farm = deps.farm;
    this.#settings = deps.settings;
    this.#clock = deps.clock;
    this.#hooks = deps.hooks;
    this.#onError = deps.onError;
    this.schedule = new BlockSchedule({
      clock: deps.clock,
      blocks: () => this.#active,
      chains: () => this.#farm.chains(),
      zones: () => ({
        byLocation: Object.fromEntries(
          this.#farm.locations().map((location) => [location.id, zoneOf(location, this.#farmZone)]),
        ),
        farm: this.#farmZone,
      }),
      blockMargin: () => this.#margin,
    });
  }

  /**
   * Reads the open blocks and the farm settings they depend on again, and hands the blocks to the
   * farm so the notifications of a block that ended close. Reads run one after another: a read
   * that started before a block was written must not hand the farm its stale list after a later
   * read handed the fresh one.
   */
  load(): Promise<void> {
    const read = this.#loading.then(() => this.#read());
    this.#loading = read.catch(() => {});
    return read;
  }

  async #read(): Promise<void> {
    const farm = effectiveSettings(await this.#settings.farm(), {});
    this.#farmZone = farm.timeZone;
    this.#margin = { share: farm.blockMarginPct / 100, minS: farm.blockMarginMin * 60 };
    this.#blocks = await this.#repository.listOpen(this.#clock.now());
    this.#featureOn = farm.printBlocksFeature === 'on';
    this.#active = this.#featureOn ? this.#blocks : [];
    // Every open block, also while the feature is off: a block's notifications close when it ends.
    await this.#farm.setOpenBlocks(
      this.#blocks.map((block) => ({
        id: block.id,
        note: block.note,
        until: block.timing.kind === 'once' ? block.timing.until : null,
      })),
    );
  }

  /** Whether the print blocks feature is on, as of the last `load`. */
  featureOn(): boolean {
    return this.#featureOn;
  }

  /** The blocks as of the last `load`, also while the feature is off. */
  open(): PrintBlock[] {
    return this.#blocks;
  }

  /**
   * Every printer's stretches that reach into the eight days from `from`; printers without one are
   * left out. A stretch already in force is cut at `from`.
   */
  stretches(from: Date = this.#clock.now()): Map<string, BlockedStretch[]> {
    const to = new Date(this.#clock.now().getTime() + BLOCK_HORIZON_MS);
    return this.schedule.stretchesByPrinter(from, to);
  }

  /** For each printer under a block now, until when it holds; for the next-visit planner (spec 5.12). */
  inForce(): Record<string, { until: Date | null }> {
    const now = this.#clock.now();
    const blocks: Record<string, { until: Date | null }> = {};
    for (const [printerId, stretches] of this.stretches()) {
      const stretch = stretchAt(stretches, now);
      if (stretch !== null) blocks[printerId] = { until: stretch.to };
    }
    return blocks;
  }

  /**
   * The running prints that will not end before the next window plus its overrun (spec 5.7). The
   * stretches start eight days back so a window already in force keeps its true start.
   */
  warnings(): BlockWarning[] {
    const now = this.#clock.now();
    const since = new Date(now.getTime() - BLOCK_HORIZON_MS);
    const stretches = this.stretches(since);
    return stretches.size === 0 ? [] : printsPastOverrun(this.#farm.views(), stretches, now);
  }

  /** A block was set, changed or lifted: reads the blocks again and tells every listener. */
  async changed(blockId: string): Promise<void> {
    await this.load();
    this.schedule.refresh();
    await callSafely(this.#hooks.blockChanged, { blockId }, this.#onError);
  }
}
