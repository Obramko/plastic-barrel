import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  describeBed,
  effectiveSettings,
  FILL_COMPUTE_AT,
  type FillComputeAt,
  fillFileName,
  PART_NAME_MAX,
} from '@plastic-barrel/core';
import {
  CatalogRuleError,
  type PlateRepository,
  type PrinterModelRepository,
  type SettingsRepository,
} from '@plastic-barrel/db';
import type { FarmBed, PlacedAs } from '@plastic-barrel/fill';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Type, { type Static } from 'typebox';
import { fail } from '../errors.ts';
import { encodeName } from '../files.ts';
import { ChildEndedError } from '../fill/child-process.ts';
import {
  FillJobNotFoundError,
  type FillJobs,
  type FillJobView,
  type FoundElsewhere,
  NoSuchBedError,
  ProblemError,
} from '../fill/fill-jobs.ts';
import type { ProjectService } from '../projects.ts';
import { ErrorBody, IdParams } from '../schemas.ts';
import { sendCatalogRuleError } from './catalog-rules.ts';

type JobState = FillJobView['state'];
type SearchState = FillJobView['projects'][number]['search']['state'];

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const Uuid = Type.String({ format: 'uuid' });
const Count = Type.Integer({ minimum: 1, maximum: 1000 });

/** The most searches one job may hold, printers times groups. */
const MAX_PROJECTS = 100;
/** Beds found elsewhere hold a place for every part. */
const BODY_MAX = 16 * 1024 * 1024;

const Request = {
  groups: Type.Array(
    Type.Object({
      items: Type.Array(
        Type.Object({
          part: Type.Integer({
            minimum: 0,
            maximum: 999,
            description:
              'Which of the different parts of the version’s plate, from 0, in the order its project has them.',
          }),
          count: Count,
        }),
        { minItems: 1, maxItems: 200, description: 'The parts of one set.' },
      ),
    }),
    {
      maxItems: MAX_PROJECTS,
      description: 'What to fill beds with; each gets projects of its own.',
    },
  ),
  counts: Type.Array(Count, {
    maxItems: 50,
    uniqueItems: true,
    description: 'How many sets each bed is to hold.',
  }),
  most: Type.Boolean({ description: 'Also a bed with as many sets as fit.' }),
  spacing: Type.Number({ minimum: 0, maximum: 50, description: 'Millimetres between two parts.' }),
  names: Type.Optional(
    Type.Array(Type.String({ maxLength: PART_NAME_MAX }), {
      maxItems: 1000,
      description:
        'What the projects call the parts, in the order the version’s project has them; its own names without it. An empty one leaves that part its name. A request with nothing else changed starts no search.',
    }),
  ),
};
const Printer = {
  printerProfileId: Uuid,
  versionId: Nullable(
    Type.String({
      format: 'uuid',
      description:
        'The plate version whose project gives the printer its settings. Null for projects without settings: they hold the layout on the bed the farm knows, and a person chooses the printer, filament and process in the slicer.',
    }),
  ),
};

const Points = Type.Array(Type.Array(Type.Number()));

const ProjectSchema = Type.Object({
  ...Printer,
  group: Type.Integer({ description: 'Which of the request’s groups, from 0.' }),
  state: Type.Unsafe<SearchState>({
    type: 'string',
    enum: ['waiting', 'searching', 'ended', 'stopped', 'refused', 'failed'] satisfies SearchState[],
    description:
      '`stopped` by a person; `refused`: this printer cannot take the parts, and `refusal` says why; `failed`: the search broke off and can go on.',
  }),
  problem: Nullable(
    Type.String({
      description:
        'Why nothing is looked for here: `gone` when the version has no project any more, or what is wrong with that project.',
    }),
  ),
  refusal: Nullable(
    Type.Object({
      reason: Type.String(),
      part: Nullable(Type.Integer({ description: 'The item of the group it is about, from 0.' })),
    }),
  ),
  bed: Nullable(
    Type.Object(
      {
        width: Type.Number(),
        depth: Type.Number(),
        allowed: Type.Array(Points),
        excluded: Type.Array(Points),
        offset: Type.Array(Type.Number(), {
          description: 'Where its front left corner is on the slicer’s bed.',
        }),
      },
      { description: 'The part of the bed laid out on; null until its search began.' },
    ),
  ),
  dense: Type.Boolean({ description: 'False once the denser search could not run.' }),
  most: Type.Integer({ description: 'The most sets found on one bed so far; 0 for none.' }),
  aimed: Type.Integer({
    description: 'A count up to this one is not looked for again unless `more` is asked for.',
  }),
  tried: Type.Integer({
    description:
      'A count up to this one was looked for to the end, so one above `most` does not fit.',
  }),
  beds: Type.Array(
    Type.Object({
      count: Type.Integer({ description: 'How many sets are on it.' }),
      placements: Type.Array(
        Type.Object({
          item: Type.Integer({ description: 'The item of the group, from 0.' }),
          x: Type.Number(),
          y: Type.Number(),
          angle: Type.Number({ description: 'Degrees, turned before it is moved.' }),
        }),
      ),
    }),
    { description: 'The beds of the wanted counts found so far, and the largest.' },
  ),
});

