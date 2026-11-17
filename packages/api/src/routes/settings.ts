import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import {
  ATTENTION_GROUPS,
  clearingRangeInverted,
  DISPLAY_STYLES,
  effectiveSettings,
  isSettingKey,
  isValidSetting,
  LANGUAGES,
  type Language,
  PLACES_OPEN,
  RUNOUT_POLICIES,
  SETTINGS,
  type SettingKey,
  type SettingScope,
  type Settings,
  SWAP_STRATEGIES,
  spoolChangeRangeInverted,
  type UserSettingKey,
} from '@plastic-barrel/core';
import type { FastifyInstance } from 'fastify';
import Type from 'typebox';
import { type ErrorCode, fail } from '../errors.ts';
import type { SchedulerModeSwitch } from '../scheduler-mode.ts';
import { ErrorBody } from '../schemas.ts';
import type { SettingsService } from '../settings.ts';

function bounds(key: SettingKey): { minimum: number; maximum: number } {
  const type = SETTINGS[key].type;
  if (type.kind !== 'integer') throw new Error(`${key} is not an integer setting`);
  return { minimum: type.minimum, maximum: type.maximum };
}

function decimalBounds(key: SettingKey): { minimum: number; maximum: number; multipleOf: number } {
  const type = SETTINGS[key].type;
  if (type.kind !== 'decimal') throw new Error(`${key} is not a decimal setting`);
  return { minimum: type.minimum, maximum: type.maximum, multipleOf: type.step };
}

function maxLength(key: SettingKey): number {
  const type = SETTINGS[key].type;
  if (type.kind !== 'text') throw new Error(`${key} is not a text setting`);
  return type.maxLength;
}

interface Field {
  type: 'string' | 'integer' | 'number' | 'array' | 'object';
  enum?: readonly string[];
  [keyword: string]: unknown;
}

function choices(key: SettingKey): readonly string[] {
  const type = SETTINGS[key].type;
  if (type.kind !== 'choice') throw new Error(`${key} is not a choice setting`);
  return type.values;
}

const STYLE_TEXT =
  '`cards` (today’s tiles), `large` (large cards with the full state and the file), `small` ' +
  '(small cards: a name and an icon), `tablePlaces` (a table per place), `table` (one table ' +
  'without places) or `tallTable` (one table with a large picture per printer: what is on the bed, ' +
  'else its photo).';
const PLACES_TEXT =
  'Which places start open: `all`, `first` (the first in the farm’s order) or `none`. One table ' +
  'has no places and ignores it.';
const SORT_TEXT =
  'How the one table is sorted, as a column and a direction (`state:desc`). A person’s own: the ' +
  'farm has no value for it (`personal_setting`), and without one the table is sorted by name.';

/** A macro binding (printer control spec 6.1): a command and its parameter names. */
const MACRO_BINDING = {
  type: 'object',
  properties: {
    command: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' },
    tempParam: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' },
    toolParam: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' },
  },
  required: ['command'],
  additionalProperties: false,
} as const;

