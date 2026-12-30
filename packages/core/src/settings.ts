import { DEFAULT_MEASUREMENT_COMMAND, parseMeasurementCommand } from './bed-command.ts';
import type { BedSettingKey } from './bed-level-settings.ts';
import type { MacroBinding } from './control.ts';
import {
  DELIVERIES,
  type Delivery,
  isKindOverrides,
  PERSON_SHELVES,
  type ShelfSettingKey,
} from './notification-delivery.ts';
import { KLIPPER_TEXT_MAX, klipperConfigProblem } from './printer-config/text.ts';
import { checkPathPrefix, checkPathTemplate, cleansToSomething } from './printing/printer-path.ts';
import { checkThumbnailList } from './printing/service-files.ts';
import { SPOOL_TITLES, type SpoolTitle } from './spool-label.ts';

/** The languages the product ships. There is no Russian translation and there will be none. */
export const LANGUAGES = ['en', 'uk'] as const;
export type Language = (typeof LANGUAGES)[number];

/**
 * How the farm page shows its printers (spec 4.1.10): from today's cards to one table, and a large
 * camera picture per printer (12.4be).
 */
export const DISPLAY_STYLES = [
  'cards',
  'large',
  'small',
  'tablePlaces',
  'table',
  'tallTable',
  'cameras',
] as const;
export type DisplayStyle = (typeof DISPLAY_STYLES)[number];

/** How the thumbnails of service files are drawn (M2c ruling R11). */
export const SERVICE_THUMBNAIL_STYLES = ['coloured', 'dark'] as const;
export type ServiceThumbnailStyle = (typeof SERVICE_THUMBNAIL_STYLES)[number];

/** Which places start open on the farm page: all of them, the first one, or none. */
export const PLACES_OPEN = ['all', 'first', 'none'] as const;
export type PlacesOpen = (typeof PLACES_OPEN)[number];

/**
 * What a queue takes first when a group has several rows of one order (order dates spec): the part
 * the order lacks for its nearest date, or the plate that leaves the printer idle least.
 */
export const GROUP_PICKS = ['missing_part', 'least_idle'] as const;
export type GroupPick = (typeof GROUP_PICKS)[number];

/** A switch with two values, for settings that are either on or off. */
export const ON_OFF = ['on', 'off'] as const;
export type OnOff = (typeof ON_OFF)[number];
export const FILL_COMPUTE_AT = ['choose', 'browser', 'server'] as const;
export type FillComputeAt = (typeof FILL_COMPUTE_AT)[number];
export const PAUSED_HOT_NOZZLE = ['warn', 'off'] as const;
export type PausedHotNozzle = (typeof PAUSED_HOT_NOZZLE)[number];

/**
 * How large a kiosk draws, in per cent of the normal size (kiosk design, section 11). It is set on the
 * root font size, so every rem token scales.
 */
export const KIOSK_SIZES = ['100', '125', '150'] as const;
export type KioskSize = (typeof KIOSK_SIZES)[number];

/**
 * What a channel does with messages it already sent when their notification closes (notification
 * cleanup spec 1.4): `leave` them, `mark` the closed lines and remove their buttons, or `remove`:
 * closed lines leave the message, a message with nothing left open is deleted, and a message with
 * nothing to close is deleted a day after it was sent.
 */
export const CLOSED_MESSAGES = ['leave', 'mark', 'remove'] as const;
export type ClosedMessages = (typeof CLOSED_MESSAGES)[number];

/**
 * What the planned visit's message says of a spool that will likely run out in a running print
 * (spool runout warning design): `visit` counts the change as a reason for a visit, `line` keeps the
 * visit to the plates and names the spool in a line.
 */
export const SPOOL_RUNOUT_NOTICES = ['visit', 'line'] as const;
export type SpoolRunoutNotice = (typeof SPOOL_RUNOUT_NOTICES)[number];

/**
 * How people hear of a spool that will likely run out while nobody is at the location (the same
 * design): in the `farewell`, without a sound, or `at_once`, with one, while someone is still there.
 */
export const SPOOL_RUNOUT_AWAY = ['farewell', 'at_once'] as const;
export type SpoolRunoutAway = (typeof SPOOL_RUNOUT_AWAY)[number];

/**
 * Who is in charge of a camera light (camera light spec, section 6): `together` shares it with the
 * printer, `manager` gives the manager sole charge, `enforced` also corrects it every 30 seconds.
 */
export const LIGHT_CONTROLS = ['together', 'manager', 'enforced'] as const;

/**
 * How a browser loads a printer's camera pictures (spec 4.9.6): through the manager's `server`, or
 * `direct` from the printer's own addresses.
 */
export const CAMERA_ACCESS = ['server', 'direct'] as const;
export type CameraAccess = (typeof CAMERA_ACCESS)[number];

/** Where a stored file's bytes live: on the data volume's disk, or in a database row. */
export const FILE_BACKENDS = ['disk', 'database'] as const;
export type FileBackend = (typeof FILE_BACKENDS)[number];

/** Where the walk-through's previous and next buttons sit around the camera (walk-through spec 10). */
export const WALK_BUTTONS = ['beside', 'above', 'below'] as const;
export type WalkButtons = (typeof WALK_BUTTONS)[number];
/**
 * The columns of the printer condition table (F75), in the order the table shows them. `state` always
 * shows; a person picks the rest.
 */
export const CONDITION_COLUMNS = [
  'state',
  'check',
  'warnings',
  'checked',
  'bed',
  'bedAt',
  'bedTime',
  'bedDrift',
  'nozzle',
  'spool',
  'rejects',
  'failed',
  'time',
  'hours',
  'prints',
  'filament',
  'cpu',
  'uptime',
  'config',
  'sensor',
  'cameras',
  'power',
] as const;
export type ConditionColumn = (typeof CONDITION_COLUMNS)[number];
/** A sort of the condition table as a column and a direction, such as `rejects:desc`. */
export type ConditionSort = `${ConditionColumn}:${SortDirection}`;
export const CONDITION_SORTS: readonly ConditionSort[] = CONDITION_COLUMNS.flatMap((column) => [
  `${column}:asc` as const,
  `${column}:desc` as const,
]);

/** Whether a comma-separated list of columns names `state` and only known columns, each once. */
export function isConditionColumns(value: string): boolean {
  const columns = value.split(',');
  return (
    columns.includes('state') &&
    new Set(columns).size === columns.length &&
    columns.every((column) => (CONDITION_COLUMNS as readonly string[]).includes(column))
  );
}

/** How the quick search shows what it found: under a heading per kind, or all together, best first. */
export const SEARCH_RESULTS = ['sections', 'list'] as const;
export type SearchResults = (typeof SEARCH_RESULTS)[number];

/** How a bed mesh is drawn: flat cells with their heights, or a surface. */
export const BED_MESH_VIEWS = ['2d', '3d'] as const;
export type BedMeshView = (typeof BED_MESH_VIEWS)[number];

/** The columns the one table can be sorted by. */
export const TABLE_SORT_COLUMNS = ['name', 'place', 'state', 'progress', 'ends', 'file'] as const;
export type TableSortColumn = (typeof TABLE_SORT_COLUMNS)[number];
export type SortDirection = 'asc' | 'desc';
/** A sort of the one table as a column and a direction, such as `state:desc`. */
export type TableSort = `${TableSortColumn}:${SortDirection}`;
export const TABLE_SORTS: readonly TableSort[] = TABLE_SORT_COLUMNS.flatMap((column) => [
  `${column}:asc` as const,
  `${column}:desc` as const,
]);

/**
 * The groups of the "Needs you" list, named by what a person has to do (spec 4.1.9), in their
 * default order.
 */
export const ATTENTION_GROUPS = ['check', 'clear', 'load_filament', 'paused', 'overrun'] as const;
export type AttentionGroup = (typeof ATTENTION_GROUPS)[number];

/**
 * Whether the queues' schedulers start printers in auto (scheduler rethink spec 11.6c): `on` or
 * `off`. Each queue names its scheduler; the old engine's `shadow` went with it (16.4).
 */
export const SCHEDULER_MODES = ['off', 'on'] as const;
export type SchedulerModeSetting = (typeof SCHEDULER_MODES)[number];

export type CommandsMode = 'simple' | 'smart';

