import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { WledAddressRefused } from '@plastic-barrel/adapter-wled';
import type {
  FarmRuntime,
  LightCandidates,
  LightDescriptor,
  LightKind,
  LightLevel,
  LightParams,
  LightService,
  LightTuning,
  LightView,
  SharedLight,
} from '@plastic-barrel/core';
import type { LightRepository, PrinterModelRepository } from '@plastic-barrel/db';
import type { FastifyInstance, FastifyReply } from 'fastify';
import Type, { type Static } from 'typebox';
import type { Principal } from '../auth/plugin.ts';
import { fail } from '../errors.ts';
import { ErrorBody } from '../schemas.ts';

/** The keys `params` has for each kind of light, and nothing else. */
const KIND_PARAMS: Record<LightKind, readonly string[]> = {
  klipper_pin: ['pin'],
  klipper_led: ['led'],
  klipper_macro: ['onMacro', 'offMacro'],
  moonraker_power: ['device'],
  moonraker_wled: ['strip'],
  wled_http: ['address'],
};

const DEVICE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** Klipper's names: the write guard takes letters, digits and underscores only. */
const KLIPPER_NAME = /^[A-Za-z0-9_]{1,64}$/;
const KLIPPER_KINDS: ReadonlySet<LightKind> = new Set([
  'klipper_pin',
  'klipper_led',
  'klipper_macro',
]);
const NAME_PATTERN = '^[A-Za-z0-9 _.-]{1,40}$';
const COLOUR_PATTERN = '^#[0-9a-fA-F]{6}$';
const UNKNOWN_ID = 'No such printer';

const LightIdParams = Type.Object({
  id: Type.String({
    pattern: '^[0-9a-f-]{36}(:[A-Za-z0-9 _.-]{1,40})?$',
    description:
      'The id of a light: `<printer id>:<light name>` for a light of one printer, the record id for a shared light.',
  }),
});
const OwnerParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const Kind = Type.Union(
  [
    Type.Literal('klipper_pin'),
    Type.Literal('klipper_led'),
    Type.Literal('klipper_macro'),
    Type.Literal('moonraker_power'),
    Type.Literal('moonraker_wled'),
    Type.Literal('wled_http'),
  ],
  {
    description:
      'How the light is switched: `klipper_pin`, `klipper_led`, `klipper_macro`, `moonraker_power`, `moonraker_wled` or `wled_http`.',
  },
);
const Name = Type.String({
  pattern: NAME_PATTERN,
  description:
    'Up to 40 letters, digits, spaces, dots, dashes and underscores, such as `Head` or `Frame strip`.',
});
const Params = Type.Record(Type.String(), Type.String({ minLength: 1, maxLength: 255 }), {
  maxProperties: 2,
  description:
    'What the kind needs and nothing else: `{ pin }`, `{ led }`, `{ onMacro, offMacro }`, `{ device }`, `{ strip }` or `{ address }`. Names are letters, digits, dots, dashes and underscores; a WLED address is a private IPv4 address or a name that resolves to one, with an optional port.',
});
const Cameras = Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
  maxItems: 20,
  description: 'The cameras the light shines for, by camera name; empty for every camera.',
});
const Level = Type.Object(
  {
    brightnessPct: Type.Integer({ minimum: 1, maximum: 100 }),
    colour: Nullable(Type.String({ pattern: COLOUR_PATTERN })),
  },
  { description: 'How bright, from 1 to 100, and in which colour (`#rrggbb`, or null for white).' },
);
const Tuning = Type.Object(
  {
    onDelayS: Type.Optional(Type.Integer({ minimum: 0, maximum: 60 })),
    offGraceS: Type.Optional(Type.Integer({ minimum: 0, maximum: 600 })),
    control: Type.Optional(
      Type.Union([Type.Literal('together'), Type.Literal('manager'), Type.Literal('enforced')]),
    ),
    level: Type.Optional(Level),
  },
  {
    description:
      "Values of the light's own that win over the printer's settings. A key left out follows the settings.",
  },
);

