import type { MessageDescriptor } from '@lingui/core';
import { msg, plural } from '@lingui/core/macro';
import { createPlasticBarrelClient, type paths } from '@plastic-barrel/sdk';
import { createContext, useContext } from 'react';
import { i18n } from '../i18n/i18n.ts';

export type Api = ReturnType<typeof createPlasticBarrelClient>;

export type Me = paths['/api/auth/me']['get']['responses'][200]['content']['application/json'];
export type PrinterView =
  paths['/api/printers']['get']['responses'][200]['content']['application/json'][number];
/** A named spot where printers stand: a rack, a table or the floor, with a grid of cells. */
export type Place =
  paths['/api/places']['get']['responses'][200]['content']['application/json'][number];
/** The server's plans for the next visits (`GET /api/visit`), one per location, in list order. */
export type VisitResponse =
  paths['/api/visit']['get']['responses'][200]['content']['application/json'];
/** A location with its plan; the app shows the plan and never computes one. */
export type LocationVisit = VisitResponse['locations'][number];
/** One location's plan for the next visits. */
export type VisitPlan = LocationVisit['plan'];
export type Visit = NonNullable<VisitPlan['next']>;
export type SettingsBody =
  paths['/api/settings']['get']['responses'][200]['content']['application/json'];
export type Notification =
  paths['/api/notifications']['get']['responses'][200]['content']['application/json'][number];
/** `GET /api/hold`: the clearing hold in force, or `{ hold: null }`. */
export type HoldBody = paths['/api/hold']['get']['responses'][200]['content']['application/json'];
/** A clearing hold (spec 4.2.15): while it lasts, nobody clears plates and nobody is called. */
export type ClearingHold = NonNullable<HoldBody['hold']>;
/** Where the core reaches a printer (`printers.manage`); the API key itself never leaves the server. */
export type PrinterConnection =
  paths['/api/printers/{id}/connection']['get']['responses'][200]['content']['application/json'];

/** A kind of printer with its bed and picture (spec 3.2a). */
export type PrinterModel =
  paths['/api/printer-models']['get']['responses'][200]['content']['application/json'][number];
/** One way a model is set up, usually one nozzle (spec 3.2b). */
export type PrinterProfile =
  paths['/api/printer-profiles']['get']['responses'][200]['content']['application/json'][number];
export type BedView = PrinterModel['bed'];
/** A light as `GET /api/printers/{id}/lights` describes it: its mode, state and what it supports. */
export type LightView =
  paths['/api/printers/{id}/lights']['get']['responses'][200]['content']['application/json'][number];

/** The stable name of an API error (docs/api/errors.md). */
export type ErrorCode = NonNullable<
  paths['/api/users']['post']['responses'][400]['content']['application/json']['code']
>;

/**
 * The codes of farm backup and restore, which only the System tab of the farm settings meets. Its
 * own message catalog says them (`backupErrorText`), so every page does not load their texts.
 */
export type BackupErrorCode =
  | 'backup_running'
  | 'restore_running'
  | 'not_a_backup'
  | 'backup_format_unknown'
  | 'backup_from_newer_build'
  | 'backup_damaged'
  | 'backup_changed'
  | 'secret_key_needed'
  | 'secret_key_mismatch'
  | 'farm_not_empty'
  | 'farm_in_use';

/**
 * What each error code means to the person who caused it, in the app language. The backup codes
 * fall back to the server's English here.
 */