/** Everything configured in the UI rather than the environment (spec 9.4, 9.4a, ADR 0011). */
export interface Settings {
  language: Language;
  /** An IANA time zone name, for times shown to a person. */
  timeZone: string;
  /** How long a visit may wait for more printers to finish (spec 2.1.8). */
  visitToleranceMin: number;
  /** The shortest time between two visits; 0 means no limit (spec 2.1.8). */
  visitIntervalMin: number;
  /** How many printers may stand idle before anyone is called (spec 2.1.8); 0 calls for every one. */
  visitIdleAllowance: number;
  /**
   * The shortest time a person takes to clear one printer, in seconds. The next visit uses it: a
   * person can go earlier by this much for each printer already waiting (spec 2.1.8).
   */
  clearMinS: number;
  /**
   * How long a cleared printer waits for the rest of its visit to be cleared before it chooses a
   * plate, in minutes; 0 lets it choose at once (scheduler rethink spec 7.3a).
   */
  chooseTogetherMin: number;
  /** What a queue takes first from a group with several rows of one order (order dates spec). */
  groupPick: GroupPick;
  /**
   * The longest time a person takes to clear one printer, in seconds. The scheduler will use it to
   * plan starts within a visit (spec 4.3.4); nothing reads it yet.
   */
  clearMaxS: number;
  /**
   * How long notifications for one chat or app are collected into one message, in seconds; 0
   * sends each at once.
   */
  notificationGroupS: number;
  /**
   * What a channel does with messages it already sent when their notification closes (notification
   * cleanup spec 1.4): `leave` them, or `mark` the closed lines and remove their buttons.
   */
  closedMessages: ClosedMessages;
  /** A printer's host board counts as overheating from this temperature (spec 4.13). */
  hostTemperatureLimitC: number;
  /** A printer's MCU board counts as overheating from this temperature (spec 4.13). */
  mcuTemperatureLimitC: number;
  /**
   * How long a person who said they are on their way has to record a visit before everyone is
   * reminded again (spec 4.8.6a).
   */
  onMyWayTimeoutMin: number;
  /**
   * How many days the record of what channels sent and what people pressed is kept (notifications
   * design section 10); notifications themselves are kept.
   */
  deliveryLogDays: number;
  /** How many questions a person may put to the AI in an hour (ask-the-farm spec, "Limits"). */
  questionsPerPersonHour: number;
  /** How many questions the whole farm may put to the AI in 24 hours. */
  questionsPerFarmDay: number;
  /**
   * Whether a question about a printer that stopped takes the end of its log to the AI (explain
   * printer stops spec, "The end of klippy.log").
   */
  questionsSendLog: 'on' | 'off';
  /** Whether people may send a photo with a question to the AI (the same spec, "Photos"). */
  questionsAllowPhotos: 'on' | 'off';
  /** How a command in plain words is understood: with one request, or with the farm's tools. */
  commandsMode: CommandsMode;
  /** How many commands the farm may give in 24 hours the smart way. */
  smartCommandsPerFarmDay: number;
  /**
   * How many minutes after the last work at a location's printers (a visit or a print start) a chat
   * hears of the next visit there (spec 4.8.10); 0 sends nothing.
   */
  visitNoticeDelayMin: number;
  /** What the planned visit's message says of a spool that will likely run out. */
  spoolRunoutNotice: SpoolRunoutNotice;
  /** How people hear of a spool that will likely run out while nobody is there. */
  spoolRunoutAway: SpoolRunoutAway;
  /**
   * How long no other printer of the visit may become ready after a first group of them before the
   * farm calls people, in minutes (notifications design 5.2).
   */
  visitCallGatherMin: number;
  /**
   * How soon after a call another printer must become ready for the message to offer "I'll go on
   * the next one", in minutes (notifications design 5.3); 0 never offers it.
   */
  visitNextNearMin: number;
  /** How long the first people called have to answer before everyone else on site is called (5.4). */
  visitCallTurnMin: number;
  /**
   * How long after its plate was cleared a printer that waits for a print is named to the
   * dispatchers (notifications design 8, plan R18), in minutes; 0 names none. The farm's only.
   */
  freePrintersNoticeMin: number;
  /**
   * How a chat in Telegram or Google Chat, or the installed app by push, gets each shelf of
   * notifications (release spec 5.2, Web Push spec 5): with a sound, silent or off. The farm's values are the defaults for people; a person may change each.
   * "Print finished" on its own is the Visit shelf (notifications design 5.9).
   */
  notifyNowTelegram: Delivery;
  notifyVisitTelegram: Delivery;
  notifyDispatcherTelegram: Delivery;
  notifyNowGoogleChat: Delivery;
  notifyVisitGoogleChat: Delivery;
  notifyDispatcherGoogleChat: Delivery;
  notifyNowPush: Delivery;
  notifyVisitPush: Delivery;
  notifyDispatcherPush: Delivery;
  /**
   * Single kinds a chat gets apart from their shelf (release spec 5.2), as
   * `kind:channel=delivery` entries separated by commas, such as `printer_offline:telegram=silent`.
   * The farm's and the person's add up; the person's wins for the same kind and channel.
   */
  notifyKinds: string;
  /**
   * Whether the farm lights the printers that wait for a person once they answer "I'm going" or
   * start a visit (preparation spec 3); the person's own value, else the farm's.
   */
  visitLights: OnOff;
  /**
   * Whether the farm heats the nozzle of a print paused for a runout, a jam or a filament change
   * for the person on the way, and takes the heat back if they do not come (preparation spec 4).
   * Off until the owner switches it on: it heats hardware from afar.
   */
  visitNozzleHeat: OnOff;
  /** How often each printer's configuration files are backed up, in hours (spec 4.15). */
  configBackupIntervalH: number;
  /** How many versions of each configuration file the backups keep (spec 4.15). */
  configBackupKeepVersions: number;
  /** Where new pictures are stored; files already stored stay where they are. */
  fileBackendImage: FileBackend;
  /** Where new configuration backups are stored; files already stored stay where they are. */
  fileBackendConfig: FileBackend;
  /** The free space an upload must leave on the disk, in MiB, so the database and logs keep room. */
  fileReserveMiB: number;
  /**
   * How long a plate cools after a print ends before it is ready to clear, in minutes; 0 means no
   * cooling (spec 4.1.8).
   */
  coolingMin: number;
  /**
   * How long a printer must stay unreachable before it is reported offline, in minutes; 0 reports
   * it at once. A printer back sooner is reported neither offline nor online.
   */
  offlineNotifyMin: number;
  /**
   * The longest loss of the link after which an idle printer that nothing changed on needs no check,
   * in seconds; 0 checks after every loss (spec 4.1.4). A printer whose job, file or host boot
   * changed meanwhile needs a check however short the loss.
   */
  linkLossIdleS: number;
  /**
   * The longest loss of the link after which a printer found printing or paused is adopted as it is,
   * in minutes; 0 checks after every loss (spec 4.1.4).
   */
  linkLossPrintingMin: number;
  /**
   * How long a printer with no print may keep a heater or its motors on before it is reported left
   * on, in minutes; 0 turns the check off (spec 4.13.6).
   */
  leftOnWarnMin: number;
  /**
   * What the farm does about a print paused longer than `leftOnWarnMin` with a nozzle still hot
   * while nobody is on site (notifications design 7.4): `warn` the dispatchers, or `off`. It never
   * changes a temperature.
   */
  pausedHotNozzle: PausedHotNozzle;
  /** How the farm page shows printers on a wide screen: a computer or a tablet (spec 4.1.10). */
  displayStyleComputer: DisplayStyle;
  /** Which places start open on a wide screen. */
  displayPlacesComputer: PlacesOpen;
  /** How the one table is sorted on a wide screen; a person's own, with no farm value. */
  displaySortComputer: TableSort;
  /** How the farm page shows printers on a phone. */
  displayStylePhone: DisplayStyle;
  /** Which places start open on a phone. */
  displayPlacesPhone: PlacesOpen;
  /** How the one table is sorted on a phone; a person's own, with no farm value. */
  displaySortPhone: TableSort;
  /** The order of the "Needs you" groups, top to bottom (spec 4.1.9). */
  attentionGroupOrder: AttentionGroup[];
  /**
   * Whether the logo animates. Off, or a system "reduce motion" preference, shows the still logo
   * and stops the other animations the app owns (kiosk spec section 11).
   */
  animations: OnOff;
  /**
   * Whether the browser tab shows a coloured dot on its icon, and a word in its title, when the farm
   * needs a person (favicon badge spec).
   */
  tabBadge: OnOff;
  /** How the quick search shows what it found (quick search spec 4). */
  searchResults: SearchResults;
  /** How a person sees a printer's bed mesh, flat or as a surface; a person's own, with no farm value. */
  bedMeshView: BedMeshView;
  /**
   * Whether a stopped or lost print wakes the person while nobody is on site (notifications design
   * 7.2): `on` sends it to their private chat at once, `off` lets it wait for the next shift. A
   * person's own, with no farm value.
   */
  wakeOnFailure: OnOff;
  /**
   * The columns a person shows in the printer condition table, comma-separated in the table's order;
   * `state` always among them. A person's own, with no farm value.
   */
  conditionColumns: string;
  /** How a person sorted the printer condition table; `state:asc` puts the worst first. */
  conditionSort: ConditionSort;
  /** Where the walk-through's previous and next buttons sit on a wide screen (walk-through spec 10). */
  walkButtonsComputer: WalkButtons;
  /** Where the walk-through's previous and next buttons sit on a phone (walk-through spec 10). */
  walkButtonsPhone: WalkButtons;
  /** How long the walk-through's slideshow stays on each printer, in seconds (walk-through spec 5). */
  walkIntervalS: number;
  /**
   * How many printers on each side of the one on the walk-through screen hold a light lease
   * (walk-through spec 6). It does nothing while `lightAuto` is off for the person.
   */
  walkLightAhead: number;
  /** Whether the bed level check is on; the other bed level settings apply only while it is. */
  bedCheck: OnOff;
  /** Whether the scheduler measures a bed by itself; only while the check is on. */
  bedAutoMeasure: OnOff;
  /** The controlled limit L: the largest bed deviation a controlled measurement allows, in mm. */
  bedLimitMm: number;
  /** The limit for a quick mesh from a print, in mm; 0 is unset and means twice `bedLimitMm`. */
  bedQuickLimitMm: number;
  /** How long a controlled measurement stays current before the next one is due, in days. */
  bedIntervalDays: number;
  /**
   * A controlled measurement goes ahead of the next plate once the last one is older than this many
   * days, even if that delays the plate; 0 is off. It still needs every safety condition.
   */
  bedForceDays: number;
  /** The bed temperature of a controlled measurement, in °C; 0 means as the next plate needs. */
  bedTempC: number;
  /** The bed temperature when no plate is queued, in °C. */
  bedNoPlateTempC: number;
  /** The height the head waits at over the centre of the bed while it soaks, in mm, so a probe in the head warms as it does when printing. */
  bedSoakHeightMm: number;
  /** How long the bed soaks at temperature before it is probed, in minutes. */
  bedSoakMin: number;
  /** The nozzle temperature while measuring, in °C; 0 leaves the nozzle cold. */
  bedNozzleTempC: number;
  /** The commands of a controlled measurement, one per line (bed level spec 5.4); validated by `parseMeasurementCommand`. */
  bedCommand: string;
  /** The share of a plate's duration that must end before a print block starts (scheduler spec 5.5). */
  blockMarginPct: number;
  /** The shortest margin before a print block, in minutes (scheduler spec 5.5). */
  blockMarginMin: number;
  /** Whether a print that finished on a blocked printer counts toward calling people (scheduler spec 5.12). */
  blockedPrintsCall: OnOff;
  /** How many minutes the bed takes to heat for a print (scheduler spec 7.1). */
  preheatMin: number;
  /** How many minutes the printer's own bed mesh takes at the start of a print (scheduler spec 12.1). */
  startMeshMin: number;
  /**
   * Whether a start homes the printer (`G28`) while its bed heats, so the print's own start G-code
   * finds it homed (spec 5.7 of M2b, step 3). Only for printers whose start G-code skips a homing
   * that is done already.
   */
  homeWhileHeating: OnOff;
  /**
   * How many millimetres a printer prints on after its filament switch sensor sees the filament end,
   * before it pauses; 0 pauses at once (F213 design 4.1). The length from the sensor to the nozzle,
   * less a margin. A macro in the farm's `plastic-barrel.cfg` counts it.
   */
  runoutExtraMm: number;
  /**
   * Quirk "The mainboard fan stops with the nozzle fan" (Creality K1 with Helper Script; F213 design
   * 7.1, 7.2): the farm's `plastic-barrel.cfg` keeps the fan running. On only when a person ticks it.
   */
  quirkBoardFan: OnOff;
  /**
   * Quirk "Starting from the printer's screen prepares the print" (Creality K1; F213 design 7.10):
   * the farm's next start may go on over the heat of the printer's own preparation, and Klipper
   * forgets a preparation no print used. On only when a person ticks it.
   */
  quirkScreenPrepares: OnOff;
  /**
   * Klipper config the farm puts last in `plastic-barrel.cfg` (F213 design 7.3), for a change no quirk
   * covers. Changing it needs `printers.klipper_config`.
   */
  klipperConfigText: string;
  /** How many minutes a drop-in lasts when the person does not say (scheduler spec 4.2). */
  dropInMin: number;
  /**
   * How many minutes before the end of a shift with a flexible end a chat may first ask until
   * when the person stays (shift-end spec 4.2).
   */
  shiftEndAskLeadMin: number;
  /** Units of its power source's capacity a printer holds while its bed heats (spec 4.4). */
  startCost: number;
  /**
   * The longest time a person takes to change a spool, in seconds (scheduler spec 4.13). A visit
   * plans a spool change for this long.
   */
  spoolChangeMaxS: number;
  /** What the first line of a spool label names (spool label design): the filament or the farm's colour name. */
  spoolTitle: SpoolTitle;
  /** Whether a spool label shows the filament's maker. */
  spoolShowVendor: OnOff;
  /** Whether a spool label shows the spool's number in Spoolman. */
  spoolShowNumber: OnOff;
  /** Whether a spool label shows the spool's comment from Spoolman. */
  spoolShowComment: OnOff;
  /** The weight in grams assumed for a new spool after a swap when Spoolman does not say (scheduler spec 8.2). */
  fullSpoolG: number;
  /** The longest idle time after a runout for which runout advice is given, in minutes (spec 4.5.8). */
  runoutIdleMaxMin: number;
  /**
   * Whether a camera view turns the camera light on by itself (camera light spec, section 7). A
   * person's own value beats the printer's, whichever way it points.
   */
  lightAuto: OnOff;
  /**
   * How many minutes a viewer may sit without using the page before its claim on the light ends;
   * 0 means never (camera light spec, section 7). A person's own value beats the printer's.
   */
  lightIdleMin: number;
  /** How long to wait after switching the light on before the camera takes its picture, in seconds. */
  lightOnDelayS: number;
  /** How long the light stays on after the last viewer left, in seconds. */
  lightOffGraceS: number;
  /** Who is in charge of the light: `together`, `manager` or `enforced` (camera light spec, section 6). */
  lightControl: (typeof LIGHT_CONTROLS)[number];
  /** How bright the light shines when the manager turns it on, in percent. */
  lightBrightnessPct: number;
  /** The colour the light shines in when the manager turns it on, as `#rrggbb`; `#ffffff` is white. */
  lightColour: string;
  /** Whether a browser loads the printer's cameras through the server or straight from the printer. */
  cameraAccess: CameraAccess;
  /**
   * How far a filament's colour may be from a hex value in a colour rule of the kind "close to a
   * colour", as a CIEDE2000 difference (M2a spec, section 4).
   */
  colourMatchDeltaE: number;
  /**
   * Whether print blocks hold anything back (scheduler spec 5); `off` makes the farm ignore every
   * block and hides them, and the stored blocks work again when it is `on`.
   */
  printBlocksFeature: OnOff;
  /**
   * Whether AI clients such as Claude may read the farm for the people who connect them (MCP
   * design); `off` closes `/mcp` and the sign-in, and the connections work again when it is `on`.
   */
  aiClientsFeature: OnOff;
  /**
   * Whether the farm archives a spool in Spoolman by itself when it leaves a printer and Spoolman
   * says nothing is left on it (spec 4.5.15).
   */
  spoolAutoArchive: OnOff;
  /**
   * Whether the farm writes to Spoolman what a spool really gave, by the density its printer uses,
   * a minute after the spool left it (corrected grams design).
   */
  spoolWeightWrite: OnOff;
  /**
   * Whether printers in auto take plates from their queues by themselves (scheduler rethink spec
   * 11.6c): `on` lets each queue's scheduler start them; `off` leaves every start to a person.
   */
  schedulerMode: SchedulerModeSetting;
  /**
   * Whether a re-sliced file from a slicer endpoint that matches a known plate becomes its next
   * version without a person (M2b spec 2.4). Off by default: a person confirms each version.
   */
  plateAutoVersion: OnOff;
  /** Where a bed is filled: the person chooses, or always one place (fill the plate design 3). */
  fillComputeAt: FillComputeAt;
  /** Whether proposed plate names carry the printer model (M2b spec 2.4). */
  plateNameModel: OnOff;
  /** Whether proposed plate names carry the printer profile (M2b spec 2.4). */
  plateNameProfile: OnOff;
  /** Whether proposed plate names carry the nozzle diameter (M2b spec 2.4). */
  plateNameNozzle: OnOff;
  /** Whether proposed plate names carry the nozzle type (M2b spec 2.4). */
  plateNameNozzleType: OnOff;
  /** Whether proposed plate names carry the filament type (M2b spec 2.4). */
  plateNameFilament: OnOff;
  /** Whether a new version goes to the printers of its profile by itself (M2b spec 3.3). */
  filesAutoDistribute: OnOff;
  /**
   * Where a version's file goes under the printer's `gcodes` root, with the tokens of M2b spec 3.1;
   * the manager adds `.gcode`.
   */
  printerPathTemplate: string;
  /**
   * Whether the printer takes UTF-8 in file names; off makes the manager transliterate the path and
   * the service file names to ASCII (M2b spec 3.1, M2c spec 5.1). Set on a model, a profile or a
   * printer; the farm has no value.
   */
  printerFileNamesUtf8: OnOff;
  /** Folders in front of every path the template gives, under the printer's `gcodes` root (M2b spec 3.1). */
  printerPathPrefix: string;
  /**
   * Free space the manager keeps on a printer by deleting old files, in MiB (M2b spec 3.4). The larger
   * of this and `printerKeepFreePct` counts; 0 and 0 delete nothing.
   */
  printerKeepFreeMiB: number;
  /** Free space the manager keeps on a printer, as a share of its storage in percent (M2b spec 3.4). */
  printerKeepFreePct: number;
  /** Whether keeping space free may delete print files the manager did not put there (M2b spec 3.4). */
  printerDeleteOthersFiles: OnOff;
  /** What `{customer}` and `{product}` become when a plate belongs to several or none (M2b spec 3.1). */
  sharedFolderName: string;
  /**
   * Days a one-off file stays after its last run ended, or after it arrived when it never printed;
   * 0 keeps it until a person deletes it (plain printing 7.1).
   */
  oneOffKeepDays: number;
  /** The folder a one-off print goes to under the printer's `gcodes` root (plain printing 6). */
  oneOffFolderName: string;
  /** How many files go to printers at the same time (M2b spec 3.3). */
  printerUploadConcurrency: number;
  /** The largest gcode file the manager accepts, in MiB (file storage spec 3). */
  gcodeMaxMiB: number;
  /** The largest slicer project 3MF the manager keeps, in MiB (plate version project design). */
  projectMaxMiB: number;
  /** Where new gcode files are stored; files already stored stay where they are. */
  fileBackendGcode: FileBackend;
  /** Whether new gcode files are stored compressed; files already stored stay as they are. */
  gcodeCompress: OnOff;
  /** The zstd level of new gcode files; levels above 19 need far more memory. */
  gcodeCompressLevel: number;
  /** Whether the farm deletes the sliced files and projects of old plate versions by itself (12.4ba). */
  versionFilesCleanup: OnOff;
  /** The newest versions of each plate whose files that cleanup never deletes. */
  versionFilesKeep: number;
  /** The days since a version's last print, or since it was made, before that cleanup may take it. */
  versionFilesKeepDays: number;
  /** Whether a printer gets the service file that tells the manager a plate was cleared (M2c). */
  serviceFileCleared: OnOff;
  /** Whether a printer gets the service file for a plate cleared with every part rejected (M2c). */
  serviceFileAllRejected: OnOff;
  /** Whether a printer gets the service file for a plate cleared with some parts rejected (M2c). */
  serviceFileSomeRejected: OnOff;
  /** Whether a printer gets the service file that clears a plate and prints the same again (M2c). */
  serviceFileRepeat: OnOff;
  /**
   * Whether a repeat stops when the spool may run short, that is when what is left on it is less
   * than the plate needs (M2c spec 6.2). `on` stops it only when the runout advice is to change the
   * spool first (notifications design 5.7). `off` lets a repeat go ahead on that warning, for a
   * person who watches the spools; every other reason still stops a repeat.
   */
  repeatStopsOnShortSpool: OnOff;
  /** Whether a printer gets the service file that tells the manager a spool was replaced (M2c). */
  serviceFileSpoolReplaced: OnOff;
  /** Whether a printer gets the service file that puts it out of service; on unless switched off (M2c). */
  serviceFileRepair: OnOff;
  /**
   * Whether a printer gets the service file that rejects every part on its plate and puts it out of
   * service (clear-to-repair spec 6.5); on unless switched off, as "All rejected" is.
   */
  serviceFileRepairAllRejected: OnOff;
  /**
   * The thumbnails a service file carries, in Orca's form: `WxH/FORMAT` items separated by commas,
   * each side from 1 to 1024 pixels (M2c ruling R11).
   */
  serviceThumbnails: string;
  /** How a service file's thumbnail is drawn: in the action's colours or in dark tones (M2c). */
  serviceThumbnailStyle: ServiceThumbnailStyle;
  /**
   * The macro that loads filament, with its temperature and tool parameters (printer control spec
   * 6.1); null runs the printer's `LOAD_FILAMENT` when it has one.
   */
  loadFilamentMacro: MacroBinding | null;
  /** The macro that unloads filament; null runs the printer's `UNLOAD_FILAMENT` when it has one. */
  unloadFilamentMacro: MacroBinding | null;
  /** The macro that levels the gantry; null runs the printer's `Z_TILT_ADJUST` or `QUAD_GANTRY_LEVEL`. */
  levelMacro: MacroBinding | null;
  /** The macro that probes a bed mesh; null runs `BED_MESH_CALIBRATE`. */
  bedMeshMacro: MacroBinding | null;
  /**
   * The macro that measures the bed screws, run without parameters; null runs
   * `SCREWS_TILT_CALCULATE` on a printer with `[screws_tilt_adjust]` (bed screws 2.4).
   */
  screwsTiltMacro: MacroBinding | null;
  /**
   * How close a screw's height must be to the base screw's to count as level, in mm (bed screws 5.1).
   */
  screwsToleranceMm: number;
  /** The macro of a cold pull; null leads a person through the farm's steps (spec 6.5). */
  coldPullMacro: MacroBinding | null;
  /** The macros a person may run from the farm, by name (spec 7.1); empty offers none. */
  allowedMacros: string[];
  /** The nozzle temperature a cold pull pushes the filament through at, in °C (spec 6.5). */
  coldPullHotC: number;
  /** The nozzle temperature a cold pull pulls the filament out at, in °C (spec 6.5). */
  coldPullColdC: number;
  /**
   * Minutes a printer the farm switched to manual for a person's control may sit without a job and
   * without another action before the farm reminds that person; 0 turns the reminder off (spec 3.4).
   */
  manualReminderMin: number;
  /** How many days a kiosk screen stays signed in without contact (kiosk design, sections 4 and 12). */
  kioskSessionDays: number;
  /** How large a kiosk draws (kiosk design, section 11). */
  kioskSize: KioskSize;
  /** How a kiosk shows printers (kiosk design, section 7; spec 4.1.10). */
  kioskDisplayStyle: DisplayStyle;
  /** Which places start open on a kiosk. */
  kioskDisplayPlaces: PlacesOpen;
  /** Minutes without a touch before a kiosk goes back to the overview; 0 means never. */
  kioskBackToOverviewMin: number;
  /** Minutes without a touch before a kiosk shows the screen saver; 0 means never. */
  kioskScreenSaverMin: number;
  /** Whether a kiosk keeps the screen on while the page is visible (Screen Wake Lock). */
  kioskKeepAwake: OnOff;
  /** Whether a kiosk lights the camera it shows (spec 4.16.2). */
  kioskCameraLight: OnOff;
  /**
   * The address people open the farm at, such as `https://farm.catfarm.example`, without a trailing
   * slash; empty while unknown. Sign-in with Google and Google Chat need it (Google spec 4.1).
   */
  publicUrl: string;
  /** The OAuth client ID of the farm's Google Cloud project; empty while unset (Google spec 4.3). */
  googleClientId: string;
  /**
   * Whether a Google account linked to nobody gets a new farm user on its first sign-in, when its
   * address is verified and its Workspace domain is one of `googleDomains` (Google spec 5.5).
   */
  googleNewUsers: OnOff;
  /** The Workspace domains whose accounts may sign up, separated by commas (Google spec 5.5). */
  googleDomains: string;
}

