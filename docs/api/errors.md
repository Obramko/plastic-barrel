# Errors

Every error answer has a JSON body with two fields:

```json
{ "error": "Username already taken", "code": "name_taken" }
```

- `code` is a stable name. Clients decide what to do and what to show from it, in their own
  language. Codes are never renamed once released; new ones may be added, so treat an unknown code
  like the HTTP status alone.
- `error` is an English sentence for people reading logs or using `curl`. Its wording may change, and
  it may name the printers, roles or settings involved.

`code` is missing in two cases:

- The server failed in a way it did not expect (`500` or another `5xx`). The body is then always
  `{ "error": "Internal server error" }`; what went wrong is written to the server log, never to the
  answer.
- A part of the server outside the API's own routes refused the request with a `4xx` that has no
  code in the list. The status and `error` are passed on; a code of its own, such as a database or
  plugin code, never is.

The OpenAPI document (`/api/openapi.json`) lists the codes as an enum on every error body.

| Code | Status | Meaning |
|---|---|---|
| `invalid_request` | 400, 413, 415 | The request did not match its schema, or the body was malformed or too large. `error` says which field. |
| `authentication_required` | 401 | No valid session cookie or API token. |
| `invalid_credentials` | 401 | Wrong username or password at sign-in. Unknown users get the same answer. |
| `wrong_current_password` | 400 | Changing your own password (`POST /api/auth/password`) with a current password that is not yours. Nothing changed. |
| `too_many_attempts` | 429 | Too many wrong passwords, at sign-in or as the current password of a password change. The body's `retryAfterSec` and the `Retry-After` header give the seconds to wait. Unknown users get the same answer. |
| `missing_permission` | 403 | The caller lacks the route's permission (`docs/api/permissions.md`). |
| `kiosk_forbidden` | 403 | A kiosk screen called a route that is not for kiosks, such as the users list or a person's own settings. A kiosk reaches only what a screen at the printers needs, whatever its roles hold (`docs/api/permissions.md`, "Kiosks"). |
| `kiosk_not_found` | 404 | No kiosk with this id (`/api/kiosks/{id}`). |
| `kiosk_name_taken` | 400 | Another kiosk has this name. |
| `screen_not_found` | 404 | The kiosk has no connected screen with this id. |
| `shows_not_found` | 400 | A location, place or printer a kiosk should show does not exist. |
| `pairing_not_found` | 404 | A QR pairing that is unknown, expired or already used: approving it, or claiming it with a secret it does not have. |
| `wrong_code` | 400 | A typed kiosk code that is wrong, used or expired (`POST /api/kiosk/redeem`). Five in a minute from one address answer `too_many_attempts` for a minute. |
| `session_required` | 403 | The action works only from a signed-in browser session, never with an API token: changing your own settings or password, managing your passkeys, marking notifications read, creating chat link codes, connecting and disconnecting AI clients. |
| `feature_off` | 404 | The address belongs to an optional feature that the farm has switched off, such as AI clients (`aiClientsFeature`). |
| `not_found` | 404 | No route for this method and path, such as an API path the server does not have. A missing printer, place or user has its own code, such as `printer_not_found`. |
| `not_read_in_batch` | 400 | A read of `POST /api/reads` names a route that does not answer with JSON, such as a picture, a file or a camera stream; it is not run. |
| `cross_origin` | 403 | A browser opened the event stream, or called `/mcp`, from another site. |
| `password_required` | 409 | Unlinking your Google account (`DELETE /api/me/identities/google`) while your account has no password, which would leave nothing to sign in with. Set a password first. |
| `identity_not_linked` | 404 | Unlinking a Google account when none is linked to yours. |
| `unknown_setting` | 400 | A settings body names a key the server does not know. |
| `farm_only_setting` | 400 | A personal override was sent for a farm-only setting, such as `onMyWayTimeoutMin`. |
| `personal_setting` | 400 | A farm value was sent for a setting each person holds alone, such as the sort of the one table on the farm page (`displaySortComputer`). |
| `kiosk_setting` | 400 | A person's own value was sent for a kiosk setting, such as `kioskSize`; the farm and each kiosk hold those. |
| `printer_only_setting` | 400 | A farm value was sent for a setting that only a printer model, a printer profile or a printer holds, such as whether the printer takes UTF-8 in file names (`printerFileNamesUtf8`). |
| `not_overridable_setting` | 400 | A printer model's or a printer's value was sent for a setting that cannot be set there; only `coolingMin` and `offlineNotifyMin` can. |
| `invalid_setting` | 400 | A value the schema cannot check is wrong, such as an unknown time zone, or `null` for a farm value. |
| `clearing_range_inverted` | 400 | A settings change would leave the shortest clearing time (`clearMinS`) above the longest (`clearMaxS`). A person's change counts the farm values they follow. |
| `printer_not_found` | 404 | No printer with that id; for a list of ids, `error` names the unknown ones. |
| `no_filament_known` | 409 | "Spool replaced" on a printer with no Spoolman spool and no filament entered by hand: there is nothing to replace. |
| `no_unused_spool` | 409 | "Spool replaced" found no unused spool of the printer's filament in Spoolman that another printer does not already hold; add one in Spoolman. Nothing changed. |
| `spoolman_unreachable` | 503 | The printer's Spoolman could not be asked or did not take the change, or the farm has no list of filaments from its own Spoolman yet; nothing changed. |
| `spool_on_other_printer` | 409 | The spool is active on another printer; the body's `printer` names it. Send `takeFromPrinterId` with that printer's id to take the spool off it. |
| `spool_printing` | 409 | The printer named in the body's `printer` heats, prints or is paused with this spool, so it cannot be taken off. |
| `spoolman_unconfigured` | 409 | Unlinking a spool (`PUT /api/printers/{id}/loaded`) needs the farm's Spoolman; the farm has none. Nothing changed. |
| `several_tools` | 409 | The printer keeps a spool per tool in its tool macros, so unlinking a spool needs `tool`. Nothing changed. |
| `no_such_tool` | 409 | `tool` names a tool the printer has no tool macro for, or the printer has no tool macros. Nothing changed. |
| `tool_spool_kept` | 409 | The tool still names its old spool after the farm changed it, for example because a macro of the printer puts it back. Clear it on the printer. |
| `tool_keeps_no_spool` | 409 | The tool's macro has no `spool_id` variable, so the farm can put a spool on it only while it is the active tool. |
| `invalid_entries` | 400 | The list of what is loaded without tracking is empty, names a filament profile or a named colour the farm does not have, or names a profile twice. Nothing changed. |
| `printer_not_started` | 500 | The printer was stored but the core could not start it. |
| `printer_unreachable` | 503 | The printer could not be asked for its lights (`GET /api/printers/{id}/light-candidates`): it is offline, or it cannot report lights. Nothing changed. |
| `plate_in_use` | 409 | A plate cannot be cleared while a print is on it; nothing was cleared. |
| `stale_clear` | 409 | A clear named a run that no longer waits on that printer's plate: another print ended there, or the plate was cleared already. Nothing was cleared; the message names the printers. |
| `subject_not_found` | 404 | A question names a printer or a print that does not exist, or that the person, or the group they ask in, may not see. |
| `nothing_to_confirm` | 409 | A start confirmation for a printer with no reserved start that waits for one. No scheduler reserves starts now, so every confirmation gets it. Nothing changed. |
| `start_changed` | 409 | A start confirmation for a start that is no longer the one the person saw: another spool is on the printer, or the scheduler picked another plate. Nothing was linked or started; read the decision again. |
| `reject_above_yield` | 400 | A clear named more rejects of a part than the run on the plate made. Nothing was cleared; the message names the printers. |
| `reject_below_skipped` | 400 | `PUT /api/print-runs/{id}/rejects` gave a part fewer rejects than the objects the printer skipped: skipped objects count as rejects and the count cannot go below them. Nothing was changed; the message names the part. |
| `reject_reason_not_found` | 400 | A reason for rejects that is not on the farm's list (`GET /api/reject-reasons`): unknown, or taken off it. Nothing was cleared or changed. A run may keep the reason it has. |
| `run_has_no_rejects` | 409 | `PUT /api/print-runs/{id}/reject-reason` for a run with no rejected parts that waits for no numbers either. |
| `repeat_file_gone` | 409 | `POST /api/printers/{id}/repeat` found that the last print was a one-off file that has since been deleted. A clear with the outcome `repeat` clears the plate anyway and answers that the repeat did not start (`file_gone`). |
| `repeat_no_version` | 409 | `POST /api/printers/{id}/repeat` found neither a plate version nor a one-off file to print again: the last print was started elsewhere, or there is none. A clear with the outcome `repeat` clears the plate anyway and answers that the repeat did not start (`no_version`). |
| `repeat_needs_check` | 409 | `POST /api/printers/{id}/repeat` on a printer that waits for a check. A person marks it checked first. A clear with the outcome `repeat` clears the plate instead and answers that the repeat did not start (`needs_check`). |
| `run_not_settled` | 409 | The run is still printing or its plate waits to be cleared, so its rejects cannot be changed yet. |
| `run_delivered_nothing` | 409 | The run was cancelled or failed and delivered no parts, so it has no rejects to change. |
| `no_details_mark` | 409 | The run carries no `details` mark, so there is nothing to confirm or finish. |
| `run_has_no_details` | 409 | A run ticked for a recount waits for no details, so it cannot take part in it. Nothing was changed. |
| `recount_row_invalid` | 400 | A recount row names a part or filament no ticked run yields, counts more good or rejected parts than were printed, disagrees with itself or is given twice. Nothing was changed; the message names the row. |
| `run_has_version` | 409 | `POST /api/print-runs/{id}/bind` (or its options) on a run that has a plate version already. Binding is for external prints only, and only once. |
| `run_not_external` | 409 | A run the manager started was asked to be bound to a plate. Only a print the manager did not start can be. |
| `run_not_ended` | 409 | A run named in `alsoRunIds` of a bind still prints. Only ended runs are bound along with another. |
| `run_not_same_file` | 400 | A run named in `alsoRunIds` of a bind is of another file or another printer than the run being bound. Nothing was changed. |
| `plate_profile_mismatch` | 409 | `POST /api/print-runs/{id}/bind` with a version of a plate made for another printer profile than the run's printer has. `GET /api/print-runs/{id}/bind-options` lists only the plates of the printer's profile. Nothing was changed. |
| `printer_has_blocks` | 409 | An archived printer cannot be deleted while an open print block is set on it. Lift the block first. |
| `printer_folder_self` | 409 | A printer cannot take its files from its own folder. |
| `printer_folder_gone` | 409 | The printer named for `filesFromPrinterId` is not on the farm. |
| `printer_folder_not_own` | 409 | The printer named for `filesFromPrinterId` takes its files from another one. Name that one instead. |
| `printer_folder_in_use` | 409 | Other printers take their files from this one, so it cannot take its files from another. |
| `printing` | 409 | A printer cannot be archived while it is printing or paused (a print that is still heating counts as printing). `error` names the state, and the body adds `state`. Nothing was archived. |
| `not_archived` | 409 | The request needs a printer that is in the archive, such as deleting it, and this one is on the farm. |
| `config_version_not_found` | 404 | The printer has no backed-up configuration version with that number. |
| `diff_too_large` | 422 | Two configuration versions differ too much to compare in reasonable time. |
| `already_shut_down` | 409 | An emergency stop found Klipper shut down or in error already: the printer is stopped. Nothing was sent. |
| `emergency_stop_failed` | 502 | The printer did not take an emergency stop, or did not answer. It may still be running, so stop it at the machine. A start not yet at the printer is cancelled even so; a run on the printer stays as it was. |
| `not_shut_down` | 409 | A restart found Klipper running or starting: it needs none, and a restart would end what the printer is doing. A firmware restart goes anyway when the request says `interrupt`. Nothing was sent. |
| `restart_failed` | 502 | The printer did not take a restart of Klipper, or did not answer. Klipper may be coming back anyway, so look at the printer before you press it again. |
| `place_not_found` | 404 | No place with that id. |
| `unknown_place` | 400 | A placement names a place that does not exist. |
| `outside` | 400 | A placement's cell lies outside its place. |
| `occupied` | 409 | Another printer stands in that cell. |
| `shrink` | 400 | A place cannot get smaller than the cells its printers stand in. |
| `place_has_blocks` | 409 | A place cannot be deleted while an open print block is set on it. Lift the block first. |
| `location_not_found` | 404 | No location with that id. |
| `location_has_places` | 409 | A location cannot be deleted while it has places; `error` names one. Move or delete them first. |
| `location_is_default` | 409 | The default location cannot be deleted; it is where new places and printers go. |
| `location_power_in_use` | 409 | A location cannot be deleted while a printer elsewhere still uses one of its power sources, as after its place moved; `error` names the printer. Give it another power source first. |
| `location_required` | 400 | The farm has several locations and the request did not name one, such as an "I'm going" without `locationId`. |
| `power_source_not_found` | 404 | No power source with that id. |
| `camera_not_found` | 404 | The printer has no camera of that name (`POST /api/camera-leases`). |
| `lease_not_found` | 404 | No live camera lease with that id for this session or token: it ran out, ended at the idle limit, was given back, or belongs to someone else. |
| `light_not_found` | 404 | No light with that id: a manual mode was set on an id no printer or shared light has, or a shared light to change or delete does not exist. |
| `light_address_refused` | 400 | The address of a WLED light is not allowed: it is not a valid address, or it is not in a private network (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) and the server was not started with the setting that lifts the limit. `error` says which. Nothing was saved. |
| `light_name_taken` | 409 | Another shared light already has that name. |
| `power_source_in_use` | 409 | A power source cannot be deleted while printers draw from it; `error` names one. Point them to another source or to none first. |
| `power_source_other_location` | 400 | A printer was given a power source in another location than the one it stands in. Pick a source of its location, or move the printer. |
| `unknown_power_source` | 400 | A printer was given a power source that does not exist. |
| `exception_not_found` | 404 | No schedule exception with that id. |
| `block_not_found` | 404 | No print block in force or scheduled with that id; a lifted block is gone for this purpose. |
| `unknown_block_target` | 400 | A print block was set on a location, place or printer that does not exist. |
| `model_not_found` | 404 | No printer model with that id. |
| `profile_not_found` | 404 | No printer profile with that id. |
| `unknown_model` | 400 | A profile names a printer model that does not exist. |
| `unknown_profile` | 400 | A printer, a filament profile or a plate was given a printer profile that does not exist, or a deleted profile's printers were to move to one. |
| `model_in_use` | 409 | A model cannot be deleted while a printer has one of its profiles; `error` names the printers. |
| `profile_in_use` | 409 | A profile cannot be deleted while a printer has it unless `replacementProfileId` names where its printers move; `error` names the printers. |
| `invalid_replacement` | 400 | The printers of a deleted profile can only move to another profile of the same model. |
| `invalid_image` | 400 | No longer sent: a picture upload that is not a PNG, JPEG or WebP picture now answers `file_type_not_allowed` (415), and one that is too big `file_too_large` (413). The code stays listed because codes are never removed. |
| `image_not_found` | 404 | No picture with that id, or no model and no printer shows the file with that id. |
| `catalog_source_not_found` | 404 | No printer database with that id; the Orca Slicer one is `orca`. |
| `catalog_entry_not_found` | 404 | The printer database has no such vendor or model. |
| `catalog_rate_limited` | 429 | The printer database (GitHub) limited the server's requests. The body adds `retryAt` (when to try again, or null) and `tokenUsed`; a GitHub token in Farm settings raises the limit. `Retry-After` says the same in seconds. |
| `catalog_token_rejected` | 502 | GitHub refused the farm's GitHub token. Replace or remove it in Farm settings. |
| `catalog_unavailable` | 502 | The printer database could not be reached or answered something unreadable. |
| `user_not_found` | 404 | No user with that id. |
| `name_taken` | 400, 409 | Another user has that username (400), another role has that machine name (400), another printer on the farm has that name (409, when creating, renaming or restoring a printer), or another customer or named colour has that name (409). |
| `unknown_roles` | 400 | A user was given a role that does not exist. |
| `cannot_delete_self` | 400 | Users cannot delete themselves. |
| `cannot_block_self` | 400 | Users cannot block themselves. |
| `public_url_missing` | 409 | The farm has no public address, which the request needs for a link. Set it in Farm settings or as `PB_WEB_URL`. |
| `user_blocked` | 400 | A password reset link was asked for a blocked user. Unblock them first. |
| `invalid_reset_link` | 400 | A password reset link is unknown, was used, ran out, was replaced by a newer one or belongs to a blocked user. |
| `passkeys_unavailable` | 409 | Passkeys cannot work at the farm's public address: it is not set, does not use HTTPS or is an IP address. `GET /api/me/passkeys` says which. |
| `passkey_refused` | 400 | The passkey is unknown, does not answer this browser's challenge, did not check the person, was made at another address or counts backwards like a copy. |
| `passkey_not_found` | 404 | You have no such passkey. |
| `too_many_passkeys` | 409 | A person can have 20 passkeys at most. |
| `last_admin` | 400 | The last user with the `admin` role who is not blocked cannot lose it, be deleted or be blocked. |
| `admin_role_protected` | 400 | The admin role cannot be deleted, restored or given other permissions; it always holds every permission. Its labels can change. |
| `invalid_role` | 400 | A new role needs a machine name of lower-case letters, digits and underscores (starting with a letter) and a label in at least one language; a label cannot be blank. |
| `role_not_found` | 404 | There is no role with that name to change, or the name is not a built-in role that could be restored. |
| `unknown_permissions` | 400 | The farm knows none of these permissions. A role may keep a permission a later version dropped, but cannot be given a new unknown one. |
| `client_unchecked` | 400 | The farm could not read who the AI client is, or the request does not come from it. |
| `permissions_not_held` | 400 | A token was asked for permissions its owner does not have. |
| `invalid_link_code` | 400 | A chat link code is unknown, already used or expired. |
| `invalid_link_offer` | 400 | An offer to link a chat, from a button the bot sent, is unknown, already used or expired. |
| `link_not_found` | 404 | No chat of that channel is linked at that address. |
| `not_configured` | 409 | The farm has not set up what the request needs, such as a service account key for short-lived Google Chat credentials. |
| `credentials_refused` | 502 | The outside service refused to give a short-lived token for the farm's key, or could not be reached. |
| `invalid_quiet_week` | 400 | Quiet hours have more than one window on a weekday. |
| `invalid_quiet_until` | 400 | "Do not disturb" ends before now or more than a week ahead. |
| `message_not_found` | 404 | The record of sent messages has no message of that channel with that id. |
| `not_on_my_way` | 404 | The person is not the one on the way to the farm, so there is nothing of theirs to take back. |
| `no_visit_planned` | 409 | Nobody can go on the way to the location: no visit is due or planned there (its `next` in `GET /api/visit` is null). An "I'm going" button left on an old reminder gets this. |
| `no_call` | 409 | A chat answered a visit's call (`POST /api/channel-links/{channel}/{address}/visit/{answer}`) while no visit calls at the location: the visit ended or was never called. |
| `cannot_postpone` | 409 | "I'll go on the next one" while no printer of the plan follows soon after the call, or the oldest plate has waited longer than the minimum interval between visits (notifications design 5.3). |
| `customer_not_found` | 404 | No customer with that id. |
| `customer_in_use` | 409 | A customer cannot be deleted while a product or an order names it; `error` names one. Archive the customer instead. |
| `part_not_found` | 404 | No part with that id. |
| `part_in_use` | 409 | A part cannot be deleted while anything refers to it, such as a product's BOM line; `error` names one. Archive the part instead. |
| `part_role_not_found` | 404 | The part has no colour (role) with that id. |
| `same_part` | 400 | A merge names no other part, the part itself, or a part twice. |
| `merge_blocked` | 409 | Something in work tells the parts of a merge apart by colour, or they have different numbers of colours; `obstacles` names each case. |
| `unnamed_role` | 400 | A part with more than one colour needs a name for each: name the first colour before adding a second, and do not clear a name while the part has several. |
| `role_mismatch` | 400 | A new order of a part's colours must list every colour of the part exactly once, and a merge pairs every colour of the merged part with a different one of the part that stays. |
| `last_role` | 409 | A part keeps at least one colour, so its last one cannot be removed. |
| `product_not_found` | 404 | No product with that id. |
| `product_in_use` | 409 | A product cannot be deleted while an order refers to it; archive it instead. |
| `duplicate_part` | 400 | A part appears once per product; two BOM lines named the same part. |
| `archived_part` | 400 | An archived part cannot go on a new BOM line or be merged. Restore the part first. |
| `unknown_part` | 400 | A BOM line names a part that does not exist. |
| `unknown_customer` | 400 | A product names a customer that does not exist. |
| `named_colour_not_found` | 404 | No named colour with that id. |
| `named_colour_in_use` | 409 | A named colour cannot be deleted while the colour rule of an active or paused order, or of a queue row with parts to make, names it. The body also carries `usage`: the `order`, or the `queue` of a row outside orders. |
| `unknown_colour` | 400 | A colour rule names a named colour the farm does not have or has deleted. |
| `filament_effect_not_found` | 404 | No filament effect with that id. |
| `filament_effect_in_use` | 409 | A filament effect cannot be deleted while the colour rule of an active or paused order, or of a queue row with parts to make, names it. The body also carries `usage`, as for `named_colour_in_use`. |
| `unknown_effect` | 400 | A colour rule names an effect the farm does not have or has deleted. |
| `filament_profile_not_found` | 404 | No filament profile with that id. |
| `filament_profile_in_use` | 409 | A filament profile cannot be deleted while a plate version has a slot of it. The body also carries `usage`: `plateVersions` and the `plates` those versions belong to. |
| `mixed_combination` | 409 | A named colour holds either filaments of one colour or filaments of one combination of colours and kind (coextruded or one after another), never a mix; this filament differs from those it already holds. |
| `material_mismatch` | 409 | The printer profile already has a filament profile with that name, for another material. |
| `unknown_filament` | 400 | The farm's Spoolman lists no filament with that id. |
| `density_changed` | 409 | The filament's used-up spools now give another density than the one sent, because Spoolman's lists changed since the page was read. Nothing was written; read the density again and confirm the new value. |
| `density_not_correctable` | 409 | The filament's used-up spools offer no correction: fewer than 2 spools are left, or their density is less than 2 % away from Spoolman's. Nothing was written. |
| `materials_required` | 400 | A colour rule names no materials: send one or more, or null for "Any material". The `filament` mode needs none. |
| `plate_not_found` | 404 | No plate with that id. |
| `plate_has_versions` | 409 | A plate with versions cannot be deleted; archive it instead. |
| `upload_not_found` | 404 | No upload with that id. |
| `upload_decided` | 409 | The upload was confirmed or discarded already; nothing changed. |
| `upload_not_one_off` | 409 | A start or its preview named an upload that is not a one-off file: it waits, was linked to a plate or was discarded. Nothing started. |
| `invalid_object_map` | 400 | A confirmation's objects are not the file's objects in the file's order. |
| `service_needs_new_plate` | 400 | A confirmation asked for a service plate with an existing plate; only a new plate can be made a service plate. |
| `binary_gcode` | 415 | The file is binary gcode (`.bgcode`), which Klipper does not read; export plain gcode from the slicer. |
| `three_mf` | 415 | The file is a 3MF project, not gcode; slice it first. |
| `not_gcode` | 415 | The file does not start like gcode. |
| `thumbnail_not_found` | 404 | The upload's file has no thumbnail. |
| `not_3mf` | 415 | The file is not a 3MF: no zip, a damaged one, or no `3D/3dmodel.model` in it. |
| `sliced_file` | 415 | The 3MF is a sliced file packed without its models (`.gcode.3mf`), not a project; save the project in the slicer instead. |
| `too_many_entries` | 415 | The 3MF has more than 10 000 entries. |
| `entry_too_large` | 415 | An entry the farm reads from the 3MF unpacks to more than its limit. |
| `project_mismatch` | 409 | The project does not fit the plate version: no plate matched, a plate must be picked, or settings differ. The body's `check` says how; send `accept=mismatch` to attach it anyway. |
| `project_not_found` | 404 | The plate version or upload has no slicer project. |
| `fill_in_browser_only` | 403 | The farm fills beds in the browser only (setting `fillComputeAt`), so the server starts no search. |
| `fill_job_not_found` | 404 | The caller has no such search for filled beds, or it has no such project. |
| `fill_bed_not_found` | 404 | A project was asked for with a count that has no bed. |
| `fill_not_written` | 409 | The project with the filled beds could not be written: a source project cannot be read, or the work took more memory than the server gives it. |
| `slicer_endpoint_not_found` | 404 | No slicer endpoint with that id. |
| `slicer_endpoint_exists` | 409 | The printer profile has a slicer endpoint already; replace its key instead. |
| `invalid_slicer_key` | 403 | A slicer endpoint was called with a wrong address or key, or none. Nothing was stored. |
| `version_file_not_found` | 404 | The plate version has no file in that role, such as a version made before M2b without a marked copy. |
| `role_unmapped` | 400 | A plate version leaves a colour of a part it yields without a slot. |
| `unknown_slot` | 400 | A plate version maps a colour to a slot it does not have. |
| `no_yields` | 400 | A plate version yields no part. |
| `service_yields` | 400 | A version of a service plate yields a part, or a confirmation that makes a service plate names a part, a colour map or a product; a service plate yields none. |
| `foreign_profile` | 400 | A slot of a plate version uses a filament profile of another printer profile than the plate's. |
| `queue_not_found` | 404 | No queue with that id. |
| `last_queue` | 409 | No longer sent: the M2c queues are gone (scheduler rethink stage 4). |
| `order_mismatch` | 400 | A new order of the queues must list every queue of the location or printer but Manual exactly once. |
| `unknown_queue` | 400 | A request names a queue that does not exist. |
| `manual_fixed` | 409 | The Manual queue cannot be renamed, given conditions, moved or deleted. |
| `no_name` | 400 | A queue a person adds needs a name. |
| `bad_colour` | 400 | A queue's colour is neither a palette name (`series-1` to `series-8`) nor `#rrggbb` in lower case. |
| `no_variant` | 400 | A row needs at least one plate. |
| `no_target` | 400 | A row needs a target of more than 0 for each part its plates make. |
| `mixed_parts` | 400 | The plates of a row must make the same parts, and the target must name exactly those. |
| `row_not_found` | 404 | No queue row with that id. |
| `row_mismatch` | 400 | A start names a row whose plates do not include the plate started. |
| `row_closed` | 409 | A start names a row of a paused or cancelled order, or a row that needs nothing more. |
| `unknown_printer` | 400 | A request names a printer that does not exist, such as one a queue is to be served by. An archived printer may be listed; it keeps its place. |
| `order_not_found` | 404 | No order with that id. |
| `version_not_found` | 404 | No plate version with that id. |
| `bed_measurement_refused` | 409 | A bed measurement cannot start on that printer now; `reason` says why: `unavailable`, `not_ready`, `awaiting_clear`, `busy`, `running` or `out_of_service_unconfirmed`. Nothing was sent to the printer. |
| `no_marked_file` | 409 | The plate's newest version has no file for printers. |
| `wrong_profile` | 409 | A named printer has another profile than the plate. |
| `token_needed` | 400 | An outside scheduler registered from a signed-in session; it registers with an API token, which then answers for it. |
| `scheduler_taken` | 409 | Another API token answers for this scheduler id. The id passes to a new token once the old one is revoked. |
| `scheduler_not_found` | 404 | No outside scheduler is registered with this id. |
| `unknown_scheduler` | 400 | A queue was given a scheduler that is neither the simple player nor a registered outside scheduler. |
| `scheduler_not_registered` | 409 | An API token with `scheduler.decide` read or answered requests before it registered a scheduler (`PUT /api/schedulers/{id}`). |
| `batch_not_found` | 404 | A batch of imagined situations that has ended, or that belongs to another scheduler. |
| `too_many` | 409 | A split takes more parts than the row has left to make, or all of its target; move the row instead. |
| `bad_window` | 400 | A queue's window ends at or before its start. |
| `team_not_found` | 404 | No team has this id. |
| `team_exists` | 409 | Another team has this name; the case of the letters makes no difference. |
| `bad_team` | 400 | A team's name is empty or longer than 60 characters, or it has no people or more than 100. |
| `unknown_team` | 400 | A queue's condition names a team the farm does not have, for example one deleted since the dialog was opened. |
| `pause_not_found` | 404 | Nothing of that kind and id is paused. |
| `no_space` | 409 | A named printer has less free space than the file needs. |
| `distribution_not_found` | 404 | No distribution has that id. |
| `other_profile`, `bed_too_small`, `too_many_tools`, `several_tools`, `no_file`, `waiting_upload`, `copy_mode`, `one_off_pause_change` | 409 | That version cannot start on that printer (M2b spec 5.3). `several_tools` goes when spools per tool arrive. `one_off_pause_change`: a one-off file needs filament changes at a pause, which only a plate version plans. |
| `offline`, `paused`, `heating`, `out_of_service` | 409 | That printer takes no start now. A printing printer answers `printing`. An emergency stop and a restart of Klipper answer `offline` too, when they cannot reach Klipper. |
| `start_in_progress` | 409 | The printer has a start under way or an open run. |
| `action_in_progress` | 409 | Another person's action on the printer is under way; try again when it is done. |
| `action_waiting` | 409 | A person's pause or cancel waits for Klipper to finish the command it runs, such as a bed mesh. The emergency stop and a firmware restart still go. |
| `stop_in_progress` | 409 | An emergency stop or a restart is ending what it cut off; it takes a moment. |
| `needs_check`, `not_cleared` | 409 | A person settles the printer's check or clears its plate first (M2b spec 5.4). |
| `print_blocked` | 409 | A print block is in force and the start did not ask to go through it. |
| `override_needed` | 403 | The start asks for something that needs `prints.override` or `filaments.map`. |
| `not_heating` | 409 | No heater of the printer has a target, so there is nothing to switch off. |
| `heaters_off_failed` | 502 | The printer did not take the command; its heaters may still be on. |
| `not_ready` | 409 | A control action on a printer whose Klipper is not ready: starting up, shut down or in error. |
| `no_print` | 409 | A print action (pause, resume, cancel) or a babystep on a printer with no print. `printing` and `paused` answer an action the running or paused print refuses, such as a move while printing. |
| `not_supported` | 409 | The printer's adapter does not offer the command. |
| `unknown_heater` | 409 | A heater target for a heater the printer does not list. |
| `not_a_step` | 409 | A move or a babystep by a distance off its step list (`GET /api/printers/{id}/control` names nothing; the steps are 0.1, 1, 10 and 50 mm for X and Y, 0.1, 1 and 10 mm for Z, 0.01, 0.025 and 0.05 mm for a babystep). |
| `force_move_off` | 409 | The printer's Klipper config lacks `enable_force_move: True` in `[force_move]`, so it has no forced moves (`POST /api/printers/{id}/force-move`). |
| `too_far` | 409 | A babystep that would take the print's Z offset beyond 1 mm either way. |
| `no_binding` | 409 | A maintenance action with nothing bound to it and nothing of the printer's own to run. |
| `macro_missing` | 409 | The bound or allowed macro is not on the printer (any more). |
| `macro_not_allowed` | 409 | A macro that is not on the printer's allow-list, or one that is never offered. |
| `temperature_needed` | 409 | Loading or unloading filament without a temperature where the farm knows none for the tool. |
| `unknown_fan` | 409 | A fan the printer does not offer to set: not its part cooling fan nor one of its `fan_generic` fans, such as a fan Klipper runs by itself. |
| `unknown_tool` | 409 | A tool number the printer does not have. |
| `nothing_to_save` | 409 | Saving to the config when Klipper holds no change and no Z offset waits. |
| `command_failed` | 502 | The printer refused a control or maintenance command, or did not answer; `error` holds its answer, and the printer log has the entry. |
| `too_late` | 409 | The start reached `starting`; the print is the printer's now. |
| `not_unclear` | 409 | The run is not an unclear start. |
| `printer_has_run` | 409 | The printer has a run that has not reached `ended` or `unclear`, so it cannot be archived. |
| `version_without_file` | 409 | The version has no marked file to put on a printer. |
| `printer_file_in_use` | 409 | The printer has that file loaded and refused to replace it. |
| `file_printing` | 409 | The printer prints that file now, so it is neither moved nor copied. |
| `printer_upload_failed` | 502 | The printer could not be reached for the file, or the bytes arrived damaged twice. |
| `order_not_active` | 409 | The order is not in a state that allows this, such as resuming one that is not paused or cancelling one that is done. |
| `archived_target` | 400 | An archived product or part cannot go in a new order. |
| `invalid_rule` | 400 | A colour rule names a part the order does not make or a colour the part does not have. |
| `external_service_not_found` | 404 | No external service with that id. |
| `spoolman_exists` | 409 | The farm already has a Spoolman. Filament and spool numbers of two Spoolman instances overlap, so the farm works with one. |
| `spoolman_address_refused` | 400 | The Spoolman address is not allowed: it is not an `http` or `https` address, or it carries a login or password (they go in the login fields). `error` says which. Nothing was saved. |
| `ai_connection_not_found` | 404 | No AI connection with that id. |
| `ai_connection_name_taken` | 409 | Another AI connection already has that name. |
| `unknown_ai_preset` | 400 | No AI preset with that id. |
| `ai_address_required` | 400 | The preset has no fixed address, so the request must give one. |
| `ai_use_not_found` | 404 | The farm has no AI use with that name. |
| `ai_use_needs_images` | 409 | The use needs a model that takes pictures, and the connection does not. |
| `file_too_large` | 413 | An uploaded file is larger than its kind allows. It is refused while it arrives and nothing is stored. `error` names the limit. |
| `file_type_not_allowed` | 415 | The first bytes of an uploaded file are not a type its kind accepts, whatever the content type says. Nothing is stored. |
| `storage_full` | 507 | The disk for stored files would drop below the free space the farm keeps (or filled up during the write). Nothing is stored and no existing file is removed; `error` gives the free and the needed size. |
| `file_missing` | 410 | The server knows the file but its bytes are gone from the storage. Uploading the same file again restores it. |
| `upload_session_not_found` | 404 | No upload session with that id for this account, or for this slicer address: it never existed, belongs to another account or was opened through another way in, ended after an hour without a request, or the server restarted. Send the file again in a new session. |
| `upload_session_closed` | 409 | The upload session takes no more parts: it was finished or it failed. |
| `upload_incomplete` | 409 | An upload session cannot be finished before every declared byte has arrived, or while a part is still arriving. `error` says how many bytes are in. |
| `wrong_offset` | 409 | A part of an upload session does not start where the file has come to. Read the session for its `offsetBytes` and send from there. |
| `past_declared_size` | 413 | The parts of an upload session went past the size it was opened for, or a gzip session unpacked past its `plainSizeBytes`. The session ends and its bytes are deleted. |
| `part_interrupted` | 409 | A newer part for the same upload session stopped this one. What it wrote stays. |
| `not_gzip` | 400 | An upload session opened with `encoding: "gzip"` holds bytes that do not unpack as gzip. The session fails at the finish and its bytes are deleted. |
| `backup_running` | 409 | Another download of the farm is still running. One runs at a time. |
| `restore_running` | 409 | An archive is already checked and waits for the server to restart and restore it. |
| `not_a_backup` | 422 | The file is not a plastic-barrel backup: it does not start with its manifest. |
| `backup_format_unknown` | 422 | The archive is in a format this build does not know. |
| `backup_from_newer_build` | 422 | The archive was made by a newer build, at a migration this build does not have. Restore it with a build at least as new. |
| `backup_damaged` | 422 | The archive is damaged: it ends early, has a path outside the files folder, has no database, or its manifest does not add up. `error` says which. |
| `backup_changed` | 422 | The file sent is not the archive whose manifest the restore was started with. |
| `secret_key_needed` | 422 | The archive's secrets are encrypted with another server's `PB_SECRET_KEY` and the archive does not carry it. Send that key with the restore, or `withoutSecrets: true` when it is lost. |
| `secret_key_mismatch` | 422 | The key sent is not the key the archive's secrets are encrypted with. |
| `farm_not_empty` | 409 | A restore over the API goes into an empty farm only, and this one holds data. `error` says what. The restore command can replace a farm. |
| `farm_in_use` | 409 | Something else is connected to the database, so the restore did not start. It appears as the reason of a restore that failed at a start. |
| `push_device_not_found` | 404 | You have no push device with this id, or none at the address the browser says it had. A browser that hears this drops its subscription. |
| `unknown_push_service` | 400 | The address is not at a push service the farm sends to: Google, Mozilla, Apple or Microsoft. |
| `push_not_delivered` | 502 | The push service did not take the first message to the device, so push was not turned on there. |
