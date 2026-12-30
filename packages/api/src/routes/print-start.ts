import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  type Clock,
  type ControlActor,
  callSafely,
  currentVersion,
  dateProgress,
  effectiveSettings,
  emergencyStopRefusal,
  type FarmHooks,
  type FarmRuntime,
  fileProfileNote,
  fileStartRefusals,
  heatersOffRefusal,
  heldBefore,
  type LotFilament,
  loadedOn,
  loadedSlots,
  nearestDate,
  orderAccepts,
  orderDemand,
  orderNeeds,
  type PlateVersion,
  type PowerBudget,
  PrinterFileError,
  type PrinterView,
  printableVersion,
  printReadyAt,
  QueueRuleError,
  restartRefusal,
  type SpoolmanDirectory,
  type SpoolWarning,
  type StartHurdle,
  type StartRefusal,
  spoolFits,
  spoolWarnings,
  startHurdles,
  strayHeat,
  toolsOfSlots,
  versionPrintS,
  viewForSlots,
  visitFit,
} from '@plastic-barrel/core';
import type {
  ColourRepository,
  CustomerRepository,
  OrderRepository,
  PartRepository,
  PlateFileRepository,
  PlateRepository,
  PlateUpload,
  PlateUploadRepository,
  PrinterFileRepository,
  PrinterModelRepository,
  PrintRunRepository,
  ProductRepository,
  QueueRepository,
  SettingsRepository,
} from '@plastic-barrel/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import Type from 'typebox';
import { ErrorBody, type ErrorCode, fail } from '../errors.ts';
import type { PrintBlocks } from '../print-blocks.ts';
import { type PrinterStarts, StartConflict } from '../print-start.ts';
import type { PrinterFileService } from '../printer-files.ts';
import { RepeatError, type Repeats } from '../repeat.ts';
import type { RestartAfterPrint } from '../restart-after-print.ts';
import {
  RepeatResult,
  RepeatsSchema,
  repeatsOut,
  SpoolLabelFields,
  SpoolmanWeightFields,
  UntrackedEntrySchema,
} from '../schemas.ts';
import type { RunoutSpool, StartRunout } from '../spool-runout.ts';
import {
  headStarts,
  noVersion,
  oneOffReading,
  printedProfiles,
  profileOf,
  type StartCheckDeps,
  spoolsBySlot,
  spoolsToPut,
  startChecks,
  startsPerTool,
  type ToolSpool,
} from '../start-checks.ts';
import { ProfileLinks } from './colours.ts';
import { SpoolRefused, sendSpoolPut } from './spools.ts';
import type { ForecastOut } from './visits-forecast.ts';

interface PrintStartDeps {
  farm: FarmRuntime;
  hooks: FarmHooks;
  parts: PartRepository;
  plates: PlateRepository;
  plateFiles: PlateFileRepository;
  uploads: PlateUploadRepository;
  models: PrinterModelRepository;
  colours: ColourRepository;
  printerFiles: PrinterFileRepository;
  printerFileService: PrinterFileService;
  printStarts: PrinterStarts;
  restartAfterPrint: RestartAfterPrint;
  repeats: Repeats;
  power: PowerBudget;
  blocks: PrintBlocks;
  orders: Pick<OrderRepository, 'shelf' | 'get'>;
  queues: Pick<QueueRepository, 'row'>;
  runs: PrintRunRepository;
  clock: Clock;
  products: ProductRepository;
  customers: CustomerRepository;
  settings: Pick<SettingsRepository, 'farm'>;
  spoolman: SpoolmanDirectory;
  densities: StartCheckDeps['densities'];
  /** The planned visits as of now. */
  forecast: () => Promise<ForecastOut>;
  /** When the spools of a start run out and what to do about it (spec 4.5.14, scheduler 17.6). */
  startRunouts: (start: {
    view: PrinterView;
    version: PlateVersion;
    /** The one-off file `version` reads (plain printing 5.2). */
    uploadId?: string;
    spools: ReadonlyMap<number, RunoutSpool>;
    orderId: string | null;
  }) => Promise<StartRunout[]>;
}

const tags = ['print runs'];
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });
const Refusals = Type.Array(Type.String(), {
  description:
    'Why a start is refused now (M2b spec 5.3): `other_profile`, `bed_too_small`, `too_many_tools`, `no_file`, `not_printable`, `waiting_upload`, `copy_mode`, `mode_mismatch`, `offline`, `printing`, `paused`, `heating`, `out_of_service`, `start_in_progress`.',
});
const Hurdles = Type.Array(Type.String(), {
  description:
    'What a person settles in the check window first (M2b spec 5.4): `needs_check`, `not_cleared`, `restart_waiting` (a restart a person armed waits for the printer to be free, F208), `filament_change_open` (a person is led through a filament change on it), `no_filament` (a switched-on filament sensor reads none, or the filament ran out while the printer printed on, F213).',
});

const Overrun = Nullable(
  Type.Object(
    {
      axis: Type.Union([Type.Literal('x'), Type.Literal('y')]),
      side: Type.Union([Type.Literal('min'), Type.Literal('max')]),
      objectsMm: Type.Number({ description: 'How far the objects go on that side.' }),
      printerMm: Type.Number({ description: 'How far the printer’s bed goes on that side.' }),
    },
    {
      description:
        'Where the objects pass the edge of the bed by the most. Null when they stay inside its bounding box, as objects that only meet an excluded area do.',
    },
  ),
);

const PlateChoice = Type.Object({
  plateId: Type.String({ format: 'uuid' }),
  plateName: Type.String(),
  service: Type.Boolean({
    description: 'A service plate: it yields no parts and no order needs it (plain printing 9).',
  }),
  versionId: Type.String({ format: 'uuid' }),
  versionNumber: Type.Integer(),
  thumbnailUrl: Nullable(Type.String()),
  durationS: Nullable(Type.Number({ description: "The slicer's print time, in seconds." })),
  historyS: Type.Optional(
    Nullable(
      Type.Number({
        description:
          'The print time from the finished prints of the version, in seconds; null without one, and the slicer’s is used.',
      }),
    ),
  ),
  grams: Type.Number(),
  onPrinter: Type.Boolean({ description: 'Whether the printer holds this version’s file.' }),
  heldVersion: Nullable(
    Type.Integer({
      description: 'The newest older version the printer holds; null when it holds none.',
    }),
  ),
  parts: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      name: Type.String(),
      count: Type.Integer(),
    }),
    { description: 'What one print gives.' },
  ),
  products: Type.Array(Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }), {
    description: 'The active products that take a part of the plate.',
  }),
  customerIds: Type.Array(Type.String({ format: 'uuid' }), {
    description: 'The customers of those products and of active orders that need its parts.',
  }),
  fileName: Nullable(Type.String({ description: 'The file this version came from.' })),
  spoolFits: Nullable(
    Type.Boolean({
      description:
        'Whether the loaded spool suits the first slot, or, for a plate several tools print, whether every known spool suits its own; null when that is not known.',
    }),
  ),
  fit: Nullable(
    Type.Object(
      {
        visitAt: Type.String({ format: 'date-time' }),
        waitS: Type.Integer({ description: 'How long the finished print waits for the visit.' }),
        close: Type.Boolean({ description: 'Whether the wait is within the visit tolerance.' }),
        missedAt: Nullable(Type.String({ format: 'date-time' })),
        missedByS: Nullable(Type.Integer()),
      },
      {
        description:
          'The planned visit that clears a print started now, with heat-up, start mesh and cooling; null with no duration or past the last planned visit.',
      },
    ),
  ),
});

