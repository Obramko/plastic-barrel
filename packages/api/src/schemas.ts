import {
  CHANGE_STEPS,
  type ChangeStep,
  CLOSE_REASONS,
  type CloseReason,
  type ConditionGroupJson,
  LANGUAGES,
  type Language,
  type PrinterLogCondition,
  REPAIR_REASONS,
  type RepairReason,
  STOP_CAUSES,
  type StopCause,
  WARNING_CONDITIONS,
  type WarningCondition,
} from '@plastic-barrel/core';
import { IMAGE_MEDIA_TYPES } from '@plastic-barrel/db';
import Type from 'typebox';
import { PERMISSIONS } from './permissions.ts';

export { ErrorBody } from './errors.ts';

/**
 * A picture upload: the raw bytes of a PNG, JPEG or WebP file as the body, with its media type, or a
 * multipart form with the file. The schema only documents the body; the file store checks the bytes
 * themselves, whatever the declared type.
 */
/**
 * One line of what a person said is loaded on a printer without tracking (untracked filament design
 * 7.1): a filament profile and the farm's named colours it may be in.
 */
export const UntrackedEntrySchema = Type.Object({
  filamentProfileId: Type.String({ description: 'A filament profile of the farm.' }),
  namedColourIds: Type.Array(Type.String(), {
    description:
      "The farm's named colours the filament may be in; none means any colour of the profile.",
  }),
});

export const PictureBody = {
  content: Object.fromEntries([
    ...IMAGE_MEDIA_TYPES.map((type) => [
      type,
      { schema: { description: `The picture as ${type} bytes.` } },
    ]),
    ['multipart/form-data', { schema: { description: 'A form whose first file is the picture.' } }],
  ]),
};

/** What a picture upload refused by the file store answers, for the routes' descriptions. */
export const PICTURE_LIMIT_TEXT = '5 MB';

export const PermissionName = Type.Union(PERMISSIONS.map((permission) => Type.Literal(permission)));

/** Display texts by language: one optional string for each supported language, nothing else. */
const LabelText = Type.Optional(Type.String({ maxLength: 80 }));
export const Labels = Type.Object(
  Object.fromEntries(LANGUAGES.map((language) => [language, LabelText])) as Record<
    Language,
    typeof LabelText
  >,
  {
    additionalProperties: false,
    // The server's validator strips unknown keys without complaint, so a language it does not
    // support would be dropped silently; `propertyNames` makes it a 400.
    propertyNames: { enum: [...LANGUAGES] },
  },
);

/** Serialised as an ISO 8601 string; handlers return `Date` objects. */
export const DateTime = Type.Unsafe<Date>({ type: 'string', format: 'date-time' });

/** The kiosk a screen is signed in as (kiosk design, section 4). */
export const MeKiosk = Type.Object({
  id: Type.String({ description: 'The kiosk’s user id.' }),
  name: Type.String({ description: 'The kiosk’s name, such as “Farm screen”.' }),
  kind: Type.Union([Type.Literal('touch'), Type.Literal('board')], {
    description: '`touch` for a touch screen, `board` for a display board.',
  }),
  screenName: Type.String({ description: 'This screen’s name, such as “By the rack”.' }),
});

export const Me = Type.Object({
  id: Type.String(),
  username: Type.String(),
  roles: Type.Array(Type.String()),
  /** For a kiosk, cut to the permissions a kiosk may hold. */
  permissions: Type.Array(Type.String()),
  kiosk: Type.Optional(
    Type.Union([MeKiosk, Type.Null()], {
      description:
        'The kiosk this screen is signed in as; null for a person. A kiosk’s permissions are cut to `printers.view`, `printers.operate` and `notifications.view`, and to `printers.view` on a display board.',
    }),
  ),
  awaitingRoleSince: Type.Optional(
    Type.Union([DateTime, Type.Null()], {
      description:
        'When signing in with Google created this person, who has no role yet; null for everyone else. Only `GET /api/auth/me` and signing in with a passkey say it.',
    }),
  ),
});

export const User = Type.Object({
  id: Type.String(),
  username: Type.String(),
  roles: Type.Array(Type.String()),
  permissions: Type.Array(Type.String()),
  createdAt: DateTime,
  awaitingRoleSince: Type.Union([DateTime, Type.Null()], {
    description:
      'When signing in with Google created this user, who has no role yet; null once any role is given, and for every user an admin created.',
  }),
  blockedAt: Type.Union([DateTime, Type.Null()], {
    description:
      'When someone blocked the user, who then has no permissions and cannot sign in; null while they are not blocked.',
  }),
  googleEmail: Type.Union([Type.String(), Type.Null()], {
    description: 'The address of the Google account linked to the user; null when none is.',
  }),
});

export const Role = Type.Object({
  name: Type.String(),
  /** Stored labels only; a built-in role falls back to the labels in the code. */
  labels: Labels,
  /** For an admin role, every permission the farm knows. */
  permissions: Type.Array(Type.String()),
  isAdmin: Type.Boolean(),
  /** The machine name is listed in the code's built-in roles. */
  builtin: Type.Boolean(),
  /** Holders that are people; kiosk accounts are counted apart. */
  userCount: Type.Integer(),
  kioskCount: Type.Integer(),
});

export const Token = Type.Object({
  id: Type.String(),
  name: Type.String(),
  permissions: Type.Array(Type.String()),
  createdAt: DateTime,
  lastUsedAt: Type.Union([DateTime, Type.Null()], {
    description: 'When the token was last used, to within a minute; null when never.',
  }),
});

export const IdParams = Type.Object({ id: Type.String({ format: 'uuid' }) });

const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

/**
 * What a spool label shows beyond the material and the colour (spool label design), as Spoolman has
 * it; each null for a filament entered by hand and when Spoolman has none.
 */
export const SpoolLabelFields = {
  filamentName: Nullable(Type.String({ description: 'The filament’s name in Spoolman.' })),
  vendor: Nullable(Type.String({ description: 'The filament’s maker in Spoolman.' })),
  multiColourHexes: Nullable(
    Type.Array(Type.String(), {
      description: 'A multi-colour filament’s colours as `#rrggbb`, in Spoolman’s order.',
    }),
  ),
  multiColourKind: Nullable(Type.Union([Type.Literal('coaxial'), Type.Literal('longitudinal')])),
  comment: Nullable(Type.String({ description: 'The spool’s comment in Spoolman.' })),
};

/**
 * Beside every `remainingG` of a Spoolman spool (corrected grams design): the farm corrects the grams
 * left with the density the filament has on the printers the spool was on.
 */
export const SpoolmanWeightFields = {
  spoolmanG: Nullable(
    Type.Number({
      description:
        'Grams left as Spoolman shows them; null when unknown and for a filament entered by hand.',
    }),
  ),
  correction: Nullable(
    Type.Object(
      {
        printerId: Nullable(Type.String()),
        printerName: Nullable(Type.String()),
        share: Nullable(
          Type.Number({
            description:
              'How much more of it the printer takes than Spoolman counts: 0.035 is 3.5 % more, a negative number less.',
          }),
        ),
      },
      {
        description:
          'Why `remainingG` is not `spoolmanG`: the printer that takes more or less of the filament than Spoolman counts. All null when several printers make the difference.',
      },
    ),
  ),
};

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

export const PrinterLocation = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
  },
  {
    description:
      'The location the printer is in: the location of its place, or the default location for a ' +
      'printer without a place.',
  },
);

