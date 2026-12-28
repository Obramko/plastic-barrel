import type { FastifyError, FastifyInstance } from 'fastify';
import Type from 'typebox';
import { readRestOfUpload } from './upload-refusal.ts';

/**
 * Every `code` an error body can carry (docs/api/errors.md). Clients act on and translate these; the
 * `error` sentence next to a code is English for people and logs and may change. Names never change
 * once released; new ones are added.
 */
export const ERROR_CODES = [
  // Requests and credentials
  'invalid_request',
  'authentication_required',
  'invalid_credentials',
  'wrong_current_password',
  'too_many_attempts',
  'missing_permission',
  'kiosk_forbidden',
  'session_required',
  'feature_off',
  'not_found',
  'not_read_in_batch',
  'cross_origin',
  'password_required',
  'identity_not_linked',
  // Settings
  'unknown_setting',
  'farm_only_setting',
  'personal_setting',
  'kiosk_setting',
  'printer_only_setting',
  'not_overridable_setting',
  'invalid_setting',
  'clearing_range_inverted',
  // Printers
  'printer_not_found',
  'no_filament_known',
  'no_unused_spool',
  'no_spool_question',
  'spoolman_unreachable',
  'spool_on_other_printer',
  'spool_printing',
  'spoolman_unconfigured',
  'several_tools',
  'no_such_tool',
  'tool_spool_kept',
  'tool_keeps_no_spool',
  'invalid_entries',
  'printer_not_started',
  'printer_unreachable',
  'plate_in_use',
  'stale_clear',
  'subject_not_found',
  'photo_not_jpeg',
  'photo_too_large',
  'photos_not_allowed',
  'photos_not_supported',
  // The scheduler
  'nothing_to_confirm',
  'start_changed',
  'reject_above_yield',
  'reject_reason_not_found',
  'run_has_no_rejects',
  'reject_below_skipped',
  'repeat_needs_check',
  'repeat_no_version',
  'repeat_file_gone',
  'report_not_due',
  'report_taken',
  'run_not_settled',
  'run_delivered_nothing',
  'no_details_mark',
  'run_has_no_details',
  'recount_row_invalid',
  'run_has_version',
  'run_not_external',
  'run_not_ended',
  'not_explained',
  'run_not_same_file',
  'plate_profile_mismatch',
  'printer_has_blocks',
  'printer_folder_self',
  'printer_folder_gone',
  'printer_folder_not_own',
  'printer_folder_in_use',
  'printing',
  'not_archived',
  'config_version_not_found',
  'diff_too_large',
  'already_shut_down',
  'emergency_stop_failed',
  'not_shut_down',
  'restart_failed',
  // Places and placement rules
  'place_not_found',
  'unknown_place',
  'unknown_location',
  'outside',
  'occupied',
  'shrink',
  'place_has_blocks',
  // Locations
  'location_not_found',
  'location_has_places',
  'location_is_default',
  'location_power_in_use',
  'location_required',
  // Power sources
  'power_source_not_found',
  'camera_not_found',
  'camera_unreachable',
  // Cameras in other apps
  'not_mjpeg',
  'public_url_missing',
  'webcam_not_found',
  'printer_offline',
  'lease_not_found',
  'light_not_found',
  'light_address_refused',
  'light_name_taken',
  'power_source_in_use',
  'power_source_other_location',
  'unknown_power_source',
  // Schedules
  'exception_not_found',
  'break_ends_before_start',
  'latest_end_out_of_order',
  'question_not_found',
  // Print blocks
  'block_not_found',
  'unknown_block_target',
  // Printer models, profiles and pictures
  'model_not_found',
  'profile_not_found',
  'unknown_model',
  'unknown_profile',
  'model_in_use',
  'profile_in_use',
  'invalid_replacement',
  'profile_has_plates',
  'mode_profile',
  'invalid_image',
  'image_not_found',
  // Printer databases to import from
  'catalog_source_not_found',
  'catalog_entry_not_found',
  'catalog_rate_limited',
  'catalog_token_rejected',
  'catalog_unavailable',
  // Users, roles and tokens
  'user_not_found',
  'name_taken',
  'unknown_roles',
  // Kiosks
  'kiosk_not_found',
  'kiosk_name_taken',
  'screen_not_found',
  'shows_not_found',
  'pairing_not_found',
  'wrong_code',
  'cannot_delete_self',
  'cannot_block_self',
  'user_blocked',
  'invalid_reset_link',
  'passkeys_unavailable',
  'passkey_refused',
  'passkey_not_found',
  'too_many_passkeys',
  'last_admin',
  'admin_role_protected',
  'invalid_role',
  'role_not_found',
  'unknown_permissions',
  'client_unchecked',
  'permissions_not_held',
  // Linked chats
  'invalid_link_code',
  'invalid_link_offer',
  'link_not_found',
  'not_configured',
  'credentials_refused',
  'invalid_quiet_week',
  'invalid_quiet_until',
  'message_not_found',
  // Visits
  'not_on_my_way',
  'no_visit_planned',
  'no_call',
  'cannot_postpone',
  // The catalog: customers, parts and products
  'customer_not_found',
  'customer_in_use',
  'part_not_found',
  'part_in_use',
  'part_role_not_found',
  'same_part',
  'merge_blocked',
  'unnamed_role',
  'role_mismatch',
  'last_role',
  'product_not_found',
  'product_in_use',
  'duplicate_part',
  'archived_part',
  'unknown_part',
  'unknown_customer',
  // Named colours and filament profiles
  'named_colour_not_found',
  'named_colour_in_use',
  'filament_effect_not_found',
  'filament_effect_in_use',
  'filament_profile_not_found',
  'filament_profile_in_use',
  'mixed_combination',
  'material_mismatch',
  'unknown_filament',
  'density_changed',
  'density_not_correctable',
  'materials_required',
  'dates_over_total',
  'dates_repeat',
  'dates_after_deadline',
  'unknown_effect',
  'unknown_colour',
  // Plates
  'plate_not_found',
  'plate_has_versions',
  'role_unmapped',
  'unknown_slot',
  'no_yields',
  'service_yields',
  'foreign_profile',
  // Uploads and the files of plate versions
  'upload_not_found',
  'upload_decided',
  'upload_not_one_off',
  'invalid_object_map',
  'service_needs_new_plate',
  'binary_gcode',
  'three_mf',
  'not_gcode',
  'thumbnail_not_found',
  'version_file_not_found',
  // Slicer projects of plate versions
  'not_3mf',
  'sliced_file',
  'too_many_entries',
  'entry_too_large',
  'project_mismatch',
  'project_not_found',
  'project_exists',
  // Filling a bed on the server
  'fill_in_browser_only',
  'fill_job_not_found',
  'fill_bed_not_found',
  'fill_not_written',
  // Slicer endpoints
  'slicer_endpoint_not_found',
  'slicer_endpoint_exists',
  'invalid_slicer_key',
  // Orders
  'order_not_found',
  'version_not_found',
  // Bed level check
  'bed_measurement_refused',
  'no_marked_file',
  'wrong_profile',
  'no_space',
  'distribution_not_found',
  // Outside schedulers (scheduler rethink spec 11.6)
  'token_needed',
  'scheduler_taken',
  'scheduler_not_found',
  'unknown_scheduler',
  'scheduler_not_registered',
  'batch_not_found',
  'too_many',
  'bad_window',
  'bad_condition',
  'pause_not_found',
  'proposal_not_found',
  // Teams
  'team_not_found',
  'team_exists',
  'bad_team',
  'unknown_team',
  // Queues (M2c spec 3.4)
  'queue_not_found',
  'last_queue',
  'order_mismatch',
  'unknown_queue',
  'manual_fixed',
  'no_name',
  'bad_colour',
  'no_variant',
  'no_target',
  'mixed_parts',
  'plate_archived',
  'plate_in_rows',
  'row_not_found',
  'row_mismatch',
  'row_closed',
  'unknown_printer',
  // A start by hand (M2b spec 5): its refusals, hurdles and follow-ups
  'other_profile',
  'bed_too_small',
  'too_many_tools',
  'no_file',
  'waiting_upload',
  'copy_mode',
  'mode_mismatch',
  'one_off_pause_change',
  'offline',
  'paused',
  'heating',
  'out_of_service',
  'start_in_progress',
  'action_in_progress',
  'action_waiting',
  'stop_in_progress',
  'needs_check',
  'not_cleared',
  'restart_waiting',
  'filament_change_open',
  'no_filament_change',
  'change_moved_on',
  'spool_not_recorded',
  'spool_not_found',
  'no_filament',
  'print_blocked',
  'override_needed',
  'not_heating',
  'heaters_off_failed',
  'too_late',
  'not_unclear',
  'not_at_change',
  'not_paused',
  'resume_failed',
  'version_not_printable',
  'parts_differ',
  'last_version',
  'version_in_use',
  'printer_has_run',
  'version_without_file',
  'printer_file_in_use',
  'printer_upload_failed',
  'file_printing',
  'order_not_active',
  'archived_target',
  'invalid_rule',
  // External services
  'external_service_not_found',
  'spoolman_exists',
  'spoolman_address_refused',
  // AI connections
  'ai_connection_not_found',
  'ai_connection_name_taken',
  'unknown_ai_preset',
  'ai_address_required',
  'ai_use_not_found',
  'ai_use_needs_images',
  // Files
  'file_too_large',
  'file_type_not_allowed',
  'storage_full',
  'file_missing',
  'file_damaged',
  'repack_running',
  'repack_nothing',
  // Uploads in parts
  'upload_session_not_found',
  'upload_session_closed',
  'upload_incomplete',
  'wrong_offset',
  'past_declared_size',
  'part_interrupted',
  'not_gzip',
  // Farm backup and restore
  'backup_running',
  'restore_running',
  'not_a_backup',
  'backup_format_unknown',
  'backup_from_newer_build',
  'backup_damaged',
  'backup_changed',
  'secret_key_needed',
  'secret_key_mismatch',
  'farm_not_empty',
  'farm_in_use',
  // Printer control and maintenance (printer control spec)
  'not_ready',
  'no_print',
  'not_supported',
  'unknown_heater',
  'not_a_step',
  'too_far',
  'force_move_off',
  'no_binding',
  'macro_missing',
  'macro_not_allowed',
  'temperature_needed',
  'unknown_tool',
  'nothing_to_save',
  'command_failed',
  'unknown_fan',
  // Bed screws (bed screws spec 2.4)
  'no_result',
  // Excluding an object of a print
  'unknown_object',
  'last_object',
  // A farm setting the server's environment sets (PB_WEB_URL)
  'set_by_environment',
  // Push on a person's own devices (Web Push spec)
  'push_device_not_found',
  'unknown_push_service',
  'push_not_delivered',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ErrorCodeSchema = Type.Unsafe<ErrorCode>({
  type: 'string',
  enum: [...ERROR_CODES],
  description:
    'What went wrong, as a stable name a client can act on or translate (docs/api/errors.md). ' +
    'Missing only when the server failed in a way it did not expect.',
});

/** The body of every error answer. */
export const ErrorBody = Type.Object({
  error: Type.String({ description: 'What went wrong, in English, for people and logs.' }),
  code: Type.Optional(ErrorCodeSchema),
});

/** A refused password check after too many failures (`too_many_attempts`), with the wait. */
export const TooManyAttempts = Type.Object({
  error: Type.String({ description: 'What went wrong, in English, for people and logs.' }),
  code: ErrorCodeSchema,
  retryAfterSec: Type.Integer({
    minimum: 1,
    description: 'Seconds until a new attempt is accepted; the `Retry-After` header says the same.',
  }),
});

/** An error body for `reply.send`. */
export function fail(code: ErrorCode, error: string): { error: string; code: ErrorCode } {
  return { error, code };
}

/** What a client hears about a failure the server did not expect; the details go to the log. */
const INTERNAL_ERROR = 'Internal server error';

/**
 * Error answers that no route sends itself. A request Fastify refuses (schema validation, a malformed
 * or oversized body) gets `invalid_request`, its status and the reason. A server failure (5xx) gets
 * a fixed sentence and no code, and the original error is logged. Any other refusal keeps its status
 * and sentence; a code from outside `ERROR_CODES` (a database's or a plugin's) is never passed on. An
 * unknown route or method answers 404 `not_found`.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const declared = error.statusCode ?? 500;
    const status = declared >= 400 && declared < 600 ? declared : 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'Request failed');
      return reply.code(status).send({ error: INTERNAL_ERROR });
    }
    const refusedByFastify = error.validation !== undefined || error.code?.startsWith('FST_');
    if (refusedByFastify) return reply.code(status).send(fail('invalid_request', error.message));
    return reply.code(status).send({ error: error.message });
  });
  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(fail('not_found', `Route ${request.method}:${request.url} not found`)),
  );
  app.addHook('onSend', async (_request, reply) => {
    if (reply.statusCode >= 400) readRestOfUpload(reply);
  });
}