export type SettingKey = keyof Settings;
/**
 * A level a setting value is stored at (ADR 0013): the farm, a location, a place, a printer, a
 * printer model, a printer profile, an order, a queue (ADR 0027), or a person. A setting's scopes
 * pick one chain of them (`resolveSetting`): where a printer stands (farm, location, place, printer),
 * what a printer is (farm, model, profile, printer), one order (farm, order), one queue (farm,
 * location, queue) or a person (farm, user). No setting
 * belongs to the person's chain and a printer's at once, except the light scale of the camera
 * light (farm, model, profile, printer, user), where a person's own value wins over the printer's,
 * and what chats say of a spool that runs out (farm, location, user), where it wins over the location's.
 */
export type SettingScope =
  | 'farm'
  | 'location'
  | 'place'
  | 'printer'
  | 'model'
  | 'profile'
  | 'order'
  | 'queue'
  | 'user'
  | 'kiosk';
/** The settings a person may override for themselves, or hold alone. */
export type UserSettingKey =
  | 'language'
  | 'timeZone'
  | 'visitToleranceMin'
  | 'visitIntervalMin'
  | 'visitIdleAllowance'
  | 'clearMinS'
  | 'clearMaxS'
  | 'notificationGroupS'
  | 'closedMessages'
  | 'visitNoticeDelayMin'
  | 'spoolRunoutNotice'
  | 'spoolRunoutAway'
  | 'visitCallGatherMin'
  | 'visitNextNearMin'
  | ShelfSettingKey
  | 'notifyKinds'
  | 'visitLights'
  | 'shiftEndAskLeadMin'
  | 'spoolChangeMaxS'
  | 'displayStyleComputer'
  | 'displayPlacesComputer'
  | 'displaySortComputer'
  | 'displayStylePhone'
  | 'displayPlacesPhone'
  | 'displaySortPhone'
  | 'attentionGroupOrder'
  | 'animations'
  | 'tabBadge'
  | 'searchResults'
  | 'bedMeshView'
  | 'wakeOnFailure'
  | 'conditionColumns'
  | 'conditionSort'
  | 'walkButtonsComputer'
  | 'walkButtonsPhone'
  | 'walkIntervalS'
  | 'walkLightAhead'
  | 'lightAuto'
  | 'lightIdleMin';