export const PrinterPower = Type.Object(
  {
    sourceId: Type.String(),
    sourceName: Type.String(),
    cost: Type.Integer({ minimum: 1 }),
    from: Type.Union([Type.Literal('printer'), Type.Literal('place'), Type.Literal('location')], {
      description:
        'Where the source is set: on the printer itself, else on its place, else on its location.',
    }),
  },
  {
    description:
      'The power source the printer draws from while it heats, and the units of its capacity the ' +
      'printer holds then.',
  },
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
  locationId: Type.String({ description: 'The location the place is at.' }),
  powerSourceId: Type.Union([Type.String(), Type.Null()], {
    description:
      'The power source of the printers in the place that have none of their own; `null` follows the location.',
  }),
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

const ThrottleFlag = Type.Union([
  Type.Literal('under_voltage'),
  Type.Literal('frequency_capped'),
  Type.Literal('throttled'),
  Type.Literal('temperature_limited'),
]);

/** Every condition the core knows, so the contract cannot fall behind it. */
const CONDITIONS = Object.keys(WARNING_CONDITIONS) as WarningCondition[];

const WarningFields = {
  id: Type.String({ format: 'uuid', description: 'The entry in the printer log.' }),
  condition: Type.Unsafe<WarningCondition>({
    type: 'string',
    enum: CONDITIONS,
    description:
      'What kind of trouble. `klipper_shutdown` and `klipper_error` are logged without a ' +
      '`printer_warning` notification, since the needs-check notification covers them.',
  }),
  subject: Nullable(
    Type.String({
      description:
        'What it is about when a printer can have several, such as `stepper_x` or a sensor; for ' +
        '`bed_out_of_level` the kind of measurement that found it, `quick` or `controlled`.',
    }),
  ),
  severity: Type.Union([Type.Literal('warning'), Type.Literal('critical')]),
  message: Nullable(Type.String({ description: "The printer's own words, when it gave any." })),
  value: Nullable(
    Type.Number({
      description:
        'The measured value, such as a temperature in °C; for `host_under_voltage_since_boot` ' +
        'when the host started, in Unix seconds of its own clock; for `bed_out_of_level` the ' +
        'bed deviation in millimetres; for `file_deleted` the free space in bytes the manager ' +
        'read on the printer before it began deleting; for `spool_corrected` the whole grams left ' +
        'on the spool after.',
    }),
  ),
  raisedAt: DateTime,
};

export const StopCauseSchema = Type.Unsafe<StopCause>({ type: 'string', enum: [...STOP_CAUSES] });

const BedSummary = Type.Object(
  {
    at: DateTime,
    deviationMm: Type.Number({ description: 'The highest probed point minus the lowest.' }),
    limitMm: Type.Number({ description: 'The limit it was judged against when it was taken.' }),
  },
  { description: 'One bed measurement in short.' },
);

const BedLevel = Type.Object(
  {
    enabled: Type.Boolean({ description: 'Whether the bed level check is on for this printer.' }),
    availability: Type.Union(
      [
        Type.Literal('available'),
        Type.Literal('no_bed_mesh'),
        Type.Literal('no_probe'),
        Type.Literal('unknown'),
      ],
      {
        description:
          'Whether the printer can take part: `no_bed_mesh` without a `bed_mesh` section, ' +
          '`no_probe` with one but without a probe, `unknown` until its capabilities are known.',
      },
    ),
    limitMm: Type.Number({
      description: 'The limit for a controlled measurement that applies to the printer, in mm.',
    }),
    quickLimitMm: Type.Number({
      description: 'The limit for a quick mesh from a print that applies to the printer, in mm.',
    }),
    latest: Type.Object({
      quick: Nullable(BedSummary),
      controlled: Nullable(BedSummary),
    }),
    running: Type.Union(
      [
        Type.Object({
          trigger: Type.Union([
            Type.Literal('manual'),
            Type.Literal('automatic'),
            Type.Literal('forced'),
          ]),
          phase: Type.Union(
            [
              Type.Literal('waiting_for_klipper'),
              Type.Literal('waiting_for_power'),
              Type.Literal('homing'),
              Type.Literal('heating'),
              Type.Literal('soaking'),
              Type.Literal('measuring'),
              Type.Literal('restoring'),
              Type.Literal('finishing'),
            ],
            { description: 'Where the measurement stands.' },
          ),
          startedAt: DateTime,
        }),
        Type.Null(),
      ],
      { description: 'A controlled measurement under way; null when none runs.' },
    ),
    overdueDays: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], {
      description:
        'Whole days since the last controlled measurement, while automatic measurement is on and ' +
        'it is older than twice the interval: the farm found no free time for one. Null otherwise.',
    }),
  },
  { description: 'The bed level check for this printer.' },
);

/** A warning that has not cleared yet. */
export const OpenWarning = Type.Object(WarningFields);

/** One entry of a printer's log: a warning, or a change of its configuration files. */
export const PrinterLogEntry = Type.Object({
  ...WarningFields,
  condition: Type.Unsafe<PrinterLogCondition>({
    type: 'string',
    enum: [
      ...CONDITIONS,
      'config_changed',
      'config_unread',
      'light_command',
      'archived',
      'restored',
      'start_over_budget',
      'start_over_heat',
      'start_in_repair',
      'start_over_preparation_heat',
      'emergency_stop',
      'klipper_restart',
      'firmware_restart',
      'heaters_off',
      'print_resumed',
      'paused',
      'spool_archived',
      'spool_corrected',
      'file_deleted',
      'print_paused',
      'print_cancelled',
      'object_excluded',
      'homed',
      'moved',
      'force_moved',
      'console',
      'motors_off',
      'babystep',
      'filament_loaded',
      'filament_unloaded',
      'levelled',
      'bed_mesh',
      'screws_measured',
      'cold_pull',
      'config_saved',
      'macro',
      'fan_set',
      'restart_armed',
      'restart_disarmed',
      'restart_after_print',
      'klipper_restarted',
      'needs_check',
      'offline',
    ],
    description:
      'What kind of trouble. `klipper_shutdown` and `klipper_error` are logged without a ' +
      '`printer_warning` notification, since the needs-check notification covers them. ' +
      '`config_changed` is no trouble: a backup found changed, new or removed configuration ' +
      'files, named in `subject`. `config_unread` is a backup that kept the other files of a ' +
      'printer that did not send those named in `subject`. `light_command` is no trouble ' +
      'either: a command sent to a light, described in `subject` (the light, on or off, who ' +
      'held it and how it ended); ' +
      '`light_stuck_on` is a light the manager could not switch off for three minutes. ' +
      '`spoolman_mismatch` is a printer whose Spoolman is not the farm’s: a spool reads ' +
      'differently through it. ' +
      '`left_on` is a printer with no print that kept a heater or its motors on for ' +
      '`leftOnWarnMin` minutes. ' +
      '`nozzle_reset_while_printing` is a nozzle the farm had heated for a person on the way ' +
      'and set back while the print was already running again; the farm heated it once more ' +
      'to `value` °C. `subject` is the heater. ' +
      '`archived` and `restored` are the moments someone moved the printer to the archive or ' +
      'back, named in `subject`. `emergency_stop` is the moment someone stopped the printer ' +
      'from the manager, `klipper_restart` and `firmware_restart` the moment someone restarted ' +
      'it from there, each named in `subject`. `paused` is no trouble either: a pause of the ' +
      'job, from when the manager saw it begin to when the print resumed or ended. ' +
      '`spool_archived` is the moment the manager archived in Spoolman a spool that left the ' +
      'printer with nothing left on it (setting `spoolAutoArchive`). `file_deleted` is no ' +
      'trouble either: the manager deleted the file named in `subject` to keep space free on the ' +
      'printer (settings `printerKeepFreeMiB` and `printerKeepFreePct`). ' +
      '`print_paused`, `print_cancelled`, `homed`, `moved`, `motors_off`, `babystep`, ' +
      '`filament_loaded`, `filament_unloaded`, `levelled`, `bed_mesh`, `cold_pull`, ' +
      '`config_saved`, `macro` and `fan_set` are what a person did to the printer from the farm, named in ' +
      '`subject`; `message` says what was sent (such as `X +10` for a move, the macro for ' +
      '`macro`), and a babystep’s `value` is the Z offset after it. Moves and babysteps by one ' +
      'person within a minute extend one entry. A command the printer refused has `failed` and ' +
      'its answer in `message`. `force_moved` is the same for an axis moved by `FORCE_MOVE`, past homing and limits. ' +
      '`console` is the G-code a person sent from the console, in `message`, with the printer’s ' +
      'answer after it when it refused; one refused after five seconds has a second entry. ' +
      '`screws_measured` is a bed screw measurement: `message` lists the ' +
      'screws out of tolerance with their turns and ends with the bed temperature (`front right CW ' +
      '01:15; 1 of 3 out of 0.05 mm; bed 60 °C`), `value` is the largest difference from the base ' +
      'screw in mm. ' +
      '`restart_armed` and `restart_disarmed` are a person asking for a restart once the printer ' +
      'is free, or taking it back, named in `subject`; `message` is the kind, `klipper` or ' +
      '`firmware`. `restart_after_print` is the farm restarting the printer once it was free, as ' +
      'the person named in `subject` asked; `message` is the kind, and `failed` says the printer ' +
      'did not take it. `klipper_restarted` is the moment Klipper ran again after it had stopped, ' +
      'whoever restarted it. `needs_check` and `offline` are no trouble of their own: the time the ' +
      'printer waited for a check, its reason in `subject`, and the time the farm could not reach ' +
      'it, once longer than `linkLossIdleS`; `clearedAt` is null while they last.',
  }),
  subject: Nullable(
    Type.String({
      description:
        'What it is about when a printer can have several, such as `stepper_x` or a sensor; for ' +
        '`config_changed` and `config_unread` the paths of the files, comma-separated; for ' +
        '`light_stuck_on` the name ' +
        'of the light; for `archived`, `restored`, `emergency_stop`, `klipper_restart` and ' +
        '`firmware_restart` the username of the person; for `paused` its cause, `runout` or ' +
        '`jam`, when known; for `needs_check` the reason, such as `print_failed`; for `spool_archived` and `spool_corrected` Spoolman’s id of the spool; for `file_deleted` ' +
        'the path of the file under `gcodes`.',
    }),
  ),
  message: Nullable(
    Type.String({
      description:
        "The printer's own words, when it gave any. For `light_command`, the device's message " +
        'when the command failed; null for callers without `lights.manage`, since it can name ' +
        'pins and addresses. For `file_deleted`, whose file it was: `own` for one the manager ' +
        'uploaded, `others` for one it did not put there or that changed since. For ' +
        '`spool_corrected`, the whole grams left on the spool before; `value` holds those after.',
    }),
  ),
  severity: Type.Union([Type.Literal('warning'), Type.Literal('critical'), Type.Literal('info')], {
    description: '`info` for an entry that is no trouble, such as `config_changed`.',
  }),
  via: Nullable(
    Type.Union(
      [Type.Literal('web'), Type.Literal('kiosk'), Type.Literal('bot'), Type.Literal('api')],
      {
        description: 'Where the person acted from, for an action from the farm; null otherwise.',
      },
    ),
  ),
  failed: Type.Boolean({
    description: 'Whether the printer refused the command the entry records.',
  }),
  clearedAt: Nullable(
    Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description:
        'When it had stayed away long enough to count as cleared; null while open. An `info` ' +
        'entry is cleared when it is written.',
    }),
  ),
});

