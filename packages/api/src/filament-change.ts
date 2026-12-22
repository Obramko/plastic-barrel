import {
  type ChangePress,
  type ChangeSpool,
  type ChangeStep,
  type Clock,
  type ControlActor,
  changeFailed,
  changeLeftHot,
  changeSensed,
  changeWorked,
  changeWorks,
  type FarmHooks,
  type FarmRuntime,
  type FilamentChange,
  leavesEmpty,
  type ManualFilament,
  type PrinterView,
  pressChange,
  sensorReading,
  sensorsOf,
} from '@plastic-barrel/core';
import type {
  FilamentChangeRepository,
  PlateRepository,
  PrintRunRepository,
} from '@plastic-barrel/db';
import { type PutIn, pickForChange } from './pause-change.ts';
import { type PrinterStarts, StartConflict } from './print-start.ts';
import { ControlRefused, type PrinterControl, toolHeater } from './printer-control.ts';
import type { ServerSpoolmanDirectory } from './spoolman-directory.ts';

const TAP = 'filament-change';

/** How often the changes are looked at for a nozzle nobody comes back to. */
const DEFAULT_CHECK_MS = 30_000;

/** What `FilamentChange.failure` says when the server stopped while the printer worked. */
const INTERRUPTED = 'interrupted';

export interface FilamentChangesDeps {
  farm: Pick<
    FarmRuntime,
    'view' | 'noteFilamentChange' | 'setSpool' | 'unlinkSpool' | 'changeFilament' | 'setMode'
  >;
  hooks: Pick<FarmHooks, 'printerUpdated' | 'runChanged'>;
  control: Pick<PrinterControl, 'changeHeads' | 'maintain' | 'feedFilament' | 'setHeater'>;
  printStarts: Pick<PrinterStarts, 'withLock'>;
  filamentChanges: Pick<FilamentChangeRepository, 'list' | 'save' | 'remove'>;
  runs: Pick<PrintRunRepository, 'open' | 'pickForChange'>;
  plates: Pick<PlateRepository, 'version'>;
  spoolman: Pick<ServerSpoolmanDirectory, 'spools' | 'filaments'>;
  clock: Pick<Clock, 'now'>;
  onHookError: (error: unknown, source: string) => void;
  checkMs?: number;
}

/** A spool of the farm's Spoolman to put in, with the printer it comes off, when it is on one. */
export interface SpoolChoice {
  spoolId: string;
  takeFromPrinterId?: string;
}

/**
 * Leads people through changing the filament of a printer (filament change design): keeps the step
 * of every change under way, runs the printer's part of it and writes the new spool down. Whatever
 * the printer does goes through `PrinterControl`, with its refusals, lock and log. A request answers
 * once the step is taken; the printer's work goes on behind it and the printer's view tells how it
 * went.
 */
export class FilamentChanges {
  readonly #deps: FilamentChangesDeps;
  readonly #changes = new Map<string, FilamentChange>();
  /** What the printers do for their changes now. */
  readonly #working = new Map<string, Promise<void>>();
  /** The last thing asked of each printer's change: one goes after another. */
  readonly #turns = new Map<string, Promise<unknown>>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;

  constructor(deps: FilamentChangesDeps) {
    this.#deps = deps;
  }

