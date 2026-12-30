import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { type Clock, fillBedName } from '@plastic-barrel/core';
import type { FileStore, FillJob, FillJobRepository } from '@plastic-barrel/db';
import {
  type BarePrinter,
  bareId,
  type FarmBed,
  type PlacedAs,
  type ProjectProblem,
  resumed,
  type SavedSearch,
  Searches,
  type StartSearch,
  type Wanted,
} from '@plastic-barrel/fill';
import type { ProjectService } from '../projects.ts';
import type { ServerSearch } from './child-messages.ts';
import {
  ChildEndedError,
  type ChildFault,
  type ChildOptions,
  type FillChild,
} from './child-process.ts';

const DAY_MS = 24 * 3600_000;
const KEEP_DAYS = 7;
const SAVE_MS = 1000;

/** What a job is asked for. */
export interface FillRequest {
  /** What one project is filled with: a part, or a set of them. */
  groups: Array<{ items: Array<{ part: number; count: number }> }>;
  counts: number[];
  /** Also as many as fit. */
  most: boolean;
  spacing: number;
  printers: Array<{
    printerProfileId: string;
    /** The version that gives the settings; null for a project without any. */
    versionId: string | null;
    /** The bed as the farm knew it when it was asked. */
    bed: FarmBed | null;
    /** The nozzles of a printer without settings, as the farm knew them. */
    nozzles?: number[];
  }>;
  /** What a project calls the parts of the source plate, in their order; its own names without it. */
  names?: string[];
}

/** Why a project's search cannot run: its version has no project any more, or one of no use. */
export type SettingsProblem = ProjectProblem | 'gone';
/** Why a whole job failed. `parts`: the request names a part the plate has not. */
export type JobProblem = SettingsProblem | ChildFault | 'parts';

/** What was found for one project, as it is kept. */
interface Result {
  key: string;
  problem: SettingsProblem | null;
  search: SavedSearch | null;
  /** The request has no such project any more. It stays after the others, for when it has again. */
  left?: true;
}

/** One project of a job: a group on a printer. */
export interface FillProjectView {
  printerProfileId: string;
  versionId: string | null;
  /** Index into the groups of the request. */
  group: number;
  problem: SettingsProblem | null;
  search: SavedSearch;
}

/** What a search elsewhere, such as in the browser, has found for one project of a request. */
export interface FoundElsewhere {
  printerProfileId: string;
  versionId: string | null;
  group: number;
  search: SavedSearch;
}

export interface FillJobView {
  id: string;
  plateId: string;
  versionId: string;
  state: FillJob['state'];
  problem: JobProblem | null;
  /** How many jobs come before it while it waits. */
  before: number;
  request: FillRequest;
  /** In the order of the printers, and of the groups within each. */
  projects: FillProjectView[];
}

/** There is no such job for this person, or no such project in it. */
export class FillJobNotFoundError extends Error {}
/** A bed was asked for that was not found. */
export class NoSuchBedError extends Error {}

const NOTHING: SavedSearch = {
  state: 'waiting',
  bed: null,
  refusal: null,
  dense: true,
  beds: [],
  most: 0,
  aimed: 0,
  tried: 0,
  runs: 0,
};

/** The job the child works on. Its row is behind by up to a second. */
interface Active {
  job: FillJob;
  request: FillRequest;
  results: Result[];
  dir: string;
  child: FillChild;
  fault: ChildFault | null;
  /** Null until the source is open. */
  searches: Searches<ServerSearch> | null;
  /** What became of each project that gives settings, by the version or what stands for it. */
  settings: Map<string, 'loading' | 'ready' | SettingsProblem>;
  dirty: ReturnType<typeof setTimeout> | null;
}

export interface FillJobsDeps {
  jobs: FillJobRepository;
  projects: Pick<ProjectService, 'project'>;
  files: Pick<FileStore, 'stat' | 'open'>;
  clock: Clock;
  /** A folder of its own for the projects a child reads and writes. */
  dir: string;
  startChild: (options: ChildOptions) => FillChild;
  onError: (error: unknown, what: string) => void;
  saveMs?: number;
}

