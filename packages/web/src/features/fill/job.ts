import {
  bedsOf,
  resumed,
  type SavedSearch,
  type SearchView,
  type SourcePart,
  type Wanted,
} from '@plastic-barrel/fill';
import type { paths } from '@plastic-barrel/sdk';
import { type GroupItem, groupsOf, type How } from './plan.ts';

export type FillAnswer =
  paths['/api/fills']['get']['responses'][200]['content']['application/json'];
/** A search for filled beds that the server runs. */
export type FillJob = NonNullable<FillAnswer['job']>;
export type FillAsk = NonNullable<
  paths['/api/fills']['post']['requestBody']
>['content']['application/json'];
type JobProject = FillJob['projects'][number];

/** What a person set on the page. */
export interface Choices {
  how: How;
  /** 0 for a part that is left out. */
  perSet: number[];
  wanted: Wanted;
  spacing: number;
  /** `versionId` gives the settings; null for a project without any. */
  printers: Array<{ profileId: string; versionId: string | null }>;
  /** What the parts of the source are called in the projects; left out for their own names. */
  names?: string[];
}

/** The page's request of the server. */
export function askOf(
  versionId: string,
  groups: ReadonlyArray<{ items: readonly GroupItem[] }>,
  { wanted, spacing, printers, names }: Omit<Choices, 'how' | 'perSet'>,
): FillAsk {
  return {
    versionId,
    groups: groups.map(({ items }) => ({
      items: items.map(({ part, count }) => ({ part, count })),
    })),
    counts: [...wanted.counts],
    most: wanted.most,
    spacing,
    printers: printers.map((printer) => ({
      printerProfileId: printer.profileId,
      versionId: printer.versionId,
    })),
    ...(names === undefined ? {} : { names: [...names] }),
  };
}

/** What a job was asked for, in the form of `askOf`, so that the two can be compared. */
export const askedOf = ({ versionId, request }: FillJob): FillAsk =>
  askOf(versionId, request.groups, {
    wanted: { counts: request.counts, most: request.most },
    spacing: request.spacing,
    printers: request.printers.map(({ printerProfileId, versionId: id }) => ({
      profileId: printerProfileId,
      versionId: id,
    })),
    ...(request.names === undefined ? {} : { names: request.names }),
  });

/** Names a request. The order of its printers is only that of the list on the page. */
export const askKey = ({ printers, ...ask }: FillAsk): string =>
  JSON.stringify({
    ...ask,
    printers: printers.map((printer) => JSON.stringify(printer)).sort(),
  });

/** The page's choices that lead to a job; null for a job this page cannot have made. */
export function choicesOf(job: FillJob, parts: readonly SourcePart[]): Choices | null {
  const { groups, counts, most, spacing, printers, names } = job.request;
  // One part on its own is a set of one as well, and has the same beds.
  const how: How = groups.length > 1 ? 'each' : 'sets';
  const items = groups.flatMap((group) => group.items);
  const perSet = parts.map(({ copies }, part) => {
    const count = items.find((item) => item.part === part)?.count ?? 0;
    return how === 'each' && count > 0 ? copies : count;
  });
  const profiles = printers.map(({ printerProfileId }) => printerProfileId);
  const same =
    JSON.stringify(groupsOf(parts, how, perSet).map(({ items }) => items)) ===
    JSON.stringify(groups.map(({ items }) => items.map(({ part, count }) => ({ part, count }))));
  if (!same || new Set(profiles).size !== profiles.length) return null;
  return {
    how,
    perSet,
    wanted: { counts, most },
    spacing,
    printers: printers.map(({ printerProfileId, versionId }) => ({
      profileId: printerProfileId,
      versionId,
    })),
    ...(names === undefined ? {} : { names }),
  };
}

/** Names the search for one project on one printer, in the browser and on the server alike. */
export const keyOf = (
  printer: Choices['printers'][number],
  items: readonly GroupItem[],
  spacing: number,
): string =>
  JSON.stringify([
    printer.profileId,
    printer.versionId,
    items.map(({ part, count }) => [part, count]),
    spacing,
  ]);

/** One project of a job, as the page shows a search of its own. */
export interface JobSearch {
  /** Which project of the job it is. */
  project: number;
  problem: JobProject['problem'];
  view: SearchView;
}

export function searchesOf(job: FillJob): Map<string, JobSearch> {
  // Nothing goes on by itself in such a job.
  const over = job.state === 'interrupted' || job.state === 'failed';
  return new Map(
    job.projects.map((found, project) => {
      const printer = { profileId: found.printerProfileId, versionId: found.versionId };
      const items = job.request.groups[found.group]?.items ?? [];
      const broken = over && isRunning(found);
      return [
        keyOf(printer, items, job.request.spacing),
        {
          project,
          problem: found.problem,
          view: {
            state: broken ? 'stopped' : found.state,
            found: {
              beds: new Map(found.beds.map(({ count, placements }) => [count, placements])),
              most: found.most,
              aimed: found.aimed,
              tried: found.tried,
            },
            bed: found.bed === null ? null : bedOf(found.bed),
            refusal: found.refusal as SearchView['refusal'],
            dense: found.dense,
          },
        },
      ];
    }),
  );
}

/** A search as it was elsewhere, for the browser to go on from. */
export function savedOf({ found, ...view }: SearchView, wanted: Wanted): SavedSearch {
  const beds = [...found.beds].map(([count, placements]) => ({ count, placements }));
  return resumed({ ...view, ...found, beds, runs: 1 }, wanted);
}

const areasOf = (areas: NonNullable<SearchView['bed']>['bed']['allowed'] = []) =>
  areas.map((area) => area.map((point) => [...point]));

/** What the browser found, for the server to go on from. */
export function foundOf(
  printer: Choices['printers'][number],
  group: number,
  { found, bed, refusal, state, dense }: SearchView,
  wanted: Wanted,
): NonNullable<FillAsk['found']>[number] {
  return {
    printerProfileId: printer.profileId,
    versionId: printer.versionId,
    group,
    state,
    refusal: refusal && { reason: refusal.reason, part: refusal.part ?? null },
    dense,
    bed: bed && {
      width: bed.bed.width,
      depth: bed.bed.depth,
      allowed: areasOf(bed.bed.allowed),
      excluded: areasOf(bed.bed.excluded),
      offset: [...bed.offset],
    },
    most: found.most,
    aimed: found.aimed,
    tried: found.tried,
    beds: bedsOf(found, { ...wanted, most: true }).map((count) => ({
      count,
      placements: [...(found.beds.get(count) ?? [])],
    })),
  };
}

function bedOf({ offset, ...bed }: NonNullable<JobProject['bed']>): SearchView['bed'] {
  return { bed, offset } as unknown as SearchView['bed'];
}

export const isRunning = ({ state }: Pick<SearchView, 'state'>): boolean =>
  state === 'waiting' || state === 'searching';

/** Whether the server still has work on it. */
export const isWorking = (job: FillJob): boolean =>
  job.state === 'waiting' || job.state === 'running';