/** A printer in the archive, as the archive list shows it (printer archive spec). */
const ArchivedPrinterFields = {
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  modelName: Nullable(Type.String({ description: 'The display name of the printer’s model.' })),
  imageId: Nullable(
    Type.String({
      description:
        'The printer’s own photo, else its model’s picture, served at `GET /api/images/{id}`.',
    }),
  ),
  archivedAt: DateTime,
  archivedFrom: Nullable(
    Type.Object(
      {
        placeName: Type.String({ description: 'The name of the place it stood in.' }),
        row: Type.Integer({ minimum: 0, description: 'Its row in the place, counted from 0.' }),
        column: Type.Integer({
          minimum: 0,
          description: 'Its column in the place, counted from 0.',
        }),
        locationName: Type.String({ description: 'The name of the place’s location.' }),
      },
      {
        description:
          'Where the printer stood when it was archived, copied at that moment: it stays as it ' +
          'was if the place is renamed or deleted later. Null when it stood nowhere.',
      },
    ),
  ),
};
export const ArchivedPrinter = Type.Object(ArchivedPrinterFields);

/** An archived printer with what the archive still holds of it. */
export const ArchivedPrinterDetail = Type.Object({
  ...ArchivedPrinterFields,
  counts: Type.Object({
    log: Type.Integer({ minimum: 0, description: 'Entries of the printer log.' }),
    bedMeasurements: Type.Integer({ minimum: 0 }),
    configVersions: Type.Integer({
      minimum: 0,
      description: 'Backed-up versions of configuration files.',
    }),
  }),
});

export const PrinterPhoto = Type.Object(
  {
    id: Type.String({ description: 'The picture, served at `GET /api/images/{id}`.' }),
    inherited: Type.Boolean({
      description: 'True for the picture of the printer’s model, false for its own photo.',
    }),
  },
  { description: 'What the printer looks like (spec 3.2c).' },
);

export const TemperatureSeriesId = Type.String({
  minLength: 1,
  maxLength: 100,
  description: 'A heater or sensor of the temperature history, as the printer names it.',
});

export const PrinterCamera = Type.Object(
  {
    name: Type.String({ description: 'Unique per printer, such as `Whisker cam`.' }),
    enabled: Type.Boolean({
      description: 'False when the printer’s software says the camera is off; not shown then.',
    }),
    service: Nullable(
      Type.String({ description: 'The streaming software as the printer names it.' }),
    ),
    streamFormat: Type.Union([Type.Literal('mjpeg'), Type.Literal('other')], {
      description:
        '`mjpeg`: the stream shows as an image. `other`: it needs a player of its own (WebRTC, ' +
        'HLS and such), so the snapshot is shown instead.',
    }),
    streamUrl: Nullable(
      Type.String({
        description:
          'Absolute http or https URL of the stream on the printer; through the server it is ' +
          '`/api/printers/{id}/cameras/{name}/stream`.',
      }),
    ),
    snapshotUrl: Nullable(
      Type.String({
        description:
          'Absolute http or https URL of one current picture on the printer; through the server ' +
          'it is `/api/printers/{id}/cameras/{name}/snapshot`.',
      }),
    ),
    rotation: Type.Union(
      [Type.Literal(0), Type.Literal(90), Type.Literal(180), Type.Literal(270)],
      {
        description: 'Clockwise rotation in degrees that makes the picture upright.',
      },
    ),
    flipHorizontal: Type.Boolean(),
    flipVertical: Type.Boolean(),
    aspectRatio: Nullable(
      Type.Number({
        description: 'Width divided by height of the picture before rotation; null when unknown.',
      }),
    ),
  },
  {
    description:
      'A camera of the printer (spec 4.9). The printer view’s `cameraAccess` says whether a ' +
      'browser loads the pictures through the server or straight from these URLs.',
  },
);

export const CameraName = Type.String({
  minLength: 1,
  maxLength: 100,
  description: 'A camera of the printer, by the name the printer gives it.',
});

/** Why a printer went to repair: the fixed list of the clear-to-repair spec, section 4. */
export const RepairReasonSchema = Type.Unsafe<RepairReason>(
  Type.String({
    enum: [...REPAIR_REASONS],
    description: 'Why a printer went to repair, a key of the fixed list.',
  }),
);

/** A spool or filament loaded on a printer or one of its tools. */
const LoadedSpoolFields = {
  id: Nullable(
    Type.String({
      description: 'The Spoolman spool id; null for a filament entered by hand.',
    }),
  ),
  filamentId: Nullable(
    Type.String({
      description:
        'The Spoolman id of the spool’s filament; null for a filament entered by hand, when Spoolman does not say, and while the printer uses another Spoolman than the farm’s (warning `spoolman_mismatch`).',
    }),
  ),
  material: Type.String(),
  colour: Type.String({
    description: 'As Spoolman or the person gave it, such as `FF8800` or `orange`.',
  }),
  remainingG: Nullable(
    Type.Number({
      description:
        'Grams left, corrected for the printers the spool was on; null when unknown. `correction` is null while it is Spoolman’s own number.',
    }),
  ),
  initialG: Nullable(
    Type.Number({ description: 'The weight of a full spool; null when unknown.' }),
  ),
  source: Type.Union([Type.Literal('spoolman'), Type.Literal('manual')]),
  ...SpoolmanWeightFields,
  ...SpoolLabelFields,
};

const EmptyFields = {
  since: DateTime,
  by: Type.Union([Type.Literal('by_hand'), Type.Literal('taken')], {
    description: '`by_hand` when a person said so, `taken` when its spool went to another printer.',
  }),
};

const UntrackedFields = {
  since: DateTime,
  changedAt: DateTime,
  entries: Type.Array(UntrackedEntrySchema),
};

export const SensorTools = Type.Record(
  Type.String({ minLength: 1, maxLength: 200 }),
  Type.Integer({ minimum: 0 }),
  {
    maxProperties: 50,
    description:
      'The head (tool, from 0) each filament sensor watches, by the sensor’s name in ' +
      '`snapshot.filamentSensors`: while it reads none, only plates that print with that head ' +
      'answer `no_filament`. A sensor left out watches the whole printer. A change takes the ' +
      'whole map; 409 `no_such_tool` for a head the printer does not have.',
  },
);

