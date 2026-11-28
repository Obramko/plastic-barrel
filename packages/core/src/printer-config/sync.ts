import type { FarmHooks, PrinterView } from '../hooks.ts';
import {
  DEFAULT_SETTINGS,
  type ResolvedPrinterSettings,
  type ResolvedSetting,
} from '../settings.ts';
import { farmConfigFile, type LiveVariable, type OwnKlipperText } from './file.ts';
import { type OverriddenOption, overriddenOptions } from './overrides.ts';
import { PRINTER_QUIRKS, type QuirkSetting, quirksFor } from './quirks.ts';
import { type FarmConfigFacts, type FarmConfigState, farmConfigPlan } from './state.ts';
import { parseKlipperConfig } from './text.ts';

const TAP = 'farm-config';

/** What the sync needs of a Klipper printer; a printer without it is left alone. */
export interface FarmConfigPrinter {
  farmConfigFacts(): Promise<FarmConfigFacts>;
  writeFarmConfig(text: string): Promise<void>;
  setFarmVariable(variable: LiveVariable): Promise<void>;
}

/** The settings the file holds, each with the level it comes from. */
export type FarmConfigSettings = Pick<
  ResolvedPrinterSettings,
  'runoutExtraMm' | 'klipperConfigText' | QuirkSetting
>;

/** The defaults of those settings, for a printer the farm resolves no settings for. */
export const DEFAULT_FARM_CONFIG_SETTINGS: FarmConfigSettings = {
  runoutExtraMm: { value: DEFAULT_SETTINGS.runoutExtraMm, from: 'farm' },
  klipperConfigText: { value: DEFAULT_SETTINGS.klipperConfigText, from: 'farm' },
  ...(Object.fromEntries(
    PRINTER_QUIRKS.map((quirk) => [
      quirk.setting,
      { value: DEFAULT_SETTINGS[quirk.setting], from: 'farm' },
    ]),
  ) as Pick<FarmConfigSettings, QuirkSetting>),
};

/**
 * Where one part of the file stands (design 7.7): Klipper runs it; it waits until Klipper runs this
 * version of the file; a later section overrides some of its options; or, for a quirk, the printer's
 * config fails its checks, so the file leaves its sections out.
 */
export type FarmConfigItemState = 'applied' | 'pending' | 'overridden' | 'held_back';

/** One part of the file: the runout length, a quirk's sections or the own text. */
export interface FarmConfigItem {
  kind: 'runout' | 'quirk' | 'text';
  /** The quirk's id; '' for the runout length and the own text. */
  id: string;
  /** The level of the setting it comes from. */
  from: ResolvedSetting<unknown>['from'];
  state: FarmConfigItemState;
  /** The options Klipper runs with another value, when overridden. */
  overridden: OverriddenOption[];
  /** The sections the printer's config lacks, when held back. */
  missing: string[];
  /** The stock sections that read otherwise than the quirk expects, when held back. */
  differs: string[];
}

/** Where a printer's file stands, for its page (F213 design 3.4, 7.7). */
export interface FarmConfigView {
  state: FarmConfigState;
  /** The switch sensors a runout length does not apply to (design 4.3). */
  leftAlone: string[];
  /** Whether the printer's settings need the file: a runout length, a quirk with sections or own text. */
  needed: boolean;
  /** What the file carries, and the quirks it holds back, in the file's order. */
  items: FarmConfigItem[];
}

export interface FarmConfigSyncDeps {
  hooks: FarmHooks;
  /** The printer's adapter when it can carry the file; null otherwise. */
  printer(printerId: string): FarmConfigPrinter | null;
  /** What applies to the printer of the settings the file holds. */
  settings(printerId: string): FarmConfigSettings;
  /** Whether the farm may write to the printer (`PB_PRINT_WRITE_HOSTS`). */
  writesAllowed(printerId: string): Promise<boolean>;
  /** Keeps where the file stands for the printer's view; null when the farm does not manage it. */
  note(printerId: string, view: FarmConfigView | null): Promise<void>;
  onError?: (error: unknown, printerId: string) => void;
}

/**
 * Keeps `plastic-barrel.cfg` on each Klipper printer the farm may write to (F213 design 3.3): when
 * Klipper becomes ready and when a setting the file holds changes, it writes the file if it
 * differs, sets the live values and notes where the file stands. A printer gets the file only once
 * it has something for it: a runout length above 0, a quirk with sections that applies or own Klipper text; a file
 * already there is rewritten, never deleted, as Klipper stops on a missing included file. It never
 * restarts a printer.
 */
export class FarmConfigSync {
  readonly #deps: FarmConfigSyncDeps;
  /** Printers seen with Klipper ready since they last were not. */
  readonly #ready = new Set<string>();
  /** The settings each printer was last synced with, as a key. */
  readonly #inputs = new Map<string, string>();
  readonly #running = new Map<string, Promise<void>>();

