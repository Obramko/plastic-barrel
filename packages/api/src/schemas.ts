import Type from 'typebox';
import { PERMISSIONS } from './permissions.ts';

export { ErrorBody } from './errors.ts';

export const PermissionName = Type.Union(PERMISSIONS.map((permission) => Type.Literal(permission)));

/** Serialised as an ISO 8601 string; handlers return `Date` objects. */
export const DateTime = Type.Unsafe<Date>({ type: 'string', format: 'date-time' });

export const Me = Type.Object({
  id: Type.String(),
  username: Type.String(),
  roles: Type.Array(Type.String()),
  permissions: Type.Array(Type.String()),
});

export const User = Type.Object({
  id: Type.String(),
  username: Type.String(),
  roles: Type.Array(Type.String()),
  permissions: Type.Array(Type.String()),
  createdAt: DateTime,
});

export const Role = Type.Object({
  name: Type.String(),
  permissions: Type.Array(Type.String()),
  builtin: Type.Boolean(),
});

export const Token = Type.Object({
  id: Type.String(),
  name: Type.String(),
  permissions: Type.Array(Type.String()),
  createdAt: DateTime,
  lastUsedAt: Type.Union([DateTime, Type.Null()]),
});

export const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

/** The most rows or columns a place has; keeps a typo from producing a huge layout (spec 3.1a). */
export const MAX_PLACE_SIZE = 20;

const PlaceIndex = Type.Integer({ minimum: 0, maximum: MAX_PLACE_SIZE - 1 });

/** Where a printer stands: a place and a cell in it, counted from 0. */
export const Placement = Type.Object({
  placeId: Type.String({ format: 'uuid' }),
  row: PlaceIndex,
  column: PlaceIndex,
});

export const PrinterPlace = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
    row: Type.Integer({ minimum: 0 }),
    column: Type.Integer({ minimum: 0 }),
  },
  { description: 'The cell the printer stands in, counted from 0, with the place name.' },
);

export const PlaceKind = Type.Union([
  Type.Literal('rack'),
  Type.Literal('table'),
  Type.Literal('floor'),
]);

export const Place = Type.Object({
  id: Type.String(),
  name: Type.String(),
  kind: PlaceKind,
  rows: Type.Integer(),
  columns: Type.Integer(),
  sort: Type.Integer(),
  createdAt: DateTime,
});

// Request bounds. Large enough for any real farm, small enough that one request cannot bloat storage
// or keep the password hasher busy.
export const DisplayName = Type.String({ minLength: 1, maxLength: 100 });
export const Username = Type.String({ minLength: 1, maxLength: 64 });
export const Password = Type.String({ maxLength: 1024 });
export const NewPassword = Type.String({ minLength: 8, maxLength: 1024 });
export const Tags = Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: 32 });
export const BaseUrl = Type.String({ pattern: '^https?://', maxLength: 2048 });
export const ApiKey = Type.String({ maxLength: 256 });
export const RoleNames = Type.Array(Type.String({ maxLength: 40 }), { maxItems: 32 });
export const IdList = Type.Array(Type.String({ format: 'uuid' }), { maxItems: 500 });

export const PrinterPhoto = Type.Object(
  {
    id: Type.String({ description: 'The picture, served at `GET /api/images/{id}`.' }),
    inherited: Type.Boolean({
      description: 'True for the picture of the printer’s model, false for its own photo.',
    }),
  },
  { description: 'What the printer looks like (spec 3.2c).' },
);

export const PrinterView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  tags: Type.Array(Type.String()),
  place: Nullable(PrinterPlace),
  profileId: Nullable(Type.String({ description: 'The printer’s profile (spec 3.2b).' })),
  photo: Nullable(PrinterPhoto),
  mode: Type.Union([Type.Literal('auto'), Type.Literal('manual'), Type.Literal('out_of_service')]),
  needsCheck: Nullable(Type.Object({ reason: Type.String() })),
  state: Type.String(),
  snapshot: Type.Object({
    connection: Type.String(),
    klippy: Nullable(Type.String()),
    stateMessage: Nullable(Type.String()),
    job: Type.Object({
      state: Type.String(),
      filename: Nullable(Type.String()),
      progress: Nullable(Type.Number()),
      printDurationS: Nullable(Type.Number()),
      estimatedTotalS: Nullable(Type.Number()),
    }),
    heaters: Type.Array(
      Type.Object({
        id: Type.String(),
        kind: Type.String(),
        temperature: Type.Number(),
        target: Type.Number(),
        power: Nullable(Type.Number()),
        maxPower: Nullable(Type.Number()),
      }),
    ),
  }),
  capabilities: Type.Array(Type.String()),
  remainingS: Nullable(Type.Number()),
  endsAt: Nullable(DateTime),
  waitingSince: Nullable(DateTime),
});