const Need = Type.Object({
  orderId: Type.String({ format: 'uuid' }),
  orderName: Type.String(),
  customerId: Nullable(Type.String({ format: 'uuid' })),
  deadline: Type.Union([Type.String({ format: 'date-time' }), Type.Null()], {
    description: 'The nearest date of the order that is not covered yet; null for no deadline.',
  }),
  spoolRefused: Type.Boolean({
    description: 'Whether the order’s colour rules refuse the loaded spool for a part it lacks.',
  }),
  parts: Type.Array(
    Type.Object({
      partId: Type.String({ format: 'uuid' }),
      name: Type.String(),
      remaining: Type.Integer(),
    }),
  ),
});

const SpoolView = Nullable(
  Type.Object({
    id: Nullable(Type.String()),
    filamentId: Nullable(Type.String()),
    material: Type.String(),
    colour: Type.String(),
    remainingG: Nullable(Type.Number()),
    source: Type.String(),
    ...SpoolmanWeightFields,
    ...SpoolLabelFields,
  }),
);

const Warning = Type.Object(
  {
    kind: Type.String(),
    slot: Type.Integer(),
    filamentId: Type.Optional(Type.String()),
    profileId: Type.Optional(Type.String()),
    remainingG: Type.Optional(Type.Number()),
    neededG: Type.Optional(Type.Number()),
  },
  { description: 'What to say about the spool (M2b spec 5.5); it never refuses a start.' },
);

const Preview = Type.Object({
  spool: SpoolView,
  tools: Type.Array(
    Type.Object({
      slot: Type.Integer({ description: 'The tool, from 0.' }),
      profileId: Nullable(
        Type.String({
          format: 'uuid',
          description:
            'The filament profile it prints; null for a slot of a one-off file whose filament name finds no profile of the printer profile.',
        }),
      ),
      grams: Type.Number(),
      roles: Type.Array(Type.String(), { description: 'The colours of the parts it prints.' }),
      spool: SpoolView,
      from: Nullable(
        Type.Union([Type.Literal('macro'), Type.Literal('active')], {
          description:
            'Where the spool comes from: the tool’s macro variable, or the active spool for the active tool.',
        }),
      ),
      untracked: Nullable(
        Type.Array(UntrackedEntrySchema, {
          description: 'What may be on a tool without tracking; null while it is tracked.',
        }),
      ),
      empty: Type.Boolean({ description: 'Whether a person said nothing is on the tool.' }),
    }),
    {
      description:
        'For a version fed by several tools, or of one slot on a printer that keeps a spool per tool, the spool of each tool it uses (M2b spec 6.2): what `spools` of the query names, else what the printer keeps; empty for any other version. A person confirms them in `spools` of the start; a spool named for a tool that holds another one or none goes on that tool when the print starts.',
    },
  ),
  warnings: Type.Array(Warning),
  runout: Type.Array(
    Type.Object({
      slot: Type.Integer({ description: 'The slot, from 0.' }),
      from: Type.String({ format: 'date-time' }),
      to: Type.String({ format: 'date-time' }),
      untilEnd: Type.Boolean({
        description: 'The period reaches the end of the print: the spool may also last.',
      }),
      advice: Type.Union(
        [Type.Literal('change_now'), Type.Literal('leave_it'), Type.Literal('none')],
        {
          description:
            '`change_now` when the pause from the earliest runout to the visit that swaps the spool is longer than the limit (`runoutIdleMaxMin`, the order’s first), or on a day that avoids runouts; `leave_it` to use the spool up.',
        },
      ),
      idleS: Type.Number({
        description: 'The pause from the earliest runout to that visit, in seconds.',
      }),
      swapAt: Nullable(
        Type.String({
          format: 'date-time',
          description:
            'When the visit is done with the spool; null when none comes in the next 48 hours.',
        }),
      ),
    }),
    {
      description:
        'When each slot’s spool may run out if the print starts now (spec 4.5.14): a period from the plate’s recorded filament use, else the slicer’s, and Spoolman’s remaining weight, with the advice of scheduler spec 17.6. A slot whose spool lasts or is not known is left out.',
    },
  ),
  block: Nullable(
    Type.Object({
      id: Type.String(),
      note: Type.String(),
      endsAt: Nullable(Type.String({ format: 'date-time' })),
    }),
  ),
  power: Nullable(Type.Object({ free: Type.Boolean(), source: Type.String() })),
  hurdles: Hurdles,
  refusals: Refusals,
  bedOverrun: Overrun,
  strayHeat: Type.Boolean({
    description:
      'Whether a heater keeps a target with no job and no run behind it. Such a `heating` refusal gives way to `POST /api/printers/{id}/heaters-off`, or to `overrideHeat` on a start.',
  }),
  names: Type.Object({
    parts: Type.Record(Type.String(), Type.String()),
    profiles: Type.Record(Type.String(), Type.String()),
  }),
  repeats: Type.Optional(RepeatsSchema),
  oneOff: Type.Optional(
    Type.Object(
      {
        durationS: Nullable(Type.Number({ description: "The slicer's print time, in seconds." })),
        bedTempC: Nullable(
          Type.Number({
            description:
              'The first layer’s bed temperature the farm pre-heats to; null skips the pre-heat.',
          }),
        ),
        grams: Type.Number({ description: 'The filament of every slot, as the slicer gives it.' }),
      },
      {
        description:
          'For a one-off file (`uploadId`), the farm’s reading of it (plain printing 4.2). The print has no plate and no parts.',
      },
    ),
  ),
  file: Type.Optional(
    Type.Object({
      sizeBytes: Type.Integer(),
      modifiedAt: Type.String({ format: 'date-time' }),
      bedTempC: Nullable(Type.Number()),
      note: Type.Object({
        fileNozzleMm: Nullable(Type.Number()),
        profileNozzleMm: Nullable(Type.Number()),
        matches: Nullable(Type.Boolean()),
      }),
    }),
  ),
});