const USER_FIELDS = {
  language: { type: 'string', enum: LANGUAGES },
  timeZone: {
    type: 'string',
    minLength: 1,
    maxLength: 64,
    description: 'An IANA time zone name, such as `Europe/Paris` or `UTC`.',
  },
  visitToleranceMin: {
    type: 'integer',
    ...bounds('visitToleranceMin'),
    description: 'How long a visit may wait for more printers to finish, in minutes.',
  },
  visitIntervalMin: {
    type: 'integer',
    ...bounds('visitIntervalMin'),
    description:
      'The shortest time between two visits a person is called for, in minutes; 0 means no limit. It never moves when a person can go.',
  },
  visitIdleAllowance: {
    type: 'integer',
    ...bounds('visitIdleAllowance'),
    description:
      'How many printers may stand idle before anyone is called; a call needs more. 0 calls for every printer. It never moves when a person can go.',
  },
  visitCostMin: {
    type: 'integer',
    ...bounds('visitCostMin'),
    description:
      'How many minutes of printer idle time one visit to the printers is worth to the scheduler: it prefers plates that end together while that costs less idle time than the visits it spares. 0 makes visits free (scheduler spec 18.2).',
  },
  clearMinS: {
    type: 'integer',
    ...bounds('clearMinS'),
    description:
      'The shortest time a person takes to clear one printer, in seconds. A visit can start this much earlier for each of its printers already waiting, so the last print ends while the person clears the others. At most `clearMaxS` (`clearing_range_inverted`).',
  },
  clearMaxS: {
    type: 'integer',
    ...bounds('clearMaxS'),
    description:
      'The longest time a person takes to clear one printer, in seconds. Kept for the scheduler, which will plan starts within a visit with it; nothing uses it yet.',
  },
  notificationGroupS: {
    type: 'integer',
    ...bounds('notificationGroupS'),
    description:
      'How long notifications for one chat or app are collected into one message, in seconds; 0 sends each at once.',
  },
  visitNoticeDelayMin: {
    type: 'integer',
    ...bounds('visitNoticeDelayMin'),
    description:
      'How many minutes after the last visit or print start at a location a chat hears of the next visit there (spec 4.8.10); 0 sends nothing.',
  },
  visitCallGatherMin: {
    type: 'integer',
    ...bounds('visitCallGatherMin'),
    description:
      'How long no other printer of the next visit may become ready after a first group of them before the chats call people, in minutes. For example, with 5, Mittens, Socks and Tiger ready at 10:40 and Luna at 10:50 call at 10:40.',
  },
  visitNextNearMin: {
    type: 'integer',
    ...bounds('visitNextNearMin'),
    description:
      'How soon after a call another printer must become ready for the call to offer "I\'ll go on the next one", in minutes; 0 never offers it.',
  },
  printFinishedInChat: {
    type: 'string',
    enum: choices('printFinishedInChat'),
    description:
      'Whether "print finished" still reaches the person\'s chats on its own (`on`), or only as a line of the visit message (`off`, the default). A person\'s own; the farm has no value.',
  },
  visitLights: {
    type: 'string',
    enum: choices('visitLights'),
    description:
      'Whether the farm lights the printers that wait for a person once someone answers "I\'m going" or begins a visit, and puts each light out two minutes after its printer is done. The value of the person on the way counts, else the farm\'s.',
  },
  shiftEndAskLeadMin: {
    type: 'integer',
    ...bounds('shiftEndAskLeadMin'),
    description:
      'How many minutes before the end of a shift with a flexible end a chat may first ask until when the person stays (shift-end spec 4.2).',
  },
  closedMessages: {
    type: 'string',
    enum: choices('closedMessages'),
    description:
      'What a channel does with messages it already sent when their notification closes: `leave` them, or `mark` the closed lines and remove their buttons.',
  },
  spoolChangeMinS: {
    type: 'integer',
    ...bounds('spoolChangeMinS'),
    description:
      'The shortest time a person takes to change a spool, in seconds. At most `spoolChangeMaxS` (`spool_change_range_inverted`).',
  },
  spoolChangeMaxS: {
    type: 'integer',
    ...bounds('spoolChangeMaxS'),
    description:
      'The longest time a person takes to change a spool, in seconds. Kept for the scheduler, which will plan spool changes with it; nothing uses it yet.',
  },
  displayStyleComputer: {
    type: 'string',
    enum: DISPLAY_STYLES,
    description: `How the farm page shows printers on a wide screen, a computer or a tablet: ${STYLE_TEXT}`,
  },
  displayPlacesComputer: {
    type: 'string',
    enum: PLACES_OPEN,
    description: `${PLACES_TEXT} On a wide screen.`,
  },
  displaySortComputer: {
    type: 'string',
    enum: choices('displaySortComputer'),
    description: `${SORT_TEXT} On a wide screen.`,
  },
  conditionColumns: {
    type: 'string',
    minLength: 1,
    maxLength: maxLength('conditionColumns'),
    description:
      'The columns the person shows in the printer condition table, comma-separated in the table’s order, such as `state,warnings,bed,rejects`. `state` is always among them; each column once. A person’s own; the farm has no value.',
  },
  conditionSort: {
    type: 'string',
    enum: choices('conditionSort'),
    description:
      'How the person sorted the printer condition table, a column and a direction; `state:asc` puts the printers that need attention first. A person’s own.',
  },
  bedMeshView: {
    type: 'string',
    enum: choices('bedMeshView'),
    description:
      'How the person sees a printer’s bed mesh: `2d`, cells with their heights, or `3d`, a ' +
      'surface. A person’s own; the farm has no value.',
  },
  wakeOnFailure: {
    type: 'string',
    enum: choices('wakeOnFailure'),
    description:
      'Whether a stopped or lost print reaches the person’s private chats at once while nobody is ' +
      'on site (`on`), or waits for the next shift (`off`, the default). A person’s own; the farm ' +
      'has no value.',
  },
  displayStylePhone: {
    type: 'string',
    enum: DISPLAY_STYLES,
    description: `How the farm page shows printers on a phone: ${STYLE_TEXT}`,
  },
  displayPlacesPhone: {
    type: 'string',
    enum: PLACES_OPEN,
    description: `${PLACES_TEXT} On a phone.`,
  },
  displaySortPhone: {
    type: 'string',
    enum: choices('displaySortPhone'),
    description: `${SORT_TEXT} On a phone.`,
  },
  attentionGroupOrder: {
    type: 'array',
    items: { type: 'string', enum: [...ATTENTION_GROUPS] },
    minItems: ATTENTION_GROUPS.length,
    maxItems: ATTENTION_GROUPS.length,
    uniqueItems: true,
    description:
      'The order of the “Needs you” groups, top to bottom: every group exactly once. `check` (a check or a Klipper error), `clear` (plates to clear), `load_filament` (paused without filament), `paused` (any other pause), `overrun` (past the estimate).',
  },
  animations: {
    type: 'string',
    enum: choices('animations'),
    description:
      'Whether the logo animates: `on` or `off`. Off, or a system “reduce motion” preference, shows the still logo and stops the other animations.',
  },
  tabBadge: {
    type: 'string',
    enum: choices('tabBadge'),
    description:
      'Whether the browser tab shows a dot on its icon and a word in its title when the farm needs a person: `on` or `off`.',
  },
  walkButtonsComputer: {
    type: 'string',
    enum: choices('walkButtonsComputer'),
    description:
      'Where the walk-through’s previous and next buttons sit on a wide screen: `beside`, `above` or `below` the camera.',
  },
  walkButtonsPhone: {
    type: 'string',
    enum: choices('walkButtonsPhone'),
    description: 'The same on a phone.',
  },
  walkIntervalS: {
    type: 'integer',
    ...bounds('walkIntervalS'),
    description:
      'How long the walk-through’s slideshow stays on each printer, in seconds, 3 to 120.',
  },
  walkLightAhead: {
    type: 'integer',
    ...bounds('walkLightAhead'),
    description:
      'How many printers on each side of the one on the walk-through screen hold a light lease, 0 to 2. It switches nothing while `lightAuto` is off for the person.',
  },
  lightAuto: {
    type: 'string',
    enum: choices('lightAuto'),
    description:
      'Whether looking at a camera turns its light on by itself: `on` or `off`. A person’s own value beats the printer’s, so one person can have it on where the printer has it off, and the other way round.',
  },
  lightIdleMin: {
    type: 'integer',
    ...bounds('lightIdleMin'),
    description:
      'How many minutes a viewer may sit without using the page before its claim on the light ends, so the light can go off; 0 means never. A person’s own value beats the printer’s.',
  },
} satisfies Record<UserSettingKey, Field>;
const FARM_FIELDS = {
  ...USER_FIELDS,
  hostTemperatureLimitC: {
    type: 'integer',
    ...bounds('hostTemperatureLimitC'),
    description:
      "A printer's host board counts as overheating from this temperature, in °C (`printer_warning`).",
  },
  mcuTemperatureLimitC: {
    type: 'integer',
    ...bounds('mcuTemperatureLimitC'),
    description:
      "A printer's MCU board counts as overheating from this temperature, in °C (`printer_warning`).",
  },
  visitCallTurnMin: {
    type: 'integer',
    ...bounds('visitCallTurnMin'),
    description:
      "How long the first people a visit calls have to answer before everyone else on site is called, in minutes. The farm's only.",
  },
  onMyWayTimeoutMin: {
    type: 'integer',
    ...bounds('onMyWayTimeoutMin'),
    description:
      'How long a person who said they are on their way (`POST /api/visit/on-my-way`) has to record a visit before everyone is reminded again, in minutes.',
  },
  deliveryLogDays: {
    type: 'integer',
    ...bounds('deliveryLogDays'),
    description:
      'How many days the record of what channels sent and what people pressed in them is kept (`GET /api/channel-record`); a daily job removes what is older. Notifications are not removed.',
  },
  configBackupIntervalH: {
    type: 'integer',
    ...bounds('configBackupIntervalH'),
    description:
      "How often each connected printer's configuration files are backed up, in hours. A printer is also backed up whenever it connects.",
  },
  configBackupKeepVersions: {
    type: 'integer',
    ...bounds('configBackupKeepVersions'),
    description:
      'How many versions of each configuration file the backups keep; the next backup deletes older ones.',
  },
  fileBackendImage: {
    type: 'string',
    enum: choices('fileBackendImage'),
    description:
      'Where new pictures are stored: `disk` or `database`. It applies to new files only; files already stored stay where they are.',
  },
  fileBackendConfig: {
    type: 'string',
    enum: choices('fileBackendConfig'),
    description:
      'Where new configuration backups are stored: `disk` or `database`. It applies to new files only; files already stored stay where they are.',
  },
  fileReserveMiB: {
    type: 'integer',
    ...bounds('fileReserveMiB'),
    description:
      'The free space to keep on the disk, in MiB. An upload is refused when the disk would have less free space than this afterwards, so the database and logs never run out of room.',
  },
  coolingMin: {
    type: 'integer',
    ...bounds('coolingMin'),
    description:
      'How long a plate cools after a print ends before it is ready to clear, in minutes; 0 means no cooling. The next visit and its reminders count a printer as ready once it has cooled (`coolingUntil` on the printer).',
  },
  offlineNotifyMin: {
    type: 'integer',
    ...bounds('offlineNotifyMin'),
    description:
      'How long a printer must stay unreachable before it is reported offline, in minutes; 0 reports it at once. A printer that comes back sooner is reported neither offline nor online.',
  },
  linkLossIdleS: {
    type: 'integer',
    ...bounds('linkLossIdleS'),
    description:
      'The longest loss of the link after which an idle printer needs no check, in seconds; 0 asks for a check after every loss. It holds only when nothing changed on the printer meanwhile: the same job state and file, and a host that did not restart. For example, with 120 a printer on a weak wireless network that drops for 90 seconds comes back without a check.',
  },
  linkLossPrintingMin: {
    type: 'integer',
    ...bounds('linkLossPrintingMin'),
    description:
      'The longest loss of the link after which a printer found printing or paused is taken as it is, in minutes; 0 asks for a check after every loss. For example, with 10 a printer that drops for 8 minutes in the middle of a print and comes back still printing needs no check; one that comes back after 12 minutes does.',
  },
  leftOnWarnMin: {
    type: 'integer',
    ...bounds('leftOnWarnMin'),
    description:
      'How long a printer with no print running or paused may keep a heater or its stepper motors on before it is reported left on, in minutes; 0 turns the check off. The manager only reports it; it switches nothing off.',
  },
  visitNozzleHeat: {
    type: 'string',
    enum: choices('visitNozzleHeat'),
    description:
      "Whether the farm heats the nozzle of a print paused for a runout, a jam or a filament change for the person on the way, to the print's temperature, and sets back the target it found if they do not come. Off by default: it heats a printer from afar.",
  },
  pausedHotNozzle: {
    type: 'string',
    enum: choices('pausedHotNozzle'),
    description:
      'What the farm does when a print has been paused longer than `leftOnWarnMin` with a nozzle still hot while nobody is on site: `warn` the dispatchers, or `off`. The farm never lowers the temperature itself.',
  },
  bedCheck: {
    type: 'string',
    enum: choices('bedCheck'),
    description:
      'Whether the bed level check is on: `on` or `off`. The other bed level settings apply only while it is on.',
  },
  bedAutoMeasure: {
    type: 'string',
    enum: choices('bedAutoMeasure'),
    description:
      'Whether the farm measures a bed by itself when a measurement is due: `on` or `off`. It has no effect while the bed level check is off.',
  },
  bedLimitMm: {
    type: 'number',
    ...decimalBounds('bedLimitMm'),
    description:
      'The controlled limit L: the largest deviation of the bed that a controlled measurement allows, in mm, in steps of 0.01. Example: with 0.5, a bed that deviates by 0.67 mm opens a warning on Mittens.',
  },
  bedQuickLimitMm: {
    type: 'number',
    ...decimalBounds('bedQuickLimitMm'),
    description:
      'The limit for a quick mesh from a print, in mm, in steps of 0.01; 0 means unset, which is twice the controlled limit. A quick mesh is noisier than a controlled measurement, so its limit is looser.',
  },
  bedIntervalDays: {
    type: 'integer',
    ...bounds('bedIntervalDays'),
    description:
      'How many days a measurement stays current before the next controlled measurement is due.',
  },
  bedForceDays: {
    type: 'integer',
    ...bounds('bedForceDays'),
    description:
      'Forces a controlled measurement when the last one is older than this many days, even if it delays the next plate; 0 is off. It still needs every safety condition.',
  },
  bedTempC: {
    type: 'integer',
    ...bounds('bedTempC'),
    description:
      'The bed temperature of a controlled measurement, in °C; 0 means the temperature of the next plate. Example: if Luna prints a PETG plate next at 80 °C, the bed is measured at 80 °C.',
  },
  bedNoPlateTempC: {
    type: 'integer',
    ...bounds('bedNoPlateTempC'),
    description:
      'The bed temperature of a controlled measurement when no plate is queued for the printer, in °C.',
  },
  bedSoakHeightMm: {
    type: 'integer',
    ...bounds('bedSoakHeightMm'),
    description:
      'The height the head waits at over the centre of the bed while the bed soaks, in mm, so a probe in the head warms as it does when printing.',
  },
  bedSoakMin: {
    type: 'integer',
    ...bounds('bedSoakMin'),
    description:
      'How long the bed soaks at its temperature before it is probed, in minutes; 0 probes as soon as it is hot. A bed that has not settled bends while it is probed.',
  },
  bedNozzleTempC: {
    type: 'integer',
    ...bounds('bedNozzleTempC'),
    description:
      'The nozzle temperature while measuring, in °C; 0 leaves the nozzle cold. Some printers probe with a hot nozzle, such as one with a nozzle-contact sensor.',
  },
  bedCommand: {
    type: 'string',
    minLength: 1,
    maxLength: maxLength('bedCommand'),
    description:
      'The commands of a controlled measurement, one command per line, at most 5 lines. Every line is a named command with `KEY=VALUE` parameters, such as `BED_MESH_CALIBRATE PROFILE=plastic_barrel`; commands that write the configuration or take over the heaters are refused.',
  },
  swapThresholdMin: {
    type: 'integer',
    ...bounds('swapThresholdMin'),
    description:
      'How much idle time, in minutes, a lower-priority plate must save to go ahead of the plate the scheduler would otherwise pick. 1440 turns the saving rule off in practice.',
  },
  swapStrategy: {
    type: 'string',
    enum: [...SWAP_STRATEGIES],
    description:
      'How the scheduler walks down its candidate plates: `step_by_step` (each step down must save the threshold against the current pick), `cheapest_saving` (the cheapest plate that saves it against the top pick) or `priority_only` (no saving rule, pure priority).',
  },
  reservationMinSavingMin: {
    type: 'integer',
    ...bounds('reservationMinSavingMin'),
    description:
      'How many minutes a new choice must save to replace a plate already reserved for a printer. A deadline or a change of presence replaces it anyway.',
  },
  runoutPolicy: {
    type: 'string',
    enum: [...RUNOUT_POLICIES],
    description:
      '`product_first`: a wait for a spool swap counts as idle time like any other. `spool_timing_first`: a plate that would run out with nobody there to swap the spool is a last resort.',
  },
  blockMarginPct: {
    type: 'integer',
    ...bounds('blockMarginPct'),
    description:
      'The share of a plate’s duration, in percent, that must end before a print block starts, plus its overrun. The larger of this and `blockMarginMin` applies.',
  },
  blockMarginMin: {
    type: 'integer',
    ...bounds('blockMarginMin'),
    description:
      'The shortest margin, in minutes, that a plate must end before a print block starts, plus its overrun.',
  },
  blockedPrintsCall: {
    type: 'string',
    enum: choices('blockedPrintsCall'),
    description:
      'Whether a print that finishes on a blocked printer counts toward calling people to clear plates: `on` or `off`.',
  },
  deadlineWarningLeadH: {
    type: 'integer',
    ...bounds('deadlineWarningLeadH'),
    description:
      'How many hours before a forecast miss the owner is warned. An order may have its own value.',
  },
  deadlineMarginPct: {
    type: 'integer',
    ...bounds('deadlineMarginPct'),
    description:
      'How much of the work left an order must finish ahead of its deadline, in percent, before it counts as on time. An order may have its own value.',
  },
  preheatMin: {
    type: 'integer',
    ...bounds('preheatMin'),
    description:
      'How many minutes the bed takes to heat for a print. A conservative value the printer is guaranteed to stay within, never less.',
  },
  startMeshMin: {
    type: 'integer',
    ...bounds('startMeshMin'),
    description:
      'How many minutes the printer’s own bed mesh at the start of a print takes, which the slicer’s estimate leaves out. Added to every plate’s duration. A conservative value the printer is guaranteed to stay within, never less.',
  },
  homeWhileHeating: {
    type: 'string',
    enum: choices('homeWhileHeating'),
    description:
      'Whether a start homes the printer (`G28`) while its bed heats: `on` or `off`. Only for a printer whose start G-code skips a homing that is done already. A homing that fails ends the start and the printer needs a check. Set on a printer model, a printer profile or a printer; the farm has no value (`printer_only_setting`).',
  },
  startCost: {
    type: 'integer',
    ...bounds('startCost'),
    description:
      'Units of its power source’s capacity a printer holds while its bed heats; a big printer may take 2. A model, a profile or a printer may have its own value.',
  },
  dropInMin: {
    type: 'integer',
    ...bounds('dropInMin'),
    description: 'How many minutes a drop-in lasts when the person does not say.',
  },
  shiftEndWaitMin: {
    type: 'integer',
    ...bounds('shiftEndWaitMin'),
    description:
      'How many minutes the printers whose plate depends on until when a person stays wait for the answer once a chat asked; 0 does not wait (shift-end spec 5.1).',
  },
  fullSpoolG: {
    type: 'integer',
    ...bounds('fullSpoolG'),
    description:
      'The weight in grams assumed for a new spool after a swap, when Spoolman does not say.',
  },
  runoutIdleMaxMin: {
    type: 'integer',
    ...bounds('runoutIdleMaxMin'),
    description:
      'The longest time, in minutes, a printer may stand idle after a spool runs out and still get advice about the runout.',
  },
  lightOnDelayS: {
    type: 'integer',
    ...bounds('lightOnDelayS'),
    description:
      'How long to wait after switching a camera light on before the camera takes its picture, in seconds, so the picture is not dark. A light may carry its own value.',
  },
  lightOffGraceS: {
    type: 'integer',
    ...bounds('lightOffGraceS'),
    description:
      'How long a camera light stays on after the last viewer left, in seconds, so a person who comes back at once finds it still on. A light may carry its own value.',
  },
  lightControl: {
    type: 'string',
    enum: choices('lightControl'),
    description:
      'Who is in charge of a camera light: `together` (the manager turns on a light it finds off and off again afterwards, but leaves one the printer turned on), `manager` (the manager owns the light, so it is off after the last viewer) or `enforced` (the manager owns it and corrects it every 30 seconds). A light may carry its own value.',
  },
  lightBrightnessPct: {
    type: 'integer',
    ...bounds('lightBrightnessPct'),
    description:
      'How bright a camera light shines when the manager turns it on, in percent. A light that cannot dim ignores it. A light may carry its own value.',
  },
  lightColour: {
    type: 'string',
    maxLength: maxLength('lightColour'),
    description:
      'The colour a camera light shines in when the manager turns it on, as `#rrggbb`; `#ffffff` is white. A light that has one colour ignores it. A light may carry its own value.',
  },
  cameraAccess: {
    type: 'string',
    enum: choices('cameraAccess'),
    description:
      'How a browser loads a printer’s camera pictures (spec 4.9.6): `server` through the manager, so a browser that cannot reach the printers still sees them, or `direct` from the printer’s own addresses. Set for the farm, a location, a model, a profile or a printer.',
  },
  colourMatchDeltaE: {
    type: 'number',
    ...decimalBounds('colourMatchDeltaE'),
    description:
      "How far a filament's colour may be from a hex value in a colour rule of the kind 'close to a colour', as a CIEDE2000 difference, in steps of 0.5. 1 is barely visible; 10 is a clearly different shade. An order may have its own value.",
  },
  stockFeature: {
    type: 'string',
    enum: choices('stockFeature'),
    description:
      'Whether the farm keeps stock of spare parts: `on` or `off`. Off hides stock, makes orders print every part new and refuses writes to stock; the stored stock stays and counts again when it is on.',
  },
  printBlocksFeature: {
    type: 'string',
    enum: choices('printBlocksFeature'),
    description:
      'Whether print blocks hold anything back: `on` or `off`. Off makes the farm ignore every block (no blocked printers, no stretches, no warnings) and the web app hide them; the stored blocks stay and work again when it is on.',
  },
  spoolAutoArchive: {
    type: 'string',
    enum: choices('spoolAutoArchive'),
    description:
      'Whether the farm archives a spool in Spoolman by itself (`on`) when the spool history records it leaving a printer and Spoolman says 0 g or less is left on it. A spool still on another printer or tool, or taken to another printer, is left alone. `off` by default.',
  },
  schedulerMode: {
    type: 'string',
    enum: choices('schedulerMode'),
    description:
      'What the scheduler does with its decisions. `off` (the default) decides nothing. `shadow` decides on the farm’s data, keeps its reservations and records each printer’s decision when it changes (`GET /api/scheduler/decision-log`), but never heats, uploads, starts a print or notifies anyone. `on` does as `shadow` and also hands each reservation whose pre-heat time has come to a dispatch job, which uploads the plate, heats the bed and starts the print on a printer in auto mode; only a person sets it.',
  },
  plateAutoVersion: {
    type: 'string',
    enum: choices('plateAutoVersion'),
    description:
      'Whether a re-sliced file from a slicer endpoint that matches a known plate becomes its next version without a person: `on` or `off`, by default `off`. It does when its object names, slots, filament profiles and feeds match the newest version; the maps and tags are copied.',
  },
  plateNameModel: {
    type: 'string',
    enum: choices('plateNameModel'),
    description: 'Whether proposed plate names carry the printer model: `on` or `off`.',
  },
  plateNameProfile: {
    type: 'string',
    enum: choices('plateNameProfile'),
    description: 'Whether proposed plate names carry the printer profile: `on` or `off`.',
  },
  plateNameNozzle: {
    type: 'string',
    enum: choices('plateNameNozzle'),
    description: 'Whether proposed plate names carry the nozzle diameter: `on` or `off`.',
  },
  plateNameNozzleType: {
    type: 'string',
    enum: choices('plateNameNozzleType'),
    description: 'Whether proposed plate names carry the nozzle type: `on` or `off`.',
  },
  plateNameFilament: {
    type: 'string',
    enum: choices('plateNameFilament'),
    description: 'Whether proposed plate names carry the filament type: `on` or `off`.',
  },
  filesAutoDistribute: {
    type: 'string',
    enum: choices('filesAutoDistribute'),
    description:
      'Whether a new plate version goes to every working printer of its profile by itself, as if someone pressed "Distribute to printers": `on` or `off`.',
  },
  printerPathTemplate: {
    type: 'string',
    maxLength: maxLength('printerPathTemplate'),
    description:
      'Where a version’s file goes under the printer’s `gcodes` root, without `.gcode`, which the manager adds. Tokens: `{plate}`, `{version}`, `{profile}`, `{customer}`, `{product}`, `{material}` (joined with `+`) and `{date}` (`YYYY-MM-DD`); `/` makes folders. A template that gives an empty path or names another token is refused (`invalid_setting`).',
  },
  printerFileNamesUtf8: {
    type: 'string',
    enum: choices('printerFileNamesUtf8'),
    description:
      'Whether the printer takes UTF-8 in file names: `on` or `off`. Off makes the manager transliterate to ASCII the paths and the service file names it puts there. Set on a printer model, a printer profile or a printer; the farm has no value (`printer_only_setting`).',
  },
  printerPathPrefix: {
    type: 'string',
    maxLength: maxLength('printerPathPrefix'),
    description:
      'Folders in front of every path the template gives, under the printer’s `gcodes` root, such as `farm/`; empty puts files straight under the root. No leading `/`, no `..`, no empty folder, no backslash. A model, a profile or a printer may have its own value.',
  },
  printerKeepFreeMiB: {
    type: 'integer',
    ...bounds('printerKeepFreeMiB'),
    description:
      'Free space the manager keeps on a printer by deleting old files, in MiB. The larger of this and `printerKeepFreePct` counts; with both 0 the manager deletes nothing. Before an upload it makes room for the file and this space together, and every 10 minutes it checks again. It never deletes a file that prints, is paused or is about to print, a reserved or queued plate’s file, a service file or a file used in the last 24 hours. Every deletion is a `file_deleted` entry in the printer’s log.',
  },
  printerKeepFreePct: {
    type: 'integer',
    ...bounds('printerKeepFreePct'),
    description:
      'Free space the manager keeps on a printer, as a share of its storage in percent; see `printerKeepFreeMiB`.',
  },
  printerDeleteOthersFiles: {
    type: 'string',
    enum: choices('printerDeleteOthersFiles'),
    description:
      'Whether keeping space free may also delete print files the manager did not put there or that changed since: `on` or `off`. Off deletes only the manager’s own uploads.',
  },
  sharedFolderName: {
    type: 'string',
    maxLength: maxLength('sharedFolderName'),
    description:
      'What `{customer}` and `{product}` become when a plate belongs to several customers or products, or to none.',
  },
  oneOffKeepDays: {
    type: 'integer',
    ...bounds('oneOffKeepDays'),
    description:
      'Days a one-off file stays after its last run ended, or after it arrived when it never printed; 0 keeps it until a person deletes it. A file with an open run stays.',
  },
  oneOffFolderName: {
    type: 'string',
    maxLength: maxLength('oneOffFolderName'),
    description: 'The folder a one-off print goes to under the printer’s `gcodes` root.',
  },
  printerUploadConcurrency: {
    type: 'integer',
    ...bounds('printerUploadConcurrency'),
    description: 'How many files go to printers at the same time.',
  },
  gcodeMaxMiB: {
    type: 'integer',
    ...bounds('gcodeMaxMiB'),
    description:
      'The largest gcode file the manager accepts, in MiB. A larger upload is refused before its body is read.',
  },
  projectMaxMiB: {
    type: 'integer',
    ...bounds('projectMaxMiB'),
    description:
      'The largest slicer project 3MF the manager keeps with a plate version, in MiB. A larger one is refused before its body is read.',
  },
  fileBackendGcode: {
    type: 'string',
    enum: choices('fileBackendGcode'),
    description:
      'Where new gcode files are stored: `disk` or `database`. It applies to new files only; files already stored stay where they are.',
  },
  gcodeCompress: {
    type: 'string',
    enum: choices('gcodeCompress'),
    description:
      'Whether new gcode files are stored compressed. It applies to new files only; `POST /api/files/repack` brings stored files in line.',
  },
  gcodeCompressLevel: {
    type: 'integer',
    ...bounds('gcodeCompressLevel'),
    description: 'The zstd level of new gcode files, from 1 to 19.',
  },
  serviceFileCleared: {
    type: 'string',
    enum: choices('serviceFileCleared'),
    description:
      'Whether the printer gets the service file "Cleared", which tells the manager its plate was cleared: `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceFileAllRejected: {
    type: 'string',
    enum: choices('serviceFileAllRejected'),
    description:
      'Whether the printer gets the service file "Cleared, all rejected": `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceFileSomeRejected: {
    type: 'string',
    enum: choices('serviceFileSomeRejected'),
    description:
      'Whether the printer gets the service file "Cleared, some rejected": `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceFileRepeat: {
    type: 'string',
    enum: choices('serviceFileRepeat'),
    description:
      'Whether the printer gets the service file "Cleared, repeat", which clears the plate and prints the same again: `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  repeatStopsOnShortSpool: {
    type: 'string',
    enum: choices('repeatStopsOnShortSpool'),
    description:
      'Whether a repeat stops when the spool may run short, that is when what is left on it is less than the plate needs: `on` or `off`. With `off` the repeat starts anyway: 40 g left for a plate of 55 g prints, and the person changes the spool when it runs out. Every other reason still stops a repeat. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceFileSpoolReplaced: {
    type: 'string',
    enum: choices('serviceFileSpoolReplaced'),
    description:
      'Whether the printer gets the service file "Spool replaced": `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceFileRepair: {
    type: 'string',
    enum: choices('serviceFileRepair'),
    description:
      'Whether the printer gets the service file "Repair", which puts the printer out of service; it comes back only from the app: `on` or `off`. On unless switched off. A model, a profile or a printer may have its own value.',
  },
  serviceThumbnails: {
    type: 'string',
    maxLength: maxLength('serviceThumbnails'),
    description:
      'The thumbnails a service file carries, in Orca’s form: items of `WxH/FORMAT` separated by commas, each side from 1 to 1024 pixels, such as `32x32/PNG,300x300/PNG`. A format the manager cannot write is drawn as PNG of the same size. A model, a profile or a printer may have its own value.',
  },
  serviceThumbnailStyle: {
    type: 'string',
    enum: choices('serviceThumbnailStyle'),
    description:
      'How a service file’s thumbnail is drawn: `coloured` in the action’s colours or `dark`. A model, a profile or a printer may have its own value.',
  },
  kioskSessionDays: {
    type: 'integer',
    ...bounds('kioskSessionDays'),
    description:
      'How many days a kiosk screen stays signed in without contact, 1 to 365. Every request from the screen starts the count again. Set for the farm and for each kiosk, never by a person (`kiosk_setting`).',
  },
  kioskSize: {
    type: 'string',
    enum: choices('kioskSize'),
    description:
      'How large a kiosk draws, in per cent: `100`, `125` or `150`. Set for the farm and for each kiosk.',
  },
  kioskDisplayStyle: {
    type: 'string',
    enum: choices('kioskDisplayStyle'),
    description: `How a kiosk shows printers. ${STYLE_TEXT} Set for the farm and for each kiosk.`,
  },
  kioskDisplayPlaces: {
    type: 'string',
    enum: choices('kioskDisplayPlaces'),
    description: `${PLACES_TEXT} On a kiosk; set for the farm and for each kiosk.`,
  },
  kioskBackToOverviewMin: {
    type: 'integer',
    ...bounds('kioskBackToOverviewMin'),
    description:
      'Minutes without a touch before a kiosk goes back to the overview and closes any dialog, 0 to 60; 0 means never. Set for the farm and for each kiosk.',
  },
  kioskScreenSaverMin: {
    type: 'integer',
    ...bounds('kioskScreenSaverMin'),
    description:
      'Minutes without a touch before a touch-screen kiosk shows its screen saver, 0 to 120; 0 means never. Set for the farm and for each kiosk.',
  },
  kioskKeepAwake: {
    type: 'string',
    enum: choices('kioskKeepAwake'),
    description:
      'Whether a kiosk keeps the screen on while its page is visible: `on` or `off`. Browsers allow it only over HTTPS. Set for the farm and for each kiosk.',
  },
  publicUrl: {
    type: 'string',
    maxLength: maxLength('publicUrl'),
    description:
      'The address people open the farm at, such as `https://farm.catfarm.example` or `https://catfarm.example/farm`: `http` or `https`, a host, an optional path, no trailing slash, query or fragment; empty while unknown. Sign-in with Google and Google Chat stay off while it is empty, since Google needs the addresses made from it.',
  },
  googleClientId: {
    type: 'string',
    maxLength: maxLength('googleClientId'),
    description:
      'The OAuth client ID of the farm’s Google Cloud project, such as `1234-abc.apps.googleusercontent.com`; empty while sign-in with Google is not set up. The client secret is set apart (`PUT /api/settings/google/client-secret`).',
  },
  googleNewUsers: {
    type: 'string',
    enum: choices('googleNewUsers'),
    description:
      'Whether a Google account linked to no farm user gets a new user on its first sign-in: `on` or `off`. Only an account whose address Google verified and whose Workspace domain is one of `googleDomains` qualifies; the new user has no roles until an admin gives one.',
  },
  googleDomains: {
    type: 'string',
    maxLength: maxLength('googleDomains'),
    description:
      'The Workspace domains whose accounts may get a new user when `googleNewUsers` is `on`, lower case and separated by commas without spaces, such as `catfarm.example,kittens.example`.',
  },
  loadFilamentMacro: {
    ...MACRO_BINDING,
    description:
      'The macro that loads filament (printer control spec 6.1). Without one the printer’s own `LOAD_FILAMENT` runs when it has it. `command` is a macro name; `tempParam` names its temperature parameter and `toolParam` its tool parameter, when it takes them. Null means none is set here.',
  },
  unloadFilamentMacro: {
    ...MACRO_BINDING,
    description:
      'The macro that unloads filament. Without one the printer’s own `UNLOAD_FILAMENT` runs when it has it. `command` is a macro name; `tempParam` names its temperature parameter and `toolParam` its tool parameter, when it takes them. Null means none is set here.',
  },
  levelMacro: {
    ...MACRO_BINDING,
    description:
      'The macro that levels the gantry. Without one the printer’s `Z_TILT_ADJUST` or `QUAD_GANTRY_LEVEL` runs, whichever it lists. `command` is a macro name; `tempParam` names its temperature parameter and `toolParam` its tool parameter, when it takes them. Null means none is set here.',
  },
  bedMeshMacro: {
    ...MACRO_BINDING,
    description:
      'The macro that probes a bed mesh. Without one `BED_MESH_CALIBRATE` runs on a printer with a bed mesh. `command` is a macro name; `tempParam` names its temperature parameter and `toolParam` its tool parameter, when it takes them. Null means none is set here.',
  },
  screwsTiltMacro: {
    ...MACRO_BINDING,
    description:
      'The macro that measures the bed screws (bed screws 2.4), run without parameters: the farm heats the bed and homes first. Without one `SCREWS_TILT_CALCULATE` runs on a printer with `[screws_tilt_adjust]`. The result is read from Klipper’s `screws_tilt_adjust` object either way. Null means none is set here.',
  },
  screwsToleranceMm: {
    type: 'number',
    ...decimalBounds('screwsToleranceMm'),
    description:
      'How close a screw’s probed height must be to the base screw’s to count as level, in mm, in steps of 0.01 (bed screws 5.1). Example: with 0.05, a screw 0.07 mm above the base is shown with its turn; 0.05 mm is about 6 minutes of a turn on an M3 screw.',
  },
  coldPullMacro: {
    ...MACRO_BINDING,
    description:
      'The macro of a cold pull. Without one a person is led through the farm’s steps: heat to `coldPullHotC`, push, cool to `coldPullColdC`, pull. `command` is a macro name; `tempParam` names its temperature parameter and `toolParam` its tool parameter, when it takes them. Null means none is set here.',
  },
  allowedMacros: {
    type: 'array',
    items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' },
    maxItems: 100,
    uniqueItems: true,
    description:
      'The macros a person with `printers.macros` may run from the farm, by name, without parameters (printer control spec 7.1). A lower level replaces the whole list; empty offers none. Names starting with `_` and macros with their own buttons (`PRINT_START`, `PAUSE`, `SAVE_CONFIG` and the like) are never offered.',
  },
  coldPullHotC: {
    type: 'integer',
    ...bounds('coldPullHotC'),
    description: 'The nozzle temperature a cold pull pushes the filament through at, in °C.',
  },
  coldPullColdC: {
    type: 'integer',
    ...bounds('coldPullColdC'),
    description: 'The nozzle temperature a cold pull pulls the filament out at, in °C.',
  },
  manualReminderMin: {
    type: 'integer',
    ...bounds('manualReminderMin'),
    description:
      'How long a printer the farm switched to manual because a person acted on it may sit without a job and without another action before the farm reminds that person to return it to auto, in minutes; 0 turns the reminder off. For example, with 30 a person who homed Tiger at 14:10 and walked away is asked at 14:40.',
  },
} satisfies Record<SettingKey, Field>;
/** The same fields looked up by a key that is only known at run time. */
const FIELDS: Record<SettingKey, Field> = FARM_FIELDS;

