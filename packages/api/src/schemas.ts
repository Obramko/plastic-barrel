import Type from 'typebox';
import { PERMISSIONS } from './permissions.ts';

export const ErrorBody = Type.Object({ error: Type.String() });

/** A refusal by a placement rule, with a code a client can act on. */
export const PlaceErrorBody = Type.Object({
  error: Type.String(),
  code: Type.Optional(
    Type.Unsafe<'unknown_place' | 'outside' | 'occupied' | 'shrink'>({
      type: 'string',
      enum: ['unknown_place', 'outside', 'occupied', 'shrink'],
      description:
        'Which rule refused it: `unknown_place`, `outside` (the cell is outside the place), ' +
        '`occupied` or `shrink` (a printer would end up outside the place). Missing when the ' +
        'request itself was malformed.',
    }),
  ),
});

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

export const PrinterView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  tags: Type.Array(Type.String()),
  place: Nullable(PrinterPlace),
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
  printerName: Type.String(),
  reason: Nullable(
    Type.String({
      description:
        'Why the printer needs a check (`needs_check`), such as `first_connection`; null for other kinds.',
    }),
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