const Common = {
  spool: Nullable(
    Type.Object({
      save: Type.Boolean(),
      slots: Type.Optional(
        Type.Array(Type.Integer({ minimum: 0 }), {
          maxItems: 32,
          description: 'Whose compatibility to save: these slots. Left out: the first slot.',
        }),
      ),
      links: Type.Optional(
        Type.Array(ProfileLinks, {
          maxItems: 50,
          description:
            'Also link these filaments to these filament profiles, such as the ones the farm proposes (`GET /api/filament-profiles/link-suggestions`). Needs `filaments.map`. A profile that the print does not use, or that has links, answers 400 `invalid_request` and nothing starts.',
        }),
      ),
    }),
  ),
  overrideBlock: Type.Boolean(),
  power: Type.Union([Type.Literal('wait'), Type.Literal('over_budget')]),
  overrideHeat: Type.Optional(
    Type.Boolean({
      description:
        'Starts over stray heat as on an idle printer: the bed target of the start replaces the one set. Needs `prints.override`, and goes past no other refusal.',
    }),
  ),
  printInRepair: Type.Optional(
    Type.Boolean({
      description:
        'Starts on a printer out of service, which stays out of service, such as a test print after a fix (start in repair spec 2). Needs `printers.operate`, and goes past no other refusal. Recorded on the run and in the printer’s log when the printer was out of service.',
    }),
  ),
};
const StartBody = Type.Union([
  Type.Object({
    versionId: Type.String({ format: 'uuid' }),
    rowId: Type.Optional(
      Type.String({
        format: 'uuid',
        description:
          'The queue row the print counts for (scheduler rethink spec 8.4): the run records it and its lines carry the row’s order. 404 `row_not_found`; 400 `row_mismatch` when the row’s plates do not include this version’s plate; 409 `row_closed` for a row of a paused or cancelled order.',
      }),
    ),
    spools: Type.Optional(
      Type.Array(
        Type.Object({
          slot: Type.Integer({ minimum: 0 }),
          spoolId: Nullable(Type.String({ pattern: '^[1-9][0-9]{0,15}$' })),
        }),
        {
          maxItems: 32,
          description:
            'For a version fed by several tools, the spool a person confirmed for each tool; null when it is not known. A tool left out keeps what `tools` of the preview says.',
        },
      ),
    ),
    ...Common,
  }),
  Type.Object({
    path: Type.String({ minLength: 1 }),
    sizeBytes: Type.Integer({ minimum: 0 }),
    modifiedAt: Type.String({ format: 'date-time' }),
    ...Common,
  }),
  Type.Object({
    uploadId: Type.String({
      format: 'uuid',
      description: 'A one-off file the farm keeps (plain printing 5.1): no plate and no parts.',
    }),
    spools: Type.Optional(
      Type.Array(
        Type.Object({
          slot: Type.Integer({ minimum: 0 }),
          spoolId: Nullable(Type.String({ pattern: '^[1-9][0-9]{0,15}$' })),
        }),
        {
          maxItems: 32,
          description:
            'For a file fed by several tools, the spool a person confirmed for each tool, as for a version.',
        },
      ),
    ),
    ...Common,
  }),
]);