/**
 * The JSON schema of a field. A decimal keeps no range or step here: floating point makes
 * `multipleOf` refuse good values such as 0.07, and a range in the schema would answer
 * `invalid_request` where a bad value is `invalid_setting`. `isValidSetting` checks both, so the
 * range moves into the description.
 */
function schemaOf(definition: Field): Field {
  if (definition.type !== 'number') return definition;
  const { minimum, maximum, multipleOf, ...rest } = definition;
  return {
    ...rest,
    description: `${definition.description} From ${minimum} to ${maximum}, in steps of ${multipleOf}.`,
  };
}

function field<K extends SettingKey>(key: K) {
  const { enum: values, ...rest } = schemaOf(FIELDS[key]);
  // A macro binding's value is null while none is set.
  if (rest.type === 'object')
    return Type.Unsafe<Settings[K]>({ ...rest, type: ['object', 'null'] });
  return Type.Unsafe<Settings[K]>(values === undefined ? rest : { ...rest, enum: [...values] });
}

/**
 * A field that also takes null. `type: [x, 'null']` rather than anyOf: Fastify coerces types, and
 * an anyOf would turn null into 0 for a number, or 0 into null. Null therefore reaches the handler,
 * which clears an override or refuses it for a farm value.
 */
function nullable<K extends SettingKey>(key: K, extra = '') {
  const { enum: values, ...rest } = schemaOf(FIELDS[key]);
  return Type.Optional(
    Type.Unsafe<Settings[K] | null>({
      ...rest,
      ...(extra === '' ? {} : { description: `${rest.description} ${extra}` }),
      type: [rest.type, 'null'],
      ...(values === undefined ? {} : { enum: [...values, null] }),
    }),
  );
}