const DescriptorOut = Type.Object({
  name: Name,
  kind: Kind,
  params: Params,
  cameras: Cameras,
  disabled: Type.Boolean(),
  tuning: Tuning,
});
const DescriptorIn = Type.Object({
  name: Name,
  kind: Kind,
  params: Params,
  cameras: Type.Optional(Cameras),
  disabled: Type.Optional(
    Type.Boolean({
      description:
        'True on a profile or a printer to switch off a light of the same name from a level above.',
    }),
  ),
  tuning: Type.Optional(Tuning),
});

const SharedFields = {
  name: Name,
  kind: Kind,
  params: Params,
  cameras: Type.Optional(Cameras),
  tuning: Type.Optional(Tuning),
  printerIds: Type.Array(Type.String({ format: 'uuid' }), {
    minItems: 1,
    maxItems: 200,
    description: 'Every printer the light serves.',
  }),
  drivingPrinterId: Type.Optional(
    Nullable(
      Type.String({
        format: 'uuid',
        description:
          'The printer whose Moonraker switches the light; one of `printerIds`. Null for `wled_http`, which the server reaches itself.',
      }),
    ),
  ),
};
const SharedIn = Type.Object(SharedFields);
const SharedOut = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Name,
  kind: Kind,
  params: Params,
  cameras: Cameras,
  tuning: Tuning,
  printerIds: Type.Array(Type.String({ format: 'uuid' })),
  drivingPrinterId: Nullable(Type.String({ format: 'uuid' })),
});

const LightViewSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  kind: Kind,
  shared: Type.Boolean(),
  printerIds: Type.Array(Type.String({ format: 'uuid' })),
  cameras: Cameras,
  mode: Type.Union([Type.Literal('auto'), Type.Literal('on'), Type.Literal('off')], {
    description:
      '`auto`: looking at a camera switches the light; `on` and `off`: set by hand, leases do not touch it.',
  }),
  level: Type.Union([Level, Type.Null()], {
    description:
      "The level a manual `on` was given; null in `auto`, in `off`, and for an `on` without a level, which takes the settings' level.",
  }),
  actualLevel: Type.Union([Level, Type.Null()], {
    description:
      'The level the light burns at as far as the manager knows: what it last sent or read, or, while it is being switched on, the level it is switched on at. Null when it is off, not known, or its kind has no level. A client shows this for a light that is on and has no `level` of its own.',
  }),
  on: Nullable(Type.Boolean()),
  health: Type.Union(
    [Type.Literal('ok'), Type.Literal('not_responding'), Type.Literal('stuck_on')],
    {
      description:
        '`not_responding`: a command failed or the printer does not have the light; `stuck_on`: it could not be switched off for three minutes.',
    },
  ),
  reason: Type.Union(
    [
      Type.Object({
        code: Type.Union([
          Type.Literal('not_found', {
            description: 'The device does not have the light, such as a pin the printer lacks.',
          }),
          Type.Literal('failed', {
            description: 'A command or a read failed for any other reason.',
          }),
        ]),
        detail: Nullable(Type.String({ maxLength: 200 })),
      }),
      Type.Null(),
    ],
    {
      description:
        "Why the light is not ok; null when `health` is `ok`. A client treats a code it does not know like `failed`. `detail` is the missing name for `not_found` and the device's message for `failed`; it is null for callers without `lights.manage`.",
    },
  ),
  note: Nullable(Type.Literal('no_matching_camera')),
  supportsBrightness: Type.Boolean(),
  supportsColour: Type.Boolean(),
});

/**
 * A light as this caller may see it: the detail of its failure can name a pin or a device address,
 * so only `lights.manage` reads it.
 */
function viewFor(view: LightView, principal: Principal): LightView {
  if (view.reason === null || principal.permissions.has('lights.manage')) return view;
  return { ...view, reason: { ...view.reason, detail: null } };
}

