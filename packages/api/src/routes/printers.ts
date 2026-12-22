import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type ClearOutcome,
  type Clock,
  CONFIG_FILE_MAX_BYTES,
  type DecideInput,
  type FarmHooks,
  type FarmRuntime,
  PlateInUseError,
  PrinterFileError,
  type RepairDetails,
  RepairDetailsError,
  repairDetails,
} from '@plastic-barrel/core';
import {
  FileStorageError,
  type FileStore,
  IMAGE_KIND,
  type PrinterLogEntry as LogEntry,
  ModelRuleError,
  NameTakenError,
  PlaceRuleError,
  PowerSourceRuleError,
  type PrinterLogRepository,
  type PrinterRepository,
  PrinterRuleError,
  type PrintRunRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { ClearError, type ClearRequest, type PlateClearing } from '../clearing.ts';
import { fail } from '../errors.ts';
import { receiveUpload, sendFileError } from '../files.ts';
import { shownBy, showsPrinter } from '../kiosk-shows.ts';
import type { PlayerRuntime } from '../player-runtime.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { DecisionSchema, decisionOut } from '../scheduler-decisions.ts';
import {
  ApiKey,
  BaseUrl,
  CameraName,
  DisplayName,
  ErrorBody,
  HostInfo,
  IdParams,
  PICTURE_LIMIT_TEXT,
  PictureBody,
  Placement,
  PrinterFile,
  PrinterFileContent,
  PrinterLogEntry,
  PrinterView,
  RepeatResult,
  SensorTools,
  Tags,
  TemperatureHistory,
  TemperatureSeriesId,
} from '../schemas.ts';
import { placeRuleCode, placeRuleStatus } from './places.ts';
import { powerSourceRuleBody, powerSourceRuleStatus } from './power-sources.ts';
import { actorOf } from './printer-control.ts';
import { modelRuleStatus } from './printer-models.ts';

const NotFound = fail('printer_not_found', 'No such printer');

const ProfileId = Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
  description: 'The printer’s profile (spec 3.2b); null for none.',
});

// `null` comes first: the body parser coerces a `null` to "" for a string branch that is tried before it.
const PowerSourceId = Type.Union([Type.Null(), Type.String({ format: 'uuid' })], {
  description:
    'The printer’s own power source while it heats (`GET /api/power-sources`); null follows its ' +
    'place, then its location, and with none of them the printer has no limit. It must be in the ' +
    'printer’s location (400 `power_source_other_location`). The start cost is the setting ' +
    '`startCost` (`/api/printers/:id/settings`).',
});

// `null` first, as for `PowerSourceId`.
const FilesFromPrinterId = Type.Union([Type.Null(), Type.String({ format: 'uuid' })], {
  description:
    'The printer that owns the `gcodes` folder this one shares (M2b spec 3.2); null for a folder ' +
    'of its own. The printers then use one set of file records, and the owner’s path prefix and ' +
    'file names. 409 `printer_folder_self`, `printer_folder_gone`, `printer_folder_not_own` for ' +
    'a printer that takes its files from another, `printer_folder_in_use` for a printer others ' +
    'take their files from, or `printer_has_run` while the printer has a run that has not ended.',
});

const FILE_PROBLEM_STATUS = { not_found: 404, too_large: 413, unavailable: 503 } as const;
const FILE_PROBLEM_TEXT = {
  not_found: 'The printer has no such config file',
  too_large: `The file is larger than ${CONFIG_FILE_MAX_BYTES} bytes`,
  unavailable: 'The printer cannot be asked right now',
} as const;