/** What a setting is, in one sentence: the one place the override routes read it from. */
export function settingDescription(key: SettingKey): string {
  return String(FIELDS[key].description);
}

/** The type of a setting's value in an answer: no range, since the stored value passed it already. */
export function settingValueSchema(key: SettingKey, description: string) {
  const { type, enum: values, properties, items } = FIELDS[key];
  return Type.Unsafe<Settings[SettingKey]>({
    type: type === 'object' ? ['object', 'null'] : type,
    ...(properties === undefined ? {} : { properties }),
    ...(items === undefined ? {} : { items }),
    description,
    ...(values === undefined ? {} : { enum: [...values] }),
  });
}

/** The type of a model's or printer's own value in a change: a value sets it, null clears it. */
export function settingChangeSchema(key: SettingKey) {
  return nullable(key, 'Null clears the override, so the next level up applies.');
}

const AllSettings = Type.Object({
  language: field('language'),
  timeZone: field('timeZone'),
  visitToleranceMin: field('visitToleranceMin'),
  visitIntervalMin: field('visitIntervalMin'),
  visitIdleAllowance: field('visitIdleAllowance'),
  visitCostMin: field('visitCostMin'),
  clearMinS: field('clearMinS'),
  clearMaxS: field('clearMaxS'),
  spoolChangeMinS: field('spoolChangeMinS'),
  spoolChangeMaxS: field('spoolChangeMaxS'),
  notificationGroupS: field('notificationGroupS'),
  closedMessages: field('closedMessages'),
  hostTemperatureLimitC: field('hostTemperatureLimitC'),
  mcuTemperatureLimitC: field('mcuTemperatureLimitC'),
  onMyWayTimeoutMin: field('onMyWayTimeoutMin'),
  deliveryLogDays: field('deliveryLogDays'),
  visitNoticeDelayMin: field('visitNoticeDelayMin'),
  visitCallGatherMin: field('visitCallGatherMin'),
  visitNextNearMin: field('visitNextNearMin'),
  visitCallTurnMin: field('visitCallTurnMin'),
  printFinishedInChat: field('printFinishedInChat'),
  visitLights: field('visitLights'),
  shiftEndAskLeadMin: field('shiftEndAskLeadMin'),
  configBackupIntervalH: field('configBackupIntervalH'),
  configBackupKeepVersions: field('configBackupKeepVersions'),
  fileBackendImage: field('fileBackendImage'),
  fileBackendConfig: field('fileBackendConfig'),
  fileReserveMiB: field('fileReserveMiB'),
  coolingMin: field('coolingMin'),
  offlineNotifyMin: field('offlineNotifyMin'),
  linkLossIdleS: field('linkLossIdleS'),
  linkLossPrintingMin: field('linkLossPrintingMin'),
  leftOnWarnMin: field('leftOnWarnMin'),
  pausedHotNozzle: field('pausedHotNozzle'),
  visitNozzleHeat: field('visitNozzleHeat'),
  bedCheck: field('bedCheck'),
  bedAutoMeasure: field('bedAutoMeasure'),
  bedLimitMm: field('bedLimitMm'),
  bedQuickLimitMm: field('bedQuickLimitMm'),
  bedIntervalDays: field('bedIntervalDays'),
  bedForceDays: field('bedForceDays'),
  bedTempC: field('bedTempC'),
  bedNoPlateTempC: field('bedNoPlateTempC'),
  bedSoakHeightMm: field('bedSoakHeightMm'),
  bedSoakMin: field('bedSoakMin'),
  bedNozzleTempC: field('bedNozzleTempC'),
  bedCommand: field('bedCommand'),
  swapThresholdMin: field('swapThresholdMin'),
  swapStrategy: field('swapStrategy'),
  reservationMinSavingMin: field('reservationMinSavingMin'),
  runoutPolicy: field('runoutPolicy'),
  blockMarginPct: field('blockMarginPct'),
  blockMarginMin: field('blockMarginMin'),
  blockedPrintsCall: field('blockedPrintsCall'),
  deadlineWarningLeadH: field('deadlineWarningLeadH'),
  deadlineMarginPct: field('deadlineMarginPct'),
  preheatMin: field('preheatMin'),
  startMeshMin: field('startMeshMin'),
  homeWhileHeating: field('homeWhileHeating'),
  startCost: field('startCost'),
  dropInMin: field('dropInMin'),
  shiftEndWaitMin: field('shiftEndWaitMin'),
  fullSpoolG: field('fullSpoolG'),
  runoutIdleMaxMin: field('runoutIdleMaxMin'),
  displayStyleComputer: field('displayStyleComputer'),
  displayPlacesComputer: field('displayPlacesComputer'),
  displaySortComputer: field('displaySortComputer'),
  displayStylePhone: field('displayStylePhone'),
  displayPlacesPhone: field('displayPlacesPhone'),
  displaySortPhone: field('displaySortPhone'),
  bedMeshView: field('bedMeshView'),
  wakeOnFailure: field('wakeOnFailure'),
  conditionColumns: field('conditionColumns'),
  conditionSort: field('conditionSort'),
  attentionGroupOrder: field('attentionGroupOrder'),
  animations: field('animations'),
  tabBadge: field('tabBadge'),
  walkButtonsComputer: field('walkButtonsComputer'),
  walkButtonsPhone: field('walkButtonsPhone'),
  walkIntervalS: field('walkIntervalS'),
  walkLightAhead: field('walkLightAhead'),
  lightAuto: field('lightAuto'),
  lightIdleMin: field('lightIdleMin'),
  lightOnDelayS: field('lightOnDelayS'),
  lightOffGraceS: field('lightOffGraceS'),
  lightControl: field('lightControl'),
  lightBrightnessPct: field('lightBrightnessPct'),
  lightColour: field('lightColour'),
  cameraAccess: field('cameraAccess'),
  colourMatchDeltaE: field('colourMatchDeltaE'),
  stockFeature: field('stockFeature'),
  printBlocksFeature: field('printBlocksFeature'),
  spoolAutoArchive: field('spoolAutoArchive'),
  schedulerMode: field('schedulerMode'),
  plateAutoVersion: field('plateAutoVersion'),
  plateNameModel: field('plateNameModel'),
  plateNameProfile: field('plateNameProfile'),
  plateNameNozzle: field('plateNameNozzle'),
  plateNameNozzleType: field('plateNameNozzleType'),
  plateNameFilament: field('plateNameFilament'),
  filesAutoDistribute: field('filesAutoDistribute'),
  printerPathTemplate: field('printerPathTemplate'),
  printerFileNamesUtf8: field('printerFileNamesUtf8'),
  printerPathPrefix: field('printerPathPrefix'),
  printerKeepFreeMiB: field('printerKeepFreeMiB'),
  printerKeepFreePct: field('printerKeepFreePct'),
  printerDeleteOthersFiles: field('printerDeleteOthersFiles'),
  sharedFolderName: field('sharedFolderName'),
  oneOffKeepDays: field('oneOffKeepDays'),
  oneOffFolderName: field('oneOffFolderName'),
  printerUploadConcurrency: field('printerUploadConcurrency'),
  gcodeMaxMiB: field('gcodeMaxMiB'),
  projectMaxMiB: field('projectMaxMiB'),
  fileBackendGcode: field('fileBackendGcode'),
  gcodeCompress: field('gcodeCompress'),
  gcodeCompressLevel: field('gcodeCompressLevel'),
  serviceFileCleared: field('serviceFileCleared'),
  serviceFileAllRejected: field('serviceFileAllRejected'),
  serviceFileSomeRejected: field('serviceFileSomeRejected'),
  serviceFileRepeat: field('serviceFileRepeat'),
  repeatStopsOnShortSpool: field('repeatStopsOnShortSpool'),
  serviceFileSpoolReplaced: field('serviceFileSpoolReplaced'),
  serviceFileRepair: field('serviceFileRepair'),
  serviceThumbnails: field('serviceThumbnails'),
  serviceThumbnailStyle: field('serviceThumbnailStyle'),
  loadFilamentMacro: field('loadFilamentMacro'),
  unloadFilamentMacro: field('unloadFilamentMacro'),
  levelMacro: field('levelMacro'),
  bedMeshMacro: field('bedMeshMacro'),
  screwsTiltMacro: field('screwsTiltMacro'),
  screwsToleranceMm: field('screwsToleranceMm'),
  coldPullMacro: field('coldPullMacro'),
  allowedMacros: field('allowedMacros'),
  coldPullHotC: field('coldPullHotC'),
  coldPullColdC: field('coldPullColdC'),
  manualReminderMin: field('manualReminderMin'),
  kioskSessionDays: field('kioskSessionDays'),
  kioskSize: field('kioskSize'),
  kioskDisplayStyle: field('kioskDisplayStyle'),
  kioskDisplayPlaces: field('kioskDisplayPlaces'),
  kioskBackToOverviewMin: field('kioskBackToOverviewMin'),
  kioskScreenSaverMin: field('kioskScreenSaverMin'),
  kioskKeepAwake: field('kioskKeepAwake'),
  publicUrl: field('publicUrl'),
  googleClientId: field('googleClientId'),
  googleNewUsers: field('googleNewUsers'),
  googleDomains: field('googleDomains'),
});
/**
 * Settings a person cannot override: the farm's, a printer model's and a printer's, and the
 * scheduler's settings that belong to the farm, the equipment or an order.
 */