export const PrinterView = Type.Object({
  id: Type.String(),
  name: Type.String(),
  tags: Type.Array(Type.String()),
  place: Nullable(PrinterPlace),
  location: PrinterLocation,
  power: Nullable(PrinterPower),
  profileId: Nullable(Type.String({ description: 'The printer’s profile (spec 3.2b).' })),
  photo: Nullable(PrinterPhoto),
  hiddenCameras: Type.Array(CameraName, {
    description:
      'Cameras, by name, that the printer page leaves out for everyone. Set with ' +
      '`PUT /api/printers/{id}/hidden-cameras`.',
  }),
  hiddenTemperatureSeries: Type.Array(TemperatureSeriesId, {
    description:
      'Series of `GET /api/printers/{id}/temperatures`, by id, that the temperature chart leaves ' +
      'out for everyone. Set with `PUT /api/printers/{id}/hidden-temperature-series`.',
  }),
  filesFromPrinterId: Nullable(
    Type.String({
      description:
        'The printer whose `gcodes` folder this one shares (M2b spec 3.2); null for a folder of its own.',
    }),
  ),
  mode: Type.Union([Type.Literal('auto'), Type.Literal('manual'), Type.Literal('out_of_service')]),
  needsCheck: Nullable(Type.Object({ reason: Type.String() })),
  state: Type.String(),
  snapshot: Type.Object({
    connection: Type.String(),
    klippy: Nullable(Type.String()),
    stateMessage: Nullable(Type.String()),
    displayMessage: Nullable(
      Type.String({
        description: 'What the printer shows on its display (`M117`), in its own words.',
      }),
    ),
    job: Type.Object({
      state: Type.String(),
      filename: Nullable(Type.String()),
      progress: Nullable(Type.Number()),
      printDurationS: Nullable(Type.Number()),
      estimatedTotalS: Nullable(Type.Number()),
      filamentUsedMm: Type.Optional(
        Nullable(
          Type.Number({
            description:
              'Millimetres of filament the file extruded so far, all tools together (Klipper’s ' +
              '`print_stats.filament_used`, without the flow multiplier).',
          }),
        ),
      ),
      extrudeFactor: Type.Optional(
        Nullable(Type.Number({ description: 'The flow multiplier (`M221`), 1 for 100 %.' })),
      ),
      runoutLeftMm: Type.Optional(
        Nullable(
          Type.Number({
            description:
              'While the printer prints on after its filament sensor saw the end, the millimetres ' +
              'of filament left before the farm’s runout macro pauses it; null or missing otherwise.',
          }),
        ),
      ),
      thumbnail: Type.Optional(
        Nullable(
          Type.Object(
            {
              modifiedS: Type.Number({
                description: 'The time of the file in Unix seconds; a new file has a new picture.',
              }),
            },
            {
              description:
                'Set when the file of the job carries a thumbnail the slicer drew; fetch it from ' +
                '`/api/printers/{id}/gcode-files/thumbnail` with the file as `path` and the time as ' +
                '`v`. Null when the file has none.',
            },
          ),
        ),
      ),
      pauseCause: Nullable(
        Type.Union([Type.Literal('runout'), Type.Literal('jam')], {
          description:
            "Why the job is paused, when the printer's readings show it: `runout` when a filament " +
            'switch sensor that was switched on saw the filament end during this job and the print ' +
            'has not resumed since; `jam` when only a motion sensor did, so the filament stopped ' +
            'moving. Null while the job is not paused or the cause is unknown.',
        }),
      ),
      message: Nullable(
        Type.String({
          description: 'What Klipper said about the job, such as why it stopped, in its own words.',
        }),
      ),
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
    sensors: Type.Array(
      Type.Object(
        {
          id: Type.String(),
          kind: Type.Union([Type.Literal('mcu'), Type.Literal('host'), Type.Literal('other')]),
          temperature: Type.Number(),
        },
        { description: 'A temperature sensor that is not a heater.' },
      ),
    ),
    steppersEnabled: Nullable(
      Type.Boolean({
        description:
          'Whether any stepper motor is powered, which holds it in place; null when the printer ' +
          'does not report it.',
      }),
    ),
    filamentSensors: Type.Array(
      Type.Object({
        name: Type.String({ description: 'The printer’s own name for the sensor.' }),
        kind: Type.Union([Type.Literal('switch'), Type.Literal('motion')], {
          description:
            '`switch` feels whether filament is there; `motion` feels it move, so its ' +
            '`filamentDetected: false` means the filament stopped.',
        }),
        enabled: Type.Boolean({
          description:
            'Whether the sensor is switched on. Some firmwares switch it off outside prints, and ' +
            'an off sensor’s `filamentDetected` says nothing.',
        }),
        filamentDetected: Type.Boolean(),
      }),
      {
        description:
          'Sensors that tell whether filament is loaded, both switch and motion sensors; empty ' +
          'when the printer has none.',
      },
    ),
    activeTool: Nullable(
      Type.Integer({
        description: 'The tool the toolhead has now, from 0, on a printer that says.',
      }),
    ),
    axisLimits: Nullable(
      Type.Object(
        {
          minX: Type.Number(),
          minY: Type.Number(),
          maxX: Type.Number(),
          maxY: Type.Number(),
        },
        {
          description:
            'The rectangle the toolhead may reach, in millimetres, as the printer reports it now; ' +
            'null while it is offline or reports nothing.',
        },
      ),
    ),
    health: Type.Object(
      {
        host: Nullable(
          Type.Object({
            cpuTemperature: Nullable(Type.Number()),
            throttled: Type.Array(ThrottleFlag, { description: 'Limits in force now.' }),
            throttledSinceBoot: Type.Array(ThrottleFlag, {
              description: 'Limits the host has run into since it started, those of now included.',
            }),
            bootedAtS: Nullable(
              Type.Number({
                description: 'When the host started, in Unix seconds of its own clock.',
              }),
            ),
          }),
        ),
        drivers: Type.Array(
          Type.Object({
            id: Type.String({ description: 'The stepper it drives, such as `stepper_x`.' }),
            temperature: Nullable(Type.Number()),
            faults: Type.Array(
              Type.Union([
                Type.Literal('overheating'),
                Type.Literal('overheated'),
                Type.Literal('short_circuit'),
              ]),
            ),
          }),
        ),
        softwareWarnings: Type.Array(Type.String()),
      },
      {
        description:
          'What the printer reports about its own hardware and software; `warnings` holds what the ' +
          'farm makes of it. `host` is null when the printer does not report on its host.',
      },
    ),
  }),
  capabilities: Type.Array(Type.String()),
  cameras: Type.Array(PrinterCamera, {
    description: 'The printer’s cameras as it lists them, disabled ones included.',
  }),
  cameraAccess: Type.Union([Type.Literal('server'), Type.Literal('direct')], {
    description:
      'How a browser loads the cameras’ pictures (spec 4.9.6): `server` through ' +
      '`/api/printers/{id}/cameras/{name}/snapshot` and `/stream`, `direct` from the printer’s ' +
      'own URLs. The camera access setting that applies to the printer.',
  }),
  remainingS: Nullable(Type.Number()),
  endsAt: Nullable(DateTime),
  historyTotalS: Type.Optional(
    Nullable(
      Type.Number({
        description:
          'The print’s whole time from the finished prints of the run’s plate version, in ' +
          'seconds, when `remainingS` and `endsAt` count with it in place of the slicer’s ' +
          'estimate; null or missing when they count with the slicer’s, or there is no end. ' +
          'For a print with `passes` it is the time of one pass.',
      }),
    ),
  ),
  passes: Type.Optional(
    Nullable(
      Type.Object(
        {
          number: Type.Integer({ description: 'The pass under way, from 1.' }),
          planned: Nullable(
            Type.Integer({
              description: 'The passes the print takes; null while their number is open.',
            }),
          ),
          progress: Nullable(
            Type.Number({ description: 'The share of the pass that is done, from 0 to 1.' }),
          ),
          remainingS: Nullable(Type.Number({ description: 'What is left of the pass.' })),
          endsAt: Nullable(DateTime),
          printProgress: Nullable(
            Type.Number({
              description:
                'The share of the whole print that is done, from 0 to 1; null while the number of ' +
                'passes is open.',
            }),
          ),
          clearsItself: Type.Boolean({
            description:
              'The code of the plate takes the parts off, so nobody clears it once the print ends ' +
              'complete.',
          }),
        },
        {
          description:
            'A print whose file repeats its plate: the pass under way, with its own progress and ' +
            'end. `remainingS` and `endsAt` beside it are the whole print’s, both null while the ' +
            'number of passes is open. The progress in `snapshot` is the position in the file, ' +
            'which goes back at the end of each pass. Null or missing for any other print.',
        },
      ),
    ),
  ),
  empty: Type.Optional(
    Nullable(
      Type.Object(EmptyFields, {
        description:
          'Nothing is loaded on the printer (untracked filament design 6): every start answers ' +
          '`no_filament` until a spool is chosen, a list of filament without tracking is set or ' +
          'a switched-on sensor reads filament after it read none. A printer with tool macros is ' +
          'empty when each of its `tools` is. Null or missing otherwise.',
      }),
    ),
  ),
  untracked: Type.Optional(
    Nullable(
      Type.Object(UntrackedFields, {
        description:
          'Filament the farm does not track (untracked filament design 7): what a person said ' +
          'may be loaded, any entry passing; `since` when tracking went off, `changedAt` when ' +
          'the list was last saved. `spool` is null meanwhile. Null or missing otherwise, and on ' +
          'a printer with tool macros, whose `tools` say it for each tool.',
      }),
    ),
  ),
  untrackedLast: Type.Optional(
    Nullable(
      Type.Array(UntrackedEntrySchema, {
        description:
          'The list of filament without tracking the printer held last, offered again; null or ' +
          'missing before the first.',
      }),
    ),
  ),
  filamentOut: Type.Optional(
    Type.Boolean({
      description:
        'The filament ran out while the printer printed on after its sensor saw the end, and nothing says it was loaded since: every start answers `no_filament` until a switched-on sensor reads filament or a spool change is recorded. Missing reads as false.',
    }),
  ),
  filamentOutTool: Type.Optional(
    Nullable(
      Type.Integer({
        description:
          'The head `filamentOut` is about, when a filament sensor watches it alone: only plates ' +
          'that print with it answer `no_filament`. Null or missing for the whole printer.',
      }),
    ),
  ),
  sensorTools: Type.Optional(SensorTools),
  farmConfig: Type.Optional(
    Nullable(
      Type.Object(
        {
          state: Type.Union(
            [
              Type.Literal('not_included'),
              Type.Literal('restart_needed'),
              Type.Literal('up_to_date'),
            ],
            {
              description:
                '`not_included`: printer.cfg lacks `[include plastic-barrel.cfg]`; ' +
                '`restart_needed`: Klipper has not loaded this version of the file yet; ' +
                '`up_to_date`: Klipper runs it.',
            },
          ),
          leftAlone: Type.Array(Type.String(), {
            description:
              'The filament switch sensors a runout length does not apply to, as they run G-code of their own.',
          }),
          needed: Type.Boolean({
            description:
              'The printer’s settings need the file: a runout length above 0, a quirk with sections that applies or own Klipper text.',
          }),
          items: Type.Optional(
            Type.Array(
              Type.Object({
                kind: Type.Union(
                  [Type.Literal('runout'), Type.Literal('quirk'), Type.Literal('text')],
                  {
                    description:
                      '`runout`: printing on after a runout; `quirk`: the sections of a printer quirk the farm knows (`id`); `text`: the own Klipper text.',
                  },
                ),
                id: Type.String({
                  description:
                    'The quirk, such as `boardFan` (setting `quirkBoardFan`); empty for the others.',
                }),
                from: Type.Union(
                  [
                    Type.Literal('farm'),
                    Type.Literal('location'),
                    Type.Literal('model'),
                    Type.Literal('profile'),
                    Type.Literal('printer'),
                  ],
                  { description: 'The level of the setting it comes from; `farm` is the default.' },
                ),
                state: Type.Union(
                  [
                    Type.Literal('applied'),
                    Type.Literal('pending'),
                    Type.Literal('overridden'),
                    Type.Literal('held_back'),
                  ],
                  {
                    description:
                      '`applied`: Klipper runs it; `pending`: Klipper does not run this version of the file yet; `overridden`: a section later in printer.cfg sets some of its options to other values (`overridden`); `held_back`: a quirk whose sections the file leaves out, as the printer’s config lacks sections it changes (`missing`) or a stock section reads otherwise than it expects (`differs`).',
                  },
                ),
                overridden: Type.Array(
                  Type.Object({ section: Type.String(), option: Type.String() }),
                  { description: 'The options Klipper runs with another value.' },
                ),
                missing: Type.Array(Type.String(), {
                  description: 'The config sections a held-back quirk needs and the printer lacks.',
                }),
                differs: Type.Optional(
                  Type.Array(Type.String(), {
                    description:
                      'The stock sections of a held-back quirk that read otherwise than it expects. Missing reads as none.',
                  }),
                ),
              }),
              {
                description:
                  'What the file carries, and the quirks whose sections it holds back, in the file’s order. Missing reads as none.',
              },
            ),
          ),
        },
        {
          description:
            'Where the farm’s `plastic-barrel.cfg` stands on the printer; null or missing when the farm does not manage it there.',
        },
      ),
    ),
  ),
  spoolRunout: Type.Optional(
    Nullable(
      Type.Object(
        {
          from: DateTime,
          to: DateTime,
          untilEnd: Type.Boolean({
            description: 'The period reaches the end of the print: the spool may also last.',
          }),
          tool: Nullable(
            Type.Integer({
              description:
                'The tool whose spool runs out, from 0; null for a plate of one filament.',
            }),
          ),
          likely: Nullable(
            Type.Object(
              { at: DateTime, tool: Nullable(Type.Integer()) },
              {
                description:
                  'The moment a spool of the print most likely runs out, and its tool as in ' +
                  '`tool`: the remaining weight corrected by how much the latest spools of the ' +
                  'filament gave. Null when the spool more likely lasts. It stays where it was, ' +
                  'in the past, while the print outlives it.',
              },
            ),
          ),
        },
        {
          description:
            'When the loaded spool may run out during the print (spec 4.5.14): a period from the ' +
            'plate’s recorded filament use and Spoolman’s remaining weight, by the server’s clock ' +
            'like `endsAt`. Null or missing when the spool lasts, the estimate is unknown or ' +
            'nothing prints.',
        },
      ),
    ),
  ),
  spoolQuestion: Type.Optional(
    Nullable(
      Type.Object(
        {
          since: DateTime,
          spoolId: Nullable(
            Type.String({
              description: 'The Spoolman spool that ran out; null for a filament entered by hand.',
            }),
          ),
          untracked: Type.Optional(
            Type.Boolean({
              description:
                'Asked about filament without tracking: "Same filament loaded?". Missing reads ' +
                'as false.',
            }),
          ),
          tool: Type.Optional(
            Nullable(
              Type.Integer({
                description:
                  'The tool it asks about, on a printer that keeps a spool per tool; send it as ' +
                  '`tool` with the answer. Null or missing for any other printer.',
              }),
            ),
          ),
        },
        {
          description:
            '"Spool replaced?" (spec 4.5.16): a print paused for a runout resumed and the farm ' +
            'could not tell whether the spool was replaced. Answered by any spool change of the ' +
            'printer or `POST /api/printers/{id}/spool-kept`. Null or missing when nothing is asked.',
        },
      ),
    ),
  ),
  waitingSince: Nullable(DateTime),
  pausedSince: Type.Optional(
    Nullable(
      Type.Unsafe<Date>({
        type: 'string',
        format: 'date-time',
        description:
          'When the farm saw the print go into the pause it is in, which tells one pause from the ' +
          'next; null when it is not paused.',
      }),
    ),
  ),
  queuedAction: Type.Optional(
    Nullable(
      Type.Object(
        {
          action: Type.Union([Type.Literal('pause'), Type.Literal('cancel')]),
          since: DateTime,
        },
        {
          description:
            'A person’s pause or cancel that Klipper has not answered after a few seconds: it waits behind the command Klipper runs, such as a bed mesh, and goes when that ends. The emergency stop and a firmware restart still go at once. Null or missing when nothing waits.',
        },
      ),
    ),
  ),
  filamentChange: Type.Optional(
    Nullable(
      Type.Object(
        {
          tool: Type.Integer({ description: 'The head whose filament changes, from 0.' }),
          step: Type.Unsafe<ChangeStep>({
            type: 'string',
            enum: [...CHANGE_STEPS],
            description:
              'Where it stands: the printer works in `unload`, `load` and `feed`; a person acts in `pull`, `insert` and `look`; `done` waits for the spool to be written down and for what comes next.',
          }),
          failure: Nullable(
            Type.String({
              description:
                'Why the last thing failed: a refusal code, such as `offline`, `interrupted` when the server stopped meanwhile, or the printer’s own answer. Null when it did not.',
            }),
          ),
          attempt: Type.Integer({ description: 'How many times the new filament was put in.' }),
          tempC: Type.Number({ description: 'The nozzle temperature of the change, in °C.' }),
          inPause: Type.Boolean({ description: 'Whether a paused print waits behind it.' }),
          fromAuto: Type.Boolean({ description: 'Whether the printer was in auto before it.' }),
          spool: Nullable(
            Type.Object(
              {
                id: Type.String(),
                filamentId: Type.String(),
                filamentName: Nullable(Type.String()),
                vendor: Nullable(Type.String()),
                material: Type.String(),
                colourHex: Nullable(Type.String()),
                multiColourHexes: Nullable(Type.Array(Type.String())),
                multiColourKind: Nullable(
                  Type.Union([Type.Literal('coaxial'), Type.Literal('longitudinal')]),
                ),
                comment: Nullable(Type.String()),
              },
              { description: 'The spool that goes in; null until one is chosen.' },
            ),
          ),
          recorded: Type.Boolean({
            description: 'Whether the farm wrote down what is on the printer now.',
          }),
          heatOff: Type.Boolean({
            description:
              'Whether the farm switched the nozzle off, as nobody acted for 15 minutes.',
          }),
          stopping: Type.Optional(
            Type.Boolean({
              description: 'A person stopped it; it ends once the printer finishes what it does.',
            }),
          ),
          startedAt: DateTime,
          startedBy: Type.Object({ name: Nullable(Type.String()) }),
        },
        {
          description:
            'The guided filament change under way (`POST /api/printers/{id}/filament-change`), with the step it stands at. No print starts meanwhile. Null or missing without one.',
        },
      ),
    ),
  ),
  preparedUntil: Type.Optional(
    Nullable(
      Type.Unsafe<Date>({
        type: 'string',
        format: 'date-time',
        description:
          'Until when heat with no print behind it is the printer’s own preparation for one: the printer has the quirk "Starting from the printer’s screen prepares the print" and said it prepared one. Null or missing without such a preparation.',
      }),
    ),
  ),
  manualBy: Type.Optional(
    Nullable(
      Type.Object(
        {
          name: Nullable(Type.String()),
          via: Type.Union([
            Type.Literal('web'),
            Type.Literal('kiosk'),
            Type.Literal('bot'),
            Type.Literal('api'),
          ]),
          action: Type.String({
            description:
              'The action that switched it, as `GET /api/printers/{id}/control` names them (`home`, `move`, `set_heater`…).',
          }),
          since: DateTime,
        },
        {
          description:
            'Who switched the printer to manual by acting on it from the farm, how and when (printer control spec 3.2): the name of the person or kiosk at the time. Null or missing while the printer is not in manual that way; a mode change by hand clears it.',
        },
      ),
    ),
  ),
  repair: Type.Optional(
    Nullable(
      Type.Object(
        {
          since: DateTime,
          userId: Nullable(Type.String({ format: 'uuid' })),
          name: Nullable(Type.String({ description: 'Who sent it, by name at the time.' })),
          via: Type.Union([
            Type.Literal('web'),
            Type.Literal('kiosk'),
            Type.Literal('bot'),
            Type.Literal('api'),
            Type.Literal('printer'),
          ]),
          reasons: Type.Array(RepairReasonSchema),
          note: Nullable(Type.String({ description: 'The note given with the reason `other`.' })),
        },
        {
          description:
            "The printer's latest repair (clear-to-repair spec 9): who sent it out of service, when, from where and why. It stays after the printer comes back, so its check says what the repair was for, until the next repair. Null or missing when none is known.",
        },
      ),
    ),
  ),
  restartAfterPrint: Type.Optional(
    Nullable(
      Type.Object(
        {
          kind: Type.Union([Type.Literal('klipper'), Type.Literal('firmware')]),
          name: Nullable(Type.String({ description: 'Who armed it, by username at the time.' })),
          since: DateTime,
        },
        {
          description:
            'A restart a person armed to run once the printer is free (`PUT /api/printers/{id}/restart-after-print`), with its kind, who armed it and when. Every start answers `restart_waiting` while it waits. Null or missing when none waits.',
        },
      ),
    ),
  ),
  coolingUntil: Nullable(
    Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description:
        'When the plate of a finished print is cool enough to clear: the end of the print plus ' +
        '`coolingS`. The printer cools while this is in the future; its `state` ' +
        'stays `awaiting_clear`, and a plate cleared meanwhile is recorded as usual. Null without ' +
        'a cooling time, when no plate waits, while a check is latched and when the end of the ' +
        'print is unknown.',
    }),
  ),
  coolingS: Type.Integer({
    description:
      'How long a plate of this printer cools after a print ends, in seconds; 0 for none: the ' +
      'printer’s own `coolingMin`, else its model’s, else the farm’s.',
  }),
  warnings: Type.Array(OpenWarning, {
    description: 'Trouble the printer reports about itself that has not cleared yet, oldest first.',
  }),
  bedLevel: BedLevel,
  spool: Nullable(
    Type.Object(LoadedSpoolFields, {
      description:
        'The filament loaded (scheduler spec 8.1): the active Spoolman spool, or a filament entered by hand, which wins; null when neither is known.',
    }),
  ),
  tools: Type.Optional(
    Type.Array(
      Type.Object({
        tool: Type.Integer({ description: 'The tool, from 0.' }),
        spool: Nullable(
          Type.Object(LoadedSpoolFields, {
            description: 'The spool its tool macro names; null when it names none.',
          }),
        ),
        untracked: Nullable(
          Type.Object(UntrackedFields, {
            description: 'Filament without tracking on this tool, as `untracked` of the printer.',
          }),
        ),
        untrackedLast: Nullable(
          Type.Array(UntrackedEntrySchema, {
            description: 'The list of filament without tracking the tool held last.',
          }),
        ),
        empty: Nullable(
          Type.Object(EmptyFields, { description: 'Nothing is loaded on this tool.' }),
        ),
      }),
      {
        description:
          'What each tool holds, on a printer that keeps a spool per tool in its tool macros ' +
          '(untracked filament per head design); empty or missing for any other printer.',
      },
    ),
  ),
});