export function printerRoutes(
  app: FastifyInstance,
  deps: {
    clock: Clock;
    farm: FarmRuntime;
    printers: PrinterRepository;
    printerLog: PrinterLogRepository;
    runs: PrintRunRepository;
    files: FileStore;
    hooks: FarmHooks;
    blocks: Pick<PrintBlocks, 'featureOn' | 'load'>;
    clearing: PlateClearing;
    /** The scheduler at work, asked once the plates are off. */
    player: () => Pick<PlayerRuntime, 'run' | 'last'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['printers'];

  api.get(
    '/api/printers',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: { tags, response: { 200: Type.Array(PrinterView) } },
    },
    async (request) => {
      const shows = shownBy(request.principal);
      return deps.farm
        .views()
        .filter((view) => showsPrinter(shows, view))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  );

  api.get(
    '/api/printers/:id',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: { tags, params: IdParams, response: { 200: PrinterView, 404: ErrorBody } },
    },
    async (request, reply) => deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound),
  );

  api.get(
    '/api/printers/:id/temperatures',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description:
          'Heaters and temperature sensors over the last minutes, one point every few seconds. ' +
          'The server keeps two hours in memory; after a restart it starts from what the printer ' +
          'kept itself (about 20 minutes on Moonraker).',
        params: IdParams,
        querystring: Type.Object({
          minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 120, default: 60 })),
        }),
        response: { 200: TemperatureHistory, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      deps.farm.temperatures(request.params.id, (request.query.minutes ?? 60) * 60) ??
      reply.code(404).send(NotFound),
  );

  api.get(
    '/api/printers/:id/log',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'The printer log, newest first: each warning it reported (a hot or throttled host, a ' +
          'hot MCU, a stepper driver fault, a Klipper shutdown and more) from when it was raised ' +
          'until it cleared, and `info` entries such as a change of its configuration files. An ' +
          'archived printer has a log too. To page, pass the id of the last entry as `before`. ' +
          "A light command's device message is shown only to `lights.manage`.",
        params: IdParams,
        querystring: Type.Object({
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
          before: Type.Optional(
            Type.String({ format: 'uuid', description: 'Only entries after this one.' }),
          ),
        }),
        response: { 200: Type.Array(PrinterLogEntry), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.printers.status(request.params.id)) === null) {
        return reply.code(404).send(NotFound);
      }
      const entries = await deps.printerLog.list(request.params.id, {
        limit: request.query.limit ?? 50,
        before: request.query.before,
      });
      const canManageLights = request.principal?.permissions.has('lights.manage') === true;
      return entries.map(({ printerId: _printer, ...entry }) => forReader(entry, canManageLights));
    },
  );

  api.get(
    '/api/printers/:id/host',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'What the computer that runs the printer software reports about itself: OS, versions, ' +
          'CPU, memory, disk, network and uptime. The live parts follow the printer about once a ' +
          'second; ask again every few seconds to follow them.',
        params: IdParams,
        response: { 200: HostInfo, 404: ErrorBody },
      },
    },
    async (request, reply) =>
      deps.farm.hostInfo(request.params.id) ?? reply.code(404).send(NotFound),
  );

  api.get(
    '/api/printers/:id/config-files',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          "The printer's configuration files, by path, as the printer lists them now. Only the " +
          'names, sizes and times; the content needs `printers.manage`.',
        params: IdParams,
        response: { 200: Type.Array(PrinterFile), 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      try {
        return (await deps.farm.configFiles(request.params.id)) ?? reply.code(404).send(NotFound);
      } catch (error) {
        if (!(error instanceof PrinterFileError)) throw error;
        return reply.code(503).send({ error: FILE_PROBLEM_TEXT.unavailable });
      }
    },
  );

  api.get(
    '/api/printers/:id/config-files/content',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'One configuration file as text, read from the printer now and never written. Config ' +
          'files may hold secrets such as API keys, so this needs `printers.manage`. Only a path ' +
          `the printer lists (404 otherwise) of at most ${CONFIG_FILE_MAX_BYTES} bytes (413).`,
        params: IdParams,
        querystring: Type.Object({
          path: Type.String({
            minLength: 1,
            maxLength: 1024,
            description: 'As `GET /api/printers/{id}/config-files` lists it.',
          }),
        }),
        response: {
          200: PrinterFileContent,
          404: ErrorBody,
          413: ErrorBody,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { path } = request.query;
      try {
        const content = await deps.farm.readConfigFile(
          request.params.id,
          path,
          CONFIG_FILE_MAX_BYTES,
        );
        return content === null ? reply.code(404).send(NotFound) : { path, content };
      } catch (error) {
        if (!(error instanceof PrinterFileError)) throw error;
        return reply
          .code(FILE_PROBLEM_STATUS[error.problem])
          .send({ error: FILE_PROBLEM_TEXT[error.problem] });
      }
    },
  );

  api.get(
    '/api/printers/:id/connection',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description:
          'Where the core reaches the printer. The API key itself is never returned (spec 5.2.5).',
        params: IdParams,
        response: {
          200: Type.Object({
            adapter: Type.String(),
            baseUrl: Type.String(),
            hasApiKey: Type.Boolean(),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const printer = await deps.printers.get(request.params.id);
      if (printer === null) return reply.code(404).send(NotFound);
      return {
        adapter: printer.adapter,
        baseUrl: printer.baseUrl,
        hasApiKey: await deps.printers.hasSecret(printer.id),
      };
    },
  );

  api.post(
    '/api/printers',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        body: Type.Object({
          name: DisplayName,
          baseUrl: BaseUrl,
          apiKey: Type.Union([ApiKey, Type.Null()]),
          tags: Type.Optional(Tags),
          placement: Type.Optional(Type.Union([Placement, Type.Null()])),
          profileId: Type.Optional(ProfileId),
          powerSourceId: Type.Optional(PowerSourceId),
        }),
        response: { 201: PrinterView, 400: ErrorBody, 409: ErrorBody, 500: ErrorBody },
      },
    },
    async (request, reply) => {
      const fields = request.body;
      let created: Awaited<ReturnType<PrinterRepository['create']>>;
      try {
        created = await deps.printers.create({ adapter: 'moonraker', ...fields });
      } catch (error) {
        if (error instanceof PlaceRuleError)
          return reply.code(placeRuleStatus(error)).send(fail(placeRuleCode(error), error.message));
        if (error instanceof ModelRuleError)
          return reply.code(modelRuleStatus(error)).send(fail(error.code, error.message));
        if (error instanceof PowerSourceRuleError)
          return reply.code(powerSourceRuleStatus(error)).send(powerSourceRuleBody(error));
        if (error instanceof NameTakenError)
          return reply.code(409).send(fail('name_taken', error.message));
        throw error;
      }
      await deps.farm.reload(created.id);
      const view = deps.farm.view(created.id);
      if (view === null)
        return reply
          .code(500)
          .send(fail('printer_not_started', 'Printer was created but did not start'));
      return reply.code(201).send(view);
    },
  );

  api.patch(
    '/api/printers/:id',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        params: IdParams,
        body: Type.Object({
          name: Type.Optional(DisplayName),
          baseUrl: Type.Optional(BaseUrl),
          apiKey: Type.Optional(Type.Union([ApiKey, Type.Null()])),
          tags: Type.Optional(Tags),
          placement: Type.Optional(Type.Union([Placement, Type.Null()])),
          profileId: Type.Optional(ProfileId),
          powerSourceId: Type.Optional(PowerSourceId),
          filesFromPrinterId: Type.Optional(FilesFromPrinterId),
          sensorTools: Type.Optional(SensorTools),
        }),
        response: { 200: PrinterView, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const existing = await deps.printers.get(request.params.id);
      if (existing === null) return reply.code(404).send(NotFound);
      const { filesFromPrinterId, sensorTools = {} } = request.body;
      // A choice kept for a sensor or a tool the printer no longer lists is not asked about again.
      const changed = Object.entries(sensorTools).filter(
        ([sensor, tool]) => existing.sensorTools[sensor] !== tool,
      );
      if (changed.some(([, tool]) => existing.tools.every((on) => on.tool !== tool))) {
        return reply.code(409).send(fail('no_such_tool', 'The printer has no such tool'));
      }
      // A run keeps the folder its file lies in: the busy check and its last check look there.
      if (
        filesFromPrinterId !== undefined &&
        filesFromPrinterId !== existing.filesFromPrinterId &&
        (await deps.runs.open(request.params.id)) !== null
      ) {
        return reply
          .code(409)
          .send(fail('printer_has_run', 'The printer has a run that has not ended'));
      }
      try {
        await deps.printers.update(request.params.id, request.body);
      } catch (error) {
        if (error instanceof PlaceRuleError)
          return reply.code(placeRuleStatus(error)).send(fail(placeRuleCode(error), error.message));
        if (error instanceof ModelRuleError)
          return reply.code(modelRuleStatus(error)).send(fail(error.code, error.message));
        if (error instanceof PowerSourceRuleError)
          return reply.code(powerSourceRuleStatus(error)).send(powerSourceRuleBody(error));
        if (error instanceof NameTakenError)
          return reply.code(409).send(fail('name_taken', error.message));
        if (error instanceof PrinterRuleError)
          return reply.code(409).send(fail(`printer_${error.code}`, error.message));
        throw error;
      }
      // Only a new address or key needs a new connection; a move or a rename keeps it online.
      const reconnect =
        request.body.apiKey !== undefined ||
        (request.body.baseUrl !== undefined && request.body.baseUrl !== existing.baseUrl);
      if (reconnect) await deps.farm.reload(request.params.id);
      else await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.delete(
    '/api/printers/:id',
    {
      config: { permission: 'printers.delete' },
      schema: {
        tags,
        description:
          'Deletes an archived printer for good (`POST /api/printers/{id}/archive` archives one). ' +
          'Its log, bed measurements, configuration backups, settings, photo and own lights go ' +
          'with it; stored files nothing else uses are removed. Notifications about it stay, ' +
          'with the printer’s name but no printer. 409 `not_archived` for a printer that is ' +
          'still on the farm; 409 `printer_has_blocks` while an open print block is set on it ' +
          '(lift the block first; while the print blocks feature is off its blocks are lifted with ' +
          'it); 404 `printer_not_found` for no such printer.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      let outcome: Awaited<ReturnType<PrinterRepository['deleteArchived']>>;
      try {
        // With print blocks off nobody can lift a block by hand, so the delete lifts it.
        await deps.blocks.load();
        outcome = await deps.printers.deleteArchived(request.params.id, deps.clock.now(), {
          liftBlocks: !deps.blocks.featureOn(),
        });
      } catch (error) {
        if (error instanceof PrinterRuleError) {
          return reply.code(409).send(fail(`printer_${error.code}`, error.message));
        }
        throw error;
      }
      if (outcome === 'not_found') return reply.code(404).send(NotFound);
      if (outcome === 'not_archived') {
        return reply
          .code(409)
          .send(
            fail(
              'not_archived',
              'Archive the printer first; only an archived printer can be deleted',
            ),
          );
      }
      return reply.code(204).send(null);
    },
  );

  api.put(
    '/api/printers/:id/photo',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: `Sets the printer’s own photo (spec 3.2c): a PNG, JPEG or WebP file up to ${PICTURE_LIMIT_TEXT}, checked by its content. It replaces the model’s picture on this printer. 413 \`file_too_large\`, 415 \`file_type_not_allowed\` and 507 \`storage_full\` when the file store refuses the file.`,
        params: IdParams,
        body: PictureBody,
        response: {
          200: PrinterView,
          400: ErrorBody,
          404: ErrorBody,
          413: ErrorBody,
          415: ErrorBody,
          507: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      let sha256: string;
      try {
        sha256 = (await receiveUpload(request, deps.files, IMAGE_KIND)).sha256;
      } catch (error) {
        if (error instanceof FileStorageError) return sendFileError(reply, error);
        throw error;
      }
      if (!(await deps.printers.setPhoto(request.params.id, sha256))) {
        return reply.code(404).send(NotFound);
      }
      await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.delete(
    '/api/printers/:id/photo',
    {
      config: { permission: 'printers.manage' },
      schema: {
        tags,
        description: 'Removes the printer’s own photo, so it shows its model’s picture again.',
        params: IdParams,
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.printers.setPhoto(request.params.id, null))) {
        return reply.code(404).send(NotFound);
      }
      await deps.farm.refresh(request.params.id);
      return deps.farm.view(request.params.id) ?? reply.code(404).send(NotFound);
    },
  );

  api.put(
    '/api/printers/:id/mode',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        params: IdParams,
        body: Type.Object({
          mode: Type.Union([
            Type.Literal('auto'),
            Type.Literal('manual'),
            Type.Literal('out_of_service'),
          ]),
        }),
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) return reply.code(404).send(NotFound);
      return deps.farm.setMode(request.params.id, request.body.mode, actorOf(request));
    },
  );

  api.put(
    '/api/printers/:id/hidden-cameras',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Which cameras the printer page leaves out, for everyone, by name. Replaces the whole ' +
          'list; an empty list shows them all. Names the printer does not list are kept, so a ' +
          'camera that comes back stays hidden; a new camera is shown.',
        params: IdParams,
        body: Type.Object({
          cameras: Type.Array(CameraName, { maxItems: 100 }),
        }),
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await deps.printers.setHiddenCameras(id, request.body.cameras)))
        return reply.code(404).send(NotFound);
      await deps.farm.refresh(id);
      return deps.farm.view(id) ?? reply.code(404).send(NotFound);
    },
  );

  api.put(
    '/api/printers/:id/hidden-temperature-series',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Which heaters and sensors the temperature chart of this printer leaves out, for ' +
          'everyone who looks at it. Replaces the whole list; an empty list shows them all. Ids ' +
          'that the printer does not report are kept, so a sensor that comes back stays hidden.',
        params: IdParams,
        body: Type.Object({
          series: Type.Array(TemperatureSeriesId, { maxItems: 100 }),
        }),
        response: { 200: PrinterView, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await deps.printers.setHiddenTemperatureSeries(id, request.body.series)))
        return reply.code(404).send(NotFound);
      await deps.farm.refresh(id);
      return deps.farm.view(id) ?? reply.code(404).send(NotFound);
    },
  );

  api.post(
    '/api/printers/needs-check/clear',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        body: Type.Object({
          ids: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 500 }),
        }),
        response: { 200: Type.Array(PrinterView), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const unknown = request.body.ids.filter((id) => deps.farm.view(id) === null);
      if (unknown.length > 0)
        return reply
          .code(404)
          .send(fail('printer_not_found', `No such printers: ${unknown.join(', ')}`));
      return deps.farm.clearNeedsCheck(request.body.ids, {
        userId: request.principal?.userId ?? null,
        via: 'web',
      });
    },
  );

  api.post(
    '/api/printers/plate-cleared',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Says that a person took the prints off these printers, so their plates are clear (spec ' +
          '4.2.5), and what of the parts (M2c spec 4): `good` (the default) lands every part but ' +
          'the rejects already known, `all_rejected` lands none, `some_rejected` lands none yet and ' +
          'marks the run `needs_details`, `rejects` names how many of each part failed (`rejects`, ' +
          'by part id, the full count with skipped objects included) and lands the rest, `repeat` ' +
          'lands every part like `good`, then prints the plate again when nothing stands in the way ' +
          '(M2c spec 6) and needs `prints.start` besides (403 `missing_permission`, nothing ' +
          'cleared). `repair_all_rejected` lands none, as `all_rejected` does, and sends the printer to ' +
          'repair (out of service) in the same step, recording who, when and the optional ' +
          '`reasons` and `note` (clear-to-repair spec 5); a refused clear leaves the mode as it was. ' +
          '`all_rejected`, `repair_all_rejected` and `rejects` need `prints.reject` instead (403 ' +
          '`missing_permission`, and one such plate refuses the whole request); `some_rejected` ' +
          'gives no number and needs only `printers.operate`. `repeats` answers each plate cleared with `repeat`, in request order: ' +
          '`started` with the new run, or not started with the `reasons` that stood in the way ' +
          '(a start refusal, `needs_check`, `not_cleared`, `restart_waiting`, `filament_change_open`, `print_blocked`, ' +
          '`spool_unknown` when no spool is known on the printer, `not_on_list` when the printer ' +
          'has filament without tracking and the plate’s profile is not on its list, ' +
          '`several_tools` for a plate for several tools on a printer that keeps one spool, which ' +
          'needs a person to pick the spools, or a spool warning: `not_linked`, `colour_refused`, ' +
          '`may_run_short`, which stops a repeat only when the runout advice is to change the spool ' +
          'first); a repeat never overrides a block or a warning, and with no free power ' +
          'it starts and waits for power like any start. A ' +
          'plate whose waiting run has no plate version is cleared all the same and its repeat ' +
          'answers `no_version`; an unexpected error answers `start_failed`. Either way the other ' +
          'plates of the request are cleared as usual. `runId` is the run the ' +
          'person saw waiting (`GET /api/print-runs?waiting=true`), and the outcome goes to that ' +
          'run; older unsettled runs land as good. When another run waits now, ' +
          'the answer is 409 `stale_clear` naming the printers. A plate with no run waiting clears ' +
          'without one. More rejects of a part than the run made is 400 `reject_above_yield`. A ' +
          'check a printer waits for stays. It counts as a visit (`lastVisitAt` of ' +
          '`GET /api/visit`) when at least one plate waited to be cleared. A clearing hold ' +
          '(`GET /api/hold`) does not refuse it: the hold asks people not to clear, but a plate ' +
          'that was cleared anyway is recorded. When any printer is printing or paused, nothing is ' +
          'cleared and the answer is 409 naming those printers. Every refusal clears nothing.',
        body: Type.Object({
          printers: Type.Array(
            Type.Object({
              id: Type.String({ format: 'uuid' }),
              runId: Type.Optional(Type.String({ format: 'uuid' })),
              outcome: Type.Optional(
                Type.Union([
                  Type.Literal('good'),
                  Type.Literal('all_rejected'),
                  Type.Literal('repair_all_rejected'),
                  Type.Literal('some_rejected'),
                  Type.Literal('rejects'),
                  Type.Literal('repeat'),
                ]),
              ),
              reasons: Type.Optional(
                Type.Array(Type.String(), {
                  maxItems: 20,
                  description:
                    'Why the printer goes to repair, only with the outcome `repair_all_rejected`: keys of the fixed list (`clogged_nozzle`, `adhesion`, `extruder`, `mechanical`, `heating`, `sensor_or_probe`, `other`); none is fine. An unknown key is 400 `invalid_request`.',
                }),
              ),
              note: Type.Optional(
                Type.String({
                  maxLength: 400,
                  description:
                    "What happened, in a person's words, only with `repair_all_rejected`: kept when `reasons` holds `other`, trimmed, at most 200 characters.",
                }),
              ),
              rejectReasonId: Type.Optional(
                Type.String({
                  format: 'uuid',
                  description:
                    'Why the parts were rejected, one of `GET /api/reject-reasons`, only with the outcomes `all_rejected`, `some_rejected` and `rejects`; never required. It needs `prints.reject`. A reason not on the list is 400 `reject_reason_not_found`.',
                }),
              ),
              rejects: Type.Optional(
                Type.Record(Type.String({ format: 'uuid' }), Type.Integer({ minimum: 0 }), {
                  description:
                    'Rejected parts by part id, only with the outcome `rejects`: the full count of each part, the objects the printer skipped included; it replaces those skipped objects as rejects.',
                }),
              ),
            }),
            { minItems: 1, maxItems: 500 },
          ),
        }),
        response: {
          200: Type.Object({
            printers: Type.Array(PrinterView, {
              description: 'The printers that were asked about, as they are now.',
            }),
            repeats: Type.Array(RepeatResult),
            decisions: Type.Array(DecisionSchema, {
              description:
                'What the scheduler decided next for the cleared printers, once they were cleared: empty while the switch is off.',
            }),
          }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const requests: ClearRequest[] = [];
      const mayStart = request.principal?.permissions.has('prints.start') === true;
      if (!mayStart && request.body.printers.some(({ outcome }) => outcome === 'repeat')) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Repeating a print needs prints.start'));
      }
      const mayReject = request.principal?.permissions.has('prints.reject') === true;
      if (
        !mayReject &&
        request.body.printers.some(
          ({ outcome, rejectReasonId }) =>
            rejectReasonId !== undefined ||
            outcome === 'rejects' ||
            outcome === 'all_rejected' ||
            outcome === 'repair_all_rejected',
        )
      ) {
        return reply
          .code(403)
          .send(fail('missing_permission', 'Saying parts were rejected needs prints.reject'));
      }
      const by = actorOf(request);
      for (const one of request.body.printers) {
        const { id, runId, outcome = 'good', rejects, rejectReasonId, reasons, note } = one;
        if (
          rejectReasonId !== undefined &&
          !['all_rejected', 'some_rejected', 'rejects'].includes(outcome)
        ) {
          return reply
            .code(400)
            .send(
              fail(
                'invalid_request',
                'A reason for rejects comes with an outcome that has rejects.',
              ),
            );
        }
        if ((outcome === 'rejects') !== (rejects !== undefined)) {
          return reply
            .code(400)
            .send(
              fail('invalid_request', 'Rejects come with the outcome `rejects`, and only with it.'),
            );
        }
        const repairing = outcome === 'repair_all_rejected';
        if (!repairing && (reasons !== undefined || note !== undefined)) {
          return reply
            .code(400)
            .send(
              fail(
                'invalid_request',
                'Reasons and a note come with the outcome `repair_all_rejected`, and only with it.',
              ),
            );
        }
        let details: RepairDetails | null = null;
        if (repairing) {
          try {
            details = repairDetails(reasons ?? [], note);
          } catch (error) {
            if (!(error instanceof RepairDetailsError)) throw error;
            return reply.code(400).send(fail('invalid_request', error.message));
          }
        }
        const said: ClearOutcome = outcome === 'rejects' ? { rejects: rejects ?? {} } : outcome;
        requests.push({
          printerId: id,
          ...(runId === undefined ? {} : { runId }),
          outcome: said,
          ...(rejectReasonId === undefined ? {} : { rejectReasonId }),
          ...(details === null ? {} : { repair: { name: by.name, via: by.via, ...details } }),
        });
      }
      try {
        const { views, repeats } = await deps.clearing.clear(
          requests,
          request.principal?.userId ?? null,
        );
        // The cleared printers are ready: the scheduler decides for them before the answer.
        const player = deps.player();
        await player.run();
        const last = player.last();
        const cleared = new Set(requests.map((one) => one.printerId));
        const decisions =
          last?.input == null
            ? []
            : last.decisions
                .filter((decision) => cleared.has(decision.printerId))
                .map((decision) => decisionOut(decision, last.input as DecideInput));
        return { printers: views, repeats, decisions };
      } catch (error) {
        if (error instanceof ClearError) {
          return reply.code(error.status).send(fail(error.code, error.message));
        }
        if (!(error instanceof PlateInUseError)) throw error;
        const names = error.printers.map((printer) => printer.name).join(', ');
        const verb = error.printers.length === 1 ? 'is' : 'are';
        return reply
          .code(409)
          .send(
            fail(
              'plate_in_use',
              `Cannot clear the plate while a print is on it: ${names} ${verb} printing or paused.`,
            ),
          );
      }
    },
  );
}

/** A light's device message can name pins and addresses: only `lights.manage` reads it (camera light spec 8). */
function forReader(
  entry: Omit<LogEntry, 'printerId'>,
  canManageLights: boolean,
): Omit<LogEntry, 'printerId'> {
  if (entry.condition !== 'light_command' || canManageLights) return entry;
  return { ...entry, message: null };
}