const ERROR_TEXTS: Record<Exclude<ErrorCode, BackupErrorCode>, MessageDescriptor> = {
  invalid_request: msg`The server did not accept the request. Check the fields.`,
  authentication_required: msg`Your session has ended. Sign in again.`,
  invalid_credentials: msg`Wrong username or password.`,
  wrong_current_password: msg`The current password is wrong.`,
  too_many_attempts: msg`Too many failed attempts. Wait a few minutes and try again.`,
  missing_permission: msg`You do not have permission to do this.`,
  kiosk_forbidden: msg`This is not available on a kiosk screen. Open it on your own phone or computer.`,
  kiosk_not_found: msg`This kiosk no longer exists. Reload the page.`,
  kiosk_name_taken: msg`Another kiosk already has this name.`,
  screen_not_found: msg`This screen is no longer connected. Reload the page.`,
  shows_not_found: msg`A location, place or printer you chose no longer exists. Choose again.`,
  pairing_not_found: msg`This code has expired or was used. Show a new one on the screen.`,
  wrong_code: msg`Wrong code. Ask for a new one in Settings → Kiosks.`,
  session_required: msg`This works only from a signed-in browser, not with an API token.`,
  feature_off: msg`This feature is switched off on the farm. Reload the page.`,
  not_found: msg`The server does not know this address. Reload the page.`,
  not_read_in_batch: msg`The server cannot send this together with other answers. Reload the page.`,
  cross_origin: msg`The server refused a connection from another site.`,
  password_required: msg`Set a password before you unlink Google, or you will have no way to sign in.`,
  identity_not_linked: msg`No Google account is linked to your account.`,
  unknown_setting: msg`The server does not know this setting.`,
  farm_only_setting: msg`This setting is set for the whole farm only.`,
  personal_setting: msg`Each person sets this for themselves; the farm has no value for it.`,
  kiosk_setting: msg`This is set for the farm and for each kiosk, not for a person.`,
  printer_only_setting: msg`This is set on a printer model, a printer profile or a printer; the farm has no value for it.`,
  not_overridable_setting: msg`A printer model or a printer cannot have its own value for this setting.`,
  invalid_setting: msg`The server did not accept this value. Check the field.`,
  clearing_range_inverted: msg`The shortest clearing time cannot be longer than the longest.`,
  printer_not_found: msg`That printer is no longer on the farm.`,
  printer_not_started: msg`The printer was added but did not start. Check the server log.`,
  plate_in_use: msg`A print is still on the plate. Wait until it ends.`,
  subject_not_found: msg`That printer or print is not there any more.`,
  photo_not_jpeg: msg`The photo could not be read. Pick another one.`,
  photo_too_large: msg`The photo is larger than 3 MB. Pick a smaller one.`,
  photos_not_allowed: msg`Photos in questions are switched off on this farm.`,
  photos_not_supported: msg`The farm’s AI connection does not take photos.`,
  stale_clear: msg`The plate changed since you saw it. Look again before you clear it.`,
  nothing_to_confirm: msg`Nothing on this printer waits for a start confirmation.`,
  start_changed: msg`The spool or the plate changed since you saw it, so nothing started. Look again before you confirm.`,
  reject_reason_not_found: msg`That reason is no longer on the list. Pick another one.`,
  run_has_no_rejects: msg`This print has no rejects now, so it needs no reason.`,
  reject_above_yield: msg`More parts are rejected than the plate made.`,
  reject_below_skipped: msg`Fewer parts are rejected than the printer skipped. Skipped parts count as rejected.`,
  repeat_needs_check: msg`The printer needs a check first. Mark it as checked, then repeat the print.`,
  repeat_no_version: msg`The last print has no plate to repeat. Start a print from a plate instead.`,
  repeat_file_gone: msg`The one-off file of the last print was deleted, so it cannot repeat.`,
  run_not_settled: msg`The plate of this print has not been cleared yet. Clear it first.`,
  run_delivered_nothing: msg`This print was cancelled or failed, so it made no parts.`,
  no_details_mark: msg`This print is not waiting for any details.`,
  run_has_no_details: msg`One of the ticked prints is not waiting for any details. Untick it.`,
  recount_row_invalid: msg`The counted parts do not fit what the ticked prints made. Check the counts.`,
  run_has_version: msg`This print is already bound to a plate.`,
  run_not_external: msg`Only a print started outside the manager can be bound to a plate.`,
  run_not_ended: msg`A print that is still running cannot be bound along with another one.`,
  run_not_same_file: msg`Only prints of the same file on the same printer can be bound together.`,
  plate_profile_mismatch: msg`That plate is for another printer profile than the one that printed this.`,
  config_version_not_found: msg`That version of the file is no longer kept.`,
  diff_too_large: msg`The two versions differ too much to compare here.`,
  already_shut_down: msg`The printer has stopped already.`,
  emergency_stop_failed: msg`The printer did not confirm the stop. It may still be running: switch it off at the machine.`,
  not_shut_down: msg`Klipper is running, so it needs no restart.`,
  restart_failed: msg`The printer did not confirm the restart. Look at the printer before you try again.`,
  place_not_found: msg`That place no longer exists.`,
  unknown_place: msg`That place or cell no longer exists. Pick another one.`,
  unknown_location: msg`That location no longer exists. Reload the page.`,
  location_not_found: msg`That location no longer exists.`,
  location_has_places: msg`This location still has places. Move or delete them first.`,
  location_power_in_use: msg`A printer elsewhere still uses a power source of this location. Give it another one first.`,
  location_is_default: msg`The default location cannot be deleted.`,
  outside: msg`That cell is outside the place. Pick another one.`,
  occupied: msg`That cell is already taken. Pick another one.`,
  shrink: msg`Printers would stand outside the new size. Move them first.`,
  place_has_blocks: msg`A print block is set on this place. Lift it first.`,
  printer_has_blocks: msg`A print block is set on this printer. Lift it first.`,
  printer_folder_self: msg`A printer cannot take its files from itself.`,
  printer_folder_gone: msg`That printer is no longer on the farm.`,
  printer_folder_not_own: msg`That printer takes its files from another one. Choose that one.`,
  printer_folder_in_use: msg`Other printers take their files from this one, so it keeps its own folder.`,
  printing: msg`The printer is printing. Archive it when the print is over.`,
  not_archived: msg`Only an archived printer can be deleted. Archive it first.`,
  model_not_found: msg`That printer model no longer exists.`,
  profile_not_found: msg`That printer profile no longer exists.`,
  unknown_model: msg`That printer model no longer exists. Reload the page.`,
  unknown_profile: msg`That printer profile no longer exists. Pick another one.`,
  model_in_use: msg`Printers use a profile of this model. Give them another profile first.`,
  profile_in_use: msg`Printers use this profile. Give them another profile first.`,
  invalid_replacement: msg`Printers can only move to another profile of the same model.`,
  profile_has_plates: msg`Plates were sliced for this profile in its mode, so the mode cannot change.`,
  mode_profile: msg`A printer’s profile must be a single-mode one. Copy and mirror profiles come with it.`,
  invalid_image: msg`The file is not a PNG, JPEG or WebP picture.`,
  image_not_found: msg`That picture no longer exists.`,
  catalog_source_not_found: msg`The server does not know this printer database.`,
  catalog_entry_not_found: msg`The printer database no longer has this vendor or model.`,
  catalog_rate_limited: msg`GitHub limited the requests for now. Try again later. A GitHub token raises the limit; someone who manages the farm settings can add one.`,
  catalog_token_rejected: msg`GitHub refused the farm’s GitHub token. Someone who manages the farm settings can replace or remove it.`,
  catalog_unavailable: msg`The printer database could not be reached. Try again in a moment.`,
  user_not_found: msg`That user no longer exists.`,
  name_taken: msg`That name is already taken. Choose another.`,
  unknown_roles: msg`One of the roles no longer exists. Reload the page.`,
  cannot_delete_self: msg`You cannot delete yourself.`,
  cannot_block_self: msg`You cannot block yourself.`,
  user_blocked: msg`This user is blocked. Unblock them first.`,
  invalid_reset_link: msg`This link no longer works: it was used, ran out or was replaced by a newer one. Ask for a new link.`,
  passkeys_unavailable: msg`Passkeys cannot work at the farm’s public address. Your account page says why.`,
  passkey_refused: msg`The farm did not accept this passkey. Try again, or sign in with your password.`,
  passkey_not_found: msg`This passkey no longer exists. Reload the page.`,
  too_many_passkeys: msg`You have 20 passkeys, which is the most one person can have. Remove one first.`,
  last_admin: msg`Someone must keep the admin role. Give it to another user first.`,
  admin_role_protected: msg`The admin role cannot be deleted, and its permissions cannot be changed.`,
  invalid_role: msg`A new role needs a label and a machine name of lower-case letters, digits and underscores.`,
  role_not_found: msg`That role no longer exists. Reload the page.`,
  unknown_permissions: msg`One of the permissions no longer exists. Reload the page.`,
  client_unchecked: msg`The farm could not check who asks. Start again in the AI client.`,
  permissions_not_held: msg`A token cannot have permissions you do not have.`,
  invalid_link_code: msg`The code is unknown, used or expired.`,
  invalid_link_offer: msg`This link is unknown, used or expired. Ask the bot for a new one.`,
  link_not_found: msg`That chat is not linked.`,
  not_configured: msg`This is not set up on the farm yet.`,
  credentials_refused: msg`Google refused the farm’s service account key or could not be reached.`,
  invalid_quiet_week: msg`Quiet hours take at most one window a day.`,
  invalid_quiet_until: msg`"Do not disturb" has to end after now and within a week.`,
  report_not_due: msg`That report is not due now.`,
  report_taken: msg`That report was sent already.`,
  message_not_found: msg`That message is not in the record.`,
  not_on_my_way: msg`You are not on your way right now.`,
  no_filament_known: msg`The printer has no known filament yet.`,
  no_unused_spool: msg`Spoolman has no unused spool of this filament left. Add one in Spoolman.`,
  no_spool_question: msg`Nobody asks about this spool any more.`,
  spoolman_unreachable: msg`Spoolman cannot be reached right now. Nothing changed.`,
  spool_on_other_printer: msg`This spool is on another printer.`,
  spool_printing: msg`The other printer is printing from this spool, so it cannot be taken off.`,
  spoolman_unconfigured: msg`Unlinking a spool needs the farm’s Spoolman. Nothing changed.`,
  several_tools: msg`This printer keeps a spool per tool. Choose the tool on the printer’s page. Nothing changed.`,
  no_such_tool: msg`The printer has no such tool. Nothing changed.`,
  tool_spool_kept: msg`The printer’s macro still names the old spool. Clear it on the printer, for example in Fluidd.`,
  tool_keeps_no_spool: msg`The macro of this tool has no spool_id variable, so it cannot keep a spool. Add the variable to the macro on the printer.`,
  invalid_entries: msg`Choose at least one filament profile, each only once.`,
  no_visit_planned: msg`The farm needs no visit right now.`,
  no_call: msg`No visit calls at the location now.`,
  cannot_postpone: msg`This visit cannot be put off: no printer follows soon enough.`,
  file_too_large: msg`The file is larger than the server accepts here.`,
  file_type_not_allowed: msg`The server does not accept this type of file here.`,
  storage_full: msg`The server is almost out of disk space, so it did not store the file.`,
  file_missing: msg`The server no longer has this file. Upload it again.`,
  file_damaged: msg`The stored file is damaged. Upload it again.`,
  repack_running: msg`Repacking is already running.`,
  repack_nothing: msg`All stored files already match the settings.`,
  upload_session_not_found: msg`The server no longer has the parts sent so far. Send the file again.`,
  upload_session_closed: msg`This upload has already ended. Send the file again.`,
  upload_incomplete: msg`Not every part of the file has arrived yet.`,
  wrong_offset: msg`A part of the file arrived out of order.`,
  past_declared_size: msg`The file grew while it was being sent. Send it again.`,
  part_interrupted: msg`A newer part replaced this one.`,
  not_gzip: msg`The file does not unpack. Send it again.`,
  exception_not_found: msg`That schedule exception no longer exists.`,
  break_ends_before_start: msg`A break must end after it starts, on the same day.`,
  latest_end_out_of_order: msg`“Maybe until” must come after the end of the hours, within a day of their start.`,
  question_not_found: msg`That question is closed. Reload the page.`,
  block_not_found: msg`That print block no longer exists. Reload the page.`,
  unknown_block_target: msg`The location, place or printer for this print block no longer exists. Reload the page.`,
  location_required: msg`Choose a location: the farm has more than one.`,
  power_source_not_found: msg`That power source no longer exists.`,
  power_source_in_use: msg`Printers still draw from this power source. Point them elsewhere first.`,
  power_source_other_location: msg`That power source is in another location than the printer.`,
  unknown_power_source: msg`That power source no longer exists. Reload the page.`,
  camera_not_found: msg`The printer no longer has this camera. Reload the page.`,
  camera_unreachable: msg`The server cannot reach this camera.`,
  not_mjpeg: msg`This camera does not stream MJPEG, so the farm cannot relay it.`,
  public_url_missing: msg`Set the farm's public address first.`,
  webcam_not_found: msg`The printer no longer has this entry. Reload the page.`,
  printer_offline: msg`The printer is offline. Try again when it is back.`,
  lease_not_found: msg`The camera light lost track of this page. It starts again by itself.`,
  light_not_found: msg`That light no longer exists. Reload the page.`,
  light_address_refused: msg`The server does not call this address. Only addresses in private networks are allowed.`,
  light_name_taken: msg`Another light already has this name.`,
  printer_unreachable: msg`The printer did not answer. Check that it is on and try again.`,
  customer_not_found: msg`That customer no longer exists. Reload the page.`,
  customer_in_use: msg`Products or orders still name this customer. Archive it instead.`,
  part_not_found: msg`That part no longer exists. Reload the page.`,
  part_in_use: msg`Something still uses this part. Archive it instead.`,
  part_role_not_found: msg`That colour of the part no longer exists. Reload the page.`,
  same_part: msg`Choose another part to merge.`,
  merge_blocked: msg`Something in work tells the parts apart by colour.`,
  unnamed_role: msg`A part with several colours needs a name for each of them.`,
  role_mismatch: msg`The colours of the part changed meanwhile. Reload the page.`,
  last_role: msg`A part keeps at least one colour.`,
  product_not_found: msg`That product no longer exists. Reload the page.`,
  product_in_use: msg`Orders still use this product. Archive it instead.`,
  duplicate_part: msg`A part can appear only once in a product.`,
  archived_part: msg`This part is archived. Restore it first.`,
  unknown_part: msg`That part no longer exists. Reload the page.`,
  unknown_customer: msg`That customer no longer exists. Reload the page.`,
  external_service_not_found: msg`That service no longer exists. Reload the page.`,
  named_colour_not_found: msg`That named colour no longer exists. Reload the page.`,
  named_colour_in_use: msg`A colour rule of an order or a queue still names this colour.`,
  filament_effect_not_found: msg`That effect no longer exists. Reload the page.`,
  filament_effect_in_use: msg`A colour rule of an order or a queue still names this effect.`,
  filament_profile_not_found: msg`That filament profile no longer exists. Reload the page.`,
  filament_profile_in_use: msg`Plates still use this filament profile.`,
  mixed_combination: msg`This named colour holds filaments of another colour combination. A named colour holds either single colours or one combination.`,
  material_mismatch: msg`This printer profile already has a filament profile with that name for another material.`,
  unknown_filament: msg`Spoolman does not list this filament. Reload the page.`,
  density_changed: msg`The used-up spools now give another density. Reload the page and check the new value.`,
  density_not_correctable: msg`The used-up spools no longer offer a correction. Reload the page.`,
  materials_required: msg`Choose at least one material, or Any material.`,
  dates_over_total: msg`The earlier dates leave nothing of the total for the last one.`,
  dates_repeat: msg`Two dates of the order are the same.`,
  dates_after_deadline: msg`An earlier date has to come before the last one.`,
  unknown_effect: msg`The colour rule names an effect the farm no longer has. Choose another.`,
  unknown_colour: msg`The colour rule names a colour the farm no longer has. Choose another.`,
  plate_not_found: msg`That plate no longer exists. Reload the page.`,
  plate_has_versions: msg`This plate has versions. Archive it instead.`,
  role_unmapped: msg`A colour of a part has no slot in this version.`,
  unknown_slot: msg`A colour of a part points to a slot the version does not have.`,
  no_yields: msg`The version yields no part.`,
  service_yields: msg`A service plate yields no part.`,
  foreign_profile: msg`A slot uses a filament profile of another printer profile.`,
  upload_not_found: msg`This file is not waiting any more. Reload the page.`,
  upload_decided: msg`Someone linked or discarded this file already.`,
  upload_not_one_off: msg`This file is no longer among one-off files. Reload the page.`,
  invalid_object_map: msg`The objects do not match the file. Reload the file and try again.`,
  service_needs_new_plate: msg`Only a new plate can be a service plate.`,
  binary_gcode: msg`This is binary gcode (.bgcode), which Klipper does not read. Export plain gcode from the slicer.`,
  three_mf: msg`This is a 3MF, not gcode. Upload the gcode here. A slicer project goes with a version: press “Add project” on its row on the plate page, or in “Link the file”.`,
  not_gcode: msg`This is not a gcode file.`,
  thumbnail_not_found: msg`The file has no thumbnail.`,
  version_file_not_found: msg`This version has no such file.`,
  not_3mf: msg`This is not a 3MF project.`,
  sliced_file: msg`This is a sliced file without its models. Save the project in the slicer (File, Save project) and add that.`,
  too_many_entries: msg`The 3MF holds too many files to read.`,
  entry_too_large: msg`A part of the 3MF is too large to read.`,
  project_mismatch: msg`The project does not fit this version.`,
  project_not_found: msg`There is no slicer project here. Reload the page.`,
  project_exists: msg`This version has a slicer project already.`,
  fill_in_browser_only: msg`This farm fills beds in the browser only. Reload the page.`,
  fill_job_not_found: msg`This search is gone from the server. Reload the page.`,
  fill_bed_not_found: msg`A fuller bed has taken the place of one of these. Try again.`,
  fill_not_written: msg`The server could not write the project.`,
  slicer_endpoint_not_found: msg`This slicer endpoint is gone. Reload the page.`,
  slicer_endpoint_exists: msg`This printer profile has a slicer endpoint already. Replace its key instead.`,
  invalid_slicer_key: msg`The slicer endpoint’s address or key is wrong.`,
  token_needed: msg`An outside scheduler registers with an API token, not from a signed-in page.`,
  scheduler_not_registered: msg`This API token has registered no scheduler yet.`,
  batch_not_found: msg`That forecast question has ended.`,
  bad_window: msg`The window has to end after it starts.`,
  bad_condition: msg`A condition has no value yet: fill it in or remove it.`,
  too_many: msg`That is more than the row has left to make.`,
  team_not_found: msg`This team no longer exists. Reload the page.`,
  team_exists: msg`Another team has this name. Choose another one.`,
  bad_team: msg`A team needs a name and from 1 to 100 people.`,
  unknown_team: msg`A condition names a team that was deleted since. Take it out and save again.`,
  pause_not_found: msg`It is not paused any more. Reload the page.`,
  proposal_not_found: msg`The chat no longer has this. Write it once more.`,
  scheduler_taken: msg`Another API token already answers for this scheduler.`,
  scheduler_not_found: msg`That scheduler is no longer registered. Reload the page.`,
  unknown_scheduler: msg`That scheduler is not registered. Reload the page.`,
  queue_not_found: msg`That queue no longer exists. Reload the page.`,
  last_queue: msg`The last queue cannot be removed.`,
  order_mismatch: msg`The queues changed meanwhile. Reload the page.`,
  unknown_queue: msg`That queue no longer exists. Reload the page.`,
  manual_fixed: msg`The Manual queue cannot be renamed, given conditions, moved or deleted.`,
  no_name: msg`Give the queue a name.`,
  bad_colour: msg`Choose the queue's colour again.`,
  no_variant: msg`Choose at least one plate.`,
  no_target: msg`Say how many parts to make, more than 0 of each.`,
  mixed_parts: msg`The plates of a row must make the same parts.`,
  plate_archived: msg`An archived plate does not print. Choose another plate.`,
  plate_in_rows: msg`Queue rows print this plate. Say what they do, then archive it.`,
  row_not_found: msg`That row no longer exists. Reload the page.`,
  row_mismatch: msg`That row does not print this plate.`,
  row_closed: msg`The order of that row is paused or closed.`,
  unknown_printer: msg`That printer no longer exists. Reload the page.`,
  order_not_found: msg`That order no longer exists. Reload the page.`,
  version_not_found: msg`That plate version no longer exists. Reload the page.`,
  bed_measurement_refused: msg`The bed cannot be measured on this printer now.`,
  no_marked_file: msg`The newest version has no file for printers.`,
  push_device_not_found: msg`That device is no longer on your list. Reload the page.`,
  unknown_push_service: msg`This browser’s push service is not one the farm sends to. Use Chrome, Edge, Firefox or Safari.`,
  push_not_delivered: msg`The browser’s push service did not take the first message, so push stays off. Try again in a moment.`,
  wrong_profile: msg`A chosen printer has another profile than this plate.`,
  no_space: msg`A chosen printer has too little free space for this file.`,
  distribution_not_found: msg`This distribution is gone.`,
  other_profile: msg`This file was sliced for another printer profile.`,
  bed_too_small: msg`The objects of this file do not fit this printer's bed.`,
  too_many_tools: msg`This file needs more tools than this printer has.`,
  no_file: msg`This version has no file to print.`,
  waiting_upload: msg`This file still waits for someone to link it.`,
  copy_mode: msg`This file sets copy or mirror mode, which the manager does not start.`,
  mode_mismatch: msg`The file is for another printer mode.`,
  one_off_pause_change: msg`Filament changes at a pause need a plate.`,
  offline: msg`The printer is offline.`,
  paused: msg`The printer is paused.`,
  heating: msg`The printer is heating for something else.`,
  out_of_service: msg`The printer is out of service.`,
  start_in_progress: msg`A start is under way on this printer.`,
  action_in_progress: msg`Another action is under way on this printer. Try again when it is done.`,
  action_waiting: msg`Klipper is still running a command, and a pause or cancel waits for it. The emergency stop still works.`,
  stop_in_progress: msg`An emergency stop or a restart is finishing on this printer. Try again in a moment.`,
  needs_check: msg`The printer needs a check first.`,
  not_cleared: msg`The printer's plate is not cleared yet.`,
  restart_waiting: msg`A restart waits for this printer to be free. No print starts until it went through.`,
  filament_change_open: msg`The filament of this printer is being changed. Finish or stop the change first.`,
  no_filament_change: msg`The filament change has ended already.`,
  change_moved_on: msg`The filament change has moved on. Look at the step it is at now.`,
  spool_not_recorded: msg`Say which spool you put in first.`,
  spool_not_found: msg`Spoolman has no such spool. Choose another one.`,
  no_filament: msg`The printer has no filament. Load a spool first.`,
  print_blocked: msg`A print block is in force on this printer.`,
  override_needed: msg`Your account may not do this.`,
  not_heating: msg`No heater of this printer is on.`,
  heaters_off_failed: msg`The printer did not take the command. Its heaters may still be on.`,
  too_late: msg`The start has gone too far to cancel.`,
  not_unclear: msg`This start is no longer unclear. Reload the page.`,
  version_not_printable: msg`This version has no file, print time or bed temperature, so it cannot print.`,
  parts_differ: msg`Queue rows print this plate, and that version makes other parts than they count. Change or finish those rows first.`,
  last_version: msg`A plate keeps at least one version. Archive the plate instead.`,
  version_in_use: msg`A print uses this version. Wait until it ends.`,
  not_paused: msg`The print is not paused any more. Reload the page.`,
  resume_failed: msg`The printer did not take it. Press Resume on the printer.`,
  not_explained: msg`The farm has no explanation for this stop.`,
  not_at_change: msg`The print no longer waits for this filament change. Reload the page.`,
  not_ready: msg`Klipper on this printer is not ready.`,
  no_print: msg`The printer has no print to do this with.`,
  not_supported: msg`This printer does not offer this command.`,
  unknown_heater: msg`The printer has no such heater.`,
  not_a_step: msg`This distance is not one of the steps.`,
  too_far: msg`The Z offset of this print would go beyond 1 mm.`,
  force_move_off: msg`The printer's config does not allow forced moves.`,
  no_binding: msg`Nothing is set to run for this. Set a macro in the printer's maintenance settings.`,
  macro_missing: msg`The printer does not have this macro.`,
  macro_not_allowed: msg`This macro is not allowed on this printer.`,
  temperature_needed: msg`Enter the nozzle temperature.`,
  unknown_tool: msg`The printer has no such tool.`,
  nothing_to_save: msg`There is nothing to save to the printer's config.`,
  command_failed: msg`The printer refused the command.`,
  unknown_fan: msg`The printer has no such fan to set.`,
  no_result: msg`The macro measured nothing. Check that it runs SCREWS_TILT_CALCULATE.`,
  unknown_object: msg`The print has no such object. Reload the picture.`,
  last_object: msg`This is the last object still printing. Cancel the print instead.`,
  set_by_environment: msg`The server’s environment sets this value. Change it there and restart the server.`,
  printer_has_run: msg`The printer has a print that has not ended.`,
  version_without_file: msg`This version has no file for printers.`,
  printer_file_in_use: msg`The printer has this file loaded, so it stays as it is.`,
  printer_upload_failed: msg`The printer did not take the file. Try again in a moment.`,
  file_printing: msg`A printer is printing this file. Try again after the print.`,
  order_not_active: msg`The order’s state does not allow this. Reload the page.`,
  archived_target: msg`An archived product or part cannot go in a new order.`,
  invalid_rule: msg`A colour rule names a part or a colour this order does not have.`,
  spoolman_exists: msg`The farm already has a Spoolman. Filament and spool numbers of two Spoolman instances overlap, so the farm works with one.`,
  spoolman_address_refused: msg`Use an http or https address without a login. Enter the login and password in their own fields.`,
  ai_connection_not_found: msg`This AI connection no longer exists. Reload the page.`,
  ai_connection_name_taken: msg`Another AI connection already has this name.`,
  unknown_ai_preset: msg`The farm does not know this provider. Reload the page.`,
  ai_address_required: msg`Enter the address of the API.`,
  ai_use_not_found: msg`The farm does not know this use. Reload the page.`,
  ai_use_needs_images: msg`This use needs a model that accepts images.`,
};