const FARM_ONLY = [
  'hostTemperatureLimitC',
  'mcuTemperatureLimitC',
  'onMyWayTimeoutMin',
  'visitCallTurnMin',
  'deliveryLogDays',
  'configBackupIntervalH',
  'configBackupKeepVersions',
  'fileBackendImage',
  'fileBackendConfig',
  'fileReserveMiB',
  'coolingMin',
  'offlineNotifyMin',
  'linkLossIdleS',
  'linkLossPrintingMin',
  'leftOnWarnMin',
  'pausedHotNozzle',
  'visitNozzleHeat',
  'bedCheck',
  'bedAutoMeasure',
  'bedLimitMm',
  'bedQuickLimitMm',
  'bedIntervalDays',
  'bedForceDays',
  'bedTempC',
  'bedNoPlateTempC',
  'bedSoakHeightMm',
  'bedSoakMin',
  'bedNozzleTempC',
  'bedCommand',
  'swapThresholdMin',
  'swapStrategy',
  'reservationMinSavingMin',
  'runoutPolicy',
  'blockMarginPct',
  'blockMarginMin',
  'blockedPrintsCall',
  'deadlineWarningLeadH',
  'deadlineMarginPct',
  'preheatMin',
  'startMeshMin',
  'homeWhileHeating',
  'startCost',
  'dropInMin',
  'shiftEndWaitMin',
  'fullSpoolG',
  'runoutIdleMaxMin',
  'lightOnDelayS',
  'lightOffGraceS',
  'lightControl',
  'lightBrightnessPct',
  'lightColour',
  'colourMatchDeltaE',
  'stockFeature',
  'printBlocksFeature',
  'spoolAutoArchive',
  'schedulerMode',
  'plateAutoVersion',
  'plateNameModel',
  'plateNameProfile',
  'plateNameNozzle',
  'plateNameNozzleType',
  'plateNameFilament',
  'filesAutoDistribute',
  'printerPathTemplate',
  'printerFileNamesUtf8',
  'printerPathPrefix',
  'printerKeepFreeMiB',
  'printerKeepFreePct',
  'printerDeleteOthersFiles',
  'sharedFolderName',
  'oneOffKeepDays',
  'oneOffFolderName',
  'printerUploadConcurrency',
  'gcodeMaxMiB',
  'projectMaxMiB',
  'fileBackendGcode',
  'gcodeCompress',
  'gcodeCompressLevel',
  'serviceFileCleared',
  'serviceFileAllRejected',
  'serviceFileSomeRejected',
  'serviceFileRepeat',
  'repeatStopsOnShortSpool',
  'serviceFileSpoolReplaced',
  'serviceFileRepair',
  'serviceThumbnails',
  'serviceThumbnailStyle',
  'loadFilamentMacro',
  'unloadFilamentMacro',
  'levelMacro',
  'bedMeshMacro',
  'screwsTiltMacro',
  'screwsToleranceMm',
  'coldPullMacro',
  'allowedMacros',
  'coldPullHotC',
  'coldPullColdC',
  'manualReminderMin',
  'publicUrl',
  'googleClientId',
  'googleNewUsers',
  'googleDomains',
] as const satisfies readonly SettingKey[];
/** Settings only a person has; the farm has no value for them. */
const PERSONAL = [
  'displaySortComputer',
  'displaySortPhone',
  'bedMeshView',
  'wakeOnFailure',
  'printFinishedInChat',
  'conditionColumns',
  'conditionSort',
] as const satisfies readonly SettingKey[];
/** Settings only a printer model, a profile or a printer has; the farm has no value for them. */
const PRINTER_ONLY = [
  'printerFileNamesUtf8',
  'homeWhileHeating',
] as const satisfies readonly SettingKey[];
/** Settings the farm layer has no value for. */
const NOT_FARM = [...PERSONAL, ...PRINTER_ONLY] as const;
const FarmSettings = Type.Omit(AllSettings, NOT_FARM);
const Overrides = Type.Partial(Type.Omit(AllSettings, FARM_ONLY));
const SettingsBody = Type.Object({
  farm: FarmSettings,
  mine: Overrides,
  effective: AllSettings,
});

