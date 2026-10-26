import Type from 'typebox';
import { PERMISSIONS } from './permissions.ts';

export const ErrorBody = Type.Object({ error: Type.String() });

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

/** A place on the location shelf grid; the bounds keep a typo from producing a huge layout. */
export const Grid = Type.Object({
  x: Type.Integer({ minimum: 0, maximum: 999 }),
  y: Type.Integer({ minimum: 0, maximum: 999 }),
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
  grid: Nullable(Grid),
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
  createdAt: DateTime,
  readAt: Nullable(DateTime),
});