export const Notification = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  printerId: Nullable(Type.String()),
  printerName: Type.String({
    description: 'The printer’s name; empty for notifications about the whole farm.',
  }),
  reason: Nullable(
    Type.String({
      description:
        'Why the printer needs a check (`needs_check`), such as `first_connection`; null for other kinds.',
    }),
  ),
  hold: Nullable(
    Type.Object(
      {
        by: Nullable(
          Type.String({
            description:
              'Who set, changed or ended the hold; null when it ran out at its end time.',
          }),
        ),
        note: Type.String(),
        endsAt: Nullable(DateTime),
      },
      {
        description:
          'The clearing hold, for `clearing_hold_set`, `clearing_hold_changed` and ' +
          '`clearing_hold_ended`; null for other kinds.',
      },
    ),
  ),
  createdAt: DateTime,
  readAt: Nullable(
    Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description: 'When the caller marked it read; null while it is unread for them.',
    }),
  ),
});

/** A point of a bed outline, `[x, y]` in G-code millimetres. */
const BedPoint = Type.Array(Type.Number({ minimum: -10_000, maximum: 10_000 }), {
  minItems: 2,
  maxItems: 2,
});

/** A bed as clients send it (spec 3.2a). */
export const Bed = Type.Object({
  polygon: Type.Array(BedPoint, {
    minItems: 3,
    maxItems: 1000,
    description: 'Printable outline, `[[x, y], …]` in G-code millimetres.',
  }),
  exclude: Type.Optional(
    Type.Array(BedPoint, {
      maxItems: 1000,
      description: 'An outline inside the bed that must stay empty; empty or left out for none.',
    }),
  ),
  maxHeight: Type.Number({
    exclusiveMinimum: 0,
    maximum: 10_000,
    description: 'Tallest print, mm.',
  }),
});

/** A bed as the server describes it: the outline with its shape and bounding box. */
export const BedView = Type.Object({
  polygon: Type.Array(BedPoint),
  exclude: Type.Array(BedPoint),
  maxHeight: Type.Number(),
  shape: Type.Union([Type.Literal('rectangle'), Type.Literal('circle'), Type.Literal('polygon')]),
  width: Type.Number(),
  depth: Type.Number(),
  originX: Type.Number({
    description: 'Lowest corner of the bounding box; negative for a delta bed.',
  }),
  originY: Type.Number(),
});

export const Technology = Type.Union([Type.Literal('fff'), Type.Literal('fgf')], {
  description: '`fff` for filament, `fgf` for pellets.',
});

export const CatalogOrigin = Type.Object(
  {
    id: Type.String({ description: 'The catalog source, such as `orca`.' }),
    key: Type.String({ description: 'Stable id within the source.' }),
    ref: Type.Record(Type.String(), Nullable(Type.String()), {
      description:
        'Where it came from in the source, for attribution and updates: for Orca `sourceName`, `release`, `license`, `commit`, `path`, `url` (the file at that commit) and `blobSha`.',
    }),
  },
  { description: 'Where an imported row came from (ADR 0012); null for one entered by hand.' },
);

export const PrinterModel = Type.Object({
  id: Type.String(),
  vendor: Type.String(),
  name: Type.String(),
  technology: Technology,
  variants: Type.Array(Type.String(), { description: 'Nozzle variants, such as `0.4`.' }),
  bed: BedView,
  imageId: Nullable(Type.String({ description: 'The picture, at `GET /api/images/{id}`.' })),
  source: Nullable(CatalogOrigin),
  printerCount: Type.Integer({ description: 'Printers with a profile of this model.' }),
  createdAt: DateTime,
  updatedAt: DateTime,
});

export const PrinterProfile = Type.Object({
  id: Type.String(),
  modelId: Type.String(),
  name: Type.String(),
  variant: Nullable(Type.String()),
  nozzleDiameters: Type.Array(Type.Number(), { description: 'One per extruder, in mm.' }),
  nozzleType: Nullable(Type.String()),
  gcodeFlavor: Nullable(Type.String()),
  bed: Type.Union([BedView, Type.Null()], {
    description: 'The profile’s own bed; null when it uses its model’s.',
  }),
  source: Nullable(CatalogOrigin),
  printerCount: Type.Integer({ description: 'Printers with this profile.' }),
  createdAt: DateTime,
});