export type UserSettings = Pick<Settings, UserSettingKey>;
/** The settings that only the farm and a kiosk hold (kiosk design, section 12). */
export type KioskSettingKey =
  | 'kioskSessionDays'
  | 'kioskSize'
  | 'kioskDisplayStyle'
  | 'kioskDisplayPlaces'
  | 'kioskBackToOverviewMin'
  | 'kioskScreenSaverMin'
  | 'kioskKeepAwake'
  | 'kioskCameraLight';
/** What a kiosk may hold for itself: the kiosk settings and a few a person also holds. */
export type KioskOwnSettingKey = KioskSettingKey | 'language' | 'timeZone' | 'animations';
export type KioskOwnSettings = Pick<Settings, KioskOwnSettingKey>;
/** The settings a printer model, a printer profile and a printer may override. */
export type PrinterSettingKey =
  | 'spoolRunoutNotice'
  | 'spoolRunoutAway'
  | 'chooseTogetherMin'
  | 'groupPick'
  | 'hostTemperatureLimitC'
  | 'mcuTemperatureLimitC'
  | 'coolingMin'
  | 'offlineNotifyMin'
  | 'linkLossIdleS'
  | 'linkLossPrintingMin'
  | 'leftOnWarnMin'
  | 'pausedHotNozzle'
  | 'visitNozzleHeat'
  | BedSettingKey
  | 'preheatMin'
  | 'startMeshMin'
  | 'homeWhileHeating'
  | 'runoutExtraMm'
  | 'quirkBoardFan'
  | 'quirkScreenPrepares'
  | 'klipperConfigText'
  | 'startCost'
  | 'lightAuto'
  | 'lightIdleMin'
  | 'lightOnDelayS'
  | 'lightOffGraceS'
  | 'lightControl'
  | 'lightBrightnessPct'
  | 'lightColour'
  | 'cameraAccess'
  | 'printerFileNamesUtf8'
  | 'printerPathPrefix'
  | 'printerKeepFreeMiB'
  | 'printerKeepFreePct'
  | 'printerDeleteOthersFiles'
  | 'serviceFileCleared'
  | 'serviceFileAllRejected'
  | 'serviceFileSomeRejected'
  | 'serviceFileRepeat'
  | 'repeatStopsOnShortSpool'
  | 'serviceFileSpoolReplaced'
  | 'serviceFileRepair'
  | 'serviceFileRepairAllRejected'
  | 'serviceThumbnails'
  | 'serviceThumbnailStyle'
  | 'loadFilamentMacro'
  | 'unloadFilamentMacro'
  | 'levelMacro'
  | 'bedMeshMacro'
  | 'screwsTiltMacro'
  | 'screwsToleranceMm'
  | 'coldPullMacro'
  | 'allowedMacros'
  | 'coldPullHotC'
  | 'coldPullColdC'
  | 'manualReminderMin';