function isErrorCode(code: unknown): code is Exclude<ErrorCode, BackupErrorCode> {
  return typeof code === 'string' && Object.hasOwn(ERROR_TEXTS, code);
}

/**
 * What an API error body (`{ error, code }`) means, in the app language when the code is known and
 * in the server's words otherwise; null when there is nothing to show.
 */
export function errorMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const { message, error, code, retryAfterSec } = body as {
    message?: unknown;
    error?: unknown;
    code?: unknown;
    retryAfterSec?: unknown;
  };
  if (code === 'too_many_attempts' && typeof retryAfterSec === 'number') {
    return tooManyAttemptsText(retryAfterSec);
  }
  if (isErrorCode(code)) return i18n._(ERROR_TEXTS[code]);
  if (typeof message === 'string') return message;
  return typeof error === 'string' ? error : null;
}

/**
 * Password checks are locked for a while after too many failures (`too_many_attempts`); this says
 * for how long, in whole minutes rounded up.
 */
export function tooManyAttemptsText(retryAfterSec: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSec / 60));
  return i18n._(
    msg({
      message: plural(minutes, {
        one: 'Too many failed attempts. Try again in # minute.',
        other: 'Too many failed attempts. Try again in # minutes.',
      }),
    }),
  );
}

/** A request the server answered with an error status. */
export class ApiError extends Error {
  readonly status: number;
  /** The error code of the body, when the caller read one. */
  readonly code: string | null;

