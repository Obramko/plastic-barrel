import type {
  BuiltinEffect,
  ChangeStep,
  ConditionGroupJson,
  ControlVia,
} from '@plastic-barrel/core';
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
  last_job_file: string | null;
  last_klippy: string | null;
  finished_at: Date | null;
  paused_at: Date | null;
  pause_cause: string | null;
  pause_filename: string | null;
  pause_print_duration_s: number | null;
  manual_by_user_id: string | null;
  manual_by_name: string | null;
  manual_via: string | null;
  manual_action: string | null;
  manual_since: Date | null;
  manual_reminded: Generated<boolean>;
  last_control_at: Date | null;
  restart_after_print_kind: string | null;
  restart_after_print_by_user_id: string | null;
  restart_after_print_by_name: string | null;
  restart_after_print_since: Date | null;
  filament_out: Generated<boolean>;
  filament_out_tool: number | null;
  sensor_tools: Generated<unknown>;
  repair_since: Date | null;
  repair_by_user_id: string | null;
  repair_by_name: string | null;
  repair_via: string | null;
  repair_reasons: Generated<string[]>;
  repair_note: string | null;
  profile_id: string | null;
  image_id: string | null;
  power_source_id: string | null;
  hidden_temperature_series: Generated<string[]>;
  hidden_cameras: Generated<string[]>;
  manual_filament: unknown;
  spoolman_spool_id: string | null;
  untracked_filament: unknown;
  untracked_filament_last: unknown;
  empty_since: Date | null;
  empty_by: string | null;
  empty_sensor_seen: Generated<boolean>;
  files_from_printer_id: string | null;
  archived_at: Date | null;
  archived_from: unknown;
  history_imported_at: Date | null;
  created_at: Generated<Date>;
  own_queues_only: Generated<boolean>;
}

/** What one tool of a printer with tool macros holds (migration 0167). */
export interface PrinterToolsTable {
  printer_id: string;
  tool: number;
  spool_id: string | null;
  reported_spool_id: string | null;
  untracked: unknown;
  untracked_last: unknown;
  empty_since: Date | null;
  empty_by: string | null;
  empty_sensor_seen: Generated<boolean>;
}

/** A job from a printer's own history, read once (migration 0110). */
export interface PrinterJobHistoryTable {
  printer_id: string;
  job_id: string;
  filename: string;
  status: string;
  started_at: Date;
  ended_at: Date | null;
  printed_s: number | null;
  filament_mm: number | null;
  spool_ids: string[] | null;
  imported_at: Date;
}

/** When a printer could not print (migration 0149). */
export interface PrinterDowntimeTable {
  id: Generated<string>;
  printer_id: string;
  kind: 'offline' | 'error' | 'out_of_service';
  started_at: Date;
  ended_at: Date | null;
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
  mode: Generated<'single' | 'copy' | 'mirror'>;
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
  location_id: string;
  power_source_id: Generated<string | null>;
  created_at: Generated<Date>;
}

export interface LocationsTable {
  id: Generated<string>;
  name: string;
  time_zone: string | null;
  is_default: Generated<boolean>;
  sort: Generated<number>;
  last_visit_at: Date | null;
  last_print_start_at: Date | null;
  power_source_id: Generated<string | null>;
  created_at: Generated<Date>;
}

export interface PowerSourcesTable {
  id: Generated<string>;
  location_id: string;
  name: string;
  capacity: number;
  created_at: Generated<Date>;
}

export interface CustomersTable {
  id: Generated<string>;
  name: string;
  archived_at: Date | null;
  created_at: Generated<Date>;
}

export interface PartsTable {
  id: Generated<string>;
  name: string;
  image_id: string | null;
  archived_at: Date | null;
  created_at: Generated<Date>;
}

export interface PartRolesTable {
  id: Generated<string>;
  part_id: string;
  name: Generated<string>;
  position: number;
}

export interface ProductsTable {
  id: Generated<string>;
  name: string;
  customer_id: string | null;
  archived_at: Date | null;
  created_at: Generated<Date>;
}

export interface BomLinesTable {
  product_id: string;
  part_id: string;
  quantity: number;
  margin_kind: 'percent' | 'count' | null;
  margin_value: number | null;
}

export interface ExternalServicesTable {
  id: Generated<string>;
  type: 'spoolman';
  name: string;
  url: string;
  username: string | null;
  created_at: Generated<Date>;
}

