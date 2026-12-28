# Permissions

Roles are named sets of permissions (Drupal-style). A user has every permission of every role they
hold. An API token has the permissions it was created with, narrowed to what its owner has now.

| Permission | Allows |
|---|---|
| `printers.view` | See printers, their places, their live state and temperature history, their host details, the names of their config files and their bed measurement history (`GET …/bed-measurements`, without the probed points), including the event stream; printer models, profiles and their pictures, and the settings a model, a profile or a printer overrides (`GET …/settings`); the scheduler's decisions (`GET /api/scheduler/decisions`); which spool sat on which printer and tool, from when to when (`GET /api/spool-history`). |
| `printers.operate` | Change a printer's mode, confirm checks ("checked") and mark plates cleared, also during a clearing hold. Switch off every heater of a printer with no job or run behind them (`POST /api/printers/{id}/heaters-off`), and its motors (`POST /api/printers/{id}/motors-off`, which `printers.control` also allows). Linked chats of these users get every clearing hold announcement. Say "I'm going" to a visit (`POST /api/visit/on-my-way`), also from a linked chat. Clear a plate and say a spool was replaced from a linked chat (`POST /api/channel-links/{channel}/{address}/runs/{runId}/clear` and `…/printers/{printerId}/spool-replaced`). Confirm a start the scheduler reserved and waits for a person (`POST /api/printers/{id}/start-confirmation`), also from a linked chat (`POST /api/channel-links/{channel}/{address}/printers/{printerId}/start-confirmation`). From a linked chat, switch off what a printer with no print left on and change a printer's mode, such as the buttons under a left-on warning and under a printer left in manual (`POST …/printers/{printerId}/switch-off`, `PUT …/printers/{printerId}/mode`). Taking it back (`DELETE`) needs no permission, so it still works after this one is gone. |
| `printers.control` | Set a heater's target (`PUT /api/printers/{id}/heaters/{heater}`) and a fan's speed (`PUT /api/printers/{id}/fans/{fan}`), cool every heater of a printer, a paused print included (`POST /api/printers/{id}/cool-down`), home it, move an axis by a fixed step, switch the motors off and babystep the Z offset (`POST /api/printers/{id}/home`, `…/move`, `…/motors-off`, `…/babystep`), each when the printer's state allows it (`GET /api/printers/{id}/control`). Move an axis past homing and limits (`POST …/force-move`), except on a kiosk. The first such action on an idle printer in auto switches it to manual. Switch the nozzle off from the bot's button under a long pause with a hot nozzle. Granted to `manager`, `operator`, `dispatcher`, `kiosk` and `admin`; API tokens got none of the control permissions by migration. |
| `printers.maintain` | Load and unload filament, level the gantry, probe a bed mesh and run a bound cold pull macro (`POST /api/printers/{id}/maintenance/{action}`), and save the Z offset and what Klipper holds to the printer's config, which restarts Klipper (`POST /api/printers/{id}/save-config`). Granted to `manager`, `operator`, `dispatcher`, `kiosk` and `admin`. |
| `printers.measure` | Measure a printer's bed under fixed conditions, which heats and moves the printer for up to half an hour (`POST /api/printers/{id}/bed-measurements`), and stop that measurement (`DELETE /api/printers/{id}/bed-measurements/current`). Granted to `manager`, `operator`, `dispatcher` and `admin`; never to a kiosk. |
| `printers.macros` | Run a macro on the printer's allow-list by its bare name (`GET /api/printers/{id}/macros`, `POST /api/printers/{id}/macros/{name}`). A kiosk never holds it. Granted to `manager` and `admin`. The allow-list and the maintenance bindings are catalogue settings and need `printers.manage`, as does the list of every macro a printer has (`GET /api/printers/{id}/macro-candidates`). |
| `printers.console` | Read a printer's console and send it any G-code, unchecked (`GET` and `POST /api/printers/{id}/console`, `GET /api/printers/{id}/console/commands`). A wrong command can damage a printer. A kiosk never holds it. Granted to `admin`. |
| `printers.klipper_config` | Change the own Klipper text the farm puts last in `plastic-barrel.cfg` (setting `klipperConfigText`) of a printer model, a profile or a printer (`PUT /api/printer-models/{id}/settings`, `PUT /api/printer-profiles/{id}/settings`, `PUT /api/printers/{id}/settings`, which need `printers.manage` as well). A wrong value there can keep Klipper from starting after its next restart. A kiosk never holds it. Granted to `manager` and `admin`. Ticking a printer quirk the farm knows (such as `quirkBoardFan`) needs only `printers.manage`. |
| `clearing.hold` | Put the farm on a clearing hold, change it and end it (`PUT` and `DELETE /api/hold`). While a hold lasts, everyone is told to leave finished prints on the beds and nobody is called to the farm; a plate cleared anyway is still recorded, and confirming checks still works. Granted to `manager` and `admin`. Everyone with `printers.view` sees the hold. |
| `locations.manage` | Add, change and delete locations (`POST /api/locations`, `PUT` and `DELETE /api/locations/{id}`): their names, time zones and order, and the settings a location holds for its printers (`PUT /api/settings/location/{id}`, which `settings.manage` also allows). Granted to `manager` and `admin`. Everyone with `printers.view` reads the locations (`GET /api/locations`). Moving a place to another location needs `printers.manage`. |
| `power.manage` | Add, change and delete power sources (`POST /api/power-sources`, `PUT` and `DELETE /api/power-sources/{id}`): their names and capacities. Granted to `manager` and `admin`. Everyone with `printers.view` reads them (`GET /api/power-sources`). Pointing a printer at a source, and its start cost, needs `printers.manage`. |
| `lights.use` | Take, renew and give back a camera lease (`POST`, `PUT` and `DELETE /api/camera-leases`): while someone looks at a camera, its light follows the light's auto mode. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. An API token needs `lights.use` as well, and it can only hold it if its owner still has it. A lease belongs to the session or token that took it. A kiosk never holds `lights.use`: a kiosk screen, a display board included, takes a lease with `printers.view` instead, only for the printers it shows, and its lease has no idle limit. |
| `lights.control` | Change a light's mode, brightness and colour by hand (`PUT /api/lights/{id}/mode`), including a light shared by several printers. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `lights.manage` | Create, change and delete lights, shared ones included: their kinds, names and addresses. Set the light descriptors of printer models, profiles and printers, and list the lights a printer reports (`GET /api/printers/{id}/light-candidates`). Turn the cameras other apps watch through the farm on and off, and remove old farm entries from printers (`/api/camera-feeds`, `DELETE /api/printers/{printerId}/farm-webcams/{uid}`); these write the farm's own webcam entries into a printer's Moonraker (ADR 0023). The stream and the picture of such a camera (`GET /api/camera-feeds/{key}/stream` and `/snapshot`) need no permission: the key in the URL is the permission. See the detail of why a light does not respond (`reason.detail` in a light's view: the missing pin or device, or the device's message); without it the light routes return the reason's code only. Read the device's message of a failed light command in the printer log (`message` of a `light_command` entry); without it that message is null. Granted to `admin`. **Restricted.** The light settings themselves (idle limit, auto mode and the rest) stay on the settings routes and need the permissions listed there. |
| `blocks.manage` | Create, change and lift print blocks, weekly ones included: windows in which no new print starts, set on the farm, a location, a place or a printer. Granted to `manager` and `admin`; `settings.manage` is not enough. A block has no maximum length. |
| `presence.view` | See who is at the farm on a span of dates across every location, for the calendar (`GET /api/presence/calendar`), everyone's week (`GET /api/schedules/week`), another person's weekly schedule (`GET /api/schedules/users/{userId}/{locationId}`), every date exception, the staffed hours' too (`GET /api/schedules/exceptions`; without it you see only your own), and the changes said about another person with who said them (`GET /api/presence/changes?userId=…`; your own need `printers.operate`). `presence.manage` and `presence.report` include it. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `presence.manage` | Plan anyone's presence, not only your own: their weekly schedule with its breaks and flexible ends (`PUT /api/schedules/users/{userId}/{locationId}`), their date exceptions and the staffed hours' (`POST /api/schedules/exceptions`, `DELETE /api/schedules/exceptions/{id}`), `not_coming` for the staffed hours (`POST /api/presence/changes` with `userId: null`) and "nobody tomorrow" (`nobody: true`, which writes one `not_coming` for everyone who works at the location and one for its hours). The week and the exception record who changed them (`changedBy`, `setBy`), and the person sees it. Granted to `manager` and `admin`. Changing your own schedule, exceptions and changes needs `printers.operate`; the staffed hours (`GET` and `PUT /api/locations/{id}/hours`) need `locations.manage`. Everyone with `printers.view` reads who is at a location (`GET /api/presence`) and who is on a break (`GET /api/presence/breaks`). |
| `presence.report` | Say on the spot what another person does, as they would say it themselves: leaving, a break, staying until, not coming, dropping by or being at the farm (`POST /api/presence/changes` with their `userId`), and "I'm going" for them or taking it back (`POST` and `DELETE /api/visit/on-my-way?userId=…`; the person must hold `printers.operate`). It counts for the scheduler, the visits and the reminders exactly as if the person had said it, and records who said it (`saidBy`, `setBy`). Planning someone's week is a different job and needs `presence.manage`. Migration `0105` gave it to every role and API token that held `presence.manage`. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `printers.manage` | Add and edit printers, including their API keys and photos, the places they stand in, and printer models and profiles, including importing them from a printer database. Set the catalog settings (cooling time, offline delay, bed level check, camera light) of a model, a profile and a printer (`PUT /api/printer-models/{id}/settings`, `PUT /api/printer-profiles/{id}/settings`, `PUT /api/printers/{id}/settings`). Read a printer's config files and their backed-up versions and diffs, which may hold secrets such as API keys, and back them up on demand. It no longer archives or deletes printers: archiving needs `printers.archive` and deleting needs `printers.delete`. |
| `printers.archive` | Archive a printer and restore an archived one. Migration `0043` gave it to every role and API token that held `printers.manage`; the built-in `operator` and `viewer` roles do not have it. Granted to `manager` and `admin`. |
| `printers.delete` | Delete an archived printer for good. Granted to `admin` only; the migration gave it to no role or token, so grant it on purpose. `printers.manage` no longer deletes printers. |
| `notifications.view` | Read the notification centre. Read state is per person: marking notifications read applies to you only. An API token reads its owner's read state but cannot mark anything read. |
| `notifications.manage` | Delete every notification for everyone (`DELETE /api/notifications`). Read the record of what channels sent and what people pressed in them over a period (`GET /api/channel-record`). Granted to `manager` and `admin`. |
| `catalog.view` | See the catalog pages: a part, a product or a plate by its id (`GET /api/parts/{id}`, `/api/products/{id}`, `/api/plates/{id}`), the files of a plate version (`GET /api/plate-versions/{id}/files`) and the colour rule preview (`POST /api/colour-rules/preview`, which `orders.manage` also allows for the order form). The lists of parts, products, plates, named colours, filament profiles, customers and queues stay open to everyone signed in, because orders, spools and printers name what they hold by them; so does downloading a version's file, which the print dialog shows. `catalog.manage` includes it. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. |
| `catalog.manage` | Manage the catalog: parts and their colours (roles), products and their BOM lines, customers, named colours and filament profiles, and a plate's name, tags, printer profile and archiving, and deleting a plate that has no versions. Granted to `manager` and `admin`. Includes `catalog.view`. |
| `catalog.merge` | Merge parts that are the same thing into one (`POST /api/parts/{id}/merge`) and see before it what that changes (`POST /api/parts/{id}/merge/preview`). A merge rewrites products, plates, orders, queues and prints and cannot be undone. Its preview names the orders and queues in the way, also to someone who does not see orders. A kiosk never holds it. Granted to `manager` and `admin`. Includes `catalog.view`. |
| `filaments.map` | Link a Spoolman filament to a filament profile or to a named colour and unlink it, also from the spool picker, and with a start confirmation (`saveCompatibility`, `links`). Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `filaments.density` | Write the density a filament's used-up spools give to the farm's Spoolman (`POST /api/spoolman/filaments/{id}/density`), the only write the farm makes to Spoolman. Granted to `manager` and `admin`. Reading the densities (`GET /api/spoolman/filament-density`) needs `catalog.view`. |
| `orders.view` | See orders, what they need and have made, and their settings (`GET /api/orders`, `/api/orders/{id}`, `/api/orders/{id}/settings`). `orders.manage` includes it. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. |
| `orders.manage` | Create, change, pause, resume and cancel orders, and correct the parts an order has made. Granted to `manager` and `admin`. Includes `orders.view`. |
| `queues.view` | See the queues of locations and printers and their rows (`GET /api/locations/{id}/queues`, `GET /api/printers/{id}/queues`). `queues.manage` and `queues.rows` include it. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. |
| `queues.manage` | Create, rename, change the conditions of, reorder and delete a location's queues (scheduler rethink spec 11.4a). Pause and resume a location's queue (`/api/pauses/queue/{id}`). A printer's own queues and its tick "only its own queues" also take `prints.start`. Granted to `manager` and `admin`. Includes `queues.view`. |
| `queues.rows` | Add, change, move and remove rows of a location's queues, put an order into a queue and put a plate next. Split a row (`POST /api/queue-rows/{id}/split`), and pause or resume a row, a part or a product (`/api/pauses/{kind}/{id}`). Rows of a printer's own queues also take `prints.start`. Granted to `manager`, `operator`, `dispatcher` and `admin`; migration `0126` gave it to every role and token that held `orders.manage` or `queues.manage`. Includes `queues.view`. |
| `teams.manage` | Make, change and delete teams, the named sets of people a queue's condition on who is on shift can name (`POST /api/teams`, `PATCH` and `DELETE /api/teams/{id}`). A change to a team changes when every queue that names it prints, so its holder sees the names of those queues without `queues.view`. Reading teams (`GET /api/teams`) takes `presence.view` or `queues.view`. No kiosk holds it. Granted to `manager` and `admin`. Includes `presence.view`. |
| `questions.ask` | Ask questions about the farm and its documentation in plain words (`POST /api/questions`, and `/ask` or a typed question in a linked chat). An answer holds only what the person may read with their other permissions. Each question may cost the farm money at the AI provider. No kiosk holds it. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. |
| `commands.give` | Tell the farm in a linked chat, in plain words, what to do. The farm answers with what it understood, and does it only after the person presses the button. Each action also needs its own permission, such as `prints.pause`. No kiosk holds it. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `ai.connect` | Let an AI client such as Claude read the farm over MCP (`/api/ai-clients`, `/mcp`) while the farm setting `aiClientsFeature` is `on`. The client sees at most what the person sees with their other permissions, customers included, and that goes to the company behind the client. Taking the permission away cuts the person's clients at once. No kiosk holds it. Granted to `manager` and `admin`. |
| `files.upload` | Upload a gcode file from the browser or the API (`POST /api/uploads`), and have your own slicer addresses (`/api/slicer-endpoints`), one per printer profile, whose files are recorded as sent by you. The file waits for a person to link it to a plate. Granted to `manager`, `operator`, `dispatcher` and `admin`. Everyone signed in reads uploads. |
| `files.confirm` | Link a waiting upload to a plate, which makes the plate's next version or the first version of a new plate, a service plate with `service` (`POST /api/uploads/{id}/confirm`), make a waiting upload a one-off file (`POST /api/uploads/{id}/one-off`), link a one-off file to a plate the same way, which gives the version its runs, and discard a waiting upload or delete a one-off file (`POST /api/uploads/{id}/discard`), and say they looked at a plate's versions, which closes its `plate_version_added` notifications (`POST /api/plates/{id}/versions-seen`). People with it get the `upload_waiting` and `plate_version_added` notifications and the `upload_changed` event. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `files.distribute` | Send a plate's newest version to printers, stop it and try it again (`POST /api/plates/:id/distribute`, `POST /api/distributions/:id/cancel`, `POST /api/distributions/:id/retry`). Admin and operator by default. |
| `prints.start` | Start a print by hand from the manager, choosing its spools (`POST /api/printers/{id}/print`), resume a paused print (`POST /api/printers/{id}/resume`), repeat the last plate (`POST /api/printers/{id}/repeat`, and the outcome `repeat` of `POST /api/printers/plate-cleared` and of the clear from a linked chat, which also need `printers.operate`), pick the spool for the next slot at a filament change (`POST /api/print-runs/{id}/next-spool`), cancel a start before the printer has it (`POST /api/print-runs/{id}/cancel`) and answer an unclear start (`POST /api/print-runs/{id}/resolve`). People with it who also have `notifications.view` get the `one_off_waiting` notification of a one-off file left to the farm. Granted to `manager`, `operator`, `dispatcher` and `admin`. |
| `prints.dispatch` | Be a dispatcher (notifications design section 3, plan R7): the person's private chat hears of stopped prints, lost prints and hardware trouble at any hour, and of failed starts and repeats, whatever their shift. Nothing else depends on it. Granted to `dispatcher` and `admin`. |
| `prints.pause` | Pause a running print (`POST /api/printers/{id}/pause`) and resume it from any pause (`POST /api/printers/{id}/resume`; `prints.start` resumes only at a filament change). Granted to `manager`, `operator`, `dispatcher`, `kiosk` and `admin`. |
| `prints.cancel` | Cancel a running or paused print (`POST /api/printers/{id}/cancel-print`). The run ends `cancelled` and the printer waits for a check. Granted to `manager`, `operator`, `dispatcher`, `kiosk` and `admin`. |
| `prints.override` | Start a print by hand through a print block, over the power budget or over heaters with nothing behind them (`overrideBlock`, `power: over_budget` and `overrideHeat` of `POST /api/printers/{id}/print`). Granted to `manager` and `admin`. |
| `rejects.view` | See the "Needs details" list: the print runs whose rejects wait for their numbers or for a check (`GET /api/print-runs?details=any`) and their count (`GET /api/print-runs/details-count`). See the reject statistics (`GET /api/reject-stats`) and the list of prints with rejects (`GET /api/print-runs?rejected=true`). The rest of the print run list stays open. Personal `run_needs_details` notifications go only to people with it, and to their private chats only while they are on shift at the printer's location; group chats still get them. `prints.reject` includes it. Granted to `manager`, `operator`, `dispatcher`, `viewer` and `admin`. |
| `prints.reject` | Say that parts of a print were rejected: the outcomes `all_rejected` and `rejects` (with numbers) of a clear, on `POST /api/printers/plate-cleared` and on the clear from a linked chat (`POST /api/channel-links/{channel}/{address}/runs/{runId}/clear`), a reason for them with any of these or alone (`PUT /api/print-runs/{id}/reject-reason`), a later change of a run's rejects, a recount of a pile over several runs and binding an external print to a plate. Clearing a plate itself, also with the outcome `some_rejected`, which gives no number, stays with `printers.operate`, and repeating a print with `prints.start`. Granted to `manager`, `operator`, `dispatcher` and `admin`. Includes `rejects.view`. |
| `tokens.own` | Create and revoke your own API tokens. |
| `channels.link` | For chat extensions such as the Telegram bot: redeem link codes, list every linked chat with its user's name and current permissions, list the visit reminders due for linked chats, receive and list every notification, those meant for named people included, so it can route them (read state stays the token owner's), say "I'm going", clear a plate and say a spool was replaced for a linked chat's user who has `printers.operate` (a repeat needs `prints.start` besides) and take "I'm going" back, remove any link, report the bot account people link to (`PUT /api/channel-links/{channel}/bot`; everyone signed in reads it). Everyone signed in also reads how many group chats are linked (`GET /api/channel-links/group-chats`). Only the first report is used; a different username waits for `settings.manage`. Report each message it sent, edited or deleted and each button pressed, and read back its messages of the last 48 hours after a restart (`/api/channel-links/{channel}/messages`, `…/messages/{id}`, `…/presses`). |
| `channels.credentials` | For chat extensions whose service needs a long-lived secret, such as the Google Chat bot: get a short-lived access token for the channel (`POST /api/channel-credentials/{channel}`; for `google-chat` a token with the `chat.bot` scope, valid about an hour), so the extension never holds the farm's service account key. A kiosk never holds it. Granted to `admin`; give it to the extension's API token next to `channels.link`. |
| `passwords.reset` | For chat extensions such as the Telegram bot: get a one-time link that lets the person of a linked private chat set a new password (`POST /api/channel-links/{channel}/{address}/password-reset`), to send to that chat. **Restricted.** No kiosk holds it. Granted to `admin`; give it to the bot’s API token next to `channels.link` if people may reset their password from the chat. |
| `scheduler.mode` | Turn automatic starts on and off (`PUT /api/scheduler/mode`, `on` or `off`): on, every queue's scheduler starts printers in auto. Remove an outside scheduler's registration (`DELETE /api/schedulers/{id}`); its queues move to the simple player. Linked chats of these users get every announcement of a switch. Granted to `manager`, `operator`, `dispatcher` and `admin`; no kiosk holds it. |
| `scheduler.decide` | For a scheduler that runs outside the server (rethink spec 11.6): register (`PUT /api/schedulers/{id}`), read the decision requests for its queues and their input, answer them, and answer imagined situations for the forecast. It reads nothing else: give the token `printers.view`, `queues.view` or others besides when the scheduler should read more through the API. No built-in role holds it, and no kiosk; give it to the scheduler's API token. |
| `settings.manage` | Change the farm-wide settings (`PUT /api/settings/farm`), the reasons for rejects (`PUT /api/reject-reasons`) and any location's own values (`PUT /api/settings/location/{id}`, which `locations.manage` also allows) and the GitHub token the server uses for printer database imports (`/api/settings/github-token`; the token is never sent back). Read the Google settings and set or remove the Google client secret (`/api/settings/google`, `/api/settings/google/client-secret`; the secret is never sent back). See, accept or dismiss a different bot username a channel extension reported, and clear the bot (`/api/channel-links/{channel}/bot/pending`, `…/bot/accept`, `DELETE …/bot`). Add, change, test and remove the farm's Spoolman on External services (`/api/external-services`), with its HTTP Basic login and password (the password is never sent back, and a new address or login drops it unless a new one comes with it), which chooses an address the server calls, anywhere it can reach. Start and cancel a repack of the stored gcode files (`POST` and `DELETE /api/files/repack`). Everyone signed in reads the settings and the state of a repack, and changes their own overrides; an API token reads its owner's settings but cannot change them. |
| `system.view` | See the manager's own health (`GET /api/system/health`): storage, the event stream from printers, queues and delays, uptime and version. Read only. Granted to `admin`. |
| `logs.manage` | Switch the debug log categories on and off (`GET` and `PUT /api/system/logs`) and download the recent log (`GET /api/system/logs/export`). Secrets never reach the log; printer and user names and addresses are hidden in the export unless `people=shown`. Granted to `admin`. |
| `farm.backup` | Download an archive of the whole farm (`GET /api/backup`): every row of the database and every stored file, and with `withKey=true` the server's `PB_SECRET_KEY`, which opens the printer keys and other secrets. Grant it only to people you trust with all of that. Granted to `admin`. |
| `farm.restore` | Restore an archive into an empty farm (`/api/backup/restore`, `POST /api/backup/restore/sessions`), which restarts the server and replaces the farm with the archive's, users and sign-ins included. Refused on a farm that holds data. Granted to `admin`. |
| `kiosks.manage` | Make, change and delete kiosks, the shared screens at the farm, and connect and disconnect their screens. Granted to `admin`. See "Kiosks" below: whoever holds it can connect a screen that works printers. |
| `users.manage` | Create, edit and delete users and give them roles. **Restricted.** |
| `roles.manage` | Create, edit, delete and restore roles, and edit their labels (`/api/roles`). **Restricted.** `GET /api/roles` can also be read with `users.manage` and `kiosks.manage`, because the user form and the kiosk dialog need the list. |