export const Notification = Type.Object({
  id: Type.String(),
  kind: Type.String(),
  printerId: Nullable(Type.String()),
  printerName: Type.String({
    description:
      'The printer’s name; empty for notifications about the whole farm, but the AI connection’s name for `ai_key_expiring` and `ai_key_rejected`.',
  }),
  reason: Nullable(
    Type.String({
      description:
        'Why: for `needs_check` the reason for the check, such as `first_connection`; for ' +
        '`printer_warning` the condition, such as `driver_overheated`; `token` or `anonymous` ' +
        'for `catalog_rate_limited`; for `print_paused` the cause of the pause, `runout` or ' +
        '`jam`, when known; for `filament_change_needed` what to load, as `Cat PLA Pink (ears)`; ' +
        'for `sent_to_repair` the repair reasons joined by commas, as `clogged_nozzle,other`, ' +
        'null without reasons; for `spool_replaced_refused` why the farm could not record it, ' +
        '`no_filament_known`, `no_unused_spool` or `spoolman_unreachable`; the AI connection’s id for `ai_key_expiring` and ' +
        '`ai_key_rejected`; null for other kinds.',
    }),
  ),
  hold: Nullable(
    Type.Object(
      {
        by: Nullable(
          Type.String({
            description:
              'Who set, changed or ended the hold, or set, changed or lifted the block; null ' +
              'when a hold ran out at its end time.',
          }),
        ),
        note: Type.String(),
        endsAt: Nullable(DateTime),
      },
      {
        description:
          'The clearing hold, for `clearing_hold_set`, `clearing_hold_changed` and ' +
          '`clearing_hold_ended`; who changed a print block and its note, for ' +
          '`print_block_set`, `print_block_changed` and `print_block_lifted`, with `endsAt` ' +
          'null; who switched the scheduler, for `scheduler_mode_changed`, and who sent the ' +
          'printer to repair, for `sent_to_repair`, with an empty note; null for other kinds and ' +
          'for a block notification from before it was kept.',
      },
    ),
  ),
  bed: Nullable(
    Type.Object(
      {
        kind: Type.Union([Type.Literal('quick'), Type.Literal('controlled')], {
          description: 'Which kind of measurement found it.',
        }),
        deviationMm: Type.Number({ description: 'How far the bed deviates, in millimetres.' }),
        limitMm: Type.Number({
          description: 'The limit the deviation was judged against, in millimetres.',
        }),
      },
      {
        description:
          'The bed numbers, for a `printer_warning` with reason `bed_out_of_level`; null for other kinds.',
      },
    ),
  ),
  upload: Nullable(
    Type.Object(
      {
        uploadId: Nullable(
          Type.String({ description: 'The upload that waits; null for a version made by itself.' }),
        ),
        fileName: Type.String(),
        plateId: Nullable(
          Type.String({ description: 'Null for a file that would make a new plate.' }),
        ),
        plateName: Nullable(Type.String()),
        versionNumber: Nullable(
          Type.Integer({ description: 'The version it became, for `plate_version_added`.' }),
        ),
        slicer: Nullable(
          Type.String({ description: 'The slicer that wrote it, such as OrcaSlicer.' }),
        ),
        reasons: Type.Array(Type.String(), {
          description:
            'Why it waits: `new_plate`, `profile_mismatch`, `changed_objects`, `changed_slots`, `unknown_slicer`.',
        }),
        mismatch: Nullable(
          Type.Object(
            { slicedFor: Type.String(), sentThrough: Type.String() },
            { description: 'The printer the file names and the one it came through.' },
          ),
        ),
        printRequested: Type.Boolean({
          description: 'Whether the slicer asked to print it; the notification links to the start.',
        }),
      },
      {
        description:
          'The file, for `upload_waiting`, `one_off_waiting` (a one-off file left to the farm, whose **Print once** link is `/plates?printOnce={uploadId}`), `plate_version_added` and `distribution_failed`; null for other kinds.',
      },
    ),
  ),
  blockId: Nullable(
    Type.String({
      format: 'uuid',
      description:
        'The print block, for the print_block_* kinds; null for other kinds and for block ' +
        'notifications stored before it was recorded. The set and changed ones close once that ' +
        'block is lifted or runs out.',
    }),
  ),
  runId: Type.Optional(
    Nullable(
      Type.String({
        format: 'uuid',
        description:
          'The print run, for `run_needs_details`: each run that waits for the numbers of its rejects has one of its own, which closes once that run has them. Null for other kinds and for those stored before it was recorded.',
      }),
    ),
  ),
  stopCause: Type.Union([StopCauseSchema, Type.Null()], {
    description:
      'Why the printer stopped, when the notification carries Klipper’s words and the farm can explain them (`GET /api/channel-links/{channel}/{address}/notifications/{id}/explanation`); null otherwise.',
  }),
  recipientIds: Nullable(
    Type.Array(Type.String(), {
      description:
        'The people the notification is for; only they see it in the centre and on the event ' +
        'stream. Null means everyone.',
    }),
  ),
  toGroupChats: Type.Boolean({
    description: 'Whether the bots post it in the group chats too.',
  }),
  toPrivateChats: Type.Boolean({
    description:
      'Whether the bots send it to the private chats of the people it is for. False keeps it to ' +
      'the app and the group chats.',
  }),
  privateChatIds: Type.Optional(
    Nullable(
      Type.Array(Type.String(), {
        description:
          'The people whose private chats get it, out of those it is for: the people on shift ' +
          'at the printer’s location when it was created (spec 4.8.9). Missing or null means all ' +
          'of them. The centre and its badge do not follow it.',
      }),
    ),
  ),
  locationIds: Type.Optional(
    Nullable(
      Type.Array(Type.String(), {
        description:
          'The locations it is about when it was raised: the printer’s, the one whose printers ' +
          'cannot be reached, or the one a print block covers. A group chat that follows a ' +
          'location gets those of its own; null, for the whole farm, goes to every group chat.',
      }),
    ),
  ),
  shelf: Type.Optional(
    Type.Unsafe<string>({
      type: 'string',
      enum: ['now', 'visit', 'dispatcher', 'log'],
      description:
        'Where channels tell it (notifications design section 4): now, at once with a sound; ' +
        'visit, with the next visit; dispatcher, to the people who start prints; log, in the ' +
        'app only. Missing on a server before routes.',
    }),
  ),
  held: Type.Optional(
    Type.Boolean({
      description:
        'A now notification raised while nobody was on site: it reached only the people who ' +
        'asked to be woken by a failure, and waits for the next shift.',
    }),
  ),
  deliverAt: Type.Optional(
    Nullable(
      Type.Unsafe<Date>({
        type: 'string',
        format: 'date-time',
        description:
          'When channels may send it; one that closes before is never sent. Null means at once.',
      }),
    ),
  ),
  detail: Type.Optional(
    Nullable(
      Type.String({
        description:
          "Klipper's own words for a failure, a cancel or a check its stop caused; for a check " +
          'after a restart of the server, what the printer told of a change meanwhile (`job`, ' +
          '`config`, `klipper`, or `unknown` when it could not say); the note of the reason ' +
          '`other`, for `sent_to_repair`; for `ai_key_expiring` the key’s last valid day and for ' +
          '`ai_key_rejected` the day a check first found it rejected, "YYYY-MM-DD", then a space ' +
          'and the uses that pick the connection joined by commas, when any do, as ' +
          '`2027-03-21 colour_suggestions`; for `spool_replaced_question` the tool it asks about, ' +
          'as `T1`, on a printer that keeps a spool per tool; for `spool_change_now` about when the ' +
          'spool runs out, then a space and when the next person comes, both ISO times, the ' +
          'second left out when nobody is expected; null otherwise.',
      }),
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
  closedAt: Nullable(
    Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description:
        'When the state it describes ended and it closed by itself; null while it is open. A ' +
        'closed notification stays in the list but counts as unread for nobody.',
    }),
  ),
  closedReason: Nullable(
    Type.Unsafe<CloseReason>({
      type: 'string',
      enum: [...CLOSE_REASONS],
      description:
        'Why it closed, such as `plate_cleared`; null while it is open, and for a reason from a ' +
        'newer core that this server does not know.',
    }),
  ),
});