export interface NamedColoursTable {
  id: Generated<string>;
  name: string;
  hex: string | null;
  other_names: ColumnType<string[], string[] | undefined, string[]>;
  created_at: Generated<Date>;
  deleted_at: Generated<Date | null>;
}

export interface ColourFilamentsTable {
  filament_id: string;
  named_colour_id: string;
}

export interface FilamentEffectsTable {
  id: Generated<string>;
  builtin: BuiltinEffect | null;
  name: string | null;
  other_names: ColumnType<string[], string[] | undefined, string[]>;
  created_at: Generated<Date>;
  deleted_at: Generated<Date | null>;
}

export interface EffectFilamentsTable {
  filament_id: string;
  /** Null for a filament a person called ordinary. */
  effect_id: string | null;
}

export interface FilamentProfilesTable {
  id: Generated<string>;
  name: string;
  printer_profile_id: string;
  material: string;
  created_at: Generated<Date>;
}

export interface FilamentProfileFilamentsTable {
  profile_id: string;
  filament_id: string;
}

export interface PlatesTable {
  id: Generated<string>;
  name: string;
  printer_profile_id: string;
  required_tags: Generated<string[]>;
  archived_at: Date | null;
  created_at: Generated<Date>;
  service: Generated<boolean>;
  chosen_version_id: Generated<string | null>;
  clears_itself: Generated<boolean>;
}

export interface PlateVersionsTable {
  id: Generated<string>;
  plate_id: string;
  number: number;
  duration_s: number | null;
  bed_temp_c: number | null;
  created_at: Generated<Date>;
  pause_changes: JsonWithDefault;
  repeat: NullableJson;
  files_deleted_at: Generated<Date | null>;
  deleted_at: Generated<Date | null>;
}

export interface PlateVersionPartsTable {
  version_id: string;
  part_id: string;
  count: number;
}

export interface PlateVersionSlotsTable {
  version_id: string;
  slot: number;
  filament_profile_id: string;
  /** numeric: pg returns it as text. */
  grams: string | number;
  feed: Generated<string>;
  nozzle_c: number | null;
  slicer_density: number | null;
}

export interface PlateUploadsTable {
  id: Generated<string>;
  original_name: string;
  source: string;
  sent_by: string | null;
  slicer_endpoint_id: string | null;
  source_printer_id: string | null;
  source_path: string | null;
  sha256: string;
  thumbnail_sha256: string | null;
  print_requested: Generated<boolean>;
  analysis: Json;
  proposal: Json;
  reasons: string[];
  state: Generated<string>;
  version_id: string | null;
  created_at: Generated<Date>;
  decided_at: Date | null;
  decided_by: string | null;
  project_sha256: Generated<string | null>;
  slicer_plate: NullableJson;
}

export interface SlicerPlateLinksTable {
  id: Generated<string>;
  printer_profile_id: string;
  project_name: string;
  plate_key: string;
  plate_id: string | null;
  kind: Generated<'plate' | 'one_off'>;
  one_off_printer_id: Generated<string | null>;
  made_by: string | null;
  made_at: Date;
  updated_at: Date;
}

export interface FillBedsTable {
  id: Generated<string>;
  plate_id: string;
  source_version_id: string | null;
  file_name: string;
  name: string;
  count: number;
  /** `FillObject[]` as JSON. */
  objects: Json;
  made_by: string | null;
  made_at: Date;
  sent_at: Generated<Date | null>;
  project_sha256: Generated<string | null>;
  project_plate: Generated<number | null>;
  project_plates: Generated<number | null>;
}

export interface FillJobsTable {
  id: Generated<string>;
  user_id: string;
  plate_id: string;
  source_version_id: string;
  request: Json;
  results: Json;
  state: 'waiting' | 'running' | 'ended' | 'interrupted' | 'failed';
  problem: string | null;
  queued_at: Date;
  ended_at: Date | null;
}

export interface SlicerEndpointsTable {
  id: Generated<string>;
  printer_profile_id: string;
  user_id: string;
  segment: string;
  key_hash: string;
  created_at: Generated<Date>;
  replaced_at: Date | null;
  last_file_at: Date | null;
}