const never: StartSearch<ServerSearch> = () => () => {};
const unfinished = ({ problem, search, left }: Result) =>
  !left &&
  problem === null &&
  (search === null || search.state === 'waiting' || search.state === 'searching');

/** How many results a job keeps of projects that were taken out of its request. */
const LEFT_MAX = 30;

/** Raised when beds are laid out by other rules, so that those found before are not taken again. */
const RULES = 3;

type AskedPrinter = FillRequest['printers'][number];

function bareOf({ bed, nozzles = [] }: AskedPrinter): BarePrinter {
  if (bed === null) throw new Error('a printer without settings needs a bed');
  return { bed, nozzles };
}

/** What the child knows the settings of a printer by. */
const settingsId = (printer: AskedPrinter) => printer.versionId ?? bareId(bareOf(printer));

/** A project's search by everything that decides its beds, so that a change keeps the others. */
export function entriesOf(
  sourceVersionId: string,
  { groups, printers, spacing }: FillRequest,
  rules = RULES,
) {
  return printers.flatMap((printer) =>
    groups.map(({ items }, group) => {
      const { printerProfileId, versionId, bed, nozzles } = printer;
      const what: ServerSearch = { versionId: settingsId(printer), farmBed: bed, items, spacing };
      // Values alone: the database gives the fields of an object back in another order.
      const all = JSON.stringify([
        rules,
        sourceVersionId,
        printerProfileId,
        versionId ?? nozzles,
        spacing,
        items.map(({ part, count }) => [part, count]),
        bed && [bed.originX, bed.originY, bed.maxHeight, bed.polygon, bed.exclude],
      ]);
      const key = createHash('sha256').update(all).digest('hex').slice(0, 24);
      return { key, for: what, printer, group };
    }),
  );
}

/** Whether two requests differ in nothing but what the parts are called. */
function isRenamed(sourceVersionId: string, before: FillRequest, now: FillRequest): boolean {
  const rest = (request: FillRequest) => [
    ...entriesOf(sourceVersionId, request).map(({ key }) => key),
    [...request.counts].sort((a, b) => a - b).join(),
    request.most,
  ];
  return (
    JSON.stringify(before.names) !== JSON.stringify(now.names) &&
    JSON.stringify(rest(before)) === JSON.stringify(rest(now))
  );
}

const wantedOf = ({ counts, most }: FillRequest): Wanted => ({ counts, most });

/**
 * The searches for filled beds that the server runs, one job at a time in a process of its own (fill
 * the plate design 3). A person has one job for a plate, and asking again changes it.
 */
export class FillJobs {
  readonly #deps: FillJobsDeps;
  #active: Active | null = null;
  #stopping = false;
  /** Changes of jobs, one after another. */
  #turn: Promise<unknown> = Promise.resolve();
  /** Projects being written, one after another. */
  #writing: Promise<unknown> = Promise.resolve();
  #sweep: ReturnType<typeof setInterval> | null = null;

  constructor(deps: FillJobsDeps) {
    this.#deps = deps;
  }