export type PrinterSettings = Pick<Settings, PrinterSettingKey>;

export type SettingType =
  | { kind: 'choice'; values: readonly string[] }
  /** Every one of the values exactly once, in the order that matters. */
  | { kind: 'order'; values: readonly string[] }
  | { kind: 'integer'; minimum: number; maximum: number }
  /** A number in range that is a whole multiple of `step`, such as 0.01 for hundredths of a mm. */
  | { kind: 'decimal'; minimum: number; maximum: number; step: number }
  /** Free text up to `maxLength` characters that also passes `check` when there is one. */
  | { kind: 'text'; maxLength: number; check?: (value: string) => boolean }
  | { kind: 'timeZone' }
  /** A macro and the names of its temperature and tool parameters, or null for none. */
  | { kind: 'macro_binding' }
  /** Names of macros, each once, up to `maxItems`. */
  | { kind: 'names'; maxItems: number };

/** A Klipper command or macro name, or a parameter name. */
const MACRO_NAME = /^[A-Za-z0-9_]{1,64}$/;

/** Commands no binding may run: they restart Klipper or stop the printer (spec 13.3). */
const NEVER_BOUND = /^(SAVE_CONFIG|M112|RESTART|FIRMWARE_RESTART)$/i;

function isMacroBinding(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const { command, tempParam, toolParam, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return false;
  if (typeof command !== 'string' || !MACRO_NAME.test(command) || NEVER_BOUND.test(command)) {
    return false;
  }
  for (const param of [tempParam, toolParam]) {
    if (param !== undefined && (typeof param !== 'string' || !MACRO_NAME.test(param))) return false;
  }
  return tempParam === undefined || tempParam !== toolParam;
}

/** An `http(s)` origin with an optional path: no credentials, query, fragment or trailing slash. */
const PUBLIC_URL = /^https?:\/\/[^\s/?#@\\]+(\/[^\s?#\\]*)?$/;

/** Whether the value is empty or an address the farm can be opened at (Google spec 4.1). */
export function isPublicUrl(value: string): boolean {
  if (value === '') return true;
  if (!PUBLIC_URL.test(value) || value.endsWith('/')) return false;
  return URL.canParse(value);
}

/** A domain name of two or more lower-case labels, such as `catfarm.example`. */
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Whether the value is empty or lower-case domain names separated by commas, each once. */
export function isDomainList(value: string): boolean {
  if (value === '') return true;
  const domains = value.split(',');
  return new Set(domains).size === domains.length && domains.every((domain) => DOMAIN.test(domain));
}

export interface SettingDefinition<K extends SettingKey> {
  type: SettingType;
  /** Used while no level has a value, so a fresh database needs no setup. */
  default: Settings[K];
  /**
   * The levels the setting may be stored at. Nearly every setting has a farm value; one that only a
   * person holds, such as how they sorted a table, has `user` alone and falls back to the default.
   */
  scopes: readonly SettingScope[];
}

const BOTH: readonly SettingScope[] = ['farm', 'user'];
/** A person's setting that a location may hold for the people and the group chats there. */
const BOTH_AND_LOCATION: readonly SettingScope[] = ['farm', 'location', 'user'];
/** How a chat gets a shelf of notifications: with a sound, silent or off. */
const DELIVERY = { kind: 'choice', values: DELIVERIES } as const;
/** A person's setting that a kiosk holds for itself as well (kiosk design, section 12). */
const BOTH_AND_KIOSK: readonly SettingScope[] = ['farm', 'user', 'kiosk'];
/** Set for the farm and for each kiosk, never by a person (kiosk design, section 12). */
const KIOSK: readonly SettingScope[] = ['farm', 'kiosk'];
/** A person's own choice that the farm has no say in. */
const PERSONAL: readonly SettingScope[] = ['user'];
/** Set for the farm, and differently for a model, a profile and a printer (ADR 0013 `catalog`). */
const CATALOG: readonly SettingScope[] = ['farm', 'model', 'profile', 'printer'];
/**
 * The `light` scale of the camera light spec, section 7: set like a catalog setting and by a person
 * too. A person's own value wins over the printer's, both ways.
 */
const LIGHT: readonly SettingScope[] = ['farm', 'model', 'profile', 'printer', 'user'];
/**
 * The `camera` scale of spec 4.9.6: the farm, a location, and what a printer is. A place has no say.
 */
const CAMERA: readonly SettingScope[] = ['farm', 'location', 'model', 'profile', 'printer'];

export const SETTINGS: { readonly [K in SettingKey]: SettingDefinition<K> } = {
  language: { type: { kind: 'choice', values: LANGUAGES }, default: 'en', scopes: BOTH_AND_KIOSK },
  timeZone: { type: { kind: 'timeZone' }, default: 'UTC', scopes: BOTH_AND_KIOSK },
  visitToleranceMin: {
    type: { kind: 'integer', minimum: 0, maximum: 240 },
    default: 20,
    scopes: BOTH,
  },
  visitIntervalMin: {
    type: { kind: 'integer', minimum: 0, maximum: 720 },
    default: 0,
    scopes: BOTH,
  },
  visitIdleAllowance: {
    type: { kind: 'integer', minimum: 0, maximum: 100 },
    default: 0,
    scopes: BOTH,
  },
  clearMinS: {
    type: { kind: 'integer', minimum: 0, maximum: 600 },
    default: 15,
    scopes: BOTH,
  },
  chooseTogetherMin: {
    type: { kind: 'integer', minimum: 0, maximum: 60 },
    default: 10,
    scopes: ['farm', 'location'],
  },
  groupPick: {
    type: { kind: 'choice', values: GROUP_PICKS },
    default: 'missing_part',
    scopes: ['farm', 'location', 'queue'],
  },
  clearMaxS: {
    type: { kind: 'integer', minimum: 0, maximum: 1800 },
    default: 90,
    scopes: BOTH,
  },
  notificationGroupS: {
    type: { kind: 'integer', minimum: 0, maximum: 600 },
    default: 30,
    scopes: BOTH,
  },
  closedMessages: {
    type: { kind: 'choice', values: CLOSED_MESSAGES },
    default: 'leave',
    scopes: BOTH,
  },
  visitNoticeDelayMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 15,
    scopes: BOTH,
  },
  spoolRunoutNotice: {
    type: { kind: 'choice', values: SPOOL_RUNOUT_NOTICES },
    default: 'visit',
    scopes: BOTH_AND_LOCATION,
  },
  spoolRunoutAway: {
    type: { kind: 'choice', values: SPOOL_RUNOUT_AWAY },
    default: 'farewell',
    scopes: BOTH_AND_LOCATION,
  },
  visitCallGatherMin: {
    type: { kind: 'integer', minimum: 0, maximum: 60 },
    default: 5,
    scopes: BOTH,
  },
  visitNextNearMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 15,
    scopes: BOTH,
  },
  visitCallTurnMin: {
    type: { kind: 'integer', minimum: 1, maximum: 120 },
    default: 10,
    scopes: ['farm'],
  },
  freePrintersNoticeMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 5,
    scopes: ['farm'],
  },
  notifyNowTelegram: { type: DELIVERY, default: PERSON_SHELVES.now, scopes: BOTH },
  notifyVisitTelegram: { type: DELIVERY, default: PERSON_SHELVES.visit, scopes: BOTH },
  notifyDispatcherTelegram: { type: DELIVERY, default: PERSON_SHELVES.dispatcher, scopes: BOTH },
  notifyNowGoogleChat: { type: DELIVERY, default: PERSON_SHELVES.now, scopes: BOTH },
  notifyVisitGoogleChat: { type: DELIVERY, default: PERSON_SHELVES.visit, scopes: BOTH },
  notifyDispatcherGoogleChat: { type: DELIVERY, default: PERSON_SHELVES.dispatcher, scopes: BOTH },
  notifyNowPush: { type: DELIVERY, default: PERSON_SHELVES.now, scopes: BOTH },
  notifyVisitPush: { type: DELIVERY, default: PERSON_SHELVES.visit, scopes: BOTH },
  notifyDispatcherPush: { type: DELIVERY, default: PERSON_SHELVES.dispatcher, scopes: BOTH },
  notifyKinds: {
    type: { kind: 'text', maxLength: 2000, check: isKindOverrides },
    default: '',
    scopes: BOTH,
  },
  visitLights: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: BOTH },
  hostTemperatureLimitC: {
    type: { kind: 'integer', minimum: 40, maximum: 120 },
    default: 80,
    scopes: CATALOG,
  },
  mcuTemperatureLimitC: {
    type: { kind: 'integer', minimum: 40, maximum: 150 },
    default: 80,
    scopes: CATALOG,
  },
  onMyWayTimeoutMin: {
    type: { kind: 'integer', minimum: 5, maximum: 240 },
    default: 30,
    scopes: ['farm'],
  },
  deliveryLogDays: {
    type: { kind: 'integer', minimum: 1, maximum: 3650 },
    default: 90,
    scopes: ['farm'],
  },
  questionsPerPersonHour: {
    type: { kind: 'integer', minimum: 1, maximum: 1000 },
    default: 20,
    scopes: ['farm'],
  },
  questionsPerFarmDay: {
    type: { kind: 'integer', minimum: 1, maximum: 10_000 },
    default: 200,
    scopes: ['farm'],
  },
  questionsSendLog: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  questionsAllowPhotos: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  commandsMode: {
    type: { kind: 'choice', values: ['simple', 'smart'] },
    default: 'simple',
    scopes: ['farm'],
  },
  smartCommandsPerFarmDay: {
    type: { kind: 'integer', minimum: 1, maximum: 1000 },
    default: 50,
    scopes: ['farm'],
  },
  configBackupIntervalH: {
    type: { kind: 'integer', minimum: 1, maximum: 168 },
    default: 24,
    scopes: ['farm'],
  },
  configBackupKeepVersions: {
    type: { kind: 'integer', minimum: 1, maximum: 1000 },
    default: 50,
    scopes: ['farm'],
  },
  fileBackendImage: {
    type: { kind: 'choice', values: FILE_BACKENDS },
    default: 'disk',
    scopes: ['farm'],
  },
  fileBackendConfig: {
    type: { kind: 'choice', values: FILE_BACKENDS },
    default: 'database',
    scopes: ['farm'],
  },
  fileReserveMiB: {
    type: { kind: 'integer', minimum: 0, maximum: 1048576 },
    default: 1024,
    scopes: ['farm'],
  },
  coolingMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 0,
    scopes: CATALOG,
  },
  offlineNotifyMin: {
    type: { kind: 'integer', minimum: 0, maximum: 240 },
    default: 5,
    scopes: CATALOG,
  },
  // The owner chose a minute and ten minutes on 2 November 2026 (spec 4.1.4).
  linkLossIdleS: {
    type: { kind: 'integer', minimum: 0, maximum: 3600 },
    default: 60,
    scopes: CATALOG,
  },
  linkLossPrintingMin: {
    type: { kind: 'integer', minimum: 0, maximum: 1440 },
    default: 10,
    scopes: CATALOG,
  },
  leftOnWarnMin: {
    type: { kind: 'integer', minimum: 0, maximum: 1440 },
    default: 30,
    scopes: CATALOG,
  },
  pausedHotNozzle: {
    type: { kind: 'choice', values: PAUSED_HOT_NOZZLE },
    default: 'warn',
    scopes: CATALOG,
  },
  visitNozzleHeat: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: CATALOG },
  displayStyleComputer: {
    type: { kind: 'choice', values: DISPLAY_STYLES },
    default: 'cards',
    scopes: BOTH,
  },
  displayPlacesComputer: {
    type: { kind: 'choice', values: PLACES_OPEN },
    default: 'all',
    scopes: BOTH,
  },
  displaySortComputer: {
    type: { kind: 'choice', values: TABLE_SORTS },
    default: 'name:asc',
    scopes: PERSONAL,
  },
  displayStylePhone: {
    type: { kind: 'choice', values: DISPLAY_STYLES },
    default: 'cards',
    scopes: BOTH,
  },
  // A phone has room for one place at a time, so places start closed there.
  displayPlacesPhone: {
    type: { kind: 'choice', values: PLACES_OPEN },
    default: 'none',
    scopes: BOTH,
  },
  displaySortPhone: {
    type: { kind: 'choice', values: TABLE_SORTS },
    default: 'name:asc',
    scopes: PERSONAL,
  },
  attentionGroupOrder: {
    type: { kind: 'order', values: ATTENTION_GROUPS },
    default: [...ATTENTION_GROUPS],
    scopes: BOTH,
  },
  // Animates the logo on sign-in and in the sidebar, and every other animation the app owns except
  // loading spinners; the still logo shows when it is off (kiosk spec section 11).
  animations: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: BOTH_AND_KIOSK,
  },
  tabBadge: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: BOTH,
  },
  searchResults: {
    type: { kind: 'choice', values: SEARCH_RESULTS },
    default: 'sections',
    scopes: BOTH,
  },
  bedMeshView: {
    type: { kind: 'choice', values: BED_MESH_VIEWS },
    default: '2d',
    scopes: PERSONAL,
  },
  wakeOnFailure: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: PERSONAL,
  },
  conditionColumns: {
    type: { kind: 'text', maxLength: 300, check: isConditionColumns },
    default: 'state,warnings,bed,spool,rejects,failed,time',
    scopes: PERSONAL,
  },
  conditionSort: {
    type: { kind: 'choice', values: CONDITION_SORTS },
    default: 'state:asc',
    scopes: PERSONAL,
  },
  walkButtonsComputer: {
    type: { kind: 'choice', values: WALK_BUTTONS },
    default: 'beside',
    scopes: BOTH,
  },
  walkButtonsPhone: {
    type: { kind: 'choice', values: WALK_BUTTONS },
    default: 'below',
    scopes: BOTH,
  },
  walkIntervalS: {
    type: { kind: 'integer', minimum: 3, maximum: 120 },
    default: 10,
    scopes: BOTH,
  },
  walkLightAhead: {
    type: { kind: 'integer', minimum: 0, maximum: 2 },
    default: 1,
    scopes: BOTH,
  },
  // The bed level check (bed level spec 7.3). Every value is exactly the spec's default.
  bedCheck: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: CATALOG },
  bedAutoMeasure: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: CATALOG },
  bedLimitMm: {
    type: { kind: 'decimal', minimum: 0.05, maximum: 5, step: 0.01 },
    default: 0.5,
    scopes: CATALOG,
  },
  bedQuickLimitMm: {
    type: { kind: 'decimal', minimum: 0, maximum: 10, step: 0.01 },
    default: 0,
    scopes: CATALOG,
  },
  bedIntervalDays: {
    type: { kind: 'integer', minimum: 1, maximum: 90 },
    default: 7,
    scopes: CATALOG,
  },
  bedForceDays: {
    type: { kind: 'integer', minimum: 0, maximum: 365 },
    default: 0,
    scopes: CATALOG,
  },
  bedTempC: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 0,
    scopes: CATALOG,
  },
  bedNoPlateTempC: {
    type: { kind: 'integer', minimum: 30, maximum: 120 },
    default: 60,
    scopes: CATALOG,
  },
  bedSoakHeightMm: {
    type: { kind: 'integer', minimum: 1, maximum: 100 },
    default: 10,
    scopes: CATALOG,
  },
  bedSoakMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 20,
    scopes: CATALOG,
  },
  bedNozzleTempC: {
    type: { kind: 'integer', minimum: 0, maximum: 300 },
    default: 0,
    scopes: CATALOG,
  },
  bedCommand: {
    type: {
      kind: 'text',
      maxLength: 1000,
      check: (value) => parseMeasurementCommand(value).ok,
    },
    default: DEFAULT_MEASUREMENT_COMMAND,
    scopes: CATALOG,
  },
  // The scheduler's settings (scheduler spec 12.1).
  blockMarginPct: {
    type: { kind: 'integer', minimum: 0, maximum: 50 },
    default: 5,
    scopes: ['farm'],
  },
  blockMarginMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 10,
    scopes: ['farm'],
  },
  blockedPrintsCall: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  preheatMin: {
    type: { kind: 'integer', minimum: 1, maximum: 60 },
    default: 10,
    scopes: CATALOG,
  },
  startMeshMin: {
    type: { kind: 'integer', minimum: 0, maximum: 30 },
    default: 3,
    scopes: CATALOG,
  },
  homeWhileHeating: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['model', 'profile', 'printer'],
  },
  runoutExtraMm: {
    type: { kind: 'integer', minimum: 0, maximum: 5000 },
    default: 0,
    scopes: ['model', 'profile', 'printer'],
  },
  quirkBoardFan: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['model', 'profile', 'printer'],
  },
  quirkScreenPrepares: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['model', 'profile', 'printer'],
  },
  klipperConfigText: {
    type: {
      kind: 'text',
      maxLength: KLIPPER_TEXT_MAX,
      check: (value) => klipperConfigProblem(value) === null,
    },
    default: '',
    scopes: ['model', 'profile', 'printer'],
  },
  startCost: {
    type: { kind: 'integer', minimum: 1, maximum: 100 },
    default: 1,
    scopes: CATALOG,
  },
  dropInMin: {
    type: { kind: 'integer', minimum: 5, maximum: 240 },
    default: 20,
    scopes: ['farm'],
  },
  shiftEndAskLeadMin: {
    type: { kind: 'integer', minimum: 0, maximum: 720 },
    default: 180,
    scopes: BOTH,
  },
  spoolChangeMaxS: {
    type: { kind: 'integer', minimum: 0, maximum: 3600 },
    default: 300,
    scopes: BOTH,
  },
  spoolTitle: {
    type: { kind: 'choice', values: SPOOL_TITLES },
    default: 'filament',
    scopes: ['farm'],
  },
  spoolShowVendor: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: ['farm'] },
  spoolShowNumber: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: ['farm'] },
  spoolShowComment: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  fullSpoolG: {
    type: { kind: 'integer', minimum: 100, maximum: 10000 },
    default: 1000,
    scopes: ['farm'],
  },
  runoutIdleMaxMin: {
    type: { kind: 'integer', minimum: 0, maximum: 1440 },
    default: 120,
    scopes: ['farm'],
  },
  // The camera light (camera light spec, section 7).
  lightAuto: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: LIGHT },
  lightIdleMin: {
    type: { kind: 'integer', minimum: 0, maximum: 720 },
    default: 5,
    scopes: LIGHT,
  },
  lightOnDelayS: {
    type: { kind: 'integer', minimum: 0, maximum: 60 },
    default: 2,
    scopes: CATALOG,
  },
  lightOffGraceS: {
    type: { kind: 'integer', minimum: 0, maximum: 600 },
    default: 10,
    scopes: CATALOG,
  },
  lightControl: {
    type: { kind: 'choice', values: LIGHT_CONTROLS },
    default: 'manager',
    scopes: CATALOG,
  },
  lightBrightnessPct: {
    type: { kind: 'integer', minimum: 1, maximum: 100 },
    default: 100,
    scopes: CATALOG,
  },
  lightColour: {
    type: { kind: 'text', maxLength: 7, check: (value) => /^#[0-9a-f]{6}$/i.test(value) },
    default: '#ffffff',
    scopes: CATALOG,
  },
  cameraAccess: {
    type: { kind: 'choice', values: CAMERA_ACCESS },
    default: 'server',
    scopes: CAMERA,
  },
  // The catalog (M2a spec, section 4).
  colourMatchDeltaE: {
    type: { kind: 'decimal', minimum: 0.5, maximum: 30, step: 0.5 },
    default: 5,
    scopes: ['farm', 'order'],
  },
  printBlocksFeature: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: ['farm'],
  },
  aiClientsFeature: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  spoolAutoArchive: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  spoolWeightWrite: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  schedulerMode: {
    type: { kind: 'choice', values: SCHEDULER_MODES },
    default: 'off',
    scopes: ['farm'],
  },
  // Files and printing (M2b spec, section 7).
  plateAutoVersion: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  fillComputeAt: {
    type: { kind: 'choice', values: FILL_COMPUTE_AT },
    default: 'choose',
    scopes: ['farm'],
  },
  plateNameModel: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  plateNameProfile: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: ['farm'] },
  plateNameNozzle: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  plateNameNozzleType: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  plateNameFilament: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: ['farm'] },
  filesAutoDistribute: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  printerPathTemplate: {
    type: { kind: 'text', maxLength: 200, check: checkPathTemplate },
    default: '{customer}/{plate} v{version}',
    scopes: ['farm'],
  },
  printerFileNamesUtf8: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: ['model', 'profile', 'printer'],
  },
  printerPathPrefix: {
    type: { kind: 'text', maxLength: 200, check: checkPathPrefix },
    default: '',
    scopes: CATALOG,
  },
  printerKeepFreeMiB: {
    type: { kind: 'integer', minimum: 0, maximum: 1_048_576 },
    default: 0,
    scopes: CATALOG,
  },
  printerKeepFreePct: {
    type: { kind: 'integer', minimum: 0, maximum: 90 },
    default: 0,
    scopes: CATALOG,
  },
  printerDeleteOthersFiles: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: CATALOG,
  },
  sharedFolderName: {
    type: { kind: 'text', maxLength: 60, check: cleansToSomething },
    default: 'Shared',
    scopes: ['farm'],
  },
  oneOffKeepDays: {
    type: { kind: 'integer', minimum: 0, maximum: 3650 },
    default: 0,
    scopes: ['farm'],
  },
  oneOffFolderName: {
    type: { kind: 'text', maxLength: 60, check: cleansToSomething },
    default: 'One-off',
    scopes: ['farm'],
  },
  printerUploadConcurrency: {
    type: { kind: 'integer', minimum: 1, maximum: 8 },
    default: 2,
    scopes: ['farm'],
  },
  gcodeMaxMiB: {
    type: { kind: 'integer', minimum: 1, maximum: 4096 },
    default: 512,
    scopes: ['farm'],
  },
  projectMaxMiB: {
    type: { kind: 'integer', minimum: 1, maximum: 4096 },
    default: 256,
    scopes: ['farm'],
  },
  fileBackendGcode: {
    type: { kind: 'choice', values: FILE_BACKENDS },
    default: 'disk',
    scopes: ['farm'],
  },
  gcodeCompress: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: ['farm'] },
  gcodeCompressLevel: {
    type: { kind: 'integer', minimum: 1, maximum: 19 },
    default: 3,
    scopes: ['farm'],
  },
  versionFilesCleanup: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'off',
    scopes: ['farm'],
  },
  versionFilesKeep: {
    type: { kind: 'integer', minimum: 1, maximum: 50 },
    default: 3,
    scopes: ['farm'],
  },
  versionFilesKeepDays: {
    type: { kind: 'integer', minimum: 1, maximum: 3650 },
    default: 90,
    scopes: ['farm'],
  },
  serviceFileCleared: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: CATALOG },
  serviceFileAllRejected: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: CATALOG,
  },
  serviceFileSomeRejected: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: CATALOG,
  },
  serviceFileRepeat: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: CATALOG },
  repeatStopsOnShortSpool: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: CATALOG,
  },
  serviceFileSpoolReplaced: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: CATALOG,
  },
  serviceFileRepair: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: CATALOG },
  serviceFileRepairAllRejected: {
    type: { kind: 'choice', values: ON_OFF },
    default: 'on',
    scopes: CATALOG,
  },
  serviceThumbnails: {
    type: { kind: 'text', maxLength: 200, check: checkThumbnailList },
    default: '32x32/PNG,300x300/PNG',
    scopes: CATALOG,
  },
  serviceThumbnailStyle: {
    type: { kind: 'choice', values: SERVICE_THUMBNAIL_STYLES },
    default: 'coloured',
    scopes: CATALOG,
  },
  // Printer control and maintenance (printer control spec 3.4, 6 and 7).
  loadFilamentMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  unloadFilamentMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  levelMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  bedMeshMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  screwsTiltMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  screwsToleranceMm: {
    type: { kind: 'decimal', minimum: 0.01, maximum: 1, step: 0.01 },
    default: 0.05,
    scopes: CATALOG,
  },
  coldPullMacro: { type: { kind: 'macro_binding' }, default: null, scopes: CATALOG },
  allowedMacros: { type: { kind: 'names', maxItems: 100 }, default: [], scopes: CATALOG },
  coldPullHotC: {
    type: { kind: 'integer', minimum: 150, maximum: 350 },
    default: 250,
    scopes: CATALOG,
  },
  coldPullColdC: {
    type: { kind: 'integer', minimum: 40, maximum: 200 },
    default: 90,
    scopes: CATALOG,
  },
  manualReminderMin: {
    type: { kind: 'integer', minimum: 0, maximum: 1440 },
    default: 30,
    scopes: CATALOG,
  },
  kioskSessionDays: {
    type: { kind: 'integer', minimum: 1, maximum: 365 },
    default: 14,
    scopes: KIOSK,
  },
  kioskSize: { type: { kind: 'choice', values: KIOSK_SIZES }, default: '100', scopes: KIOSK },
  kioskDisplayStyle: {
    type: { kind: 'choice', values: DISPLAY_STYLES },
    default: 'cards',
    scopes: KIOSK,
  },
  kioskDisplayPlaces: {
    type: { kind: 'choice', values: PLACES_OPEN },
    default: 'all',
    scopes: KIOSK,
  },
  kioskBackToOverviewMin: {
    type: { kind: 'integer', minimum: 0, maximum: 60 },
    default: 2,
    scopes: KIOSK,
  },
  kioskScreenSaverMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 5,
    scopes: KIOSK,
  },
  kioskKeepAwake: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: KIOSK },
  kioskCameraLight: { type: { kind: 'choice', values: ON_OFF }, default: 'on', scopes: KIOSK },
  publicUrl: {
    type: { kind: 'text', maxLength: 200, check: isPublicUrl },
    default: '',
    scopes: ['farm'],
  },
  googleClientId: {
    type: { kind: 'text', maxLength: 200, check: (value) => /^[A-Za-z0-9._-]*$/.test(value) },
    default: '',
    scopes: ['farm'],
  },
  googleNewUsers: { type: { kind: 'choice', values: ON_OFF }, default: 'off', scopes: ['farm'] },
  googleDomains: {
    type: { kind: 'text', maxLength: 500, check: isDomainList },
    default: '',
    scopes: ['farm'],
  },
};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export const USER_SETTING_KEYS = SETTING_KEYS.filter((key) =>
  SETTINGS[key].scopes.includes('user'),
) as UserSettingKey[];
/** The settings only the farm and a kiosk hold. */
export const KIOSK_SETTING_KEYS = SETTING_KEYS.filter(
  (key) => SETTINGS[key].scopes.includes('kiosk') && !SETTINGS[key].scopes.includes('user'),
) as KioskSettingKey[];
/** Everything a kiosk may hold for itself. */
export const KIOSK_OWN_SETTING_KEYS = SETTING_KEYS.filter((key) =>
  SETTINGS[key].scopes.includes('kiosk'),
) as KioskOwnSettingKey[];
/**
 * The settings resolved for a printer: those of a model, a profile or a printer, and those a
 * location holds for the printers that stand there.
 */