/** Starting a print by hand from a printer's page (M2b spec 5). */
export function printStartRoutes(app: FastifyInstance, deps: PrintStartDeps): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const signedIn = { permission: 'authenticated' } as const;
  const { densityOn, stockSpool, toolSpools, toolSlots, versionRefusals, uploadRefusals } =
    startChecks(deps);

  /** A one-off file to start, or why it cannot be named: 404 when unknown, 409 when not one-off. */
  async function oneOffUpload(
    uploadId: string,
  ): Promise<{ upload: PlateUpload } | { status: 404 | 409; error: ReturnType<typeof fail> }> {
    const upload = await deps.uploads.get(uploadId);
    if (upload === null) {
      return { status: 404, error: fail('upload_not_found', 'No such upload') };
    }
    if (upload.state !== 'one_off') {
      return { status: 409, error: fail('upload_not_one_off', 'The upload is not a one-off file') };
    }
    return { upload };
  }

  /**
   * The row a start counts for (scheduler rethink spec 8.4): 404 when it is gone, 400 when its plates
   * do not include the plate started, 409 when its order is paused or cancelled.
   */
  async function rowFor(
    rowId: string,
    plateId: string,
  ): Promise<
    | { row: { rowId: string; orderId: string | null } }
    | { status: 400 | 404 | 409; error: ReturnType<typeof fail> }
  > {
    let found: Awaited<ReturnType<QueueRepository['row']>>;
    try {
      found = await deps.queues.row(rowId);
    } catch (error) {
      if (error instanceof QueueRuleError) {
        return { status: 404, error: fail('row_not_found', 'No such row') };
      }
      throw error;
    }
    if (!found.plateIds.includes(plateId)) {
      return { status: 400, error: fail('row_mismatch', 'The row does not print this plate') };
    }
    if (found.orderId !== null) {
      const order = await deps.orders.get(found.orderId);
      if (order?.state !== 'active') {
        return { status: 409, error: fail('row_closed', 'The order of the row is not active') };
      }
    }
    return { row: { rowId: found.id, orderId: found.orderId } };
  }

  /**
   * What each tool has for the preview: the spools a person picked, by tool, over the printer's. A
   * printer that keeps a spool per tool shows the tools the plate uses, not every slot of its file.
   */
  async function pickedTools(
    view: PrinterView,
    version: PlateVersion,
    chosen: Map<number, string>,
  ): Promise<ToolSpool[]> {
    const used = new Set(toolsOfSlots(version.slots).map(({ slot }) => slot.slot));
    const kept = (await toolSpools(view, version)).filter(
      ({ slot }) => (view.tools ?? []).length === 0 || used.has(slot),
    );
    return Promise.all(
      kept.map(async (tool): Promise<ToolSpool> => {
        const spoolId = chosen.get(tool.slot);
        if (spoolId === undefined) return tool;
        const spool = await stockSpool(spoolId);
        return { slot: tool.slot, spool, from: null, untracked: null, empty: false };
      }),
    );
  }

  /** The spools a person picked for tools in the dialog, as the query says them: `1:57,2:61`. */
  function pickedSpools(picked = ''): Map<number, string> {
    return new Map(
      picked
        .split(',')
        .filter((entry) => entry !== '')
        .map((entry) => {
          const [slot = '', spoolId = ''] = entry.split(':');
          return [Number(slot), spoolId] as const;
        }),
    );
  }

  /** Why a plate is not for this printer, without reading a version of another profile. */
  async function plateRefusals(
    view: PrinterView,
    profileId: string,
    versionId: string | null,
    prints: readonly string[],
  ) {
    if (!prints.includes(profileId)) return noVersion('other_profile');
    return versionId === null ? noVersion('not_printable') : versionRefusals(view, versionId);
  }

  async function printerRefusals(
    view: PrinterView,
    ignoreStrayHeat = false,
  ): Promise<StartRefusal[]> {
    const open = await deps.runs.open(view.id);
    return fileStartRefusals({ view, openRun: open !== null, ignoreStrayHeat });
  }

  function blockOf(view: PrinterView) {
    const block = deps.blocks.schedule.at(view.id, deps.clock.now()).blocking[0];
    if (block === undefined) return null;
    return { id: block.id, note: block.note, endsAt: block.endsAt?.toISOString() ?? null };
  }

  function powerOf(view: PrinterView) {
    if (view.power === null) return null;
    return {
      free: deps.power.fits(view.id),
      source: view.power.sourceName,
    };
  }

  /** The file as the printer lists it now; null when it does not. */
  async function listedFile(printerId: string, path: string) {
    const slash = path.lastIndexOf('/');
    const folder = await deps.printerFileService.folder(
      printerId,
      slash === -1 ? '' : path.slice(0, slash),
    );
    return folder.files.find((file) => file.path === path) ?? null;
  }

  /** What every plate of the print dialog is read against. */
  async function pickerContext(view: PrinterView) {
    const [shelf, spoolmanFilaments, parts, products, customers, filaments, models, lastFiles] =
      await Promise.all([
        deps.orders.shelf(),
        deps.spoolman.filaments(),
        deps.parts.list(),
        deps.products.list({ archived: false }),
        deps.customers.list(),
        deps.colours.listProfiles(),
        deps.models.listProfiles(),
        deps.uploads.lastFileNames(),
      ]);
    const [forecast, settings] = await Promise.all([deps.forecast(), deps.settings.farm()]);
    const partName = new Map(parts.map((part) => [part.id, part.name]));
    const filamentId = view.spool?.filamentId ?? null;
    const needs = shelf.orders
      .filter((order) => order.state === 'active')
      .flatMap((order) => {
        const bom =
          order.target.kind === 'product' ? (shelf.bom[order.target.productId] ?? []) : [];
        const lacking = Object.entries(orderDemand(order, bom)).map(([partId, left]) => ({
          partId,
          name: partName.get(partId) ?? '',
          remaining: left,
        }));
        if (lacking.length === 0) return [];
        const nearest = nearestDate(dateProgress(order, orderNeeds(order, bom)));
        const world = { ...shelf.world(order.id), filaments: spoolmanFilaments };
        const spoolRefused =
          filamentId !== null &&
          lacking.some(({ partId }) => {
            const roles = parts.find((part) => part.id === partId)?.roles ?? [];
            const loaded: LotFilament = { kind: 'filaments', filamentIds: [filamentId] };
            const asked = Object.fromEntries(roles.map((role) => [role.id, loaded]));
            return !orderAccepts(order, partId, asked, world, shelf.namedOf);
          });
        return [
          {
            orderId: order.id,
            orderName: order.name,
            customerId: order.customerId,
            deadline: nearest?.deadline?.toISOString() ?? null,
            spoolRefused,
            parts: lacking,
          },
        ];
      });
    const visits = (
      forecast.locations.find((entry) => entry.locationId === view.location.id)?.visits ?? []
    ).map(({ at, printers }) => ({ at, printers: printers.length }));
    const farm = effectiveSettings(settings, {});
    const own = deps.farm.printerSettings(view.id);
    return {
      needs,
      visits,
      products,
      partName,
      filaments: new Map(filaments.map((profile) => [profile.id, profile])),
      lastFiles,
      customers: customers.map(({ id, name }) => ({ id, name })),
      profileNames: new Map(models.map((profile) => [profile.id, profile.name])),
      toleranceS: farm.visitToleranceMin * 60,
      preheatS: (own?.preheatMin.value ?? farm.preheatMin) * 60,
      startMeshS: (own?.startMeshMin.value ?? farm.startMeshMin) * 60,
    };
  }

  /** What the print dialog groups, filters and sorts a plate by. */
  function pickerFacts(
    context: Awaited<ReturnType<typeof pickerContext>>,
    view: PrinterView,
    plateId: string,
    version: PlateVersion,
  ) {
    const partIds = Object.keys(version.yields);
    const products = context.products.filter((product) =>
      product.lines.some((line) => partIds.includes(line.partId)),
    );
    const customerIds = new Set([
      ...products.flatMap(({ customerId }) => (customerId === null ? [] : [customerId])),
      ...context.needs.flatMap(({ customerId, parts }) =>
        customerId !== null && parts.some((part) => partIds.includes(part.partId))
          ? [customerId]
          : [],
      ),
    ]);
    // Every head has to suit the slot it begins with (untracked filament per head design 10.6).
    const fits = headStarts(view, version.slots).flatMap(
      ({ holds, slot }) =>
        spoolFits(holds.spool, context.filaments.get(slot.filamentProfileId)) ?? [],
    );
    const printS = versionPrintS(version);
    const readyAt =
      printS === null
        ? null
        : printReadyAt(deps.clock.now(), {
            preheatS: context.preheatS,
            startMeshS: context.startMeshS,
            durationS: printS,
            coolingS: view.coolingS,
          });
    const fit =
      readyAt === null
        ? null
        : visitFit(
            readyAt,
            context.visits.map(({ at }) => at),
            context.toleranceS,
          );
    return {
      parts: partIds.map((partId) => ({
        partId,
        name: context.partName.get(partId) ?? '',
        count: version.yields[partId] ?? 0,
      })),
      products: products.map(({ id, name }) => ({ id, name })),
      customerIds: [...customerIds],
      fileName: context.lastFiles.get(plateId) ?? null,
      spoolFits: fits.length === 0 ? null : fits.every(Boolean),
      fit:
        fit === null
          ? null
          : {
              ...fit,
              visitAt: fit.visitAt.toISOString(),
              missedAt: fit.missedAt?.toISOString() ?? null,
            },
    };
  }

  api.get(
    '/api/printers/:id/plates',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'The plates this printer can print, each with its newest printable version (M2b spec 5.1), in `printable`. `refused` holds every other plate with its own reasons, for a client that was asked for that plate by name: `versionId` is its newest printable version, null without one. A version newer than that one has an entry of its own with `not_printable`. A plate of another profile says only `other_profile`. `refusals` say why the printer itself takes no start now, `hurdles` what a person settles first. 404 `printer_not_found`.',
        params: IdParams,
        response: {
          200: Type.Object({
            printable: Type.Array(PlateChoice),
            refused: Type.Array(
              Type.Object({
                plateId: Type.String({ format: 'uuid' }),
                plateName: Type.String(),
                versionId: Nullable(Type.String({ format: 'uuid' })),
                refusals: Refusals,
                bedOverrun: Overrun,
              }),
            ),
            hurdles: Hurdles,
            refusals: Refusals,
            needs: Type.Array(Need, {
              description: 'Active orders that lack parts, the oldest first.',
            }),
            visits: Type.Array(
              Type.Object({
                at: Type.String({ format: 'date-time' }),
                printers: Type.Integer({ description: 'How many printers the visit clears.' }),
              }),
              { description: 'The planned visits at the printer’s location, soonest first.' },
            ),
            customers: Type.Array(
              Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
            ),
            withoutPlates: Type.Array(
              Type.Object({ id: Type.String({ format: 'uuid' }), name: Type.String() }),
              { description: 'Active products with no plate this printer can print.' },
            ),
            elsewhere: Type.Array(
              Type.Object({ plateName: Type.String(), profileName: Type.String() }),
              { description: 'Active plates of other printer profiles.' },
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const view = deps.farm.view(request.params.id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const refusals = await printerRefusals(view);
      const held = await deps.printerFiles.forPrinter(view.id);
      const context = await pickerContext(view);
      const plates = await deps.plates.list();
      const printable = [];
      const refused = [];
      const printed = new Set<string>();
      const prints = (await printedProfiles(deps.models))(view.profileId);
      for (const plate of plates) {
        const version = currentVersion(plate, plate.versions);
        const own = await plateRefusals(view, plate.printerProfileId, version?.id ?? null, prints);
        // A version newer than the current one, just linked without a print time, says so itself.
        for (const newer of plate.versions) {
          const { id, number } = newer;
          if (number <= (version?.number ?? 0) || printableVersion([newer]) !== null) continue;
          const lacking = await plateRefusals(view, plate.printerProfileId, null, prints);
          refused.push({ plateId: plate.id, plateName: plate.name, versionId: id, ...lacking });
        }
        if (version === null || own.refusals.some((refusal) => !refusals.includes(refusal))) {
          refused.push({
            plateId: plate.id,
            plateName: plate.name,
            versionId: version?.id ?? null,
            ...own,
          });
          continue;
        }
        const { thumbnail } = await deps.plateFiles.files(version.id);
        const facts = pickerFacts(context, view, plate.id, version);
        for (const product of facts.products) printed.add(product.id);
        printable.push({
          plateId: plate.id,
          plateName: plate.name,
          service: plate.service,
          versionId: version.id,
          versionNumber: version.number,
          thumbnailUrl:
            thumbnail === null ? null : `/api/plate-versions/${version.id}/files/thumbnail`,
          durationS: version.durationS,
          historyS: version.historyS ?? null,
          grams: version.slots.reduce((sum, slot) => sum + slot.grams, 0),
          onPrinter: held.some((file) => file.versionId === version.id),
          heldVersion: heldBefore(plate.versions, version.number, held),
          ...facts,
        });
      }
      return {
        printable,
        refused,
        hurdles: startHurdles(view),
        refusals,
        needs: context.needs,
        visits: context.visits.map(({ at, printers }) => ({
          at: at.toISOString(),
          printers,
        })),
        customers: context.customers,
        withoutPlates: context.products
          .filter((product) => !printed.has(product.id))
          .map(({ id, name }) => ({ id, name })),
        elsewhere: plates.flatMap((plate) => {
          if (plate.archived || prints.includes(plate.printerProfileId)) return [];
          const profileName = context.profileNames.get(plate.printerProfileId) ?? '';
          return [{ plateName: plate.name, profileName }];
        }),
      };
    },
  );

  api.get(
    '/api/plates/:id/printers',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'Every printer that is not archived, for starting a plate from an order (M2b spec 5.1): those that can print its newest printable version first, those a person must settle something on next (`hurdles`), then the rest with `refusals`, the plate’s own profile before other profiles. `versionId` is null when the plate has no printable version. 404 `plate_not_found`.',
        params: IdParams,
        response: {
          200: Type.Object({
            versionId: Nullable(Type.String({ format: 'uuid' })),
            printers: Type.Array(
              Type.Object({
                id: Type.String({ format: 'uuid' }),
                name: Type.String(),
                refusals: Refusals,
                hurdles: Hurdles,
                bedOverrun: Overrun,
                onPrinter: Type.Boolean({
                  description: 'Whether the printer holds this version’s file.',
                }),
              }),
            ),
          }),
          404: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const plate = await deps.plates.get(request.params.id);
      if (plate === null) return reply.code(404).send(fail('plate_not_found', 'No such plate'));
      const version = currentVersion(plate, plate.versions);
      const printed = await printedProfiles(deps.models);
      const answers = await Promise.all(
        deps.farm.views().map(async (view) => {
          const prints = printed(view.profileId);
          const own = await plateRefusals(
            view,
            plate.printerProfileId,
            version?.id ?? null,
            prints,
          );
          const held = await deps.printerFiles.forPrinter(view.id);
          return {
            id: view.id,
            name: view.name,
            ...own,
            hurdles: startHurdles(viewForSlots(view, version?.slots ?? [])) as StartHurdle[],
            onPrinter: held.some((file) => file.versionId === version?.id),
            ownProfile: prints.includes(plate.printerProfileId),
          };
        }),
      );
      const rank = (answer: (typeof answers)[number]) => {
        if (!answer.ownProfile) return 3;
        if (answer.refusals.length > 0) return 2;
        return answer.hurdles.length > 0 ? 1 : 0;
      };
      const printers = answers
        .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        .map(({ ownProfile: _, ...answer }) => answer);
      return { versionId: version?.id ?? null, printers };
    },
  );

  api.get(
    '/api/printers/:id/start-preview',
    {
      config: signedIn,
      schema: {
        tags,
        description:
          'What the start dialog shows for a version (`versionId`), for a file on the printer (`path`) or for a one-off file (`uploadId`): the loaded spool and its warnings, a block in force, whether power is free, hurdles and refusals. For a one-off file `oneOff` gives the farm’s reading of it. `repeats` is set for a version whose file prints its plate several times. Changes nothing. 404 `printer_not_found`, `version_not_found`, `upload_not_found` or `not_found` for a path the printer does not list; 409 `upload_not_one_off` for an upload that is not a one-off file.',
        params: IdParams,
        querystring: Type.Object({
          versionId: Type.Optional(Type.String({ format: 'uuid' })),
          path: Type.Optional(Type.String({ minLength: 1 })),
          uploadId: Type.Optional(Type.String({ format: 'uuid' })),
          spools: Type.Optional(
            Type.String({
              pattern: '^[0-9]+:[1-9][0-9]{0,15}(,[0-9]+:[1-9][0-9]{0,15})*$',
              description:
                'The spools a person picked for tools, as `1:57,2:61` (tool, spool). The warnings speak of them.',
            }),
          ),
        }),
        response: { 200: Preview, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const view = deps.farm.view(request.params.id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const { versionId, path, uploadId } = request.query;
      const picked = pickedSpools(request.query.spools);
      /** What a version changes for a printer that keeps a spool per tool. */
      const forVersion = (slots: PlateVersion['slots']) => {
        const seen = viewForSlots(view, slots, [...picked.keys()]);
        return { spool: seen.spool, hurdles: startHurdles(seen) as StartHurdle[] };
      };
      const shared = {
        spool: view.spool,
        block: blockOf(view),
        power: powerOf(view),
        hurdles: startHurdles(view) as StartHurdle[],
        strayHeat: strayHeat(view, (await deps.runs.open(view.id)) !== null),
      };
      if (path !== undefined) {
        let file: Awaited<ReturnType<typeof listedFile>>;
        try {
          file = await listedFile(view.id, path);
        } catch (error) {
          if (error instanceof PrinterFileError) {
            return reply.code(409).send(fail('printer_unreachable', error.message));
          }
          throw error;
        }
        if (file === null) return reply.code(404).send(fail('not_found', 'No such file'));
        const profile = await profileOf(deps, view);
        return {
          ...shared,
          tools: [],
          warnings: [],
          runout: [],
          names: { parts: {}, profiles: {} },
          refusals: await printerRefusals(view),
          bedOverrun: null,
          file: {
            sizeBytes: file.sizeBytes,
            modifiedAt: file.modifiedAt,
            bedTempC: file.bedTempC,
            note: fileProfileNote(file.nozzleMm, profile?.nozzleMm ?? null),
          },
        };
      }
      if (uploadId !== undefined) {
        const found = await oneOffUpload(uploadId);
        if ('error' in found) return reply.code(found.status).send(found.error);
        const { upload } = found;
        const version = await oneOffReading(deps, upload);
        const tools = startsPerTool(view, version) ? await pickedTools(view, version, picked) : [];
        const spools = spoolsBySlot(viewForSlots(view, version.slots), version, tools);
        const profiles = (
          await Promise.all(
            version.slots.map((slot) =>
              slot.filamentProfileId === ''
                ? null
                : deps.colours.getProfile(slot.filamentProfileId),
            ),
          )
        ).filter((profile) => profile !== null);
        const warnings: SpoolWarning[] = spoolWarnings({
          slots: version.slots,
          spools,
          profiles,
          densityOf: await densityOn(view.id),
        });
        const runouts = await deps.startRunouts({
          view,
          version,
          uploadId: upload.id,
          spools,
          orderId: null,
        });
        return {
          ...shared,
          ...forVersion(version.slots),
          tools: tools.flatMap((tool) => {
            const slot = version.slots.find((candidate) => candidate.slot === tool.slot);
            if (slot === undefined) return [];
            // A one-off slot whose filament name finds no profile has an empty id.
            const profileId = slot.filamentProfileId === '' ? null : slot.filamentProfileId;
            return [{ ...tool, profileId, grams: slot.grams, roles: [] }];
          }),
          warnings,
          runout: runouts.map((runout) => ({
            ...runout,
            from: runout.from.toISOString(),
            to: runout.to.toISOString(),
            swapAt: runout.swapAt?.toISOString() ?? null,
          })),
          names: {
            parts: {},
            profiles: Object.fromEntries(profiles.map((profile) => [profile.id, profile.name])),
          },
          oneOff: {
            durationS: version.durationS,
            bedTempC: version.bedTempC,
            grams: version.slots.reduce((sum, slot) => sum + slot.grams, 0),
          },
          ...(await uploadRefusals(view, upload)),
        };
      }
      if (versionId === undefined) {
        return reply
          .code(400)
          .send(fail('invalid_request', 'Name a version, a path or a one-off file'));
      }
      const version = await deps.plates.version(versionId);
      if (version === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      const tools = startsPerTool(view, version) ? await pickedTools(view, version, picked) : [];
      const spools = spoolsBySlot(viewForSlots(view, version.slots), version, tools);
      const profiles = await Promise.all(
        version.slots.map((slot) => deps.colours.getProfile(slot.filamentProfileId)),
      );
      const warnings: SpoolWarning[] = spoolWarnings({
        slots: version.slots,
        spools,
        profiles: profiles.filter((profile) => profile !== null),
        densityOf: await densityOn(view.id),
      });
      const parts = await deps.parts.list();
      const roleName = (partId: string, roleId: string) =>
        parts.find((part) => part.id === partId)?.roles.find((role) => role.id === roleId)?.name;
      return {
        ...shared,
        ...forVersion(version.slots),
        tools: tools.flatMap((tool) => {
          const slot = version.slots.find((candidate) => candidate.slot === tool.slot);
          if (slot === undefined) return [];
          const names = version.roles
            .filter((role) => role.slot === tool.slot)
            .flatMap(({ partId, roleId }) => roleName(partId, roleId) ?? []);
          return [
            {
              ...tool,
              profileId: slot.filamentProfileId,
              grams: slot.grams,
              roles: [...new Set(names)],
            },
          ];
        }),
        warnings,
        runout: (await deps.startRunouts({ view, version, spools, orderId: null })).map(
          (runout) => ({
            ...runout,
            from: runout.from.toISOString(),
            to: runout.to.toISOString(),
            swapAt: runout.swapAt?.toISOString() ?? null,
          }),
        ),
        names: {
          parts: Object.fromEntries(parts.map((part) => [part.id, part.name])),
          profiles: Object.fromEntries(
            profiles.flatMap((profile) => (profile === null ? [] : [[profile.id, profile.name]])),
          ),
        },
        repeats: repeatsOut(version.repeat),
        ...(await versionRefusals(view, version.id)),
      };
    },
  );

  api.post(
    '/api/printers/:id/emergency-stop',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Halts the printer at once, as `M112` does, whatever it is doing, and leaves Klipper shut down until someone restarts its firmware (`POST /api/printers/:id/restart`). Answers 204 as soon as the printer took it: no start, action or cancel that holds the printer delays it, and one that waits for Klipper stops waiting. After the answer a start under way is cancelled and a run ends `error`, both with the reason `emergency_stop`, and no parts land; the printer needs a check, and the printer log names the person. Until that is written down, a few moments, other actions answer `stop_in_progress`. 409 `offline` when Klipper cannot be reached, `already_shut_down` when it is shut down already; 502 `emergency_stop_failed` when the printer did not take it, so it may still run; a start not yet at the printer is cancelled even then.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const view = deps.farm.view(id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const refusal = emergencyStopRefusal(view.snapshot);
      if (refusal !== null) {
        return reply.code(409).send(fail(refusal, `Refused: ${refusal}`));
      }
      try {
        await deps.printStarts.emergencyStop(id, request.principal?.username ?? null);
      } catch (error) {
        request.log.error({ err: error, printerId: id }, 'The emergency stop failed');
        return reply
          .code(502)
          .send(fail('emergency_stop_failed', 'The printer did not take the emergency stop'));
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/restart',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Restarts a Klipper in `shutdown` or `error`. `klipper` reloads the host program and its configuration and leaves the boards as they are, so boards that shut down bring it to `error`; `firmware` also resets the boards, and is what a shutdown needs. With `interrupt` a firmware restart also goes to a Klipper that is `ready` or in `startup`, for a printer stuck in a command: it ends whatever the printer does, so a client asks the person first. A start under way is then cancelled and a print ends `error` with the reason `firmware_restart`, and the printer needs a check. A Klipper restart never interrupts. Answers 204 as soon as the printer took it: nothing that holds the printer refuses or delays it. Klipper comes back by itself after that. A check the printer latched stays until a person settles it, and the printer log names the person. 409 `not_shut_down` when Klipper runs or is starting and the request may not interrupt it, `offline` when it cannot be reached; 502 `restart_failed` when the printer did not take it.',
        params: IdParams,
        body: Type.Object({
          kind: Type.Union([Type.Literal('klipper'), Type.Literal('firmware')]),
          interrupt: Type.Optional(
            Type.Boolean({
              description:
                'The person agreed that a firmware restart ends what a running Klipper does; false by default.',
            }),
          ),
        }),
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const view = deps.farm.view(id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const restart = { kind: request.body.kind, interrupt: request.body.interrupt === true };
      const refusal = restartRefusal(view.snapshot, restart);
      if (refusal !== null) {
        return reply.code(409).send(fail(refusal, `Refused: ${refusal}`));
      }
      try {
        await deps.printStarts.restart(
          id,
          restart.kind,
          request.principal?.username ?? null,
          restart.interrupt,
        );
      } catch (error) {
        // Klipper may have moved on while this ran, and then that is the answer.
        const now = deps.farm.view(id);
        const moved = now === null ? null : restartRefusal(now.snapshot, restart);
        if (moved !== null) return reply.code(409).send(fail(moved, `Refused: ${moved}`));
        request.log.error({ err: error, printerId: id }, 'The restart failed');
        return reply.code(502).send(fail('restart_failed', 'The printer did not take the restart'));
      }
      return reply.code(204).send(null);
    },
  );

  /** Who pressed, for the printer log and the printer's view. */
  const presser = (request: FastifyRequest): ControlActor => ({
    userId: request.principal?.userId ?? null,
    name: request.principal?.username ?? null,
    via: request.principal?.via === 'token' ? 'api' : 'web',
  });
  const RestartKind = Type.Union([Type.Literal('klipper'), Type.Literal('firmware')]);

  api.put(
    '/api/printers/:id/restart-after-print',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Restarts the printer once it is free, on a person’s word (F208): `klipper` reloads the host program and its configuration, `firmware` also resets the boards. A free printer, one whose Klipper runs with no print running or paused and that no start, upload, pre-heat or action holds, or whose Klipper is in `shutdown` or `error`, restarts at once and the answer says `restarted: true`; a client asks the person first, as for `POST /api/printers/:id/restart`. Otherwise the restart is armed and the answer says `restarted: false`: the printer’s view shows it in `restartAfterPrint`, every start answers 409 `restart_waiting` until it went through, and the farm restarts the printer as soon as it is free. The farm never arms a restart by itself. A second press replaces the kind. The printer log gets `restart_armed`, then `restart_after_print` when the restart went, or `failed` when the printer did not take it; starts go on either way. A restart at once logs `klipper_restart` or `firmware_restart`. 502 `restart_failed` when the printer did not take a restart sent at once.',
        params: IdParams,
        body: Type.Object({ kind: RestartKind }),
        response: {
          200: Type.Object({
            restarted: Type.Boolean({
              description: 'True when the printer was free and restarted at once.',
            }),
          }),
          404: ErrorBody,
          409: ErrorBody,
          502: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (deps.farm.view(id) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      try {
        return await deps.restartAfterPrint.arm(id, request.body.kind, presser(request));
      } catch (error) {
        request.log.error({ err: error, printerId: id }, 'The restart failed');
        return reply.code(502).send(fail('restart_failed', 'The printer did not take the restart'));
      }
    },
  );

  api.delete(
    '/api/printers/:id/restart-after-print',
    {
      config: { permission: 'printers.operate' },
      schema: {
        tags,
        description:
          'Takes back a restart armed to run once the printer is free (F208); starts go on. The printer log gets `restart_disarmed`. Answers 204 also when none was armed.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      if (deps.farm.view(id) === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      await deps.restartAfterPrint.disarm(id, presser(request));
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/heaters-off',
    {
      config: { permission: 'printers.operate', kiosk: true },
      schema: {
        tags,
        description:
          'Switches off every heater of the printer, extra bed zones included, whoever set it. Only for heat with nothing behind it: a target left after a failed job, or one set by hand. Answers 204 once the printer took it, and the printer log names the person. 409 `printing`, `paused` or `start_in_progress` when a job or a run needs the heat, `not_heating` when no heater has a target, `offline` when Klipper cannot be reached; 502 `heaters_off_failed` when the printer did not take it.',
        params: IdParams,
        response: { 204: Type.Null(), 404: ErrorBody, 409: ErrorBody, 502: ErrorBody },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const view = deps.farm.view(id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const refusal = heatersOffRefusal(view, (await deps.runs.open(id)) !== null);
      if (refusal !== null) {
        return reply.code(409).send(fail(refusal, `Refused: ${refusal}`));
      }
      try {
        await deps.printStarts.heatersOff(id, request.principal?.username ?? null, {
          userId: request.principal?.userId ?? null,
          via: 'web',
        });
      } catch (error) {
        if (error instanceof StartConflict) {
          return reply.code(409).send(fail(error.code, error.message));
        }
        request.log.error({ err: error, printerId: id }, 'Switching the heaters off failed');
        return reply
          .code(502)
          .send(fail('heaters_off_failed', 'The printer did not take the command'));
      }
      return reply.code(204).send(null);
    },
  );

  api.post(
    '/api/printers/:id/repeat',
    {
      config: { permission: 'prints.start' },
      schema: {
        tags,
        description:
          'Prints the printer’s last plate again (M2c spec 6): an ordinary start of the version that just printed, even when a newer one exists, with the spool as loaded. A plate for several tools repeats when the spool of each is right; on a printer that keeps one spool it never repeats in one tap (`several_tools`), and neither does a printer with no known spool (`spool_unknown`); the start dialog asks the person. The last print is the newest that reached printing. It starts only when nothing stands in the way, and never overrides a block or a spool warning; otherwise nothing starts and the answer says why, so the start dialog can open with the plate chosen (`reasons` are codes, see `RepeatResult`). A power source with no free unit now does not stop it: the run waits for power like any start. Answers 200 either way; `started` tells which. A last print of a one-off file repeats that file while the farm keeps it, with the same checks. 409 `repeat_needs_check` when the printer waits for a check, `repeat_no_version` when the last print has neither a plate version nor a one-off file, such as one started elsewhere, and `repeat_file_gone` when its one-off file was deleted. 404 `printer_not_found`.',
        params: IdParams,
        response: { 200: RepeatResult, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const view = deps.farm.view(request.params.id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      if (view.needsCheck !== null) {
        return reply
          .code(409)
          .send(fail('repeat_needs_check', 'The printer needs a check before it repeats a print'));
      }
      try {
        return await deps.repeats.repeat(view.id, request.principal?.userId ?? null, 'web');
      } catch (error) {
        if (error instanceof RepeatError) {
          return reply.code(error.status).send(fail(error.code, error.message));
        }
        throw error;
      }
    },
  );

  api.post(
    '/api/printers/:id/print',
    {
      config: { permission: 'prints.start' },
      schema: {
        tags,
        description:
          'Starts a print by hand (M2b spec 5): a version, a file on the printer once, or a one-off file the farm keeps (`uploadId`, plain printing 5), which uploads to the printer’s one-off folder and pre-heats to its first layer’s bed temperature. Creates the run and answers 202 while the start sequence runs. 409 with a refusal code, `needs_check`, `not_cleared`, `restart_waiting`, `filament_change_open`, `print_blocked` or `upload_not_one_off`; 403 `override_needed` when `overrideBlock`, `overrideHeat`, `power: over_budget`, `spool.save`, `spool.links` or `printInRepair` need a permission the caller lacks (`prints.override`, `filaments.map`, `printers.operate`); 404 `not_found` for a path the printer does not list, `version_not_found` or `upload_not_found`. A spool named in `spools` for a tool that holds another one or none goes on the tool first; a refusal of that answers as `PUT /api/printers/{id}/filament` does and starts nothing. A spool named for several tools goes on none of them, and one for a tool whose macro keeps no spool is recorded by the run alone, unless the tool was empty or without tracking.',
        params: IdParams,
        body: StartBody,
        response: {
          202: Type.Object({ runId: Type.String({ format: 'uuid' }) }),
          400: ErrorBody,
          403: ErrorBody,
          404: ErrorBody,
          409: SpoolRefused,
          503: ErrorBody,
        },
      },
    },
    async (request, reply) => {
      const view = deps.farm.view(request.params.id);
      if (view === null) {
        return reply.code(404).send(fail('printer_not_found', 'No such printer'));
      }
      const { body, principal } = request;
      const allowed = (permission: string) => principal?.permissions.has(permission) === true;
      const { overrideBlock, power, spool, overrideHeat = false } = body;
      const overrides = overrideBlock || overrideHeat || power === 'over_budget';
      if (overrides && !allowed('prints.override')) {
        return reply.code(403).send(fail('override_needed', 'This needs prints.override'));
      }
      const links = spool?.links ?? [];
      if ((spool?.save === true || links.length > 0) && !allowed('filaments.map')) {
        return reply.code(403).send(fail('override_needed', 'This needs filaments.map'));
      }
      const printInRepair = body.printInRepair === true;
      if (printInRepair && !allowed('printers.operate')) {
        return reply.code(403).send(fail('override_needed', 'This needs printers.operate'));
      }
      const version = 'versionId' in body ? await deps.plates.version(body.versionId) : null;
      if ('versionId' in body && version === null) {
        return reply.code(404).send(fail('version_not_found', 'No such plate version'));
      }
      let row: { rowId: string; orderId: string | null } | undefined;
      if ('rowId' in body && body.rowId !== undefined && version !== null) {
        const found = await rowFor(body.rowId, version.plateId);
        if ('error' in found) return reply.code(found.status).send(found.error);
        row = found.row;
      }
      let upload: PlateUpload | null = null;
      if ('uploadId' in body) {
        const found = await oneOffUpload(body.uploadId);
        if ('error' in found) return reply.code(found.status).send(found.error);
        upload = found.upload;
      }
      // What the start reads its slots from: the version, or the one-off file's reading.
      const read = upload === null ? version : await oneOffReading(deps, upload);
      const used = new Set(read?.slots.map((slot) => slot.filamentProfileId));
      for (const { filamentProfileId } of links) {
        const profile = await deps.colours.getProfile(filamentProfileId);
        if (!used.has(filamentProfileId) || profile?.filamentIds.length !== 0) {
          return reply
            .code(400)
            .send(fail('invalid_request', 'A profile in `links` waits for no links on this print'));
        }
      }
      const asked = 'spools' in body ? body.spools : undefined;
      const filled = read === null ? [] : spoolsToPut(view, read, asked ?? []);
      const onTools = viewForSlots(
        view,
        read?.slots ?? [],
        filled.map(({ tool }) => tool),
      );
      const hurdle = startHurdles(read === null ? view : onTools)[0];
      if (hurdle !== undefined) {
        return reply.code(409).send(fail(hurdle, `The printer waits for a person: ${hurdle}`));
      }
      const refusals =
        upload !== null
          ? (await uploadRefusals(view, upload, overrideHeat)).refusals
          : version === null
            ? await printerRefusals(view, overrideHeat)
            : (await versionRefusals(view, version.id, overrideHeat)).refusals;
      // A word to print in repair takes away the mode's refusal and no other.
      const refusal = refusals.find(
        (candidate) => !(printInRepair && candidate === 'out_of_service'),
      );
      if (refusal !== undefined) {
        return reply.code(409).send(fail(refusal as ErrorCode, `Refused: ${refusal}`));
      }
      if (blockOf(view) !== null && !overrideBlock) {
        return reply.code(409).send(fail('print_blocked', 'A print block is in force'));
      }
      let bedTempC: number | null = null;
      if ('path' in body) {
        const file = await listedFile(view.id, body.path);
        if (file === null) return reply.code(404).send(fail('not_found', 'No such file'));
        bedTempC = file.bedTempC;
      }
      const tools =
        read !== null && startsPerTool(view, read) ? await toolSlots(view, read, asked) : null;
      // The macro of a tool that gets the picked spool no longer names the old one.
      const replaced = (tools?.replaced ?? []).filter(
        (id) => !filled.some(({ tool }) => loadedOn(view, tool).spool?.id === id),
      );
      const slots =
        tools?.slots ??
        loadedSlots(read === null ? view.spool : onTools.spool, read?.slots.length ?? 1);
      for (const { tool, spoolId, marked } of filled) {
        const put = await deps.farm.setSpool(view.id, spoolId, undefined, tool);
        if (put === null || put.ok) continue;
        // A macro that keeps no spool has none to be wrong: the run alone names the one picked.
        if (put.reason === 'tool_keeps_no_spool' && !marked) continue;
        return sendSpoolPut(reply, put);
      }
      for (const { filamentProfileId, filamentIds } of links) {
        await deps.colours.linkProfile(filamentProfileId, filamentIds);
      }
      if (spool?.save === true && read !== null) {
        const saved = spool.slots ?? [read.slots[0]?.slot ?? 0];
        for (const { slot, filamentProfileId } of read.slots) {
          const filamentId = slots.find((run) => run.slot === slot)?.filamentId ?? null;
          // A slot of a one-off file whose name finds no filament profile has none to link.
          if (saved.includes(slot) && filamentId !== null && filamentProfileId !== '') {
            await deps.colours.linkProfile(filamentProfileId, [filamentId]);
          }
        }
      }
      try {
        const runId = await deps.printStarts.start({
          printerId: view.id,
          target:
            'path' in body
              ? {
                  kind: 'file',
                  path: body.path,
                  sizeBytes: body.sizeBytes,
                  modifiedAt: new Date(body.modifiedAt),
                  bedTempC,
                }
              : 'uploadId' in body
                ? { kind: 'upload', uploadId: body.uploadId }
                : { kind: 'version', versionId: body.versionId },
          slots,
          ...(replaced.length === 0 ? {} : { replacedSpools: replaced }),
          by: principal?.userId ?? '',
          via: 'web',
          overrideBlock,
          power,
          ...(row === undefined ? {} : { row }),
          // Heat that went away meanwhile needs no record of having been ignored.
          ...(overrideHeat && view.state === 'heating'
            ? { overHeat: { by: principal?.username ?? null } }
            : {}),
          // A printer in service needs no record of a word to print in repair.
          ...(printInRepair && view.mode === 'out_of_service'
            ? { inRepair: { by: principal?.username ?? null } }
            : {}),
        });
        // A start from a row moves the row's and its order's counts at once (spec 8.2).
        if (row !== undefined) {
          const onError = (error: unknown, tap: string) =>
            app.log.error({ err: error, tap }, 'hook failed');
          const queueId = (await deps.queues.row(row.rowId)).queueId;
          await callSafely(deps.hooks.queueChanged, { queueId }, onError);
          if (row.orderId !== null) {
            await callSafely(deps.hooks.orderChanged, { orderId: row.orderId }, onError);
          }
        }
        return reply.code(202).send({ runId });
      } catch (error) {
        if (error instanceof StartConflict) {
          return reply.code(409).send(fail(error.code, error.message));
        }
        throw error;
      }
    },
  );
}