const NullableNumbers = Type.Array(Nullable(Type.Number()));

export const TemperatureHistory = Type.Object(
  {
    intervalS: Type.Integer({ description: 'Seconds between two points.' }),
    from: Type.Unsafe<Date>({
      type: 'string',
      format: 'date-time',
      description: 'When the first point begins; point `i` begins `i * intervalS` seconds later.',
    }),
    series: Type.Array(
      Type.Object({
        id: Type.String({ description: 'The heater or sensor, as the printer names it.' }),
        kind: Type.Union([
          Type.Literal('bed'),
          Type.Literal('extruder'),
          Type.Literal('heater'),
          Type.Literal('mcu'),
          Type.Literal('host'),
          Type.Literal('sensor'),
        ]),
        temperatures: NullableNumbers,
        targets: Nullable(NullableNumbers),
        powers: Nullable(NullableNumbers),
      }),
      {
        description:
          'One value per point in every array; null where nothing is known. Sensors have no ' +
          "targets or powers. Power is a share of the heater's maximum, 0 to 1.",
      },
    ),
  },
  { description: 'Recent temperatures of one printer, on a regular time grid.' },
);

export const HostInfo = Type.Object(
  {
    hostname: Nullable(Type.String()),
    distribution: Nullable(
      Type.String({
        description: 'The operating system, such as `Debian GNU/Linux 12 (bookworm)`.',
      }),
    ),
    versions: Type.Object({
      klipper: Nullable(Type.String()),
      moonraker: Nullable(Type.String()),
    }),
    cpu: Type.Object({
      model: Nullable(Type.String()),
      cores: Nullable(Type.Integer()),
      usagePercent: Nullable(
        Type.Number({ description: 'Share of the whole CPU in use, 0 to 100.' }),
      ),
      coreUsagePercent: Type.Array(Type.Number(), {
        description: 'The same per core. The printer software reports no load average.',
      }),
      temperature: Nullable(Type.Number({ description: '°C.' })),
    }),
    memory: Nullable(
      Type.Object({ totalKb: Type.Number(), usedKb: Type.Number(), availableKb: Type.Number() }),
    ),
    disk: Nullable(
      Type.Object(
        { totalBytes: Type.Number(), usedBytes: Type.Number(), freeBytes: Type.Number() },
        { description: 'The disk that holds the print files.' },
      ),
    ),
    network: Type.Array(
      Type.Object({
        name: Type.String({ description: 'Such as `wlan0`.' }),
        addresses: Type.Array(Type.String(), { description: 'IPv4 first; no link-local ones.' }),
        rxBytes: Nullable(Type.Number()),
        txBytes: Nullable(Type.Number()),
        bytesPerSecond: Nullable(Type.Number()),
      }),
    ),
    uptimeS: Nullable(Type.Number()),
  },
  {
    description:
      'What the computer that runs the printer software reports about itself. A part is null, or ' +
      'empty, until the printer has said it; the live parts are what it said last.',
  },
);