const { problem: _problem, ...FoundFields } = ProjectSchema.properties;

const FillBody = Type.Object({
  versionId: Type.String({
    format: 'uuid',
    description: 'The plate version whose slicer project the parts are taken from.',
  }),
  ...Request,
  printers: Type.Array(Type.Object(Printer), { maxItems: MAX_PROJECTS }),
  found: Type.Optional(
    Type.Array(Type.Object(FoundFields), {
      maxItems: MAX_PROJECTS,
      description:
        'What a search elsewhere has found for these printers and groups, in the form of the `projects` of a job. The server goes on from it, and it takes the place of what the job had found.',
    }),
  ),
});
type Found = NonNullable<Static<typeof FillBody>['found']>[number];

/** A search of a request in the form it is kept; null when its beds are not of that request. */
function foundIn({ groups, printers }: Static<typeof FillBody>, found: Found) {
  const { printerProfileId, versionId, group, bed, ...search } = found;
  const items = groups[group]?.items;
  const asked = printers.some(
    (printer) => printer.printerProfileId === printerProfileId && printer.versionId === versionId,
  );
  const whole = search.beds.every(
    ({ count, placements }) =>
      placements.every(({ item }) => items?.[item] !== undefined) &&
      items?.every(
        (each, index) =>
          placements.filter(({ item }) => item === index).length === each.count * count,
      ),
  );
  if (!asked || items === undefined || !whole) return null;
  const { offset, ...shape } = bed ?? { offset: [] };
  return {
    printerProfileId,
    versionId,
    group,
    search: { ...search, bed: bed === null ? null : { bed: shape, offset }, runs: 1 },
  } as unknown as FoundElsewhere;
}

const JobSchema = Type.Object({
  id: Uuid,
  plateId: Uuid,
  versionId: Uuid,
  state: Type.Unsafe<JobState>({
    type: 'string',
    enum: ['waiting', 'running', 'ended', 'interrupted', 'failed'] satisfies JobState[],
    description:
      '`interrupted` when the server stopped while it ran or its person paused it: `more` goes on with it. `failed` for the reason in `problem`.',
  }),
  problem: Nullable(
    Type.String({
      description:
        '`memory`, `silent` or `died` when its process ended; `parts` for a part the plate has not; `gone` or what is wrong with the source project.',
    }),
  ),
  before: Type.Integer({ description: 'How many jobs run or wait before it while it waits.' }),
  request: Type.Object({ ...Request, printers: Type.Array(Type.Object(Printer)) }),
  projects: Type.Array(ProjectSchema, {
    description:
      'One for each printer and group: the printers in their order, their groups within.',
  }),
});

const LatestSchema = Type.Object({
  computeAt: Type.Unsafe<FillComputeAt>({
    type: 'string',
    enum: [...FILL_COMPUTE_AT],
    description:
      'The farm’s setting `fillComputeAt`: whether the person chooses where to compute, or always the browser or the server.',
  }),
  job: Nullable(JobSchema),
});

const Only = Type.Object({
  project: Type.Optional(
    Type.Integer({ minimum: 0, description: 'Only this project of the job; all without it.' }),
  ),
});

const NotFound = fail('fill_job_not_found', 'No such fill job');

function jobOut(job: FillJobView): Static<typeof JobSchema> {
  return {
    ...job,
    request: {
      ...job.request,
      printers: job.request.printers.map(({ bed: _, nozzles: __, ...printer }) => printer),
    },
    projects: job.projects.map(({ search, ...project }) => {
      const { bed, runs: _, ...rest } = search;
      const shape = bed?.bed;
      return {
        ...project,
        ...rest,
        beds: rest.beds.map(({ count, placements }) => ({ count, placements: [...placements] })),
        bed:
          bed === null || shape === undefined
            ? null
            : {
                width: shape.width,
                depth: shape.depth,
                allowed: (shape.allowed ?? []).map((area) => area.map((point) => [...point])),
                excluded: (shape.excluded ?? []).map((area) => area.map((point) => [...point])),
                offset: [...bed.offset],
              },
      };
    }),
  };
}