  /**
   * Reads the changes left from before; one whose printer worked then, or whose spool was being
   * written down, says it was interrupted.
   */
  async start(): Promise<void> {
    for (const change of await this.#deps.filamentChanges.list()) {
      const writing = change.step === 'done' && change.spool !== null && !change.recorded;
      const cut = changeWorks(change) || (writing && change.failure === null);
      const known = cut ? { ...change, failure: INTERRUPTED } : change;
      await this.#keep(known);
    }
    this.#deps.hooks.printerUpdated.tapPromise(TAP, async (view) => {
      // Not awaited: what follows updates the printer's view, which waits for this update.
      if (this.#changes.has(view.id)) this.#later(view.id, () => this.#seen(view.id));
    });
    this.#timer = setInterval(() => this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await Promise.allSettled(this.#turns.values());
  }

  /** Resolves once no printer works on its change and nothing asked is left to do. */
  async whenIdle(): Promise<void> {
    while (this.#working.size + this.#turns.size > 0) {
      await Promise.allSettled([...this.#working.values(), ...this.#turns.values()]);
    }
  }

  /** Switches off the nozzles nobody came back to. */
  tick(): void {
    for (const printerId of this.#changes.keys()) {
      this.#later(printerId, () => this.#coolLeft(printerId));
    }
  }

  /** Begins a change of the filament of `tool` at `tempC`; `spool` null leaves the choice for later. */
  begin(
    printerId: string,
    input: { tool: number; tempC: number; spool: SpoolChoice | null },
    actor: ControlActor,
  ): Promise<void> {
    return this.#turn(printerId, async () => {
      if (this.#changes.has(printerId)) {
        throw new ControlRefused(
          'filament_change_open',
          'The filament of this printer is being changed already',
        );
      }
      const { tools, refusal } = await this.#deps.control.changeHeads(printerId);
      if (refusal !== null) throw new ControlRefused(refusal);
      if (!tools.includes(input.tool)) {
        throw new ControlRefused('unknown_tool', `No filament change on tool ${input.tool}`);
      }
      const spool = input.spool === null ? null : await this.#spool(input.spool.spoolId);
      // Under the printer's lock: a start checks for a change under it too, so only one gets through.
      const change = await this.#locked(printerId, async () => {
        const view = this.#view(printerId);
        const now = this.#deps.clock.now();
        const begun: FilamentChange = {
          printerId,
          tool: input.tool,
          step: emptyHead(view, input.tool) ? 'insert' : 'unload',
          failure: null,
          attempt: 1,
          tempC: input.tempC,
          foundC: targetOf(view, input.tool),
          inPause: view.snapshot.job.state === 'paused',
          fromAuto: view.mode === 'auto',
          spool,
          takeFromPrinterId: input.spool?.takeFromPrinterId ?? null,
          recorded: false,
          oldOut: false,
          sensorLoaded: false,
          heatOff: false,
          startedAt: now,
          startedBy: { userId: actor.userId, name: actor.name, via: actor.via },
          actedAt: now,
        };
        await this.#keep(begun);
        return begun;
      });
      if (changeWorks(change)) this.#work(change, actor);
    });
  }

  /** Takes a person's press, made on `step`; one made on a step already left is refused. */
  press(
    printerId: string,
    { press, step }: { press: ChangePress; step: ChangeStep },
    actor: ControlActor,
  ): Promise<void> {
    return this.#turn(printerId, async () => {
      const change = this.#need(printerId);
      const next = change.step === step ? pressChange(change, press, this.#deps.clock.now()) : null;
      if (next === null) {
        throw new ControlRefused('change_moved_on', `The filament change is at ${change.step} now`);
      }
      await this.#keep(next);
      if (changeWorks(next)) this.#work(next, actor);
      else if (next.step === 'done') await this.#loaded(next, actor);
    });
  }

  /** Changes which spool goes in; once the filament runs clean, the farm writes it down at once. */
  choose(printerId: string, choice: SpoolChoice): Promise<void> {
    return this.#turn(printerId, async () => {
      const change = this.#need(printerId);
      const next: FilamentChange = {
        ...change,
        spool: await this.#spool(choice.spoolId),
        takeFromPrinterId: choice.takeFromPrinterId ?? null,
        actedAt: this.#deps.clock.now(),
      };
      if (change.step !== 'done') return this.#keep(next);
      const refused = await this.#record(next);
      if (refused !== null) throw new ControlRefused(refused);
    });
  }

  /** Writes down filament entered by hand, on a farm without Spoolman, once it runs clean. */
  enter(printerId: string, manual: ManualFilament): Promise<void> {
    return this.#turn(printerId, async () => {
      const change = this.#need(printerId);
      if (change.step !== 'done') {
        throw new ControlRefused('change_moved_on', `The filament change is at ${change.step} now`);
      }
      const { farm, clock } = this.#deps;
      await farm.changeFilament(printerId, manual);
      await this.#putIn(change, { spoolId: null, filamentId: null, manual });
      await this.#keep({
        ...change,
        spool: null,
        recorded: true,
        failure: null,
        actedAt: clock.now(),
      });
    });
  }

  /** Ends a change whose filament is written down, and returns the printer to auto when asked. */
  finish(printerId: string, backToAuto: boolean, actor: ControlActor): Promise<void> {
    return this.#turn(printerId, async () => {
      const change = this.#need(printerId);
      if (change.step !== 'done' || !change.recorded) {
        throw new ControlRefused('spool_not_recorded', 'Say which spool was put in first');
      }
      await this.#drop(printerId);
      if (backToAuto) await this.#deps.farm.setMode(printerId, 'auto', actor);
    });
  }

  /**
   * Stops a change where it stands. On an idle printer the nozzle goes off, and a printer whose old
   * filament is out is left marked empty; in a pause the nozzle returns to what it was. While the
   * printer works, the stop waits for it: a macro under way cannot be taken back.
   */
  end(printerId: string, actor: ControlActor): Promise<void> {
    return this.#turn(printerId, async () => {
      const change = this.#need(printerId);
      if (this.#working.has(printerId)) {
        this.#stopAfter.set(printerId, actor);
        await this.#keep({ ...change, stopping: true });
        return;
      }
      await this.#end(change, actor);
    });
  }

  /** Who asked to stop the changes whose printers still work. */
  readonly #stopAfter = new Map<string, ControlActor>();

  async #end(change: FilamentChange, actor: ControlActor): Promise<void> {
    const { printerId } = change;
    if (leavesEmpty(change)) {
      const tool = keptTool(this.#view(printerId), change.tool);
      const emptied = await this.#deps.farm.unlinkSpool(printerId, { kind: 'empty' }, tool);
      if (emptied?.ok === false) throw new ControlRefused(emptied.reason);
    }
    await this.#drop(printerId);
    await this.#settleHeat(change, actor);
  }

  /** The filament runs clean: the heat goes back to what the printer needs, the spool is written down. */
  async #loaded(change: FilamentChange, actor: ControlActor): Promise<void> {
    const settled = { ...change, heatOff: (await this.#settleHeat(change, actor)) === 0 };
    if (change.spool === null || change.recorded) return this.#keep(settled);
    const refused = await this.#record(settled);
    if (refused !== null) await this.#keep({ ...settled, failure: refused });
  }

  /** Puts the chosen spool on the printer and keeps the change; or answers why the farm did not. */
  async #record(change: FilamentChange) {
    const { spool, printerId } = change;
    if (spool === null) return null;
    const put = await this.#deps.farm.setSpool(
      printerId,
      spool.id,
      change.takeFromPrinterId ?? undefined,
      keptTool(this.#view(printerId), change.tool),
    );
    if (put === null) return 'printer_not_found';
    if (!put.ok) return put.reason;
    const on = [put.view.spool, ...(put.view.tools ?? []).map((head) => head.spool)];
    const filamentId = on.find((one) => one?.id === spool.id)?.filamentId ?? null;
    await this.#putIn(change, { spoolId: spool.id, filamentId, manual: null });
    await this.#keep({ ...change, recorded: true, failure: null });
    return null;
  }

  /** Tells the print that waits at a planned change what it goes on with. */
  async #putIn(change: FilamentChange, put: PutIn): Promise<void> {
    if (!change.inPause) return;
    const run = await this.#deps.runs.open(change.printerId);
    if (run !== null) await pickForChange(this.#deps, run, put, this.#deps.clock.now());
  }

  /**
   * Sets the nozzle to what the printer needs without the change: what it was in a pause, off on an
   * idle printer. Answers the target it has then; a printer that does not take it keeps its heat,
   * and the look every half a minute tries again.
   */
  async #settleHeat(change: FilamentChange, actor: ControlActor): Promise<number> {
    const view = this.#view(change.printerId);
    const target = targetOf(view, change.tool);
    const wanted = change.inPause ? change.foundC : 0;
    if (target === wanted || (change.inPause && wanted === 0)) return target;
    return (await this.#setNozzle(change, wanted, actor)) ? wanted : target;
  }

  async #setNozzle(change: FilamentChange, tempC: number, actor: ControlActor): Promise<boolean> {
    try {
      const heater = toolHeater(change.tool);
      await this.#deps.control.setHeater(change.printerId, heater, tempC, actor);
      return true;
    } catch (error) {
      this.#deps.onHookError(error, TAP);
      return false;
    }
  }

  /** Runs the printer's part of the step the change stands at, behind the request. */
  #work(change: FilamentChange, actor: ControlActor): void {
    const { printerId } = change;
    const working = this.#perform(change, actor)
      .then(
        () => null,
        (error: unknown) =>
          error instanceof ControlRefused
            ? error.code
            : error instanceof Error
              ? error.message
              : String(error),
      )
      .then((failure) => {
        // The next turn starts with the printer free, so a stop that waited goes there.
        this.#working.delete(printerId);
        this.#later(printerId, () => this.#worked(printerId, failure));
      });
    this.#working.set(printerId, working);
  }

  async #perform(change: FilamentChange, actor: ControlActor): Promise<void> {
    const { printerId, tool, tempC } = change;
    const { control } = this.#deps;
    if (change.step === 'unload') {
      return control.maintain(printerId, 'unload_filament', { tool, tempC }, actor);
    }
    // The farm feeds through the active nozzle; on another head the load macro feeds once more.
    const active = this.#view(printerId).snapshot.activeTool ?? 0;
    if (change.step === 'feed' && active === tool) {
      return control.feedFilament(printerId, tempC, actor);
    }
    return control.maintain(printerId, 'load_filament', { tool, tempC }, actor);
  }

  async #worked(printerId: string, failure: string | null): Promise<void> {
    const change = this.#changes.get(printerId);
    const stopping = this.#stopAfter.get(printerId);
    this.#stopAfter.delete(printerId);
    if (change === undefined) return;
    const { stopping: _, ...rest } = change;
    const now = this.#deps.clock.now();
    const next =
      failure === null
        ? changeWorked(rest, this.#sensor(rest), now)
        : changeFailed(rest, failure, now);
    await this.#keep(next);
    if (stopping !== undefined) await this.#end(next, stopping);
  }

  /** Follows the printer: the filament sensor, a print that goes on, and one that ended meanwhile. */
  async #seen(printerId: string): Promise<void> {
    const change = this.#changes.get(printerId);
    const view = this.#deps.farm.view(printerId);
    if (change === undefined || view === null || this.#working.has(printerId)) return;
    const { connection, klippy, job } = view.snapshot;
    if (connection !== 'online' || klippy !== 'ready') return;
    if (job.state === 'printing') {
      await this.#drop(printerId);
      // The print goes on at its own heat, unless its resume macro has set it already.
      const { inPause, foundC, tempC, tool } = change;
      if (inPause && foundC > 0 && foundC !== tempC && targetOf(view, tool) === tempC) {
        await this.#setNozzle(change, foundC, change.startedBy);
      }
      return;
    }
    const placed =
      change.inPause && job.state !== 'paused' ? { ...change, inPause: false } : change;
    const next = changeSensed(placed, this.#sensor(placed), this.#deps.clock.now());
    if (next !== change) await this.#keep(next);
  }

  async #coolLeft(printerId: string): Promise<void> {
    const change = this.#changes.get(printerId);
    if (change === undefined || this.#working.has(printerId)) return;
    if (!changeLeftHot(change, this.#deps.clock.now())) return;
    // The printer's own idle timeout, or a person, may have switched it off first.
    const cold = targetOf(this.#view(printerId), change.tool) === 0;
    if (cold || (await this.#setNozzle(change, 0, change.startedBy))) {
      await this.#keep({ ...change, heatOff: true });
    }
  }

  #sensor(change: FilamentChange) {
    const view = this.#deps.farm.view(change.printerId);
    return view === null ? null : sensorReading(sensorsOf(view, [change.tool]));
  }

  async #spool(spoolId: string): Promise<ChangeSpool> {
    const { spoolman } = this.#deps;
    const spool = (await spoolman.spools())?.find((one) => one.id === spoolId);
    const filament = (await spoolman.filaments())?.find((one) => one.id === spool?.filamentId);
    if (spool === undefined || filament === undefined) {
      throw new ControlRefused('spool_not_found', `Spoolman lists no spool ${spoolId}`);
    }
    return {
      id: spoolId,
      filamentId: filament.id,
      filamentName: filament.name,
      vendor: filament.vendor,
      material: filament.material,
      colourHex: filament.colourHex ?? filament.translucentHex ?? null,
      multiColourHexes: filament.multiColourHexes,
      multiColourKind: filament.multiColourKind,
      comment: spool.comment ?? null,
    };
  }

  #view(printerId: string): PrinterView {
    const view = this.#deps.farm.view(printerId);
    if (view === null) throw new ControlRefused('printer_not_found');
    return view;
  }

  #need(printerId: string): FilamentChange {
    const change = this.#changes.get(printerId);
    if (change === undefined) {
      throw new ControlRefused('no_filament_change', 'No filament change is under way here');
    }
    return change;
  }

  async #locked<T>(printerId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await this.#deps.printStarts.withLock(printerId, work, 'action');
    } catch (error) {
      if (!(error instanceof StartConflict)) throw error;
      throw new ControlRefused('action_in_progress', error.message);
    }
  }

  async #keep(change: FilamentChange): Promise<void> {
    await this.#deps.filamentChanges.save(change);
    this.#changes.set(change.printerId, change);
    await this.#deps.farm.noteFilamentChange(change.printerId, change);
  }

  async #drop(printerId: string): Promise<void> {
    await this.#deps.filamentChanges.remove(printerId);
    this.#changes.delete(printerId);
    await this.#deps.farm.noteFilamentChange(printerId, null);
  }

  /** Runs `work` after whatever was asked of the printer's change before. */
  #turn<T>(printerId: string, work: () => Promise<T>): Promise<T> {
    const before = this.#turns.get(printerId) ?? Promise.resolve();
    const turn = before.then(work, work);
    this.#turns.set(printerId, turn);
    const done = () => {
      if (this.#turns.get(printerId) === turn) this.#turns.delete(printerId);
    };
    turn.then(done, done);
    return turn;
  }

  #later(printerId: string, work: () => Promise<void>): void {
    if (this.#stopped) return;
    this.#turn(printerId, work).catch((error: unknown) => this.#deps.onHookError(error, TAP));
  }
}

/** The target of the head's nozzle, in °C; 0 when it is off or unknown. */
function targetOf(view: PrinterView, tool: number): number {
  return view.snapshot.heaters.find((heater) => heater.id === toolHeater(tool))?.target ?? 0;
}

/** Whether the farm knows the head holds no filament. */
function emptyHead(view: PrinterView, tool: number): boolean {
  const head = view.tools?.find((one) => one.tool === tool);
  return ((head ?? view).empty ?? null) !== null;
}

/** The tool a spool is kept for; undefined on a printer that keeps one spool for all. */
function keptTool(view: PrinterView, tool: number): number | undefined {
  return (view.tools ?? []).length > 0 ? tool : undefined;
}
