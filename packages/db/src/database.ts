import { type ColumnType, type Generated, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

/** A jsonb column: written as a JSON string, read back parsed. */
type Json = ColumnType<unknown, string, string>;
type JsonWithDefault = ColumnType<unknown, string | undefined, string>;
type NullableJson = ColumnType<unknown, string | null | undefined, string | null>;

export interface PrintersTable {
  id: Generated<string>;
  name: string;
  adapter: string;
  base_url: string;
  api_key_encrypted: string | null;
  tags: Generated<string[]>;
  place_id: string | null;
  place_row: number | null;
  place_column: number | null;
  mode: Generated<string>;
  needs_check_reason: string | null;
  ever_connected: Generated<boolean>;
  plate_cleared: Generated<boolean>;
  last_job_state: string | null;
  last_klippy: string | null;
  finished_at: Date | null;
  profile_id: string | null;
  image_id: string | null;
  hidden_temperature_series: Generated<string[]>;
  hidden_cameras: Generated<string[]>;
  created_at: Generated<Date>;
}

export interface PrinterModelsTable {
  id: Generated<string>;
  vendor: string;
  name: string;
  technology: Generated<string>;
  variants: Generated<string[]>;
  bed_polygon: Json;
  bed_exclude: JsonWithDefault;
  max_height: number;
  image_id: string | null;
  source: string | null;
  source_key: string | null;
  source_ref: NullableJson;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PrinterProfilesTable {
  id: Generated<string>;
  model_id: string;
  name: string;
  variant: string | null;
  nozzle_diameters: Generated<number[]>;
  nozzle_type: string | null;
  gcode_flavor: string | null;
  bed_polygon: NullableJson;
  bed_exclude: NullableJson;
  max_height: number | null;
  source: string | null;
  source_key: string | null;
  source_ref: NullableJson;
  created_at: Generated<Date>;
}

export interface FarmSecretsTable {
  key: string;
  value_encrypted: string;
  updated_at: Date;
}

export interface PlacesTable {
  id: Generated<string>;
  name: string;
  kind: string;
  rows: number;
  columns: number;
  sort: Generated<number>;
  created_at: Generated<Date>;
}

export interface UsersTable {
  id: Generated<string>;
  username: string;
  password_hash: string;
  created_at: Generated<Date>;
}

export interface RolesTable {
  name: string;
  permissions: string[];
  /** Display names by language (`Labels` from `@plastic-barrel/core`). */
  labels: JsonWithDefault;
  is_admin: Generated<boolean>;
}

export interface UserRolesTable {
  user_id: string;
  role: string;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  expires_at: Date;
}

export interface ApiTokensTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  token_hash: string;
  permissions: string[];
  created_at: Date;
  last_used_at: Date | null;
}

export interface NotificationsTable {
  id: Generated<string>;
  kind: string;
  printer_id: string | null;
  printer_name: string;
  reason: string | null;
  hold_note: string | null;
  hold_by: string | null;
  hold_ends_at: Date | null;
  bed: unknown;
  created_at: Date;
}

export interface NotificationReadsTable {
  user_id: string;
  notification_id: string;
  read_at: Date;
}

export interface SystemStateTable {
  key: string;
  value: unknown;
}

export interface ChannelLinkCodesTable {
  code_hash: string;
  user_id: string;
  channel: string;
  expires_at: Date;
}

export interface ChannelLinksTable {
  channel: string;
  address: string;
  user_id: string;
  locale: string | null;
  chat_kind: Generated<string>;
  created_at: Date;
}

export interface ChannelBotsTable {
  channel: string;
  username: string;
  reported_by: string;
  reported_at: Date;
  pending_username: string | null;
  pending_reported_by: string | null;
  pending_reported_at: Date | null;
}

export interface FarmSettingsTable {
  key: string;
  value: unknown;
  updated_at: Date;
}

export interface UserSettingsTable {
  user_id: string;
  key: string;
  value: unknown;
}

export interface SettingValuesTable {
  level: 'model' | 'profile' | 'printer';
  target_id: string;
  key: string;
  value: unknown;
  updated_at: Date;
}

export interface PrinterLogTable {
  id: Generated<string>;
  printer_id: string;
  condition: string;
  subject: string | null;
  severity: string;
  message: string | null;
  value: number | null;
  raised_at: Date;
  cleared_at: Date | null;
}

export interface BedMeasurementsTable {
  id: Generated<string>;
  printer_id: string;
  kind: string;
  outcome: string;
  trigger: string | null;
  started_at: Date;
  duration_s: number | null;
  bed_temperature_c: number | null;
  nozzle_temperature_c: number | null;
  points: NullableJson;
  area_min: NullableJson;
  area_max: NullableJson;
  deviation_mm: number | null;
  limit_mm: number | null;
  error: string | null;
}

export interface ClearingHoldsTable {
  id: Generated<string>;
  note: string;
  set_by_id: string | null;
  set_by_name: string;
  started_at: Date;
  ends_at: Date | null;
  ended_at: Date | null;
  ended_by_name: string | null;
}

export interface OnMyWayTable {
  id: Generated<string>;
  user_id: string | null;
  username: string;
  since: Date;
  until: Date;
  ended_at: Date | null;
  end_reason: 'visit' | 'cancelled' | 'timed_out' | 'replaced' | null;
  reminds_again: Generated<boolean>;
}

export interface ConfigVersionsTable {
  id: Generated<number>;
  printer_id: string;
  path: string;
  sha256: string | null;
  size_bytes: number | null;
  modified_at: Date | null;
  taken_at: Date;
}

export interface StoredFilesTable {
  sha256: string;
  backend: 'disk' | 'database';
  /** A `bigint`: `pg` returns it as a string, so the repository converts with `Number`. */
  size_bytes: ColumnType<string, string | number, string | number>;
  media_type: string;
  created_at: Date;
  touched_at: Date;
}

export interface FileUsageTable {
  sha256: string;
  consumer: string;
  ref_id: string;
  role: string;
  created_at: Generated<Date>;
}

export interface StoredFileBytesTable {
  sha256: string;
  bytes: Buffer;
}

export interface Database {
  printers: PrintersTable;
  places: PlacesTable;
  users: UsersTable;
  roles: RolesTable;
  user_roles: UserRolesTable;
  sessions: SessionsTable;
  api_tokens: ApiTokensTable;
  notifications: NotificationsTable;
  notification_reads: NotificationReadsTable;
  system_state: SystemStateTable;
  channel_link_codes: ChannelLinkCodesTable;
  channel_links: ChannelLinksTable;
  channel_bots: ChannelBotsTable;
  farm_settings: FarmSettingsTable;
  user_settings: UserSettingsTable;
  setting_values: SettingValuesTable;
  printer_log: PrinterLogTable;
  bed_measurements: BedMeasurementsTable;
  printer_models: PrinterModelsTable;
  printer_profiles: PrinterProfilesTable;
  farm_secrets: FarmSecretsTable;
  clearing_holds: ClearingHoldsTable;
  on_my_way: OnMyWayTable;
  config_versions: ConfigVersionsTable;
  stored_files: StoredFilesTable;
  file_usage: FileUsageTable;
  stored_file_bytes: StoredFileBytesTable;
}

export function createDatabase(connectionString: string): Kysely<Database> {
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  });
}