## Seeing what a permission changes

Five view permissions come with the permission that changes the same thing: `orders.manage` includes
`orders.view`, `queues.manage` and `queues.rows` include `queues.view`, `catalog.manage` and
`catalog.merge` include `catalog.view`,
`prints.reject` includes `rejects.view`, and `presence.manage`,
`presence.report` and `teams.manage` include `presence.view`. A user holds the included view whatever their roles
store, and so does an API token that holds the including permission. `GET /api/auth/me` lists the
included views. The roles page shows such a view ticked and locked.

Migration `0079` gave `orders.view`, `queues.view`, `catalog.view`, `stock.view` and `rejects.view` to
every role and API token that existed, because everyone signed in could read those before. It gave
`presence.view` to nobody, because `presence.manage` includes it. Migration `0125` removed `stock.view`,
`stock.adjust` and `batches.close` from every role and token, with stock and batches. Migration `0183`
gave `catalog.merge` to every role and token that held `catalog.manage`.

## Restricted permissions

`users.manage` and `roles.manage` are as strong as the `admin` role: someone with `users.manage` can
give themselves the `admin` role, and someone with `roles.manage` can add any permission to a role
they hold. Grant them only to people you would make admins.

`passwords.reset` is as strong as they are. Whoever holds it can set the password of anyone who has linked a
private chat, admins included. Give it to a chat bot's token and to nobody else.