export const PRINTER_SETTING_KEYS = SETTING_KEYS.filter(
  (key) =>
    SETTINGS[key].scopes.includes('location') ||
    SETTINGS[key].scopes.includes('model') ||
    SETTINGS[key].scopes.includes('profile') ||
    SETTINGS[key].scopes.includes('printer'),
) as PrinterSettingKey[];

export const DEFAULT_SETTINGS = Object.fromEntries(
  SETTING_KEYS.map((key) => [key, SETTINGS[key].default]),
) as unknown as Settings;

/** An IANA name made of an area and a place (`Europe/Paris`, `America/Argentina/Cordoba`). */
const AREA_AND_PLACE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/;

/**
 * Whether the zone is an IANA area and place (or `UTC`) that this runtime can format times in.
 * Asking `Intl.DateTimeFormat` accepts canonical names and their aliases alike (`Asia/Kolkata` and
 * `Asia/Calcutta`), which `Intl.supportedValuesOf('timeZone')` does not list in full. Runtimes also
 * accept offsets such as `+05:30` and legacy names such as `EST5EDT`; those are refused, since they
 * do not follow a place's daylight saving and not every browser knows them.
 */
function isKnownTimeZone(zone: string): boolean {
  if (zone !== 'UTC' && !AREA_AND_PLACE.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

export function isValidSetting<K extends SettingKey>(key: K, value: unknown): value is Settings[K] {
  const type = SETTINGS[key].type;
  switch (type.kind) {
    case 'choice':
      return typeof value === 'string' && type.values.includes(value);
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= type.minimum &&
        value <= type.maximum
      );
    case 'decimal': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (value < type.minimum || value > type.maximum) return false;
      const steps = value / type.step;
      return Math.abs(steps - Math.round(steps)) < 1e-9;
    }
    case 'text':
      return (
        typeof value === 'string' &&
        value.length <= type.maxLength &&
        (type.check === undefined || type.check(value))
      );
    case 'order':
      return (
        Array.isArray(value) &&
        value.length === type.values.length &&
        new Set(value).size === value.length &&
        value.every((item) => typeof item === 'string' && type.values.includes(item))
      );
    case 'timeZone':
      return typeof value === 'string' && isKnownTimeZone(value);
    case 'macro_binding':
      return isMacroBinding(value);
    case 'names':
      return (
        Array.isArray(value) &&
        value.length <= type.maxItems &&
        new Set(value).size === value.length &&
        value.every((name) => typeof name === 'string' && MACRO_NAME.test(name))
      );
  }
}