export const PrinterFile = Type.Object({
  path: Type.String({
    description: 'Relative to the configuration folder, such as `printer.cfg`.',
  }),
  sizeBytes: Type.Integer(),
  modifiedAt: DateTime,
});

export const PrinterFileContent = Type.Object({
  path: Type.String(),
  content: Type.String({ description: 'The file as UTF-8 text, as the printer holds it.' }),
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
    description: 'Tallest print, mm. Kept for reference: no start check reads it.',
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

export const ProfileMode = Type.Union(
  [Type.Literal('single'), Type.Literal('copy'), Type.Literal('mirror')],
  {
    description:
      'How the printer prints with the profile: single, or copy or mirror for the two heads of an IDEX printer. A printer’s own profile is single; it also prints the copy and mirror profiles of its model with the same nozzles.',
  },
);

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
  mode: ProfileMode,
  source: Nullable(CatalogOrigin),
  printerCount: Type.Integer({ description: 'Printers with this profile.' }),
  createdAt: DateTime,
  slicerEndpoint: Type.Optional(
    Nullable(
      Type.Object(
        {
          id: Type.String(),
          lastFileAt: Nullable(DateTime),
        },
        {
          description:
            'Your own slicer address for the profile and when the last file came through it; null without one. Only for principals with `files.upload`; left out for everyone else.',
        },
      ),
    ),
  ),
});

export const LoopPassFields = {
  id: Type.String({
    description: 'The same for all prints of one start of the file, begun and forecast.',
  }),
  pass: Type.Integer({ description: 'Which print of the plate it is, from 1.' }),
};

/** The place of a print in a file that repeats its plate (repeated G-code design). */
export const LoopPass = Type.Union([Type.Object(LoopPassFields), Type.Null()], {
  description:
    'For a file that prints its plate several times, one print after another: which of them this is; null for any other file.',
});

/** One bed measurement as the history lists it: the numbers, without the probed points. */
export const BedMeasurementSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  kind: Type.Union([Type.Literal('quick'), Type.Literal('controlled')], {
    description:
      '`quick` is the mesh the printer took itself at the start of a print; `controlled` is a ' +
      'measurement the farm ran under fixed conditions.',
  }),
  outcome: Type.Union([Type.Literal('done'), Type.Literal('failed'), Type.Literal('interrupted')]),
  trigger: Nullable(
    Type.Union([Type.Literal('manual'), Type.Literal('automatic'), Type.Literal('forced')]),
  ),
  startedAt: DateTime,
  durationS: Nullable(Type.Number({ description: 'How long it took, in seconds.' })),
  bedTemperatureC: Nullable(Type.Number()),
  nozzleTemperatureC: Nullable(Type.Number()),
  deviationMm: Nullable(
    Type.Number({ description: 'The highest point minus the lowest, in millimetres.' }),
  ),
  limitMm: Nullable(
    Type.Number({ description: 'The limit the deviation was judged against, in millimetres.' }),
  ),
  error: Nullable(Type.String({ description: 'Why it failed or was interrupted.' })),
});