  constructor(deps: FarmConfigSyncDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => this.#seen(view));
    this.#deps.hooks.printerRemoved.tapPromise(TAP, async ({ id }) => {
      this.#ready.delete(id);
      this.#inputs.delete(id);
    });
  }

  /** Syncs a printer again, as after a change of its settings; a printer not ready is skipped. */
  async resync(printerId: string): Promise<void> {
    if (!this.#ready.has(printerId)) return;
    await this.#run(printerId);
  }

  /** Syncs every ready printer again, as after a change of a model's or a profile's settings. */
  async resyncAll(): Promise<void> {
    await Promise.all([...this.#ready].map((id) => this.#run(id)));
  }

  /** Resolves once no sync runs. */
  async whenIdle(): Promise<void> {
    while (this.#running.size > 0) await Promise.all(this.#running.values());
  }

  #seen(view: PrinterView): void {
    const ready = view.snapshot.connection === 'online' && view.snapshot.klippy === 'ready';
    if (!ready) {
      this.#ready.delete(view.id);
      return;
    }
    const changed = this.#inputs.get(view.id) !== this.#inputsKey(view.id);
    if (this.#ready.has(view.id) && !changed) return;
    this.#ready.add(view.id);
    void this.#run(view.id);
  }

  #inputsKey(printerId: string): string {
    const settings = this.#deps.settings(printerId);
    return JSON.stringify([
      settings.runoutExtraMm,
      settings.klipperConfigText,
      ...PRINTER_QUIRKS.map((quirk) => settings[quirk.setting]),
    ]);
  }

  /** One sync at a time per printer; a request during a run waits for it and runs after. */
  async #run(printerId: string): Promise<void> {
    const before = this.#running.get(printerId) ?? Promise.resolve();
    const task = before.then(() => this.#sync(printerId));
    this.#running.set(printerId, task);
    try {
      await task;
    } finally {
      if (this.#running.get(printerId) === task) this.#running.delete(printerId);
    }
  }

  async #sync(printerId: string): Promise<void> {
    const deps = this.#deps;
    // Before anything that publishes the view, which comes back here as an update.
    this.#inputs.set(printerId, this.#inputsKey(printerId));
    try {
      const printer = deps.printer(printerId);
      if (printer === null || !(await deps.writesAllowed(printerId))) {
        await deps.note(printerId, null);
        return;
      }
      const settings = deps.settings(printerId);
      const runoutExtraMm = settings.runoutExtraMm.value;
      const facts = await printer.farmConfigFacts();
      const quirks = quirksFor((setting) => settings[setting].value === 'on', facts.config);
      const text = settings.klipperConfigText;
      const ownText: OwnKlipperText | null =
        text.value.trim() === '' ? null : { text: text.value, from: text.from };
      const needed = runoutExtraMm > 0 || quirks.applied.length > 0 || ownText !== null;
      const file = farmConfigFile({
        switchSensors: facts.switchSensors,
        runoutExtraMm,
        quirks: quirks.applied,
        ownText,
      });
      const plan = farmConfigPlan(facts, file);
      const running = plan.state === 'up_to_date';
      const part = (
        kind: FarmConfigItem['kind'],
        id: string,
        from: FarmConfigItem['from'],
        overridden: OverriddenOption[],
      ): FarmConfigItem => ({
        kind,
        id,
        from,
        state: !running ? 'pending' : overridden.length > 0 ? 'overridden' : 'applied',
        overridden: running ? overridden : [],
        missing: [],
        differs: [],
      });
      const items: FarmConfigItem[] = [];
      if (runoutExtraMm > 0) items.push(part('runout', '', settings.runoutExtraMm.from, []));
      for (const quirk of PRINTER_QUIRKS) {
        const from = settings[quirk.setting].from;
        const held = quirks.heldBack.find((entry) => entry.quirk === quirk);
        if (held !== undefined) {
          items.push({
            kind: 'quirk',
            id: quirk.id,
            from,
            state: 'held_back',
            overridden: [],
            missing: held.missing,
            differs: held.differs,
          });
        } else if (quirks.applied.includes(quirk)) {
          items.push(
            part('quirk', quirk.id, from, overriddenOptions(quirk.sections, facts.config)),
          );
        }
      }
      if (ownText !== null) {
        const parsed = parseKlipperConfig(ownText.text);
        const sections = parsed.ok ? parsed.sections : [];
        items.push(part('text', '', ownText.from, overriddenOptions(sections, facts.config)));
      }
      // Nothing for the file to hold, and no file of the farm's there yet: put none there.
      if (!needed && facts.fileText === null) {
        await deps.note(
          printerId,
          items.length === 0 ? null : { state: plan.state, leftAlone: [], needed, items },
        );
        return;
      }
      const view = { state: plan.state, leftAlone: file.leftAlone, needed, items };
      try {
        if (plan.write) await printer.writeFarmConfig(file.text);
        for (const variable of plan.set) await printer.setFarmVariable(variable);
      } finally {
        await deps.note(printerId, view);
      }
    } catch (error) {
      deps.onError?.(error, printerId);
    }
  }
}