/**
 * The valid settings of one storage layer. Unknown keys, values that no longer pass validation and
 * keys that do not belong to the scope are dropped, so the default or the farm value applies.
 */
export function readSettings(
  stored: Record<string, unknown>,
  scope: SettingScope,
): Partial<Settings> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (isSettingKey(key) && SETTINGS[key].scopes.includes(scope) && isValidSetting(key, value)) {
      result[key] = value;
    }
  }
  return result as Partial<Settings>;
}

/**
 * Each setting from the person's or the kiosk's own value, else the farm value, else the default. A
 * kiosk is a user, so its own values sit in the same layer; the routes that write them keep a person
 * from holding kiosk settings and a kiosk from holding a person's.
 */
function layered(farm: Partial<Settings>, user: Partial<Settings>): Settings {
  const result: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const scopes = SETTINGS[key].scopes;
    const own = scopes.includes('user') || scopes.includes('kiosk') ? user[key] : undefined;
    result[key] = own ?? farm[key] ?? SETTINGS[key].default;
  }
  return result as unknown as Settings;
}

/** A shortest and a longest time, which a change may not leave with the shortest above the longest. */
type Range = readonly [min: 'clearMinS', max: 'clearMaxS'];
const CLEARING_RANGE: Range = ['clearMinS', 'clearMaxS'];