const AllChanges = Type.Object({
  language: nullable('language'),
  timeZone: nullable('timeZone'),
  visitToleranceMin: nullable('visitToleranceMin'),
  visitIntervalMin: nullable('visitIntervalMin'),
  visitIdleAllowance: nullable('visitIdleAllowance'),
  visitCostMin: nullable('visitCostMin'),
  clearMinS: nullable('clearMinS'),
  clearMaxS: nullable('clearMaxS'),
  spoolChangeMinS: nullable('spoolChangeMinS'),
  spoolChangeMaxS: nullable('spoolChangeMaxS'),
  notificationGroupS: nullable('notificationGroupS'),
  closedMessages: nullable('closedMessages'),
  hostTemperatureLimitC: nullable('hostTemperatureLimitC'),
  mcuTemperatureLimitC: nullable('mcuTemperatureLimitC'),
  onMyWayTimeoutMin: nullable('onMyWayTimeoutMin'),
  deliveryLogDays: nullable('deliveryLogDays'),
  visitNoticeDelayMin: nullable('visitNoticeDelayMin'),
  visitCallGatherMin: nullable('visitCallGatherMin'),
  visitNextNearMin: nullable('visitNextNearMin'),
  visitCallTurnMin: nullable('visitCallTurnMin'),
  printFinishedInChat: nullable('printFinishedInChat'),
  visitLights: nullable('visitLights'),
  shiftEndAskLeadMin: nullable('shiftEndAskLeadMin'),
  configBackupIntervalH: nullable('configBackupIntervalH'),
  configBackupKeepVersions: nullable('configBackupKeepVersions'),
  fileBackendImage: nullable('fileBackendImage'),
  fileBackendConfig: nullable('fileBackendConfig'),
  fileReserveMiB: nullable('fileReserveMiB'),
  coolingMin: nullable('coolingMin'),
  offlineNotifyMin: nullable('offlineNotifyMin'),
  linkLossIdleS: nullable('linkLossIdleS'),
  linkLossPrintingMin: nullable('linkLossPrintingMin'),
  leftOnWarnMin: nullable('leftOnWarnMin'),
  pausedHotNozzle: nullable('pausedHotNozzle'),
  visitNozzleHeat: nullable('visitNozzleHeat'),
  bedCheck: nullable('bedCheck'),
  bedAutoMeasure: nullable('bedAutoMeasure'),
  bedLimitMm: nullable('bedLimitMm'),
  bedQuickLimitMm: nullable('bedQuickLimitMm'),
  bedIntervalDays: nullable('bedIntervalDays'),
  bedForceDays: nullable('bedForceDays'),
  bedTempC: nullable('bedTempC'),
  bedNoPlateTempC: nullable('bedNoPlateTempC'),
  bedSoakHeightMm: nullable('bedSoakHeightMm'),
  bedSoakMin: nullable('bedSoakMin'),
  bedNozzleTempC: nullable('bedNozzleTempC'),
  bedCommand: nullable('bedCommand'),
  swapThresholdMin: nullable('swapThresholdMin'),
  swapStrategy: nullable('swapStrategy'),
  reservationMinSavingMin: nullable('reservationMinSavingMin'),
  runoutPolicy: nullable('runoutPolicy'),
  blockMarginPct: nullable('blockMarginPct'),
  blockMarginMin: nullable('blockMarginMin'),
  blockedPrintsCall: nullable('blockedPrintsCall'),
  deadlineWarningLeadH: nullable('deadlineWarningLeadH'),
  deadlineMarginPct: nullable('deadlineMarginPct'),
  preheatMin: nullable('preheatMin'),
  startMeshMin: nullable('startMeshMin'),
  homeWhileHeating: nullable('homeWhileHeating'),
  startCost: nullable('startCost'),
  dropInMin: nullable('dropInMin'),
  shiftEndWaitMin: nullable('shiftEndWaitMin'),
  fullSpoolG: nullable('fullSpoolG'),
  runoutIdleMaxMin: nullable('runoutIdleMaxMin'),
  displayStyleComputer: nullable('displayStyleComputer'),
  displayPlacesComputer: nullable('displayPlacesComputer'),
  displaySortComputer: nullable('displaySortComputer'),
  displayStylePhone: nullable('displayStylePhone'),
  displayPlacesPhone: nullable('displayPlacesPhone'),
  displaySortPhone: nullable('displaySortPhone'),
  bedMeshView: nullable('bedMeshView'),
  wakeOnFailure: nullable('wakeOnFailure'),
  conditionColumns: nullable('conditionColumns'),
  conditionSort: nullable('conditionSort'),
  attentionGroupOrder: nullable('attentionGroupOrder'),
  animations: nullable('animations'),
  tabBadge: nullable('tabBadge'),
  walkButtonsComputer: nullable('walkButtonsComputer'),
  walkButtonsPhone: nullable('walkButtonsPhone'),
  walkIntervalS: nullable('walkIntervalS'),
  walkLightAhead: nullable('walkLightAhead'),
  lightAuto: nullable('lightAuto'),
  lightIdleMin: nullable('lightIdleMin'),
  lightOnDelayS: nullable('lightOnDelayS'),
  lightOffGraceS: nullable('lightOffGraceS'),
  lightControl: nullable('lightControl'),
  lightBrightnessPct: nullable('lightBrightnessPct'),
  lightColour: nullable('lightColour'),
  colourMatchDeltaE: nullable('colourMatchDeltaE'),
  stockFeature: nullable('stockFeature'),
  printBlocksFeature: nullable('printBlocksFeature'),
  spoolAutoArchive: nullable('spoolAutoArchive'),
  schedulerMode: nullable('schedulerMode'),
  plateAutoVersion: nullable('plateAutoVersion'),
  plateNameModel: nullable('plateNameModel'),
  plateNameProfile: nullable('plateNameProfile'),
  plateNameNozzle: nullable('plateNameNozzle'),
  plateNameNozzleType: nullable('plateNameNozzleType'),
  plateNameFilament: nullable('plateNameFilament'),
  filesAutoDistribute: nullable('filesAutoDistribute'),
  printerPathTemplate: nullable('printerPathTemplate'),
  printerFileNamesUtf8: nullable('printerFileNamesUtf8'),
  printerPathPrefix: nullable('printerPathPrefix'),
  printerKeepFreeMiB: nullable('printerKeepFreeMiB'),
  printerKeepFreePct: nullable('printerKeepFreePct'),
  printerDeleteOthersFiles: nullable('printerDeleteOthersFiles'),
  sharedFolderName: nullable('sharedFolderName'),
  oneOffKeepDays: nullable('oneOffKeepDays'),
  oneOffFolderName: nullable('oneOffFolderName'),
  printerUploadConcurrency: nullable('printerUploadConcurrency'),
  gcodeMaxMiB: nullable('gcodeMaxMiB'),
  projectMaxMiB: nullable('projectMaxMiB'),
  fileBackendGcode: nullable('fileBackendGcode'),
  gcodeCompress: nullable('gcodeCompress'),
  gcodeCompressLevel: nullable('gcodeCompressLevel'),
  serviceFileCleared: nullable('serviceFileCleared'),
  serviceFileAllRejected: nullable('serviceFileAllRejected'),
  serviceFileSomeRejected: nullable('serviceFileSomeRejected'),
  serviceFileRepeat: nullable('serviceFileRepeat'),
  repeatStopsOnShortSpool: nullable('repeatStopsOnShortSpool'),
  serviceFileSpoolReplaced: nullable('serviceFileSpoolReplaced'),
  serviceFileRepair: nullable('serviceFileRepair'),
  serviceThumbnails: nullable('serviceThumbnails'),
  serviceThumbnailStyle: nullable('serviceThumbnailStyle'),
  loadFilamentMacro: nullable('loadFilamentMacro'),
  unloadFilamentMacro: nullable('unloadFilamentMacro'),
  levelMacro: nullable('levelMacro'),
  bedMeshMacro: nullable('bedMeshMacro'),
  screwsTiltMacro: nullable('screwsTiltMacro'),
  screwsToleranceMm: nullable('screwsToleranceMm'),
  coldPullMacro: nullable('coldPullMacro'),
  allowedMacros: nullable('allowedMacros'),
  coldPullHotC: nullable('coldPullHotC'),
  coldPullColdC: nullable('coldPullColdC'),
  manualReminderMin: nullable('manualReminderMin'),
  kioskSessionDays: nullable('kioskSessionDays'),
  kioskSize: nullable('kioskSize'),
  kioskDisplayStyle: nullable('kioskDisplayStyle'),
  kioskDisplayPlaces: nullable('kioskDisplayPlaces'),
  kioskBackToOverviewMin: nullable('kioskBackToOverviewMin'),
  kioskScreenSaverMin: nullable('kioskScreenSaverMin'),
  kioskKeepAwake: nullable('kioskKeepAwake'),
  publicUrl: nullable('publicUrl'),
  googleClientId: nullable('googleClientId'),
  googleNewUsers: nullable('googleNewUsers'),
  googleDomains: nullable('googleDomains'),
});
const FarmChanges = Type.Omit(AllChanges, NOT_FARM);
const OverrideChanges = Type.Omit(AllChanges, FARM_ONLY);