const CandidatesSchema = Type.Object({
  pins: Type.Array(Type.Object({ name: Type.String(), pwm: Type.Boolean() })),
  leds: Type.Array(
    Type.Object({
      name: Type.String(),
      colour: Type.Boolean({
        description: 'Whether the LED takes a colour; false for one with a white channel alone.',
      }),
    }),
  ),
  macros: Type.Array(Type.String()),
  devices: Nullable(
    Type.Array(
      Type.Object({
        name: Type.String(),
        type: Type.String(),
        lockedWhilePrinting: Type.Boolean(),
      }),
    ),
  ),
  strips: Nullable(Type.Array(Type.String())),
});

type DescriptorBody = Static<typeof DescriptorIn>;
type SharedBody = Static<typeof SharedIn>;

/** The light cannot be built from what the request says; null when it can. */
function shapeProblem(light: { kind: LightKind; params: Record<string, string> }): string | null {
  const wanted = KIND_PARAMS[light.kind];
  const given = Object.keys(light.params);
  if (given.length !== wanted.length || !wanted.every((key) => given.includes(key))) {
    return `A ${light.kind} light takes exactly these params: ${wanted.join(', ')}`;
  }
  if (light.kind === 'wled_http') return null;
  for (const key of wanted) {
    if (KLIPPER_KINDS.has(light.kind)) {
      if (!KLIPPER_NAME.test(light.params[key] ?? '')) {
        return `The param ${key} must be 1 to 64 letters, digits or underscores, as Klipper names are`;
      }
    } else if (!DEVICE_NAME.test(light.params[key] ?? '')) {
      return `The param ${key} must be 1 to 64 letters, digits, dots, dashes or underscores`;
    }
  }
  return null;
}

function descriptorOf(body: DescriptorBody): LightDescriptor {
  return {
    name: body.name,
    kind: body.kind,
    params: body.params as unknown as LightParams,
    cameras: body.cameras ?? [],
    disabled: body.disabled ?? false,
    tuning: (body.tuning ?? {}) as Partial<LightTuning>,
  };
}

function descriptorOut(descriptor: LightDescriptor) {
  return { ...descriptor, params: descriptor.params as unknown as Record<string, string> };
}