  /** Begins with what waited when the server stopped. */
  async start(): Promise<void> {
    await this.#deps.jobs.interruptRunning(this.#deps.clock.now());
    const sweep = () =>
      this.#deps.jobs
        .removeEnded(new Date(this.#deps.clock.now().getTime() - KEEP_DAYS * DAY_MS))
        .catch((error: unknown) => this.#deps.onError(error, 'Deleting old fill jobs failed'));
    await sweep();
    this.#sweep = setInterval(() => void sweep(), 3600_000);
    this.#sweep.unref();
    this.#next();
  }

  /** Ends the running job, which its person can go on with later. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#sweep !== null) clearInterval(this.#sweep);
    await this.#inTurn(async () => {
      if (this.#active !== null) await this.#end(this.#active, 'interrupted', null);
    });
  }

  /**
   * Starts the person's job for a plate, or changes the one they have. What was `found` elsewhere
   * takes the place of what the job knew, and its searches go on from there.
   */
  async ask(
    userId: string,
    plateId: string,
    sourceVersionId: string,
    request: FillRequest,
    found: readonly FoundElsewhere[] = [],
  ): Promise<FillJobView> {
    const view = await this.#inTurn(async () => {
      const known = await this.#deps.jobs.latest(userId, plateId);
      if (
        known?.sourceVersionId === sourceVersionId &&
        found.length === 0 &&
        isRenamed(sourceVersionId, known.request as FillRequest, request)
      ) {
        // Nothing to look for: a job that rests is not to go on for it.
        const active = this.#activeOf(known);
        if (active !== null) {
          active.request = request;
          active.job = { ...active.job, request };
        }
        await this.#deps.jobs.save(known.id, { request });
        return this.#view({ ...known, request });
      }
      for (const other of await this.#deps.jobs.unfinished(userId)) {
        if (other.plateId !== plateId)
          await this.#change(other, (searches, key, result) => {
            if (unfinished(result)) searches.enough(key);
          });
      }
      const active = this.#active;
      if (active?.job.userId === userId && active.job.plateId === plateId) {
        if (active.job.sourceVersionId === sourceVersionId && found.length === 0) {
          active.results = this.#carried(
            sourceVersionId,
            this.#results(active),
            request,
            active.request,
          );
          active.request = request;
          this.#sync(active);
          active.job = await this.#deps.jobs.put({
            ...active.job,
            request,
            results: this.#results(active),
          });
          return this.#view(active.job);
        }
        await this.#end(active, 'ended', null);
      }
      const before = await this.#deps.jobs.latest(userId, plateId);
      const brought = entriesOf(sourceVersionId, request).flatMap(({ key, ...entry }) => {
        const own = found.find(
          (each) =>
            each.printerProfileId === entry.printer.printerProfileId &&
            each.versionId === entry.printer.versionId &&
            each.group === entry.group,
        );
        if (own === undefined) return [];
        return [{ key, problem: null, search: resumed(own.search, wantedOf(request)) }];
      });
      const results = this.#carried(
        sourceVersionId,
        [...((before?.results ?? []) as Result[]), ...brought],
        request,
        before?.request as FillRequest | undefined,
      );
      const now = this.#deps.clock.now();
      const waits = results.some(unfinished);
      return this.#view(
        await this.#deps.jobs.put({
          userId,
          plateId,
          sourceVersionId,
          request,
          results,
          state: waits ? 'waiting' : before?.state === 'failed' ? 'failed' : 'ended',
          problem: waits ? null : (before?.problem ?? null),
          queuedAt: before?.state === 'waiting' ? before.queuedAt : now,
          endedAt: waits ? null : now,
        }),
      );
    });
    this.#next();
    return view;
  }

  /** The person's job for a plate; null when they have none. */
  async latest(userId: string, plateId: string): Promise<FillJobView | null> {
    const job = await this.#deps.jobs.latest(userId, plateId);
    return job === null ? null : this.#view(job);
  }

  async get(userId: string, id: string): Promise<FillJobView> {
    return this.#view(await this.#own(userId, id));
  }

  /** Ends the search for one project or all of them and keeps what was found. */
  async enough(userId: string, id: string, project?: number): Promise<FillJobView> {
    return this.#inTurn(async () => {
      const job = await this.#own(userId, id);
      const only = this.#keyOf(job, project);
      return this.#change(job, (searches, key, result) => {
        if (only === undefined ? unfinished(result) : key === only) searches.enough(key);
      });
    });
  }

  /** Ends the work on a job for now; it goes on where it was once it is asked for again. */
  async pause(userId: string, id: string): Promise<FillJobView> {
    return this.#inTurn(async () => {
      const job = await this.#own(userId, id);
      const active = this.#activeOf(job);
      if (active !== null) await this.#end(active, 'interrupted', null);
      else if (job.state === 'waiting') {
        const endedAt = this.#deps.clock.now();
        await this.#deps.jobs.save(id, { state: 'interrupted', endedAt });
      }
      return this.#view(await this.#own(userId, id));
    });
  }

  /**
   * Looks for more than was found, for one project or all of them. Without a project a job that was
   * interrupted goes on with what was left.
   */
  async more(userId: string, id: string, project?: number): Promise<FillJobView> {
    const view = await this.#inTurn(async () => {
      const job = await this.#own(userId, id);
      const only = this.#keyOf(job, project);
      return this.#change(
        job,
        (searches, key, result) => {
          const over = !unfinished(result) && result.search?.state !== 'refused';
          const all = job.state !== 'interrupted' && over;
          if (only === undefined ? all : key === only) searches.more(key);
        },
        (result) => only === undefined || result.key === only,
      );
    });
    this.#next();
    return view;
  }

  /**
   * Writes a project with the beds of these counts, named after `name` and `printer`. The caller
   * removes it with `done`.
   */
  async write(
    userId: string,
    id: string,
    project: number,
    asked: { name: string; printer: string; counts: readonly number[]; as: PlacedAs },
  ): Promise<{ path: string; done: () => Promise<void> }> {
    const { name, printer, counts, as } = asked;
    const job = await this.#view(await this.#own(userId, id));
    const found = job.projects[project];
    const group = job.request.groups[found?.group ?? -1];
    const own = job.request.printers.find(
      (each) =>
        each.printerProfileId === found?.printerProfileId && each.versionId === found.versionId,
    );
    if (found === undefined || group === undefined || own === undefined)
      throw new FillJobNotFoundError(id);
    // While it is searched, a fuller bed may have taken the place of the one a person saw last.
    const key = this.#keyOf(await this.#own(userId, id), project) as string;
    const live = this.#active?.job.id === id ? this.#active.searches?.view().get(key) : undefined;
    const beds = counts.map((count) => {
      const placements =
        live?.found.beds.get(count) ??
        found.search.beds.find((each) => each.count === count)?.placements;
      if (placements === undefined) throw new NoSuchBedError(`There is no bed with ${count}`);
      return { name: fillBedName(name, count, printer), placements };
    });
    const offset = found.search.bed?.offset ?? [0, 0];
    const parts = group.items.map(({ part }) => part);
    const names = parts.map((part) => job.request.names?.[part] ?? null);
    const written = this.#writing.then(async () => {
      const dir = await this.#folder();
      const done = () => rm(dir, { recursive: true, force: true });
      const child = this.#child();
      try {
        await this.#open(child, dir, job.versionId);
        if (own.versionId !== job.versionId) await this.#settings(child, dir, own);
        const path = join(dir, 'filled.3mf');
        const versionId = settingsId(own);
        await child.write({ file: '', versionId, parts, names, as, beds, offset }, path);
        return { path, done };
      } catch (error) {
        await done();
        throw error;
      } finally {
        child.close();
      }
    });
    this.#writing = written.catch(() => {});
    return written;
  }

  async #own(userId: string, id: string): Promise<FillJob> {
    const job = await this.#deps.jobs.get(id);
    if (job === null || job.userId !== userId) throw new FillJobNotFoundError(id);
    return job;
  }

  #keyOf(job: FillJob, project: number | undefined): string | undefined {
    if (project === undefined) return undefined;
    const active = this.#activeOf(job);
    const request = active?.request ?? (job.request as FillRequest);
    const entry = entriesOf(job.sourceVersionId, request)[project];
    if (entry === undefined) throw new FillJobNotFoundError(job.id);
    return entry.key;
  }

  #activeOf(job: FillJob): Active | null {
    return this.#active?.job.id === job.id ? this.#active : null;
  }

  async #view(job: FillJob): Promise<FillJobView> {
    const active = this.#activeOf(job);
    const request = active?.request ?? (job.request as FillRequest);
    const results = active === null ? (job.results as Result[]) : this.#results(active);
    return {
      id: job.id,
      plateId: job.plateId,
      versionId: job.sourceVersionId,
      state: active === null ? job.state : 'running',
      problem: active === null ? (job.problem as JobProblem | null) : null,
      before: job.state === 'waiting' && active === null ? await this.#deps.jobs.ahead(job) : 0,
      request,
      projects: entriesOf(job.sourceVersionId, request).map(
        ({ printer: { printerProfileId, versionId }, group }, index) => ({
          printerProfileId,
          versionId,
          group,
          problem: results[index]?.problem ?? null,
          search: results[index]?.search ?? NOTHING,
        }),
      ),
    };
  }

  /** What was found so far, in the order of the request, and then of projects it had before. */
  #results(active: Active): Result[] {
    const before = new Map(active.results.map((result) => [result.key, result]));
    const asked = entriesOf(active.job.sourceVersionId, active.request);
    const results = asked.map(({ key, for: what }): Result => {
      const state = active.settings.get(what.versionId);
      const problem =
        state === undefined || state === 'loading' || state === 'ready' ? null : state;
      const search = active.searches?.saved(key) ?? before.get(key)?.search ?? null;
      return { key, problem, search };
    });
    return [...results, ...active.results.filter(({ left }) => left)];
  }

  /**
   * The results of a changed request: what was found for the same search stays, also while the
   * request goes without it.
   */
  #carried(
    sourceVersionId: string,
    results: readonly Result[],
    request: FillRequest,
    before: FillRequest | undefined,
  ): Result[] {
    const now = wantedOf(request);
    const known = new Map(
      results.map(({ key, problem, search, left }) => [
        key,
        // Other beds may have been wanted since.
        { key, problem, search: left && search !== null ? resumed(search, now) : search },
      ]),
    );
    const entries = entriesOf(sourceVersionId, request);
    const asked = new Set(entries.map(({ key }) => key));
    const left = [...known.values()].filter(
      ({ key, search }) => !asked.has(key) && search !== null && search.most > 0,
    );
    const searches = new Searches<ServerSearch>(never, 0);
    const wants = (wanted: Wanted) =>
      new Map(
        entries.map(({ key, for: what }) => [
          key,
          { for: what, wanted, saved: known.get(key)?.search ?? undefined },
        ]),
      );
    // First as it was asked before, then as now: the difference is what has to be looked for.
    if (before !== undefined) {
      const old = [...wants(wantedOf(before))].filter(([, { saved }]) => saved !== undefined);
      searches.update(new Map(old));
    }
    searches.update(wants(now));
    return [
      ...entries.map(({ key }) => ({
        key,
        problem: known.get(key)?.problem ?? null,
        search: searches.saved(key) ?? null,
      })),
      // The latest come first.
      ...left.slice(0, LEFT_MAX).map((result) => ({ ...result, left: true as const })),
    ];
  }

  /** Changes the searches of a job, whether it runs or not, and queues it when that leaves work. */
  async #change(
    job: FillJob,
    change: (searches: Searches<ServerSearch>, key: string, result: Result) => void,
    again: (result: Result) => boolean = () => false,
  ): Promise<FillJobView> {
    const active = this.#activeOf(job);
    if (active?.searches != null) {
      for (const result of this.#results(active)) {
        if (result.left) continue;
        if (result.problem !== null && again(result)) {
          const entry = entriesOf(job.sourceVersionId, active.request).find(
            ({ key }) => key === result.key,
          );
          if (entry !== undefined) active.settings.delete(entry.for.versionId);
        } else change(active.searches, result.key, result);
      }
      this.#sync(active);
      return this.#view(active.job);
    }
    if (active !== null) await this.#end(active, 'ended', null);
    const request = job.request as FillRequest;
    const results = active === null ? (job.results as Result[]) : active.results;
    const searches = new Searches<ServerSearch>(never, 0);
    searches.update(
      new Map(
        entriesOf(job.sourceVersionId, request).map(({ key, for: what }, index) => [
          key,
          { for: what, wanted: wantedOf(request), saved: results[index]?.search ?? undefined },
        ]),
      ),
    );
    const next = results.map((result): Result => {
      if (result.left || (result.problem !== null && !again(result))) return result;
      change(searches, result.key, result);
      return { key: result.key, problem: null, search: searches.saved(result.key) ?? null };
    });
    const waits = next.some(unfinished);
    const now = this.#deps.clock.now();
    return this.#view(
      await this.#deps.jobs.put({
        ...job,
        results: next,
        state: waits ? 'waiting' : 'ended',
        problem: null,
        queuedAt: job.state === 'waiting' ? job.queuedAt : now,
        endedAt: waits ? null : now,
      }),
    );
  }

  /** Takes the next job when none runs. */
  #next(): void {
    void this.#inTurn(async () => {
      if (this.#active !== null || this.#stopping) return;
      const job = await this.#deps.jobs.next();
      if (job === null) return;
      await this.#deps.jobs.save(job.id, { state: 'running' });
      const active: Active = {
        job: { ...job, state: 'running' },
        request: job.request as FillRequest,
        results: job.results as Result[],
        dir: await this.#folder(),
        child: this.#child((fault) => {
          active.fault = fault;
        }),
        fault: null,
        searches: null,
        settings: new Map(),
        dirty: null,
      };
      this.#active = active;
      void this.#begin(active);
    }).catch((error: unknown) => this.#deps.onError(error, 'Starting a fill job failed'));
  }

  async #begin(active: Active): Promise<void> {
    const { job, child, dir } = active;
    let problem: JobProblem | null = null;
    try {
      const parts = await this.#open(child, dir, job.sourceVersionId);
      const asked = active.request.groups.flatMap(({ items }) => items.map(({ part }) => part));
      if (asked.some((part) => part >= parts)) problem = 'parts';
    } catch (error) {
      problem = this.#problemOf(error);
    }
    await this.#inTurn(async () => {
      if (this.#active !== active) return;
      if (problem !== null) return this.#end(active, 'failed', problem);
      active.settings.set(job.sourceVersionId, 'ready');
      active.searches = new Searches<ServerSearch>(child.search, 1);
      active.searches.subscribe(() => this.#changed(active));
      this.#sync(active);
    });
  }

  /** Makes the searches of the running job the asked ones, once their settings are open. */
  #sync(active: Active): void {
    const { searches, settings, child, dir, job } = active;
    if (searches === null) return;
    const saved = new Map(active.results.map(({ key, search }) => [key, search]));
    const entries = entriesOf(job.sourceVersionId, active.request);
    const printers = new Map(entries.map(({ for: what, printer }) => [what.versionId, printer]));
    for (const [id, printer] of printers) {
      if (settings.has(id)) continue;
      settings.set(id, 'loading');
      void this.#settings(child, dir, printer)
        .then(
          () => 'ready' as const,
          (error: unknown) => {
            const problem = this.#problemOf(error);
            // The child is gone, and with it the searches; the job says why.
            return problem === 'memory' ||
              problem === 'silent' ||
              problem === 'died' ||
              problem === 'parts'
              ? ('ready' as const)
              : problem;
          },
        )
        .then((state) => {
          if (this.#active !== active) return;
          settings.set(id, state);
          this.#sync(active);
        });
    }
    const wanted = wantedOf(active.request);
    searches.update(
      new Map(
        entries
          .filter(({ for: what }) => settings.get(what.versionId) === 'ready')
          .map(({ key, for: what }) => [
            key,
            { for: what, wanted, saved: saved.get(key) ?? undefined },
          ]),
      ),
    );
    this.#changed(active);
  }

  /** Saves the running job soon, and ends it when nothing is left to look for. */
  #changed(active: Active): void {
    if (this.#active !== active) return;
    const done = () => {
      const settled = [...active.settings.values()].every((state) => state !== 'loading');
      return settled && !this.#results(active).some(unfinished);
    };
    if (done()) {
      void this.#inTurn(async () => {
        if (this.#active !== active || !done()) return;
        await this.#end(active, active.fault === null ? 'ended' : 'failed', active.fault);
      }).catch((error: unknown) => this.#deps.onError(error, 'Ending a fill job failed'));
      return;
    }
    active.dirty ??= setTimeout(() => {
      active.dirty = null;
      void this.#inTurn(async () => {
        if (this.#active !== active) return;
        await this.#deps.jobs.save(active.job.id, { results: this.#results(active) });
      }).catch((error: unknown) => this.#deps.onError(error, 'Saving a fill job failed'));
    }, this.#deps.saveMs ?? SAVE_MS);
  }

  async #end(
    active: Active,
    state: 'ended' | 'interrupted' | 'failed',
    problem: JobProblem | null,
  ): Promise<void> {
    const results = this.#results(active);
    active.results = results;
    this.#active = null;
    if (active.dirty !== null) clearTimeout(active.dirty);
    active.searches?.close();
    active.child.close();
    await this.#deps.jobs.save(active.job.id, {
      results,
      state,
      problem,
      endedAt: this.#deps.clock.now(),
    });
    await rm(active.dir, { recursive: true, force: true });
    this.#next();
  }

  #child(onFault?: (fault: ChildFault) => void): FillChild {
    return this.#deps.startChild({
      onSearchError: (message) =>
        this.#deps.onError(new Error(message), 'A search for a bed failed'),
      onFault: (fault, detail) => {
        onFault?.(fault);
        this.#deps.onError(
          new ChildEndedError(fault),
          `The process that fills beds ended: ${detail}`,
        );
      },
    });
  }

  async #folder(): Promise<string> {
    await mkdir(this.#deps.dir, { recursive: true });
    return mkdtemp(join(this.#deps.dir, 'job-'));
  }

  /** Copies a version's project to where the child reads it. */
  async #copy(dir: string, versionId: string): Promise<{ path: string; plate: number | null }> {
    const project = await this.#deps.projects.project(versionId);
    const file = project === null ? null : await this.#deps.files.stat(project.sha256);
    if (project === null || file === null) throw new ProblemError('gone');
    const path = join(dir, `${versionId}.3mf`);
    await pipeline(await this.#deps.files.open(file), createWriteStream(path));
    return { path, plate: project.plateIndex };
  }

  /** Opens the source; returns how many different parts its plate has. */
  async #open(child: FillChild, dir: string, versionId: string): Promise<number> {
    const { path, plate } = await this.#copy(dir, versionId);
    if (plate === null) throw new ProblemError('plate');
    const opened = await child.openSource(versionId, path, plate);
    if (!opened.ok) throw new ProblemError(opened.problem);
    return opened.value.parts;
  }

  async #settings(child: FillChild, dir: string, printer: AskedPrinter): Promise<void> {
    const { versionId } = printer;
    if (versionId === null) return child.openBare(bareOf(printer));
    const { path, plate } = await this.#copy(dir, versionId);
    const opened = await child.openSettings(versionId, path, plate);
    if (!opened.ok) throw new ProblemError(opened.problem);
  }

  #problemOf(error: unknown): JobProblem {
    if (error instanceof ProblemError) return error.problem;
    if (error instanceof ChildEndedError) return error.fault;
    this.#deps.onError(error, 'A fill job failed');
    return 'died';
  }

  #inTurn<T>(act: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(act);
    this.#turn = result.catch(() => {});
    return result;
  }
}

/** A project that cannot be used, as an error on the way out. */
export class ProblemError extends Error {
  readonly problem: SettingsProblem;

  constructor(problem: SettingsProblem) {
    super(`the project cannot be used: ${problem}`);
    this.problem = problem;
  }
}