  constructor(request: string, status: number, code: string | null = null) {
    super(`${request} answered ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Retries left after the first failure; enough to ride out a server restart. */
const QUERY_RETRIES = 3;

/**
 * 5xx answers that come back the same on a retry. A printer database that refused the token or did
 * not answer is asked again by every retry, which only spends its rate limit.
 */
const FINAL_CODES: ReadonlySet<string> = new Set(['catalog_token_rejected', 'catalog_unavailable']);

/**
 * Whether a failed query is worth another try. A 4xx answer, such as a missing permission, comes
 * back the same, so it is shown at once, and so is a 5xx answer whose code says it will; other
 * network failures and 5xx answers are retried.
 */
export function retryQuery(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  if (error instanceof ApiError && error.code !== null && FINAL_CODES.has(error.code)) return false;
  return failureCount < QUERY_RETRIES;
}

export interface ApiOptions {
  /** Where the server is; the browser's own origin in the app. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Called when the server answers 401 to anything but a sign-in attempt. */
  onUnauthorized: () => void;
  /** Called when the server answers 403: the user's permissions may have changed. */
  onForbidden?: () => void;
}

/**
 * The typed API client for the app. The browser sends the `pb_session` cookie by itself: requests go
 * to the same origin and fetch's default credentials mode (`same-origin`) includes it.
 */
export function createApi(options: ApiOptions): Api {
  const api = createPlasticBarrelClient(
    options.baseUrl,
    options.fetch === undefined ? {} : { fetch: options.fetch },
  );
  api.use({
    onResponse({ request, response }) {
      if (response.status === 401 && new URL(request.url).pathname !== '/api/auth/login') {
        options.onUnauthorized();
      }
      if (response.status === 403) options.onForbidden?.();
    },
  });
  return api;
}

export const ApiContext = createContext<Api | null>(null);

export function useApi(): Api {
  const api = useContext(ApiContext);
  if (api === null) throw new Error('useApi needs an ApiContext provider');
  return api;
}