export interface PrintRunsTable {
  id: Generated<string>;
  printer_id: string | null;
  printer_name: string;
  version_id: string | null;
  source: string;
  started_by: string | null;
  started_via: 'web' | 'bot' | 'printer' | 'slicer' | null;
  upload_id: Generated<string | null>;
  path: string | null;
  job_id: Generated<string | null>;
  state: string;
  outcome: Generated<string | null>;
  reason: Generated<string | null>;
  yields: Json;
  overrides: JsonWithDefault;
  reached_at: JsonWithDefault;
  settled_at: Generated<Date | null>;
  created_at: Date;
  changes_passed: Generated<number>;
  at_change: Generated<boolean>;
  rejects: JsonWithDefault;
  excluded_objects: NullableJson;
  details: Generated<string | null>;
  printed_s: Generated<number | null>;
  nozzle_targets: JsonWithDefault;
  filament_curve: NullableJson;
  runout_check: NullableJson;
  row_id: Generated<string | null>;
  credits_orders: Generated<boolean>;
  reject_reason_id: Generated<string | null>;
  loop_id: Generated<string | null>;
  loop_pass: Generated<number | null>;
  loop_mark_mm: Generated<number | null>;
  loop_mark_s: Generated<number | null>;
}

export interface RejectReasonsTable {
  id: Generated<string>;
  key: Generated<string | null>;
  name: string | null;
  position: number;
  archived_at: Generated<Date | null>;
}

export interface HeaterActionsTable {
  id: Generated<string>;
  printer_id: string | null;
  printer_name: string;
  run_id: string | null;
  heater: string;
  heater_kind: string;
  purpose: string;
  user_id: string | null;
  via: string | null;
  /** numeric: pg returns it as text. */
  found_c: string | number;
  set_c: string | number;
  actual_c: string | number;
  set_at: Date;
  reached_at: Date | null;
  ended_at: Date | null;
  end_reason: string | null;
}

export interface PrintRunAllocationsTable {
  run_id: string;
  position: number;
  order_id: string | null;
  part_id: string;
  count: number;
}

export interface PrintRunSlotsTable {
  run_id: string;
  slot: number;
  spool_id: string | null;
  filament_id: string | null;
  manual: NullableJson;
}

export interface PrintRunSpoolChangesTable {
  run_id: string;
  position: number;
  slot: number;
  at: Date;
  spool_id: string | null;
  filament_id: string | null;
  manual: NullableJson;
}

export interface PrinterFilesTable {
  printer_id: string;
  path: string;
  version_id: string | null;
  sha256: string;
  size_bytes: ColumnType<string, number, number>;
  modified_at: Date;
  uploaded_at: Date;
  origin: Generated<string>;
  service_action: string | null;
  upload_id: Generated<string | null>;
}

export interface DistributionsTable {
  id: Generated<string>;
  plate_id: string;
  version_id: string;
  started_by: string | null;
  created_at: Date;
}

export interface DistributionTargetsTable {
  distribution_id: string;
  printer_id: string;
  state: string;
  attempts: Generated<number>;
  retry_at: Date | null;
  problem: string | null;
  told: Generated<boolean>;
  updated_at: Date;
}

export interface PlateVersionSettingsTable {
  version_id: string;
  settings: NullableJson;
  read_at: Date;
}

export interface PlateVersionProjectsTable {
  version_id: string;
  plate_index: number | null;
  slicer: Json;
  object_settings: Json;
  differences: Json;
  attached_by: string | null;
  attached_at: Date;
}

export interface PlateVersionFilesTable {
  version_id: string;
  role: string;
  sha256: string;
}

export interface PlateVersionObjectsTable {
  version_id: string;
  position: number;
  name: string;
  outline: NullableJson;
  part_id: string | null;
}

export interface PlateVersionRolesTable {
  version_id: string;
  part_id: string;
  role_id: string;
  slot: number;
}

export interface QueuesTable {
  id: Generated<string>;
  location_id: string | null;
  printer_id: string | null;
  preset: 'manual' | 'day' | 'night' | 'rest' | null;
  name: string | null;
  position: number;
  colour: string;
  scheduler_id: Generated<string>;
  /** The tree of conditions as JSON (queue condition groups spec); written as a JSON string. */
  conditions: ColumnType<ConditionGroupJson, string | undefined, string>;
  created_at: Generated<Date>;
}