/** A measurement with its probed points: what a picture of the bed needs. */
export const BedMeasurementMesh = Type.Object({
  ...BedMeasurementSummary.properties,
  points: Type.Array(Type.Array(Type.Number()), {
    description:
      'The probed heights in millimetres, one row per Y line from the front (lowest Y) to the back, ' +
      'each row from the lowest X to the highest, as Klipper’s `probed_matrix` gives them.',
  }),
  areaMin: Nullable(
    Type.Array(Type.Number(), {
      description:
        'The `[x, y]` corner of the probed area with the lowest X and Y, in bed millimetres.',
    }),
  ),
  areaMax: Nullable(
    Type.Array(Type.Number(), {
      description:
        'The `[x, y]` corner of the probed area with the highest X and Y, in bed millimetres.',
    }),
  ),
});

/** The newest mesh of each kind of one printer; null for a kind it has none of. */
export const LatestBedMeshes = Type.Object({
  controlled: Nullable(BedMeasurementMesh),
  quick: Nullable(BedMeasurementMesh),
});

/** What each printer did, for a page about its condition (`GET /api/printer-stats`). */
export const PrinterStatsList = Type.Object({
  days: Type.Integer({ description: 'The period the run counts cover, in days back from now.' }),
  items: Type.Array(
    Type.Object({
      printerId: Type.String({ format: 'uuid' }),
      ended: Type.Integer({
        description:
          "Runs started in the period that have ended, with the jobs of the printer's own history that no run recorded.",
      }),
      failed: Type.Integer({
        description:
          'Of them, the ones that stopped with an error or were cancelled, or that Klipper or Moonraker cut off.',
      }),
      parts: Type.Integer({
        description:
          'Parts the runs of the period that ended complete and were settled made, from what each plate yields.',
      }),
      rejected: Type.Integer({ description: 'Of those parts, how many were rejected.' }),
      prints: Type.Integer({
        description:
          "Runs that ended complete, and the completed jobs of the printer's own history from before the farm followed it.",
      }),
      printedS: Type.Integer({
        description:
          'How long the printer printed in all its runs and the jobs of its own history, in seconds, pauses left out.',
      }),
      filamentMm: Type.Integer({
        description:
          'Filament its runs and the jobs of its own history extruded, in millimetres, as far as they recorded it.',
      }),
      /** When a person last confirmed a check on the printer. */
      lastCheckedAt: Nullable(DateTime),
      /** When a configuration file last changed, by the printer's time of it; a first copy is no change. */
      configChangedAt: Nullable(DateTime),
      time: Type.Object(
        {
          periodS: Type.Integer({
            description:
              'The period in seconds, from no earlier than the printer was added; the four parts add up to it.',
          }),
          printingS: Type.Integer({
            description:
              "From each run's start, upload and heating included, to its end, its pauses left out.",
          }),
          waitingS: Type.Integer({
            description:
              "Waiting for a person: the runs' pauses, and the time from a run's end until its plate was cleared or the next run began.",
          }),
          unavailableS: Type.Integer({
            description:
              'Out of reach, Klipper in error, or out of service, outside printing and waiting. Kept only since the farm began to record it; earlier time counts as idle.',
          }),
          idleS: Type.Integer({
            description: 'The rest: the printer could print and did not.',
          }),
        },
        { description: 'How the printer spent the period, in seconds.' },
      ),
      bed: Type.Object(
        {
          measureS: Nullable(
            Type.Integer({
              description:
                'The median duration of its last five controlled bed measurements that ended done, in seconds, whatever the period.',
            }),
          ),
          firstMm: Nullable(
            Type.Number({
              description:
                'The oldest deviation of the period in millimetres: of the controlled measurements when the period has any, else of the quick meshes. Null with fewer than two in the period.',
            }),
          ),
          lastMm: Nullable(
            Type.Number({
              description: 'The newest deviation of the same kind; null when firstMm is.',
            }),
          ),
        },
        { description: "The printer's bed: how long a measurement takes and where it drifted." },
      ),
    }),
  ),
});

/** A file that prints its plate several times (repeated G-code design 5.1), as the API tells it. */
export const RepeatsSchema = Type.Union(
  [
    Type.Object({
      passes: Type.Union([Type.Integer(), Type.Null()], {
        description: 'How many times it prints the plate; null for a file without an end.',
      }),
    }),
    Type.Null(),
  ],
  {
    description:
      'Set for a file that prints its plate several times; the print time, the filament and the parts are then for one time. Null for any other file.',
  },
);

export function repeatsOut(repeat: { passes: number | null } | null | undefined) {
  return repeat == null ? null : { passes: repeat.passes };
}

/** What a repeat of a plate did (M2c spec 6): it started, or something stood in the way. */
export const RepeatResult = Type.Union(
  [
    Type.Object({ started: Type.Literal(true), runId: Type.String({ format: 'uuid' }) }),
    Type.Object({
      started: Type.Literal(false),
      printerId: Type.String({ format: 'uuid' }),
      reasons: Type.Array(Type.String(), {
        description:
          'Why nothing started, as codes: a start refusal such as `bed_too_small` or `printing`, `needs_check`, `not_cleared`, `restart_waiting`, `filament_change_open`, `print_blocked`, `spool_unknown` (no spool is known on the printer), `not_on_list` (the printer has filament without tracking and the plate’s filament profile is not on its list), `several_tools` (a plate for several tools on a printer that keeps one spool needs a person to pick the spools), a spool warning (`not_linked`, `colour_refused`, `may_run_short`), `no_version` (the last print has no plate version), `file_gone` (the last print’s one-off file was deleted) or `start_failed` (an unexpected error). New codes may come.',
      }),
      versionId: Nullable(
        Type.String({
          format: 'uuid',
          description:
            'The plate version the repeat would print: the one that just printed. Null when none could be named (`no_version`, `start_failed`) and for a one-off file.',
        }),
      ),
      uploadId: Type.Optional(
        Type.String({
          format: 'uuid',
          description:
            'The one-off file the repeat would print, when the last print was one (plain printing 5.4); the start dialog opens with it.',
        }),
      ),
      tools: Type.Optional(
        Type.Array(Type.Object({ tool: Type.Integer(), reasons: Type.Array(Type.String()) }), {
          description:
            'Which tool each reason about filament is about, on a printer that keeps a spool per tool.',
        }),
      ),
    }),
  ],
  { description: 'Repeat of a plate: `started` with the new run, or not started with reasons.' },
);

/** How a queue's tree of conditions is written (queue condition groups spec). */
export const CONDITIONS_SHAPE =
  'A queue’s conditions as a tree (queue condition groups spec): a root group ' +
  '`{"type":"group","op":"and"|"or","not":bool,"children":[...]}` whose children are groups and ' +
  'conditions `{"type":kind,"not":bool,...}`. The kinds and their values: `here` (it ends while ' +
  'someone is here) and `away` (it ends after today’s presence), `spoolLasts`, none; `days`: ' +
  '`days`, ISO weekdays 1 Monday to 7 Sunday; `window`: `from` and `to`, ISO times or null; ' +
  '`only`, `notOnly`, `someOf`, `noneOf`: `userIds` and `teamIds`, the people and the teams, at ' +
  'least one of either; `teamIds` may be left out. An AND passes when every child does, an OR ' +
  'when one does, NOT turns a node over; an empty group passes. At most 50 nodes and 8 levels.';

/** A team with its people (teams spec). */
export const TeamSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  userIds: Type.Array(Type.String(), {
    description: 'Its people by user id; an account removed since stays and is never here.',
  }),
});

/** A tree of conditions as JSON. */
export const ConditionsJson = Type.Unsafe<ConditionGroupJson>({
  type: 'object',
  additionalProperties: true,
  description: CONDITIONS_SHAPE,
});

/** The effects a colour rule takes, as answers give them. */
export const RuleEffects = Type.Union(
  [
    Type.Array(Type.String({ minLength: 1, maxLength: 60 }), { minItems: 1, maxItems: 100 }),
    Type.Null(),
  ],
  {
    description:
      'The effects the filament may have: ids of the farm’s effects, and `ordinary` for a filament without one; null for any effect. The `filament` mode stores null.',
  },
);
/** The effects of a colour rule a client sends. */
export const RuleEffectsIn = Type.Optional(
  Type.Union(RuleEffects.anyOf, {
    description:
      'The effects the filament may have: one or more ids of the farm’s effects, and `ordinary` for a filament without one; null for any effect. Left out, a new rule takes any effect and a changed one keeps the effects it had for this colour of the part. An effect the farm does not have, or has deleted, answers 400 `unknown_effect`; one the stored rules name stays.',
  }),
);

/** The links the farm proposes for a filament profile without any, and the profile they come from. */
export const LinkSuggestionSchema = Type.Object({
  from: Type.Object(
    { id: Type.String({ format: 'uuid' }), name: Type.String() },
    {
      description:
        'The filament profile they come from: the closest name for the same printer profile and material, the newest of equally close ones.',
    },
  ),
  filamentIds: Type.Array(Type.String(), {
    description: 'That profile’s Spoolman filaments, without those Spoolman no longer lists.',
  }),
  filaments: Type.Optional(
    Type.Array(Type.Object({ id: Type.String(), name: Type.String() }), {
      description:
        'The same filaments by name, for a decision that waits for a person. Absent elsewhere and in older log entries.',
    }),
  ),
});