function rangeInverted(
  farm: Partial<Settings>,
  user: Partial<Settings>,
  [min, max]: Range,
): boolean {
  const settings = layered(farm, user);
  return settings[min] > settings[max];
}

/** Moves the end of an inverted range that the person does not hold, so the range holds again. */
function fitRange(settings: Settings, user: Partial<Settings>, [min, max]: Range): void {
  if (settings[min] <= settings[max]) return;
  const ownMax = user[max] !== undefined && user[min] === undefined;
  if (ownMax) settings[min] = settings[max];
  else settings[max] = settings[min];
}

/**
 * Whether these layers leave the shortest clearing time above the longest. A change that does so is
 * refused, for the farm with the farm layer alone and for a person with their overrides on top.
 */
export function clearingRangeInverted(farm: Partial<Settings>, user: Partial<Settings>): boolean {
  return rangeInverted(farm, user, CLEARING_RANGE);
}

/**
 * What applies to a person: their override, else the farm value, else the default. A farm change
 * may leave a person's own range outside the farm's (their shortest above the farm's longest, say);
 * their own value then stands and the other end of the range moves to it. When neither end comes
 * from the person, the shortest time stands.
 */
export function effectiveSettings(farm: Partial<Settings>, user: Partial<Settings>): Settings {
  const result = layered(farm, user);
  fitRange(result, user, CLEARING_RANGE);
  return result;
}

/**
 * The own values of a printer's model, its profile and the printer itself, for the settings they may
 * override (ADR 0013).
 */
export interface PrinterOverrides {
  /** The values of the printer's location; left out where the caller does not know the location. */
  location?: Partial<PrinterSettings>;
  model: Partial<PrinterSettings>;
  profile: Partial<PrinterSettings>;
  printer: Partial<PrinterSettings>;
}

/** No override at either level: the farm value applies. */
export const NO_OVERRIDES: PrinterOverrides = { model: {}, profile: {}, printer: {} };

/**
 * What a context reaches (ADR 0013): the id of each thing a setting is looked up for. A printer
 * leads to its place, location, profile and model; the caller fills in what it knows.
 */
export interface SettingContext {
  location?: string;
  place?: string;
  printer?: string;
  model?: string;
  profile?: string;
  order?: string;
  /** A queue leads to its location, a printer's own queue to the printer's. */
  queue?: string;
  user?: string;
  /** A kiosk's user id; a kiosk holds its own values in the place a person holds theirs. */
  kiosk?: string;
}

/** Stored values by level, then by target id. The farm's values sit under `FARM_TARGET`. */
export type SettingValues = Partial<Record<SettingScope, Record<string, Partial<Settings>>>>;

/** The target id of the farm's values in `SettingValues`; the farm is one thing. */
export const FARM_TARGET = 'farm';

/**
 * Every level from the most specific to the farm. A setting's chain is the part of this order its
 * scopes name; the chains of ADR 0013 never mix the levels whose order they would disagree on.
 */
const SPECIFICITY: readonly SettingScope[] = [
  'kiosk',
  'user',
  'order',
  'printer',
  'profile',
  'model',
  'place',
  'queue',
  'location',
  'farm',
];

/**
 * The value that applies in `context`, and the level it came from (ADR 0013): the definition's
 * levels from the most specific to the farm, skipping a level the context cannot reach; the first
 * level with a value wins, else the definition's default, reported as `farm`.
 */
export function resolveSetting<K extends SettingKey>(
  definition: { key: K; scopes: readonly SettingScope[]; default: Settings[K] },
  values: SettingValues,
  context: SettingContext,
): { value: Settings[K]; from: SettingScope } {
  for (const level of SPECIFICITY) {
    if (!definition.scopes.includes(level)) continue;
    const target = level === 'farm' ? FARM_TARGET : context[level];
    if (target === undefined) continue;
    const value = values[level]?.[target]?.[definition.key];
    if (value !== undefined) return { value: value as Settings[K], from: level };
  }
  return { value: definition.default, from: 'farm' };
}

/** A value that applies in a context, and the level it came from, as `resolveSetting` gives it. */
export type ResolvedSettings<K extends SettingKey> = {
  [P in K]: { value: Settings[P]; from: SettingScope };
};

/**
 * What `resolveSetting` gives for each of `keys` in `context`, from one walk over the levels: the
 * levels the context reaches are looked up once, then each key takes the first of them its scopes
 * name that holds a value, else its default, reported as `farm`.
 */
export function resolveSettings<K extends SettingKey>(
  keys: readonly K[],
  values: SettingValues,
  context: SettingContext,
): ResolvedSettings<K> {
  const reached: { level: SettingScope; stored: Partial<Settings> }[] = [];
  for (const level of SPECIFICITY) {
    const target = level === 'farm' ? FARM_TARGET : context[level];
    if (target === undefined) continue;
    const stored = values[level]?.[target];
    if (stored !== undefined) reached.push({ level, stored });
  }
  const result: Partial<Record<K, { value: unknown; from: SettingScope }>> = {};
  for (const key of keys) {
    const { scopes } = SETTINGS[key];
    const found = reached.find(
      ({ level, stored }) => scopes.includes(level) && stored[key] !== undefined,
    );
    result[key] = found
      ? { value: found.stored[key], from: found.level }
      : { value: SETTINGS[key].default, from: 'farm' };
  }
  return result as ResolvedSettings<K>;
}

/** A setting's definition with its key, as `resolveSetting` takes it. */
export function settingDefinition<K extends SettingKey>(key: K): SettingDefinition<K> & { key: K } {
  return { key, ...SETTINGS[key] };
}

/** A value that applies, and the level it came from; `farm` covers the default. */
export interface ResolvedSetting<T> {
  value: T;
  from: 'farm' | 'location' | 'model' | 'profile' | 'printer';
}

export type ResolvedPrinterSettings = {
  [K in PrinterSettingKey]: ResolvedSetting<Settings[K]>;
};

/**
 * The printer settings whose scale has a place. The printer's overrides carry no place, so these
 * skip the location too (see `resolvePrinterSettings`); the rest take the location's values.
 */
const PRINTER_KEYS_WITH_PLACE = PRINTER_SETTING_KEYS.filter((key) =>
  SETTINGS[key].scopes.includes('place'),
);
const PRINTER_KEYS_WITH_LOCATION = PRINTER_SETTING_KEYS.filter(
  (key) => !SETTINGS[key].scopes.includes('place'),
);

/**
 * What applies to one printer: its own value, else its profile's, else its model's, else the farm
 * value, else the default. A missing key at a level means "inherit"; a level the setting may not be stored at is
 * skipped. Person overrides play no part here. The location's values count only for a setting
 * whose scale has no place, such as the camera access: the printer's overrides carry no place, so
 * a setting set on a location or a place goes through
 * `resolveSetting` with those levels, as the settings routes do.
 */
export function resolvePrinterSettings(
  farm: Partial<Settings>,
  overrides: PrinterOverrides,
): ResolvedPrinterSettings {
  const values: SettingValues = {
    farm: { [FARM_TARGET]: farm },
    model: { model: overrides.model },
    profile: { profile: overrides.profile },
    printer: { printer: overrides.printer },
    location: { location: overrides.location ?? {} },
  };
  const context = { model: 'model', profile: 'profile', printer: 'printer' };
  return {
    ...resolveSettings(PRINTER_KEYS_WITH_LOCATION, values, { ...context, location: 'location' }),
    ...resolveSettings(PRINTER_KEYS_WITH_PLACE, values, context),
  } as unknown as ResolvedPrinterSettings;
}