export interface QueueRowsTable {
  id: Generated<string>;
  queue_id: string;
  order_id: string | null;
  group_no: number;
  position: number;
  created_at: Generated<Date>;
}

export interface QueueRowVariantsTable {
  row_id: string;
  position: number;
  plate_id: string;
}

export interface QueueRowTargetsTable {
  row_id: string;
  part_id: string;
  /** The target of a row outside orders; the cap of a row from an order, null for none. */
  count: number | null;
}

export interface QueueRowColourRulesTable {
  row_id: string;
  part_id: string;
  role_id: string;
  materials: string[] | null;
  mode: 'any' | 'named' | 'hex' | 'filament';
  values: string[];
  /** Null for any effect. */
  effects: ColumnType<string[] | null, string[] | null | undefined, string[] | null>;
}

export interface OrdersTable {
  id: Generated<string>;
  name: string;
  deadline: Date | null;
  customer_id: string | null;
  product_id: string | null;
  part_id: string | null;
  quantity: number;
  state: 'active' | 'paused' | 'done' | 'cancelled';
  paused_at: Date | null;
  created_at: Generated<Date>;
  created_by: string | null;
}

/** A date of an order before its last one. */
export interface OrderDatesTable {
  order_id: string;
  deadline: Date;
  quantity: number;
}

export interface OrderMadePartsTable {
  order_id: string;
  part_id: string;
  count: number;
}

export interface OrderPartsTable {
  order_id: string;
  part_id: string;
  margin_kind: 'percent' | 'count' | null;
  margin_value: number | null;
}

export interface OrderColourRulesTable {
  order_id: string;
  part_id: string;
  role_id: string;
  materials: string[] | null;
  mode: 'any' | 'named' | 'hex' | 'filament';
  values: string[];
  /** Null for any effect. */
  effects: ColumnType<string[] | null, string[] | null | undefined, string[] | null>;
}

export interface UsersTable {
  id: Generated<string>;
  username: string;
  password_hash: string;
  created_at: Generated<Date>;
  /** Set when signing in with an outside account created the user; null once they get a role. */
  awaiting_role_since: Date | null;
  /** When someone blocked the user; null while they are not blocked. */
  blocked_at: Date | null;
  blocked_by_id: string | null;
}

export interface UserIdentitiesTable {
  provider: string;
  subject: string;
  user_id: string;
  email: string;
  domain: string | null;
  created_at: Date;
}

export interface PasswordResetsTable {
  user_id: string;
  token_hash: string;
  created_at: Date;
  expires_at: Date;
}

export interface AiClientConnectionsTable {
  id: Generated<string>;
  user_id: string;
  kind: 'oauth' | 'token';
  name: string;
  client_id: string | null;
  return_host: string | null;
  parts: string[];
  created_at: Date;
  last_used_at: Date | null;
}

export interface AiClientTokensTable {
  hash: string;
  connection_id: string;
  kind: 'access' | 'refresh' | 'static';
  expires_at: Date | null;
  used_at: Date | null;
}

