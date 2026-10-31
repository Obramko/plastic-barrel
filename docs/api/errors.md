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
| `missing_permission` | 403 | The caller lacks the route's permission (`docs/api/permissions.md`). |
| `session_required` | 403 | The action works only from a signed-in browser session, never with an API token: changing your own settings, marking notifications read, creating chat link codes. |
| `not_found` | 404 | No route for this method and path, such as an API path the server does not have. A missing printer, place or user has its own code, such as `printer_not_found`. |
| `cross_origin` | 403 | A browser opened the event stream from another site. |
| `unknown_setting` | 400 | A settings body names a key the server does not know. |
| `farm_only_setting` | 400 | A personal override was sent for a farm-only setting, such as `telegramGroupS`. |
| `personal_setting` | 400 | A farm value was sent for a setting each person holds alone, such as the sort of the one table on the farm page (`displaySortComputer`). |
| `not_overridable_setting` | 400 | A printer model's or a printer's value was sent for a setting that cannot be set there; only `coolingMin` and `offlineNotifyMin` can. |
| `invalid_setting` | 400 | A value the schema cannot check is wrong, such as an unknown time zone, or `null` for a farm value. |
| `clearing_range_inverted` | 400 | A settings change would leave the shortest clearing time (`clearMinS`) above the longest (`clearMaxS`). A person's change counts the farm values they follow. |
| `printer_not_found` | 404 | No printer with that id; for a list of ids, `error` names the unknown ones. |
| `printer_not_started` | 500 | The printer was stored but the core could not start it. |
| `plate_in_use` | 409 | A plate cannot be cleared while a print is on it; nothing was cleared. |
| `config_version_not_found` | 404 | The printer has no backed-up configuration version with that number. |
| `diff_too_large` | 422 | Two configuration versions differ too much to compare in reasonable time. |
| `place_not_found` | 404 | No place with that id. |
| `unknown_place` | 400 | A placement names a place that does not exist. |
| `outside` | 400 | A placement's cell lies outside its place. |
| `occupied` | 409 | Another printer stands in that cell. |
| `shrink` | 400 | A place cannot get smaller than the cells its printers stand in. |
| `model_not_found` | 404 | No printer model with that id. |
| `profile_not_found` | 404 | No printer profile with that id. |
| `unknown_model` | 400 | A profile names a printer model that does not exist. |
| `unknown_profile` | 400 | A printer was given a profile that does not exist, or a deleted profile's printers were to move to one. |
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
| `name_taken` | 400 | Another user has that username, or another role has that machine name. |
| `unknown_roles` | 400 | A user was given a role that does not exist. |
| `cannot_delete_self` | 400 | Users cannot delete themselves. |
| `last_admin` | 400 | The last user with the `admin` role cannot lose it or be deleted. |
| `admin_role_protected` | 400 | The admin role cannot be deleted, restored or given other permissions; it always holds every permission. Its labels can change. |
| `invalid_role` | 400 | A new role needs a machine name of lower-case letters, digits and underscores (starting with a letter) and a label in at least one language; a label cannot be blank. |
| `role_not_found` | 404 | There is no role with that name to change, or the name is not a built-in role that could be restored. |
| `unknown_permissions` | 400 | The farm knows none of these permissions. A role may keep a permission a later version dropped, but cannot be given a new unknown one. |
| `permissions_not_held` | 400 | A token was asked for permissions its owner does not have. |
| `invalid_link_code` | 400 | A chat link code is unknown, already used or expired. |
| `link_not_found` | 404 | No chat of that channel is linked at that address. |
| `not_on_my_way` | 404 | The person is not the one on the way to the farm, so there is nothing of theirs to take back. |
| `no_visit_planned` | 409 | Nobody can go on the way to the farm: no visit is due or planned (`next` of `GET /api/visit` is null). An "I'm going" button left on an old reminder gets this. |
| `file_too_large` | 413 | An uploaded file is larger than its kind allows. It is refused while it arrives and nothing is stored. `error` names the limit. |
| `file_type_not_allowed` | 415 | The first bytes of an uploaded file are not a type its kind accepts, whatever the content type says. Nothing is stored. |
| `storage_full` | 507 | The disk for stored files would drop below the free space the farm keeps (or filled up during the write). Nothing is stored and no existing file is removed; `error` gives the free and the needed size. |
| `file_missing` | 410 | The server knows the file but its bytes are gone from the storage. Uploading the same file again restores it. |