`lights.manage` is restricted too. Whoever holds it chooses the addresses the server calls, so they
can point the server at any host it can reach. Grant it only to people you would trust with that.

## Kiosks

A kiosk is a shared screen at the farm: a user with no password that signs a screen in by QR code or
typed code. Whatever roles a kiosk holds, it holds at most `printers.view`, `printers.operate` and
`notifications.view`; a display board holds `printers.view` only. Each permission declares whether a
kiosk may hold it (`PERMISSION_KIOSK` in `packages/api/src/permissions.ts`), so a new permission has to
decide. A kiosk can never hold an `is_admin` role. The built-in role `kiosk` holds the three.

A kiosk screen reaches only the routes a screen at the printers needs; any other route that needs sign-in
answers `403 kiosk_forbidden`, whatever the kiosk's roles hold. The route's own permission still applies.
The routes are:

- reading: the event stream, `GET /api/settings`, printers and their temperatures, cameras and photos,
  places, locations, printer models and profiles, the visit plan, the clearing hold, print blocks,
  presence and breaks, the scheduler's decisions and its decision log, print runs, a printer's lights
  and the named colours;
- notifications: the list, the unread count and marking them read;
- at the printer: marking plates cleared and checks confirmed, a printer's mode, confirming a start the
  scheduler waits on, saying a spool was replaced, switching heaters off and the emergency stop.

