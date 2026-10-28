/** The languages the product ships. There is no Russian translation and there will be none. */
export const LANGUAGES = ['en', 'uk'] as const;
export type Language = (typeof LANGUAGES)[number];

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
   * The longest time a person takes to clear one printer, in seconds. The scheduler will use it to
   * plan starts within a round (spec 4.3.4); nothing reads it yet.
   */
  clearMaxS: number;
  /** How long notifications are collected into one message, in every linked chat. */
  telegramGroupS: number;
  /** A printer's host board counts as overheating from this temperature (spec 4.13). */
  hostTemperatureLimitC: number;
  /** A printer's MCU board counts as overheating from this temperature (spec 4.13). */
  mcuTemperatureLimitC: number;
  /**
   * How long a person who said they are on their way has to record a visit before everyone is
   * reminded again (spec 4.8.6a).
   */
  onMyWayTimeoutMin: number;
  /** How often each printer's configuration files are backed up, in hours (spec 4.15). */
  configBackupIntervalH: number;
  /** How many versions of each configuration file the backups keep (spec 4.15). */
  configBackupKeepVersions: number;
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
}

export type SettingKey = keyof Settings;
/** Where a setting is stored: the farm default, or a person's own override. */
export type SettingScope = 'farm' | 'user';
/** The settings a person may override for themselves. */
export type UserSettingKey =
  | 'language'
  | 'timeZone'
  | 'visitToleranceMin'
  | 'visitIntervalMin'
  | 'visitIdleAllowance'
  | 'clearMinS'
  | 'clearMaxS';
export type UserSettings = Pick<Settings, UserSettingKey>;

export type SettingType =
  | { kind: 'choice'; values: readonly string[] }
  | { kind: 'integer'; minimum: number; maximum: number }
  | { kind: 'timeZone' };

export interface SettingDefinition<K extends SettingKey> {
  type: SettingType;
  /** Used while neither the farm nor the person has a value, so a fresh database needs no setup. */
  default: Settings[K];
  scopes: readonly SettingScope[];
}

const BOTH: readonly SettingScope[] = ['farm', 'user'];

export const SETTINGS: { readonly [K in SettingKey]: SettingDefinition<K> } = {
  language: { type: { kind: 'choice', values: LANGUAGES }, default: 'en', scopes: BOTH },
  timeZone: { type: { kind: 'timeZone' }, default: 'UTC', scopes: BOTH },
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
  clearMaxS: {
    type: { kind: 'integer', minimum: 0, maximum: 1800 },
    default: 90,
    scopes: BOTH,
  },
  telegramGroupS: {
    type: { kind: 'integer', minimum: 0, maximum: 600 },
    default: 30,
    scopes: ['farm'],
  },
  hostTemperatureLimitC: {
    type: { kind: 'integer', minimum: 40, maximum: 120 },
    default: 80,
    scopes: ['farm'],
  },
  mcuTemperatureLimitC: {
    type: { kind: 'integer', minimum: 40, maximum: 150 },
    default: 80,
    scopes: ['farm'],
  },
  onMyWayTimeoutMin: {
    type: { kind: 'integer', minimum: 5, maximum: 240 },
    default: 30,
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
  coolingMin: {
    type: { kind: 'integer', minimum: 0, maximum: 120 },
    default: 0,
    scopes: ['farm'],
  },
  offlineNotifyMin: {
    type: { kind: 'integer', minimum: 0, maximum: 240 },
    default: 5,
    scopes: ['farm'],
  },
};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export const USER_SETTING_KEYS = SETTING_KEYS.filter((key) =>
  SETTINGS[key].scopes.includes('user'),
) as UserSettingKey[];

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
    case 'timeZone':
      return typeof value === 'string' && isKnownTimeZone(value);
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

/** Each setting from the person's override, else the farm value, else the default. */
function layered(farm: Partial<Settings>, user: Partial<Settings>): Settings {
  const result: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const own = SETTINGS[key].scopes.includes('user') ? user[key] : undefined;
    result[key] = own ?? farm[key] ?? SETTINGS[key].default;
  }
  return result as unknown as Settings;
}

/**
 * Whether these layers leave the shortest clearing time above the longest. A change that does so is
 * refused, for the farm with the farm layer alone and for a person with their overrides on top.
 */
export function clearingRangeInverted(farm: Partial<Settings>, user: Partial<Settings>): boolean {
  const settings = layered(farm, user);
  return settings.clearMinS > settings.clearMaxS;
}

/**
 * What applies to a person: their override, else the farm value, else the default. A farm change
 * may leave a person's own clearing time outside the farm's range (their shortest above the farm's
 * longest, say); their own value then stands and the other end of the range moves to it. When neither
 * end comes from the person, the shortest time stands.
 */
export function effectiveSettings(farm: Partial<Settings>, user: Partial<Settings>): Settings {
  const result = layered(farm, user);
  if (result.clearMinS > result.clearMaxS) {
    const ownMax = user.clearMaxS !== undefined && user.clearMinS === undefined;
    if (ownMax) result.clearMinS = result.clearMaxS;
    else result.clearMaxS = result.clearMinS;
  }
  return result;
}