/** The farm layer as the API shows it: every setting the farm has, a default where none is stored. */
function farmValues(farm: Partial<Settings>) {
  const values: Partial<Settings> = effectiveSettings(farm, {});
  for (const key of NOT_FARM) delete values[key];
  return values as Omit<Settings, (typeof NOT_FARM)[number]>;
}

/**
 * Why a body cannot be stored, or null when it can. The schema checks types and bounds; this also
 * refuses unknown keys (Fastify would drop them silently), keys of another scope and values the
 * schema cannot express, such as an unknown time zone.
 */
function problem(
  body: Record<string, unknown>,
  scope: SettingScope,
): { error: string; code: ErrorCode } | null {
  for (const [key, value] of Object.entries(body)) {
    if (!isSettingKey(key)) return fail('unknown_setting', `Unknown setting ${key}`);
    if (!SETTINGS[key].scopes.includes(scope)) {
      if (scope === 'user' && SETTINGS[key].scopes.includes('kiosk')) {
        return fail(
          'kiosk_setting',
          `${key} is set for the farm and for each kiosk, not by a person`,
        );
      }
      if (scope !== 'farm')
        return fail('farm_only_setting', `${key} is set for the whole farm only`);
      return SETTINGS[key].scopes.includes('user')
        ? fail('personal_setting', `${key} is each person’s own; the farm has no value for it`)
        : fail(
            'printer_only_setting',
            `${key} is set on a printer model, a printer profile or a printer; the farm has no value for it`,
          );
    }
    if (value === null && scope === 'user') continue;
    if (!isValidSetting(key, value)) return fail('invalid_setting', `Invalid value for ${key}`);
  }
  return null;
}