`routes.test.ts` pins the list. A route opens to kiosks with `config.kiosk: true`.

A kiosk can show only part of the farm: whole locations, places and single printers. It then lists only
those printers, the places and locations that hold them, their print runs and decision log entries,
plans its visit from them alone and answers
`404 printer_not_found` for any other printer, also in its event stream. Notifications are not
narrowed.

`kiosks.manage` covers `/api/kiosks` (making, changing and deleting kiosks, their own settings and the
farm's kiosk values, renaming and disconnecting screens), the codes a screen types
(`POST /api/kiosks/{id}/codes`) and approving a QR code (`/api/kiosk/pairings/{code}`). A screen starts
a pairing, claims it and redeems a code without signing in. Kiosks are not users on the Access page:
`GET /api/users` leaves them out, `/api/users/{id}` answers 404 for one, and `GET /api/kiosks/count`
(`users.manage`) gives their number.

Whoever holds `kiosks.manage` can connect a screen that clears plates, confirms checks and changes
modes, without being able to do so themselves. It is not restricted the way `users.manage` is, because
no kiosk can hold more than those three permissions.

## Lock-out protection

The `admin` role has an `is_admin` flag. It holds every permission the farm knows, including permissions
that later versions and extensions add, whatever its stored list says. The manager refuses changes that
would leave nobody able to manage users and roles:

- `admin` cannot be deleted and its permissions cannot be edited, even to the same list; only its labels
  can change (`400 admin_role_protected`);
- the last user with the `admin` role who is not blocked cannot lose it, be deleted or be blocked
  (`400 last_admin`).

Every other role, built-in or not, can be edited and deleted. A deleted built-in role (`manager`, `operator`,
`dispatcher`, `viewer`, `kiosk`) can be brought back with `POST /api/roles/{name}/restore`, which needs `roles.manage`. It
creates the role again with the default permissions and labels, or resets an existing one to them. People
who held the deleted role do not get it back. Restoring a name that is not a built-in role answers
`404 role_not_found`.

The older codes `admin_role_permissions` and `builtin_role` no longer exist. The codes are listed in
`docs/api/errors.md`.

## Roles and labels

A role has a machine name that never changes (a new one is a lower-case letter followed by lower-case
letters, digits and underscores, 32 characters at most; a bad name answers `400 invalid_role`) and labels
by language, for example `{ "en": "Camera watchers", "uk": "Спостерігачі за камерами" }`. `PUT
/api/roles/{name}` creates or updates a role with `{ labels?, permissions? }`. The label map is replaced
as a whole, so a language left out goes back to the default.

A role is shown by the first label that exists, in this order:

1. the stored label in the viewer's language, then, for a built-in role, the label in the code;
2. the same two steps in the farm's language;
3. the machine name.

`GET /api/permissions` lists every permission the farm knows, as `{ name, labels, hints }`. Any signed-in
user can read it. Permissions declared by adapters and extensions carry their own labels and hints per
language. The core's permissions come with empty `labels` and `hints`, and the web app takes their texts
from its message catalogs. A permission is shown with its label in the viewer's language, then the farm's
language, then its name.

The `admin` role holds a declared permission as soon as it is declared, because it reads the same
registry, and any other role can be given it.

`POST /api/roles` creates a role (`name`, `labels`, optional `permissions`); a name in use answers
`name_taken`. `PUT /api/roles/{name}` changes a role that exists (`role_not_found` otherwise). Both
check permissions against the registry and answer `unknown_permissions` for a name the farm does not
know. A role may keep a permission it already holds that a later version dropped, so such a name can be
left or removed but not added anew.

## Linked chats

A chat linked to a user (for example in Telegram) receives what that user may see, with their
current permissions. Link codes are therefore created only from a signed-in browser session, never
with an API token, so a narrow token cannot be turned into a chat with its owner's full rights.