function sharedOut(light: SharedLight) {
  return { ...light, params: light.params as unknown as Record<string, string> };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

/** One list of candidates from several: names once each, a list null only when every one was. */
function mergeCandidates(all: LightCandidates[]): LightCandidates {
  const union = <T extends { name: string }>(lists: T[][]): T[] => {
    const seen = new Map<string, T>();
    for (const item of lists.flat()) if (!seen.has(item.name)) seen.set(item.name, item);
    return [...seen.values()];
  };
  const names = (lists: string[][]) => [...new Set(lists.flat())];
  const optional = <T>(lists: Array<T[] | null>): T[] | null => {
    const present = lists.filter((list): list is T[] => list !== null);
    return present.length === 0 ? null : present.flat();
  };
  const devices = optional(all.map((one) => one.devices));
  const strips = optional(all.map((one) => one.strips));
  return {
    pins: union(all.map((one) => one.pins)),
    // An LED named alike on several printers takes a colour when any of them does.
    leds: [
      ...all
        .flatMap((one) => one.leds)
        .reduce(
          (merged, led) => merged.set(led.name, (merged.get(led.name) ?? false) || led.colour),
          new Map<string, boolean>(),
        ),
    ].map(([name, colour]) => ({ name, colour })),
    macros: names(all.map((one) => one.macros)),
    devices: devices === null ? null : union([devices]),
    strips: strips === null ? null : names([strips]),
  };
}

/**
 * Lights (camera light spec, section 10): everyone who sees printers reads them; `lights.control`
 * sets a light's mode by hand; `lights.manage` creates shared lights, sets the descriptors of
 * models, profiles and printers and lists what a printer reports, because it chooses the names and
 * addresses the server will call.
 */
export function lightRoutes(
  app: FastifyInstance,
  deps: {
    lights: LightService;
    /** The stored descriptors and shared lights. */
    store: LightRepository;
    farm: FarmRuntime;
    models: PrinterModelRepository;
    /** Throws `WledAddressRefused` for an address the network limits do not allow. */
    checkLightAddress: (address: string) => Promise<void>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['lights'];
  const manage = { permission: 'lights.manage' } as const;

  /** An answer for a light that cannot be saved as asked, or null when it can. */
  async function refusal(
    reply: FastifyReply,
    lights: Array<{ kind: LightKind; params: Record<string, string> }>,
  ): Promise<FastifyReply | null> {
    for (const light of lights) {
      const problem = shapeProblem(light);
      if (problem !== null) return reply.code(400).send(fail('invalid_request', problem));
    }
    for (const light of lights) {
      if (light.kind !== 'wled_http') continue;
      try {
        await deps.checkLightAddress(light.params.address ?? '');
      } catch (error) {
        if (error instanceof WledAddressRefused) {
          return reply.code(400).send(fail('light_address_refused', error.message));
        }
        throw error;
      }
    }
    return null;
  }

  async function sharedProblem(
    reply: FastifyReply,
    body: SharedBody,
  ): Promise<FastifyReply | null> {
    const refused = await refusal(reply, [body]);
    if (refused !== null) return refused;
    const driving = body.drivingPrinterId ?? null;
    if (body.kind === 'wled_http') {
      if (driving !== null) {
        return reply
          .code(400)
          .send(fail('invalid_request', 'A wled_http light has no driving printer'));
      }
    } else if (driving === null || !body.printerIds.includes(driving)) {
      return reply
        .code(400)
        .send(
          fail(
            'invalid_request',
            `A ${body.kind} light needs a drivingPrinterId that is one of its printerIds`,
          ),
        );
    }
    const unknown = [...new Set(body.printerIds)].filter((id) => deps.farm.view(id) === null);
    if (unknown.length > 0) {
      return reply
        .code(404)
        .send(fail('printer_not_found', `${UNKNOWN_ID}: ${unknown.join(', ')}`));
    }
    return null;
  }

  function sharedInput(body: SharedBody): Omit<SharedLight, 'id'> {
    return {
      name: body.name,
      kind: body.kind,
      params: body.params as unknown as LightParams,
      cameras: body.cameras ?? [],
      tuning: (body.tuning ?? {}) as Partial<LightTuning>,
      printerIds: [...new Set(body.printerIds)],
      drivingPrinterId: body.kind === 'wled_http' ? null : (body.drivingPrinterId ?? null),
    };
  }

  api.get(
    '/api/lights',
    {
      config: { permission: 'printers.view' },
      schema: {
        tags,
        description:
          'Every light the farm runs, with its mode, whether it is on, its health and a note. Addresses and device names are left out, except in `reason.detail` for `lights.manage`.',
        response: { 200: Type.Array(LightViewSchema) },
      },
    },
    async (request) =>
      deps.lights.lights().map((view) => viewFor(view, request.principal as Principal)),
  );

  api.get(
    '/api/printers/:id/lights',
    {
      config: { permission: 'printers.view', kiosk: true },
      schema: {
        tags,
        description: 'The lights of one printer, its own and the shared ones that serve it.',
        params: OwnerParams,
        response: { 200: Type.Array(LightViewSchema), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) {
        return reply.code(404).send(fail('printer_not_found', UNKNOWN_ID));
      }
      return deps.lights
        .lightsOf(request.params.id)
        .map((view) => viewFor(view, request.principal as Principal));
    },
  );

  api.put(
    '/api/lights/:id/mode',
    {
      config: { permission: 'lights.control' },
      schema: {
        tags,
        description:
          'Sets a light to `on` or `off` by hand, or back to `auto`. A light in a manual mode stays as set until someone changes it; leases do not touch it. `level` applies to `on` only and is ignored otherwise; without it the settings decide.',
        params: LightIdParams,
        body: Type.Object({
          mode: Type.Union([Type.Literal('auto'), Type.Literal('on'), Type.Literal('off')]),
          level: Type.Optional(Nullable(Level)),
        }),
        response: { 200: LightViewSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      const { mode, level } = request.body;
      const view = await deps.lights.setMode(
        request.params.id,
        mode,
        (level ?? null) as LightLevel | null,
        (request.principal as Principal).userId,
      );
      if (view === null) return reply.code(404).send(fail('light_not_found', 'No such light'));
      return viewFor(view, request.principal as Principal);
    },
  );

  api.get(
    '/api/shared-lights',
    {
      config: manage,
      schema: {
        tags,
        description:
          'The shared lights with their parameters and tuning: lights that several printers use, such as a strip along a rack.',
        response: { 200: Type.Array(SharedOut) },
      },
    },
    async () => (await deps.store.sharedLights()).map(sharedOut),
  );

  api.post(
    '/api/shared-lights',
    {
      config: manage,
      schema: {
        tags,
        description:
          'Adds a shared light. A WLED address must pass the network limits (`light_address_refused`); a name already used answers `light_name_taken`.',
        body: SharedIn,
        response: { 201: SharedOut, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = await sharedProblem(reply, request.body);
      if (refused !== null) return refused;
      try {
        const light = await deps.store.createShared(sharedInput(request.body));
        await deps.lights.reload();
        return reply.code(201).send(sharedOut(light));
      } catch (error) {
        if (isUniqueViolation(error)) {
          return reply.code(409).send(fail('light_name_taken', 'A shared light has that name'));
        }
        throw error;
      }
    },
  );

  api.put(
    '/api/shared-lights/:id',
    {
      config: manage,
      schema: {
        tags,
        description: 'Replaces a shared light as a whole, printers included.',
        params: OwnerParams,
        body: SharedIn,
        response: { 200: SharedOut, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = await sharedProblem(reply, request.body);
      if (refused !== null) return refused;
      try {
        const light = await deps.store.updateShared(request.params.id, sharedInput(request.body));
        if (light === null) {
          return reply.code(404).send(fail('light_not_found', 'No such shared light'));
        }
        await deps.lights.reload();
        return sharedOut(light);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return reply.code(409).send(fail('light_name_taken', 'A shared light has that name'));
        }
        throw error;
      }
    },
  );

  api.delete(
    '/api/shared-lights/:id',
    {
      config: manage,
      schema: {
        tags,
        description: 'Deletes a shared light together with its manual mode.',
        params: OwnerParams,
        response: { 204: Type.Null(), 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if (!(await deps.store.removeShared(request.params.id))) {
        return reply.code(404).send(fail('light_not_found', 'No such shared light'));
      }
      await deps.lights.reload();
      return reply.code(204).send(null);
    },
  );

  const owners = [
    {
      path: 'printer-models',
      kind: 'model',
      noun: 'printer model',
      exists: async (id: string) => (await deps.models.getModel(id)) !== null,
      missing: fail('model_not_found', 'No such printer model'),
    },
    {
      path: 'printer-profiles',
      kind: 'profile',
      noun: 'printer profile',
      exists: async (id: string) => (await deps.models.getProfile(id)) !== null,
      missing: fail('profile_not_found', 'No such printer profile'),
    },
    {
      path: 'printers',
      kind: 'printer',
      noun: 'printer',
      exists: async (id: string) => deps.farm.view(id) !== null,
      missing: fail('printer_not_found', UNKNOWN_ID),
    },
  ] as const;

  for (const owner of owners) {
    api.get(
      `/api/${owner.path}/:id/light-descriptors`,
      {
        config: manage,
        schema: {
          tags,
          description: `The lights described on a ${owner.noun}, in order. They carry device names and addresses, so reading them needs \`lights.manage\`.`,
          params: OwnerParams,
          response: { 200: Type.Array(DescriptorOut), 404: ErrorBody },
        },
      },
      async (request, reply) => {
        if (!(await owner.exists(request.params.id))) return reply.code(404).send(owner.missing);
        return (await deps.store.descriptorsOf(owner.kind, request.params.id)).map(descriptorOut);
      },
    );

    api.put(
      `/api/${owner.path}/:id/light-descriptors`,
      {
        config: manage,
        schema: {
          tags,
          description: `Replaces the lights described on a ${owner.noun}. Every light of the same name replaces one from a level above (model, then profile, then printer); \`disabled: true\` removes it. A name may appear once in the list.`,
          params: OwnerParams,
          body: Type.Array(DescriptorIn, { maxItems: 50 }),
          response: { 200: Type.Array(DescriptorOut), 400: ErrorBody, 404: ErrorBody },
        },
      },
      async (request, reply) => {
        if (!(await owner.exists(request.params.id))) return reply.code(404).send(owner.missing);
        const names = request.body.map((descriptor) => descriptor.name);
        if (new Set(names).size !== names.length) {
          return reply
            .code(400)
            .send(fail('invalid_request', 'Two lights in the list have the same name'));
        }
        // Every printer of a model would drive one controller on its own and they would fight over
        // it; a controller several printers use is a shared light.
        if (owner.kind !== 'printer' && request.body.some((light) => light.kind === 'wled_http')) {
          return reply
            .code(400)
            .send(
              fail(
                'invalid_request',
                'WLED over HTTP is one controller: add it to a printer, or as a shared light',
              ),
            );
        }
        const refused = await refusal(reply, request.body);
        if (refused !== null) return refused;
        const descriptors = request.body.map(descriptorOf);
        await deps.store.setDescriptors(owner.kind, request.params.id, descriptors);
        await deps.lights.reload();
        return descriptors.map(descriptorOut);
      },
    );
  }

  api.get(
    '/api/printers/:id/light-candidates',
    {
      config: manage,
      schema: {
        tags,
        description:
          'What the printer offers as a light, asked of it now: output pins, LEDs, macros, Moonraker power devices and WLED strips. A list is null when the printer has no such part. Answers 503 when the printer cannot be asked.',
        params: OwnerParams,
        response: { 200: CandidatesSchema, 404: ErrorBody, 503: ErrorBody },
      },
    },
    async (request, reply) => {
      if (deps.farm.view(request.params.id) === null) {
        return reply.code(404).send(fail('printer_not_found', UNKNOWN_ID));
      }
      let candidates: LightCandidates | null = null;
      try {
        candidates = await deps.lights.candidates(request.params.id);
      } catch {
        // The answer below says so.
      }
      if (candidates === null) {
        return reply
          .code(503)
          .send(
            fail('printer_unreachable', 'The printer cannot be asked for its lights right now'),
          );
      }
      return candidates;
    },
  );

  api.get(
    '/api/printer-models/:id/light-candidates',
    {
      config: manage,
      schema: {
        tags,
        description:
          'What the connected printers of a model offer as lights, joined and without repeats. Empty lists when no printer of the model is connected.',
        params: OwnerParams,
        response: { 200: CandidatesSchema, 404: ErrorBody },
      },
    },
    async (request, reply) => {
      if ((await deps.models.getModel(request.params.id)) === null) {
        return reply.code(404).send(fail('model_not_found', 'No such printer model'));
      }
      const profiles = new Set(
        (await deps.models.listProfiles())
          .filter((profile) => profile.modelId === request.params.id)
          .map((profile) => profile.id),
      );
      const answers: LightCandidates[] = [];
      for (const view of deps.farm.views()) {
        if (view.profileId === null || !profiles.has(view.profileId)) continue;
        if (view.snapshot.connection !== 'online') continue;
        try {
          const candidates = await deps.lights.candidates(view.id);
          if (candidates !== null) answers.push(candidates);
        } catch {
          // A printer that cannot be asked adds nothing.
        }
      }
      return mergeCandidates(answers);
    },
  );
}