/** Whether the body sets or clears either end of the clearing time range. */
function touchesClearingRange(body: Record<string, unknown>): boolean {
  return 'clearMinS' in body || 'clearMaxS' in body;
}

/** Whether the body sets or clears either end of the spool change time range. */
function touchesSpoolChangeRange(body: Record<string, unknown>): boolean {
  return 'spoolChangeMinS' in body || 'spoolChangeMaxS' in body;
}

/** A layer with the body applied: a value replaces the stored one, null removes it. */
function withChanges(stored: Partial<Settings>, body: Record<string, unknown>): Partial<Settings> {
  const result: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(body)) {
    if (value === null) delete result[key];
    else result[key] = value;
  }
  return result as Partial<Settings>;
}

const INVERTED = fail(
  'clearing_range_inverted',
  'The shortest clearing time (clearMinS) would be longer than the longest (clearMaxS)',
);
const SPOOL_CHANGE_INVERTED = fail(
  'spool_change_range_inverted',
  'The shortest spool change time (spoolChangeMinS) would be longer than the longest (spoolChangeMaxS)',
);

/**
 * Settings with a farm default and a personal override (spec 9.4a, ADR 0011). Every answer carries
 * the farm values, the caller's overrides and the effective values, so clients never merge layers.
 */
export function settingsRoutes(
  app: FastifyInstance,
  deps: {
    settings: SettingsService;
    /** Records and announces a change of `schedulerMode` (scheduler switch spec 9.3). */
    schedulerMode?: Pick<SchedulerModeSwitch, 'mode' | 'changed'>;
  },
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const tags = ['settings'];

  async function answer(userId: string) {
    const farm = await deps.settings.farm();
    const mine = await deps.settings.mine(userId);
    return { farm: farmValues(farm), mine, effective: effectiveSettings(farm, mine) };
  }

  api.get(
    '/api/settings',
    {
      config: { permission: 'authenticated', kiosk: true },
      schema: {
        tags,
        description:
          'The farm values, your own overrides and what applies to you. An API token reads its ' +
          'owner’s settings.',
        response: { 200: SettingsBody },
      },
    },
    async (request) => answer(request.principal?.userId ?? ''),
  );

  api.get(
    '/api/settings/language',
    {
      config: { permission: null },
      schema: {
        tags,
        description:
          'The farm language, without sign-in, so a sign-in page can speak it before anyone is ' +
          'known. Only this one value: every other setting needs sign-in.',
        response: {
          200: Type.Object({
            language: Type.Unsafe<Language>({ type: 'string', enum: [...LANGUAGES] }),
          }),
        },
      },
    },
    async () => ({ language: effectiveSettings(await deps.settings.farm(), {}).language }),
  );

  api.put(
    '/api/settings/farm',
    {
      config: { permission: 'settings.manage' },
      schema: {
        tags,
        description:
          'Changes farm values. Keys left out keep their value; a farm value cannot be cleared, ' +
          'so null is refused, and so is a setting that only a person holds (`personal_setting`) or only a printer model, profile or printer holds (`printer_only_setting`). A change of `clearMinS` or `clearMaxS` that leaves the shortest ' +
          'clearing time above the longest is refused (`clearing_range_inverted`); a change of ' +
          '`spoolChangeMinS` or `spoolChangeMaxS` does the same for spool changes ' +
          '(`spool_change_range_inverted`). A person whose own value it inverts keeps theirs, and ' +
          'the other end moves to it in their effective settings.',
        body: FarmChanges,
        response: { 200: SettingsBody, 400: ErrorBody },
      },
    },
    async (request, reply) => {
      const refused = problem(request.body, 'farm');
      if (refused !== null) return reply.code(400).send(refused);
      if (
        touchesClearingRange(request.body) &&
        clearingRangeInverted(withChanges(await deps.settings.farm(), request.body), {})
      ) {
        return reply.code(400).send(INVERTED);
      }
      if (
        touchesSpoolChangeRange(request.body) &&
        spoolChangeRangeInverted(withChanges(await deps.settings.farm(), request.body), {})
      ) {
        return reply.code(400).send(SPOOL_CHANGE_INVERTED);
      }
      const changes = request.body as Partial<Settings>;
      const modeBefore =
        changes.schedulerMode === undefined || deps.schedulerMode === undefined
          ? null
          : await deps.schedulerMode.mode();
      // problem() refused every null above.
      await deps.settings.setFarm(changes);
      const principal = request.principal;
      if (
        modeBefore !== null &&
        changes.schedulerMode !== undefined &&
        changes.schedulerMode !== modeBefore &&
        principal !== null
      ) {
        await deps.schedulerMode?.changed(modeBefore, changes.schedulerMode, {
          userId: principal.userId,
          username: principal.username,
        });
      }
      return answer(principal?.userId ?? '');
    },
  );

  api.put(
    '/api/settings/mine',
    {
      config: { permission: 'authenticated' },
      schema: {
        tags,
        description:
          'Changes your own overrides. Keys left out keep their value; null clears an override, ' +
          'so the farm value applies again. Farm-only settings are refused, and so is an API ' +
          'token: personal settings change from a signed-in session only. A change of ' +
          '`clearMinS` or `clearMaxS` that leaves your shortest clearing time above your longest, ' +
          'counting the farm values you follow, is refused (`clearing_range_inverted`); the same ' +
          'holds for `spoolChangeMinS` and `spoolChangeMaxS` (`spool_change_range_inverted`).',
        body: OverrideChanges,
        response: { 200: SettingsBody, 400: ErrorBody, 403: ErrorBody },
      },
    },
    async (request, reply) => {
      // A token may be narrow (only printers.view), yet personal settings decide what its owner is
      // told and when; changing them stays with the person in a browser session.
      if (request.principal?.via !== 'session') {
        return reply
          .code(403)
          .send(fail('session_required', 'Change your settings from a signed-in session'));
      }
      const refused = problem(request.body, 'user');
      if (refused !== null) return reply.code(400).send(refused);
      const userId = request.principal?.userId ?? '';
      // Only a change of the person's own range is checked: a farm change may have inverted it
      // since, and that is resolved in their effective settings (spec 9.4a).
      if (
        touchesClearingRange(request.body) &&
        clearingRangeInverted(
          await deps.settings.farm(),
          withChanges(await deps.settings.mine(userId), request.body),
        )
      ) {
        return reply.code(400).send(INVERTED);
      }
      if (
        touchesSpoolChangeRange(request.body) &&
        spoolChangeRangeInverted(
          await deps.settings.farm(),
          withChanges(await deps.settings.mine(userId), request.body),
        )
      ) {
        return reply.code(400).send(SPOOL_CHANGE_INVERTED);
      }
      await deps.settings.setMine(userId, request.body);
      return answer(userId);
    },
  );
}