/** The searches for filled beds that the server runs (fill the plate design 3 and 7). */
export function fillRoutes(
  app: FastifyInstance,
  deps: {
    fillJobs: FillJobs;
    plates: Pick<PlateRepository, 'version'>;
    models: Pick<PrinterModelRepository, 'getProfile' | 'getModel'>;
    projects: Pick<ProjectService, 'project'>;
    settings: Pick<SettingsRepository, 'farm'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['plates'];
  const config = { permission: 'files.upload' } as const;
  const userOf = (request: FastifyRequest) => request.principal?.userId as string;
  const computeAt = async () => effectiveSettings(await deps.settings.farm(), {}).fillComputeAt;

  async function knownOf(printerProfileId: string) {
    const profile = await deps.models.getProfile(printerProfileId);
    if (profile === null) {
      throw new CatalogRuleError('unknown_printer_profile', 'No such printer profile');
    }
    const bed = profile.bed ?? (await deps.models.getModel(profile.modelId))?.bed ?? null;
    const farmBed: FarmBed | null = bed && { ...bed, ...describeBed(bed.polygon) };
    return { bed: farmBed, nozzles: profile.nozzleDiameters };
  }

  async function answer(reply: FastifyReply, work: () => Promise<FillJobView>) {
    try {
      return jobOut(await work());
    } catch (error) {
      if (error instanceof FillJobNotFoundError) return reply.code(404).send(NotFound);
      throw error;
    }
  }

  api.post(
    '/api/fills',
    {
      config,
      bodyLimit: BODY_MAX,
      schema: {
        tags,
        description:
          'Starts the search for filled beds on the server, or changes the one the caller has for this plate: the beds found for the same printer, file, parts and spacing stay. The server runs one job at a time at the lowest priority; a person has one unfinished job, and one for another plate ends. 403 `fill_in_browser_only` when the farm computes in the browser only; 404 `version_not_found`; 404 `project_not_found` for a version without a project whose plate the farm knows; 400 `unknown_profile`.',
        body: FillBody,
        response: { 200: JobSchema, 400: ErrorBody, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await computeAt()) === 'browser') {
        return reply
          .code(403)
          .send(fail('fill_in_browser_only', 'This farm fills beds in the browser only'));
      }
      const { versionId, printers, found: brought = [], ...rest } = request.body;
      if (rest.groups.length * printers.length > MAX_PROJECTS) {
        return reply
          .code(400)
          .send(fail('invalid_request', `A job holds at most ${MAX_PROJECTS} projects`));
      }
      const found = brought.flatMap((each) => foundIn(request.body, each) ?? []);
      if (found.length !== brought.length) {
        return reply
          .code(400)
          .send(fail('invalid_request', 'A bed in `found` does not hold what was asked for'));
      }
      const version = await deps.plates.version(versionId);
      if (version === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      if ((await deps.projects.project(versionId))?.plateIndex == null) {
        return reply
          .code(404)
          .send(fail('project_not_found', 'The version has no project with its plate'));
      }
      try {
        const known = await Promise.all(
          printers.map(async (printer) => ({
            ...printer,
            ...(await knownOf(printer.printerProfileId)),
          })),
        );
        if (known.some((printer) => printer.versionId === null && printer.bed === null)) {
          return reply
            .code(400)
            .send(fail('invalid_request', 'The farm does not know the bed of a printer profile'));
        }
        const asked = { ...rest, printers: known };
        return jobOut(
          await deps.fillJobs.ask(userOf(request), version.plateId, versionId, asked, found),
        );
      } catch (error) {
        if (error instanceof CatalogRuleError) {
          return sendCatalogRuleError(reply, error, { notFound: 'plate_not_found' });
        }
        throw error;
      }
    },
  );

  api.get(
    '/api/fills',
    {
      config,
      schema: {
        tags,
        description:
          'The caller’s search for filled beds of a plate, and where this farm computes them. A job is kept for a week after it ended.',
        querystring: Type.Object({ plateId: Uuid }),
        response: { 200: LatestSchema },
      },
    },
    async (request) => {
      const job = await deps.fillJobs.latest(userOf(request), request.query.plateId);
      return { computeAt: await computeAt(), job: job === null ? null : jobOut(job) };
    },
  );

  api.get(
    '/api/fills/:id',
    {
      config,
      schema: {
        tags,
        description:
          'A search for filled beds with what it found so far. Only its maker sees it (404 `fill_job_not_found`).',
        params: IdParams,
        response: { 200: JobSchema, 404: ErrorBody },
      },
    },
    (request, reply) => answer(reply, () => deps.fillJobs.get(userOf(request), request.params.id)),
  );

  api.post(
    '/api/fills/:id/stop',
    {
      config,
      schema: {
        tags,
        description:
          'Ends the search for one project of the job or for all; the beds found stay. 404 `fill_job_not_found`.',
        params: IdParams,
        body: Only,
        response: { 200: JobSchema, 404: ErrorBody },
      },
    },
    (request, reply) =>
      answer(reply, () =>
        deps.fillJobs.enough(userOf(request), request.params.id, request.body.project),
      ),
  );

  api.post(
    '/api/fills/:id/pause',
    {
      config,
      schema: {
        tags,
        description:
          'Ends the work on a job for now, such as when its person goes on elsewhere: it becomes `interrupted` and its beds stay. Unlike `stop` it does not say that the beds are enough, so the same request goes on from them. 404 `fill_job_not_found`.',
        params: IdParams,
        response: { 200: JobSchema, 404: ErrorBody },
      },
    },
    (request, reply) =>
      answer(reply, () => deps.fillJobs.pause(userOf(request), request.params.id)),
  );

  api.post(
    '/api/fills/:id/more',
    {
      config,
      schema: {
        tags,
        description:
          'Looks for more than was found, for one project of the job or for all, with other layouts than before. A job that was interrupted goes on with what was left. 404 `fill_job_not_found`; 403 `fill_in_browser_only`.',
        params: IdParams,
        body: Only,
        response: { 200: JobSchema, 403: ErrorBody, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await computeAt()) === 'browser') {
        return reply
          .code(403)
          .send(fail('fill_in_browser_only', 'This farm fills beds in the browser only'));
      }
      return answer(reply, () =>
        deps.fillJobs.more(userOf(request), request.params.id, request.body.project),
      );
    },
  );

  api.get(
    '/api/fills/:id/projects/:project',
    {
      config,
      schema: {
        tags,
        description:
          'Writes a slicer project (3MF) with the beds found for one project of the job and downloads it. Name the beds as `POST /api/plates/fill` answered, so that the farm knows them when they are sent. 404 `fill_job_not_found`; 404 `fill_bed_not_found` for a count without a bed; 404 `project_not_found` when a version lost its project; 409 `fill_not_written` when the project cannot be written, such as for want of memory.',
        params: Type.Object({ ...IdParams.properties, project: Type.Integer({ minimum: 0 }) }),
        querystring: Type.Object({
          name: Type.String({
            minLength: 1,
            maxLength: 200,
            description:
              'What its beds are named after: `Bracket` gives `Bracket ×5 – Cat Tower 0.4` with the name of the printer profile.',
          }),
          counts: Type.String({
            pattern: '^\\d{1,4}(,\\d{1,4}){0,50}$',
            description: 'The beds it gets, by their counts, such as `1,5,23`.',
          }),
          as: Type.Optional(
            Type.Unsafe<PlacedAs>({
              type: 'string',
              enum: ['copies', 'instances'] satisfies PlacedAs[],
              description:
                'Whether every part on a bed is an object of its own, `copies`, or an instance of one object. `copies` without it, and always in a project without settings.',
            }),
          ),
        }),
        response: { 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id, project } = request.params;
      const { name, as = 'copies' } = request.query;
      const counts = [...new Set(request.query.counts.split(',').map(Number))];
      let written: Awaited<ReturnType<FillJobs['write']>>;
      let printer: string;
      try {
        const job = await deps.fillJobs.get(userOf(request), id);
        const profileId = job.projects[project]?.printerProfileId;
        if (profileId === undefined) throw new FillJobNotFoundError(id);
        printer = (await deps.models.getProfile(profileId))?.name ?? '';
        const asked = { name, printer, counts, as };
        written = await deps.fillJobs.write(userOf(request), id, project, asked);
      } catch (error) {
        if (error instanceof FillJobNotFoundError) return reply.code(404).send(NotFound);
        if (error instanceof NoSuchBedError) {
          return reply.code(404).send(fail('fill_bed_not_found', error.message));
        }
        if (error instanceof ProblemError && error.problem === 'gone') {
          return reply
            .code(404)
            .send(fail('project_not_found', 'The version has no project any more'));
        }
        if (error instanceof ProblemError || error instanceof ChildEndedError) {
          return reply.code(409).send(fail('fill_not_written', error.message));
        }
        throw error;
      }
      const { path, done } = written;
      const file = encodeName(`${fillFileName([name, printer])}.3mf`);
      const { size } = await stat(path);
      const stream = createReadStream(path);
      stream.on('close', () => void done());
      return reply
        .header('Content-Type', 'model/3mf')
        .header('Content-Length', size)
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', `attachment; filename*=UTF-8''${file}`)
        .send(stream as never);
    },
  );
}