export interface ProposalsTable {
  id: Generated<string>;
  revision: Generated<number>;
  state: 'asking' | 'ready' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'expired';
  action: string;
  mode: 'simple' | 'smart';
  input: Json;
  view: Json;
  outcome: NullableJson;
  user_id: string;
  channel: string;
  address: string;
  language: string;
  created_at: Date;
  changed_at: Date;
  expires_at: Date;
  ran_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  undone_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  remind_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  news_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

export interface PasskeysTable {
  id: Generated<string>;
  user_id: string;
  credential_id: string;
  public_key: Buffer;
  /** bigint, which the driver reads as a string. */
  counter: ColumnType<string, number, number>;
  transports: string[];
  host: string;
  name: string;
  created_at: Date;
  last_used_at: Date | null;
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
  /** Set for a kiosk screen only (kiosk design, section 4). */
  screen_id: string | null;
  screen_name: string | null;
  connected_by: string | null;
  connected_at: Date | null;
  last_seen_at: Date | null;
}

export interface KiosksTable {
  user_id: string;
  name: string;
  kind: 'touch' | 'board';
  shows_all: Generated<boolean>;
  created_at: Date;
}

export interface KioskShowsTable {
  id: Generated<string>;
  kiosk_id: string;
  location_id: string | null;
  place_id: string | null;
  printer_id: string | null;
}

export interface KioskPairingsTable {
  id: Generated<string>;
  kind: 'qr' | 'code';
  code_hash: string;
  secret_hash: string | null;
  kiosk_id: string | null;
  screen_name: string | null;
  approved_by: string | null;
  created_at: Date;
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
  upload: NullableJson;
  block_id: string | null;
  run_id: string | null;
  recipient_ids: string[] | null;
  to_group_chats: Generated<boolean>;
  to_private_chats: Generated<boolean>;
  private_chat_ids: string[] | null;
  location_ids: string[] | null;
  created_at: Date;
  closed_at: Date | null;
  closed_reason: string | null;
  shelf: Generated<string>;
  held: Generated<boolean>;
  deliver_at: Date | null;
  detail: string | null;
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
  notify: Generated<boolean>;
  actor: string | null;
  title: string | null;
  settings: JsonWithDefault;
}

export interface ChannelLinkOffersTable {
  token_hash: string;
  channel: string;
  address: string;
  chat_kind: string;
  title: string | null;
  actor: string | null;
  expires_at: Date;
}

export interface ChannelBotsTable {
  channel: string;
  username: string;
  reported_by: string;
  reported_at: Date;
  pending_username: string | null;
  pending_reported_by: string | null;
  pending_reported_at: Date | null;
  last_event_at: Date | null;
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
  level: 'location' | 'place' | 'printer' | 'model' | 'profile' | 'order' | 'queue';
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
  user_id: string | null;
  via: string | null;
  failed: Generated<boolean>;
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
  announce: Json;
  ended_at: Date | null;
  ended_by_name: string | null;
}

export interface SchedulerModeChangesTable {
  id: Generated<string>;
  from_mode: string;
  to_mode: string;
  changed_by_id: string | null;
  changed_by_name: string;
  at: Date;
  seq: Generated<string>;
}

export interface TeamsTable {
  id: Generated<string>;
  name: string;
  created_at: Generated<Date>;
}

export interface TeamPeopleTable {
  team_id: string;
  user_id: string;
}

/** A part that was merged into another and is gone (merging parts spec 2). */
export interface PartMergesTable {
  old_id: string;
  part_id: string;
  name: string;
  merged_at: Date;
  merged_by: string | null;
}

export interface PausesTable {
  id: Generated<string>;
  target_kind: 'queue' | 'row' | 'part' | 'product';
  target_id: string;
  until: Date | null;
  paused_by_id: string | null;
  paused_by_name: string;
  paused_at: Date;
}

export interface OutsideSchedulersTable {
  id: string;
  name: string;
  token_id: string | null;
  imagines: boolean;
  registered_at: Date;
  last_seen_at: Date | null;
}

export interface PlayerDecisionsTable {
  id: Generated<string>;
  at: Date;
  scheduler: string;
  acted: boolean;
  printer_id: string | null;
  printer_name: string;
  kind: string;
  queue_id: string | null;
  row_id: string | null;
  plate_id: string | null;
  version_id: string | null;
  sentence: string;
  reasons: Json;
  input: Json;
  outcome: string;
  outcome_reason: string | null;
  seq: Generated<string>;
}

export interface ShiftEndQuestionsTable {
  id: Generated<string>;
  user_id: string;
  location_id: string;
  /** A `date` column; read as "YYYY-MM-DD" text. */
  day: ColumnType<string, string, string>;
  shown_at: Date;
  asked_at: Date | null;
  asks: Generated<number>;
  answer: string | null;
  answered_at: Date | null;
  answered_via: string | null;
  answered_until: Date | null;
}

export interface FilamentDensityCorrectionsTable {
  id: Generated<string>;
  spoolman_filament_id: string;
  from_density: number;
  to_density: number;
  corrected_at: Date;
  corrected_by: string;
}

export interface SpoolWeightsTable {
  spool_id: string;
  registered_at: Date | null;
  seen_used_g: number;
  density: number | null;
  printer_id: string | null;
  point_used_g: number;
  real_g: number;
  legs: unknown;
  real_from: unknown;
  point_at: Date;
  not_printed_g: number;
  runout_at: Date | null;
  due_at: Date | null;
  write_from_g: number | null;
  write_to_g: number | null;
}

export interface PrinterSpoolHistoryTable {
  id: Generated<string>;
  printer_id: string;
  tool: number | null;
  spool_id: string | null;
  filament_id: string | null;
  manual_material: string | null;
  manual_colour: string | null;
  untracked: unknown;
  loaded_at: Date;
  loaded_by: string;
  unloaded_at: Date | null;
  unloaded_by: string | null;
}

export interface PushDevicesTable {
  id: Generated<string>;
  user_id: string;
  session_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  name: string;
  created_at: Date;
  last_sent_at: Date | null;
}

export interface FilamentChangesTable {
  printer_id: string;
  tool: number;
  step: ChangeStep;
  failure: string | null;
  attempt: number;
  temp_c: number;
  found_c: number;
  in_pause: boolean;
  from_auto: boolean;
  spool: NullableJson;
  take_from_printer_id: string | null;
  recorded: boolean;
  old_out: boolean;
  sensor_loaded: boolean;
  heat_off: boolean;
  started_at: Date;
  started_by_user_id: string | null;
  started_by_name: string | null;
  started_via: ControlVia;
  acted_at: Date;
}

export interface OnMyWayTable {
  id: Generated<string>;
  location_id: string;
  user_id: string | null;
  username: string;
  since: Date;
  until: Date;
  ended_at: Date | null;
  end_reason: 'visit' | 'cancelled' | 'timed_out' | 'replaced' | null;
  reminds_again: Generated<boolean>;
  via: 'web' | 'bot' | 'printer' | null;
  set_by_id: string | null;
  set_by_name: string | null;
  kind: Generated<string>;
  call_at: Date | null;
}

export interface ChannelMessagesTable {
  id: Generated<string>;
  channel: string;
  address: string;
  chat_kind: 'private' | 'group';
  user_id: string | null;
  shelf: 'now' | 'visit' | 'dispatcher' | 'log' | 'reply';
  state:
    | 'planned'
    | 'time_to_go'
    | 'on_the_way'
    | 'postponed'
    | 'done'
    | 'nobody_going'
    | 'farewell'
    | null;
  location_id: string | null;
  printer_ids: Generated<string[]>;
  notification_ids: Generated<string[]>;
  proposal_id: string | null;
  rang: boolean;
  ref: string;
  sent_at: Date;
  edited_at: Date | null;
  removed_at: Date | null;
}

export interface ChannelPressesTable {
  id: Generated<string>;
  channel: string;
  address: string;
  user_id: string | null;
  message_id: string | null;
  action: string;
  at: Date;
}

export interface FarmActionsTable {
  id: Generated<string>;
  kind: 'plate_cleared' | 'check_confirmed' | 'spool_replaced';
  printer_id: string | null;
  printer_name: string;
  location_id: string;
  run_id: string | null;
  user_id: string | null;
  via: 'web' | 'bot' | 'printer';
  at: Date;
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
  /** `built` holds no bytes: `built_files` says how they are made. */
  backend: 'disk' | 'database' | 'built';
  /** A `bigint`: `pg` returns it as a string, so the repository converts with `Number`. */
  size_bytes: ColumnType<string, string | number, string | number>;
  /** A `bigint`, like `size_bytes`. */
  stored_bytes: ColumnType<string, string | number, string | number>;
  zstd_level: number | null;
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

export interface BuiltFilesTable {
  sha256: string;
  source_sha256: string;
  recipe: string;
  argument: string;
}

export interface StoredFileBytesTable {
  sha256: string;
  bytes: Buffer;
}

export interface PersonSchedulesTable {
  user_id: string;
  location_id: string;
  weekly: Json;
  breaks: JsonWithDefault;
  updated_at: Date;
  changed_by_id: string | null;
  changed_by_name: string | null;
}

export interface QuietHoursTable {
  user_id: string;
  weekly: JsonWithDefault;
  until: Date | null;
  danger_rings: ColumnType<boolean, boolean | undefined, boolean>;
  modes: JsonWithDefault;
  reports: JsonWithDefault;
  updated_at: Date;
}

export interface ChatReportsTable {
  channel: string;
  address: string;
  kind: string;
  due_at: Date;
  sent_at: Date;
}

export interface LocationHoursTable {
  location_id: string;
  weekly: Json;
  breaks: JsonWithDefault;
  assumed_days: JsonWithDefault;
  updated_at: Date;
}

export interface ScheduleExceptionsTable {
  id: Generated<string>;
  location_id: string;
  user_id: string | null;
  date: ColumnType<Date, string, string>;
  kind: 'off' | 'present';
  from_hhmm: string | null;
  to_hhmm: string | null;
  created_at: Generated<Date>;
  set_by_id: string | null;
  set_by_name: string | null;
  latest_hhmm: string | null;
  instead: Generated<boolean>;
}

export interface PresenceChangesTable {
  id: Generated<string>;
  user_id: string | null;
  location_id: string;
  kind: 'stay_until' | 'leave_at' | 'not_coming' | 'coming';
  at: Date | null;
  from_at: Date | null;
  to_at: Date | null;
  said_at: Date;
  said_by_id: string | null;
  said_by_name: string;
  via: 'web' | 'bot' | 'printer' | null;
}

export interface PrintBlocksTable {
  id: Generated<string>;
  scope_kind: 'farm' | 'location' | 'place' | 'printer';
  scope_id: string | null;
  note: string;
  timing_kind: 'once' | 'weekly';
  once_from: Date | null;
  once_until: Date | null;
  weekly: NullableJson;
  overrun_min: number;
  preheat_before_end_min: number;
  auto_start_after: boolean;
  measurements_allowed: boolean;
  announce: Json;
  set_by_id: string | null;
  set_by: string;
  created_at: Date;
  updated_at: Date;
  lifted_at: Date | null;
  lifted_by: string | null;
}

export interface CameraFeedsTable {
  id: Generated<string>;
  printer_id: string;
  camera: string;
  key: string | null;
  state: string;
  uid: string | null;
  failure: string | null;
  created_by: string | null;
  created_at: Date;
}

export interface AiConnectionsTable {
  id: Generated<string>;
  name: string;
  preset: string;
  kind: string;
  base_url: string;
  model: string;
  accepts_images: ColumnType<boolean, boolean | undefined, boolean>;
  key_encrypted: string | null;
  checked_at: Date | null;
  created_at: Date;
  /** A `date` column, read as "YYYY-MM-DD" text (see `AiConnectionRepository`). */
  key_valid_until: ColumnType<string | null, string | null | undefined, string | null>;
  key_rejected_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

export interface AiUsesTable {
  use: string;
  connection_id: string;
  sends: Generated<string[]>;
}

export interface LightDescriptorsTable {
  id: Generated<string>;
  model_id: string | null;
  profile_id: string | null;
  printer_id: string | null;
  position: Generated<number>;
  name: string;
  kind: string;
  params: Json;
  cameras: Generated<string[]>;
  disabled: Generated<boolean>;
  tuning: JsonWithDefault;
}

export interface SharedLightsTable {
  id: Generated<string>;
  name: string;
  kind: string;
  params: Json;
  cameras: Generated<string[]>;
  tuning: JsonWithDefault;
  driving_printer_id: string | null;
  created_at: Generated<Date>;
}

export interface SharedLightPrintersTable {
  light_id: string;
  printer_id: string;
}

export interface LightModesTable {
  light_id: string;
  printer_id: string | null;
  shared_light_id: string | null;
  mode: string;
  level: NullableJson;
  changed_at: Date;
  changed_by: string | null;
}

export interface Database {
  printers: PrintersTable;
  printer_tools: PrinterToolsTable;
  light_descriptors: LightDescriptorsTable;
  camera_feeds: CameraFeedsTable;
  ai_connections: AiConnectionsTable;
  ai_uses: AiUsesTable;
  shared_lights: SharedLightsTable;
  shared_light_printers: SharedLightPrintersTable;
  light_modes: LightModesTable;
  places: PlacesTable;
  locations: LocationsTable;
  power_sources: PowerSourcesTable;
  customers: CustomersTable;
  parts: PartsTable;
  part_merges: PartMergesTable;
  part_roles: PartRolesTable;
  products: ProductsTable;
  bom_lines: BomLinesTable;
  external_services: ExternalServicesTable;
  named_colours: NamedColoursTable;
  colour_filaments: ColourFilamentsTable;
  filament_effects: FilamentEffectsTable;
  effect_filaments: EffectFilamentsTable;
  filament_profiles: FilamentProfilesTable;
  filament_profile_filaments: FilamentProfileFilamentsTable;
  plates: PlatesTable;
  plate_versions: PlateVersionsTable;
  plate_version_parts: PlateVersionPartsTable;
  plate_version_slots: PlateVersionSlotsTable;
  plate_version_roles: PlateVersionRolesTable;
  plate_uploads: PlateUploadsTable;
  plate_version_files: PlateVersionFilesTable;
  plate_version_settings: PlateVersionSettingsTable;
  plate_version_projects: PlateVersionProjectsTable;
  plate_version_objects: PlateVersionObjectsTable;
  slicer_endpoints: SlicerEndpointsTable;
  slicer_plate_links: SlicerPlateLinksTable;
  fill_beds: FillBedsTable;
  fill_jobs: FillJobsTable;
  printer_files: PrinterFilesTable;
  distributions: DistributionsTable;
  distribution_targets: DistributionTargetsTable;
  print_runs: PrintRunsTable;
  reject_reasons: RejectReasonsTable;
  heater_actions: HeaterActionsTable;
  print_run_allocations: PrintRunAllocationsTable;
  print_run_slots: PrintRunSlotsTable;
  print_run_spool_changes: PrintRunSpoolChangesTable;
  queues: QueuesTable;
  queue_rows: QueueRowsTable;
  queue_row_variants: QueueRowVariantsTable;
  queue_row_targets: QueueRowTargetsTable;
  queue_row_colour_rules: QueueRowColourRulesTable;
  orders: OrdersTable;
  order_dates: OrderDatesTable;
  order_parts: OrderPartsTable;
  order_made_parts: OrderMadePartsTable;
  order_colour_rules: OrderColourRulesTable;
  users: UsersTable;
  user_identities: UserIdentitiesTable;
  password_resets: PasswordResetsTable;
  passkeys: PasskeysTable;
  roles: RolesTable;
  user_roles: UserRolesTable;
  sessions: SessionsTable;
  kiosks: KiosksTable;
  kiosk_shows: KioskShowsTable;
  kiosk_pairings: KioskPairingsTable;
  api_tokens: ApiTokensTable;
  notifications: NotificationsTable;
  notification_reads: NotificationReadsTable;
  system_state: SystemStateTable;
  channel_link_codes: ChannelLinkCodesTable;
  channel_links: ChannelLinksTable;
  channel_link_offers: ChannelLinkOffersTable;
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
  player_decisions: PlayerDecisionsTable;
  outside_schedulers: OutsideSchedulersTable;
  pauses: PausesTable;
  teams: TeamsTable;
  team_people: TeamPeopleTable;
  scheduler_mode_changes: SchedulerModeChangesTable;
  shift_end_questions: ShiftEndQuestionsTable;
  filament_density_corrections: FilamentDensityCorrectionsTable;
  spool_weights: SpoolWeightsTable;
  printer_spool_history: PrinterSpoolHistoryTable;
  on_my_way: OnMyWayTable;
  ai_client_connections: AiClientConnectionsTable;
  ai_client_tokens: AiClientTokensTable;
  proposals: ProposalsTable;
  filament_changes: FilamentChangesTable;
  quiet_hours: QuietHoursTable;
  push_devices: PushDevicesTable;
  chat_reports: ChatReportsTable;
  farm_actions: FarmActionsTable;
  channel_messages: ChannelMessagesTable;
  channel_presses: ChannelPressesTable;
  config_versions: ConfigVersionsTable;
  printer_job_history: PrinterJobHistoryTable;
  printer_downtime: PrinterDowntimeTable;
  stored_files: StoredFilesTable;
  file_usage: FileUsageTable;
  stored_file_bytes: StoredFileBytesTable;
  built_files: BuiltFilesTable;
  person_schedules: PersonSchedulesTable;
  location_hours: LocationHoursTable;
  schedule_exceptions: ScheduleExceptionsTable;
  presence_changes: PresenceChangesTable;
  print_blocks: PrintBlocksTable;
}

/**
 * `onConnectionLost` hears of an idle connection the server ended, as a stopping or restarting
 * database ends every one. The pool drops that connection and opens a new one on the next query;
 * without a listener the error would end the process.
 */
export function createDatabase(
  connectionString: string,
  maxConnections = 10,
  onConnectionLost: (error: Error) => void = () => {},
): Kysely<Database> {
  const pool = new pg.Pool({ connectionString, max: maxConnections });
  pool.on('error', onConnectionLost);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
