# Event stream

`GET /api/events` upgrades to a WebSocket. It authenticates like the REST API: the `pb_session` cookie
or an `Authorization: Bearer pb_…` header. Without either the upgrade is refused with HTTP 401.

A request with an `Origin` header (every browser sends one) must come from the server's own origin:
its host must equal the `Host` header. Otherwise the upgrade is refused with HTTP 403, so another
site cannot open a stream with the visitor's cookie. Behind a reverse proxy, pass the original
`Host` through.

The stream re-checks its session or token every 30 seconds, and at once whenever a user, role or
token is changed or deleted through the API, or a password change signs a person out of their other
sessions. When the session has expired or was ended, the token was revoked or the user was deleted, the
server closes the socket with code `4401`. When the user's roles or
permissions changed, the new permissions apply from that check on and the stream sends `me_changed`;
printer updates and visits still held back by the throttle are dropped when `printers.view` went.

A kiosk screen's stream closes with `4401` as soon as the screen is disconnected or its kiosk deleted
on the Kiosks tab. A kiosk that shows only part of the farm gets no message about a printer outside it:
no `printer`, `scheduler` or other message that names one, visits planned from its own printers only,
block warnings for its own printers only, and no `visits` forecast. `printer_removed` still comes. When
what the kiosk shows changes, the stream sends `me_changed` and the visits again.

Every message is one JSON object with a `type`. The one message a client may send is `watch`,
described below; the server ignores anything else.

| `type` | Sent to | Payload |
|---|---|---|
| `build` | every principal | `id`: the id of the web app's build this server serves (`build-id.txt` in the build, from `PB_COMMIT` or git), or `null` when it serves none or the build has no id; always the first message of a stream. A screen of the web app whose own build id differs runs an older build and takes the new one (spec `2026-12-21-new-build-reload-design.md`) |
| `printer` | principals with `printers.view` | `printer`: a `PrinterView`, the same shape as `GET /api/printers/{id}`; sent when anything but its readings changed |
| `printer_readings` | principals with `printers.view` | `printers`: the newest readings of the printers whose readings changed since the last batch, each `{ id, heaters, sensors, drivers, cpuTemperature, job: { progress, printDurationS, estimatedTotalS, filamentUsedMm }, remainingS, endsAt, spoolRunout, passes }`; a client puts them over that printer's last view (see Readings) |
| `printer_removed` | principals with `printers.view` | `printerId`: the id of a printer that left the farm, as when it was archived |
| `hold` | principals with `printers.view` | `hold`: the clearing hold in force or `null`, the same shape as `GET /api/hold` |
| `blocks` | principals with `printers.view` | `blockId`: a print block was set, changed or lifted; the client fetches `GET /api/print-blocks` again |
| `block_warnings` | principals with `printers.view` | `warnings`: the running prints that will not end before a print block's window plus its overrun, the same list as `warnings` in the answer of `POST /api/print-blocks` |
| `on_my_way` | principals with `printers.view` | `locationId`, and `onMyWay`: who answered "I'm going" for that location or `null`, the same shape as `onMyWay` in a plan of `GET /api/visit` |
| `visit` | principals with `printers.view` | `locationId`, and `visit`: that location's next visit plan, the same shape as a `plan` in `GET /api/visit`; it follows a printer update, a presence change or a settings change that alters the plan, the client's note (`yours`) or the near misses |
| `visits` | principals with `printers.view` whose `watch` asks for the forecast (all until a client sends one) | `forecast`: the planned visits per location, the same shape as `GET /api/visits/forecast`; sent when what it says changes, at most once every 30 seconds per client |
| `light.changed` | principals with `printers.view` | `lightId` and `printerIds`: the light and the printers it serves; its mode, whether it is on, its health or the reason for it changed |
| `camera_feeds.changed` | principals with `lights.manage` | `printerId`: what the list of cameras for other apps shows of that printer changed; the client reads `GET /api/camera-feeds` again |
| `order_changed` | every principal | `orderId`: the order was created, changed, paused, resumed, cancelled or finished, or a person corrected the parts it made |
| `queue_changed` | every principal | `queueId`: the queue was created, renamed, given another parts order or customer, moved in the priority order, removed, the printers that serve it changed, or a team its conditions name changed; the client reads `GET /api/queues` again. Removing or reordering queues sends one for every queue it touched; removing a queue also sends `order_changed` for each order it moved |
| `upload_changed` | principals with `files.confirm` | `waiting`: how many uploads wait for a person now; the client reads `GET /api/uploads?state=waiting` again |
| `distribution_changed` | every principal | `plateId`; a distribution of the plate moved on, and the client reads `GET /api/plates/:id/printers-with-files`. With `printerId` and `upload` (`sentBytes`, `totalBytes`) it only says how far a file got through that printer, at most twice a second per printer. |
| `import_changed` | principals with `files.upload` | No fields; a file from a printer got further or ended, and the client reads `GET /api/imports`. |
| `run_changed` | every principal | `runId` and `printerId`: a print run moved to another state, its spools changed, its rejects or details mark changed, or it was bound to a plate version; the client reads the run again with `GET /api/print-runs/:id`. While its file goes to the printer, `upload` carries `sentBytes` and `totalBytes`, at most once a second and once at the end |
| `external_print_adopted` | every principal | `runId` and `printerId`: the manager found a print nobody started from it and made a run of it, as it saw the print start or when it read the printer's job history after the printer came back; the run is `printer` when its file is recorded on the printer, else `external`. A client reads the run with `GET /api/print-runs/:id`; `run_changed` comes for the same run too |
| `file_repack_changed` | every principal | `status`: the same shape as `GET /api/files/repack`. Progress comes at most twice a second; a start of cancelling and the end of a run come at once. |
| `notification` | principals with `notifications.view` that it is for: everyone when `recipientIds` is null, else the people it names; an extension's token (with `channels.link`) gets every one so it can route them | `notification`: `{ id, kind, printerId, printerName, reason, hold, bed, upload, blockId, recipientIds, toGroupChats, createdAt, closedAt, closedReason }` |
| `scheduler` | principals with `printers.view` | `printerId`, and `decision`: the printer's decision of the scheduler's last run, the same shape as an entry of `decisions` in `GET /api/scheduler/decisions`, or `null` when the printer has none any more |
| `scheduler_mode` | principals with `printers.view` | `state`: whether automatic starts are on and who changed it last, the same shape as `GET /api/scheduler/mode`; sent when someone switches it from the farm page or the farm settings |
| `scheduler_request` | principals with `scheduler.decide` | `schedulerId`, `requestId` and `printerIds`: printers reached a queue of that outside scheduler and wait for its answer (rethink spec 11.6d). The scheduler whose id it names reads the request with its input at `GET /api/scheduler/request` and answers at `POST /api/scheduler/decisions`; others ignore it |
| `scheduler_imagine` | principals with `scheduler.decide` | `schedulerId`, `batchId` and `count`: the forecast, the print dialog or a tile asks that outside scheduler what it would pick in `count` imagined situations (rethink spec 11.6i). It reads them at `GET /api/scheduler/imagine/{batchId}` and answers at `POST /api/scheduler/imagine/{batchId}`; the forecast waits up to ten seconds in all |
| `presence` | principals with `printers.view` | `locationId`: a schedule, the staffed hours, an exception or an announced change was written at that location |
| `notification_closed` | the same streams as its `notification`: principals with `notifications.view` that it was for, and an extension's token | `id`, `closedAt` and `closedReason`: a notification closed because its state ended |
| `notification_repeat` | the same streams as its `notification` | `notification` and `privateChatIds`: a notification on the `now` shelf still open 15 minutes after it was raised, with someone on site; channels send it once more to the private chats of `privateChatIds`, the people on site then |
| `notifications_changed` | principals with `notifications.view` | none |
| `me_changed` | every principal | none |

On connect the server sends one `build` message, then one `printer` message per printer, one `hold` message, one
`block_warnings` message, one `on_my_way` message per location, then one `visit` message per
location and one `visits` message. After that, `printer` messages for one printer are throttled to at
most one per 500 ms per client; when updates arrive faster, the client gets the latest state at the end of each window.

### Readings

A printing or heating printer reports new temperatures and progress every second or faster. These
readings do not go as whole `printer` messages: a `printer` message goes when anything else of the
view changes (its state, a heater's target, a warning, a check, a print's end appearing or going),
and it carries the readings of that moment. A change of readings alone waits for the client's next
`printer_readings` batch, which holds every printer whose readings changed since the last one:

| The client | Readings of a printer |
|---|---|
| watches it live (`watch.live`) | at most once a second |
| shows it (`watch.shown`, or every printer when the client never sent `watch`) | at most once every 10 seconds |
| does neither | never; its `printer` messages still come |

The readings fields of a view are `snapshot.heaters`, `snapshot.sensors`,
`snapshot.health.drivers`, `snapshot.health.host.cpuTemperature`, the `progress`, `printDurationS`,
`estimatedTotalS` and `filamentUsedMm` of `snapshot.job`, `remainingS`, `endsAt`, `spoolRunout` and
`passes`. A new pass or a changed number of passes sends the whole `printer` message too.
A kiosk gets the readings of the printers it shows only.

### Telling the server what the client shows

A client may send `{ "type": "watch", "live": [ids], "shown": [ids] | null, "forecast": true | false }`
whenever what it shows changes. `live` names printers whose readings it shows as they change (a
printer page), `shown` the printers it shows otherwise (`null` for every printer), and `forecast`
whether it shows the visit forecast. Missing fields read as `[]`, `null` and `true`. Printers it
watches now and did not before get a `printer_readings` message at once, since the client's copy of
their readings may be old; asking for the forecast again sends it at once. A malformed `watch` is
ignored. Until the first `watch`, a client gets the readings of every printer every 10 seconds and the
forecast.

The web app sends the printers its farm page's filters leave, a printer page's printer as `live`, and
`forecast: true` while a screen reads the forecast.

### Compression

The stream accepts permessage-deflate, which every browser offers; messages of 512 bytes and more go
compressed. A message from a client may be at most 1 MiB.

A `hold` message follows every time a clearing hold is set, changed or ended, by hand or at its end
time; `hold: null` means the hold is over. Hold messages are not throttled.

A `blocks` message follows every write of a print block (`POST`, `PUT` and `DELETE /api/print-blocks`),
by whoever made it; it names the block and carries nothing else, so a client fetches the blocks again.
A new `visit` follows for each location whose plan the change altered.

A `block_warnings` message (scheduler spec 5.7) carries `warnings: [{ printerId, printerName, blockId,
note, endsAt, limit }]`: each running print, whatever the printer's mode, whose expected end `endsAt` is
later than `limit`, the start of the next window on that printer plus its overrun. A client shows
each one as a large warning naming the printer and the block (`note`). The server sends it on connect,
after every write of a block, and when a printer update changes the list: a print joins or leaves it, or
its `endsAt` moves to another minute. An estimate that drifts by seconds sends nothing. An empty list
means no warning. Messages are throttled to one per 500 ms per client.

An `on_my_way` message follows every time someone answers "I'm going" for a location (spec 4.8.6a)
and every time that ends: a visit was recorded at that location, they took it back, their time ran
out or someone else answered for it. `onMyWay` is `{ locationId, userId, username, since, until }`,
or `null` when nobody is on the way there. These messages are not throttled, and each one is
followed by a new `visit` for the location.

A `presence` message follows every write that can change who is at a location: a weekly schedule, the
staffed hours, a date exception or an announced change (`POST /api/presence/changes`). It carries only
the location; the client fetches `GET /api/presence` and `GET /api/presence/breaks` again. Messages for one location are throttled to
at most one per 500 ms per client, so "nobody tomorrow" sends one, not one per person.

A `visits` message carries the whole forecast of `GET /api/visits/forecast`: for every location the
planned visits, each with the people present and the printers a person finds in walk order; a location
without presence data has an empty list. While auto starts are on it also holds the plates the queue
player will start and the visits that clear them. It follows a printer update, a presence change, a
settings change or a scheduler run that alters what a client would see: a visit moves to another minute, a printer joins or leaves
one, someone joins or leaves it. A forecast that differs only by seconds, or in `computedAt`, is not
sent, and a visit that is due, whose time follows the clock, is sent once when it comes due. Messages are throttled to at most one per 500 ms per client; the latest wins.

No scheduler decides now, so the server sends no `scheduler` message; the type stays for the
scheduler that comes next. A `scheduler` message (M3 plan Task 7.5) followed a decision run of the
scheduler that changed what it decided for a printer: another plate, order or wait reason, a start that now waits for a
confirmation or got one, or a start time that moved by five minutes or more. A start that stays due
"now" from run to run sends nothing new. `decision: null` means the printer has no decision any more:
it began to print, its plate waits to be cleared, or the setting `schedulerMode` went `off`. The mode
in `decision.mode` tells whether the farm acts on it (`on`) or only shows it (`shadow`). Messages for
one printer are throttled to one per 500 ms per client; the latest wins. The message carries no
reserved start: a client that shows them reads `reservations` of `GET /api/scheduler/decisions` again
on a `scheduler` message. Once a `run_changed` message says the printer's run opened, the run's state
tells more than the reserved start.

A `light.changed` message says that a light's mode, its known state (on, off or unknown), its health
(`ok`, `not_responding`, `stuck_on`) or the reason it is not ok changed. A new reason is sent even when the
health stays the same. It carries only the light's id and the ids of the printers
it serves, and nothing about the new state; the client reads the light again with `GET /api/lights` or
`GET /api/printers/{id}/lights`. It is not throttled and is not sent on connect. Only principals with
`printers.view` receive it.

`printer_removed` says that a printer is gone; the client drops it from its list. No `printer` message
for that printer follows, not even one held back by the throttle. A `visit` message follows when the
removal changes the client's plan. Deleting an archived printer (`DELETE /api/printers/{id}`) sends
nothing, since it already left the farm when it was archived. A printer removed while a client was
disconnected sends nothing either, so a client fetches `GET /api/printers` again after every reconnect.

Each location has a plan of its own (H4), made from its printers, its last visit and the person on
the way there; `locationId` says which. Each client gets the plans made with its user's effective
settings (`visitToleranceMin`,
`visitIntervalMin` and `visitIdleAllowance`; a token uses its owner's), so two people can see different
visits. A `visit` message follows a printer update or a settings change that changes that client's plan:
a printer joins or leaves a visit, is renamed, a can-go, should-go or ready time moves to another
minute, a check is confirmed, a plate is cleared, or the tolerance, interval or idle allowance changes.
An estimate that drifts by seconds does not send one. `visit` messages are throttled the same way, to
one per 500 ms per client and location. The plan is
`{ next, after, toleranceMin, intervalMin, idleAllowance, idleWithinAllowance, onHold, lastVisitAt, onMyWay }`, where
`next` and `after` are each `null` or `{ canGoAt, shouldGoAt, printers: [{ id, name, readyAt }] }`.

- `canGoAt` is when a person can go: the last ready time among the printers ready within the tolerance
  of the first one, or the time the plan was made when all of them already wait. `printers` are the
  printers ready by then. The interval and the idle allowance never move it.
- `shouldGoAt` is when the person is called: never before the printers are ready and never earlier
  than `intervalMin` after the previous visit. Once passed it keeps its value, so a client can tell
  how long ago it came. It is `null` when nobody is called: the visit, counted together with the ones
  after it, holds no more than `idleAllowance` printers.
- `after` is the visit after `next`, assuming the person goes at `next.shouldGoAt`; printers ready by
  then belong to `next`.

`onHold` is `true` while a clearing hold is in force: nobody is called, so every `shouldGoAt` is
`null` and `idleWithinAllowance` is empty, while `canGoAt` still says when the printers are ready.
Setting or ending a hold sends every client a new `visit`.

`idleWithinAllowance` lists the waiting printers `[{ id, name, readyAt }]` of `next` when its
`shouldGoAt` is `null`. `lastVisitAt` is the last time anyone confirmed a check or cleared a plate on a
printer in service at the location (`POST /api/printers/needs-check/clear`, `POST /api/printers/plate-cleared`), or
`null` before the first one; work on an out-of-service printer is no visit. The server computes the
plan with its own clock; clients show it as sent.

`notifications_changed` says that what the client knows about notifications is out of date in a way
no `notification` message shows, so it should fetch them again. Read state is per person: when
someone marks notifications read, only streams of that person (sessions and their owner's tokens)
get the message. When notifications are deleted, every stream with `notifications.view` gets it.

`notification_closed` says that a notification closed because the state it describes ended, for
example a plate that was cleared or a printer that came back online. It goes to the same streams that
got the `notification`: everyone with `notifications.view` when it was for everyone, the people it
named otherwise, and every extension token. A client refetches the notification or marks it closed
from `closedAt` and `closedReason`. A closed notification stays in `GET /api/notifications` with
both fields set, and it no longer counts as unread for anyone.

`notification_repeat` asks channels to send a `now` notification once more (notifications design 7.2):
it is still open 15 minutes after it was raised and someone is on site. Each notification is repeated
at most once. The app shows nothing new for it.

A notification carries its route. `shelf` says where channels tell it: `now` at once with a sound,
`visit` with the next visit, `dispatcher` to the people with `prints.dispatch` and the person who
acted, `log` in the app only. `held` is true for a `now` notification raised while nobody was on site,
which went only to the people who asked to be woken. `deliverAt` is when channels may send it, null
for at once; one that closes before is never sent. `detail` holds Klipper's own words for a failure, a
cancel or a check its stop caused. A notification about a printer coming back is no longer raised:
the `printer_offline` one closes with `online`.

`me_changed` says that the roles or permissions of the user behind the stream changed. A client
fetches `GET /api/auth/me` again and refetches whatever it shows, since what the user may see has
changed.

Notification kinds: `print_finished`, `print_failed`, `print_cancelled`, `needs_check`,
`printer_offline`, `printer_online`, `printer_warning`, `catalog_rate_limited` for an import from a
printer database that the source's rate limit stopped, and for the clearing hold `clearing_hold_set`,
`clearing_hold_changed` and `clearing_hold_ended`, and for a print block `print_block_set`,
`print_block_changed` and `print_block_lifted`. The last seven are about the farm: `printerId` is
`null` and `printerName` is empty. A hold notification has `hold` set to `{ by, note, endsAt }`, where
`by` is who set, changed or ended the hold, or `null` when it ran out at its end time. Every other
kind has `hold: null`.

The three `print_block_*` kinds carry the block in `blockId`; every other kind has `blockId: null`,
and so has a block notification stored before the block was recorded. A `print_block_set` or
`print_block_changed` notification closes with `block_ended` once its block is lifted or a one-off
block passes its end; `print_block_lifted` never closes.

`scheduler_mode_changed` tells that someone switched the scheduler's mode, from the farm page or the
farm settings. It is about the farm. `reason` is the mode after the change: `off`, or `shadow` or
`on` in one sent before the old engine went. `hold` is `{ by, note: '', endsAt: null }` with `by` the
person who switched. It goes to the group chats and to everyone who holds `scheduler.mode` except that
person, and closes with `mode_switched` when a newer switch comes.

A `printer_warning` about a bed that deviates too much from level has `bed` set to
`{ kind, deviationMm, limitMm }`: `kind` is `quick` or `controlled`, the kind of measurement that found
it, `deviationMm` is how far the bed deviates and `limitMm` is the limit that kind is judged against,
both in millimetres. Every other notification has `bed: null`.

`reason` says why for four kinds. For `needs_check` it is the reason for the check, such as
`first_connection` or `emergency_stop`. For `catalog_rate_limited` it is `token` or `anonymous`, for
whether the refused requests carried a GitHub token. For the three `print_block_*` kinds it is the block's note. For `printer_warning` it is the condition the
printer reported (spec 4.13): `host_under_voltage`, `host_under_voltage_since_boot`, `host_throttled`,
`host_overheating`, `mcu_overheating`, `driver_overheating`, `driver_overheated`,
`driver_short_circuit`, `software_warning` or `bed_out_of_level`. A warning notifies once, when it begins; it stays open
while the condition lasts and clears after five quiet minutes, and a restart of the server does not
notify it again. `host_under_voltage_since_boot` is a dip the host recorded since it started: it
notifies once per boot of the host and goes to the log, but is not among the open `warnings`. `bed_out_of_level` is the farm's own: it opens when a bed measurement exceeds its limit and closes with a good measurement (bed level design 9.1), not after quiet minutes. Klipper shutdowns and errors go to the
printer log (`GET /api/printers/{id}/log`) without a `printer_warning`, since they already
bring a `needs_check`; each one clears as soon as Klipper is no longer down, and one with another
reason is a new entry. For every other kind `reason` is `null`.

Open warnings are also part of each `printer` message (`warnings`), so a client sees one begin or
clear without polling. Temperature history is not on the stream: a client that draws it asks
`GET /api/printers/{id}/temperatures` again every few seconds.

```yaml
asyncapi: 3.0.0
info:
  title: plastic-barrel events
  version: 0.0.0
channels:
  events:
    address: /api/events
    messages:
      printer:
        payload:
          type: object
          required: [type, printer]
          properties:
            type: { const: printer }
            printer: { $ref: '/api/openapi.json#/components/schemas/PrinterView' }
      printerRemoved:
        payload:
          type: object
          required: [type, printerId]
          properties:
            type: { const: printer_removed }
            printerId: { type: string, format: uuid }
      hold:
        payload:
          type: object
          required: [type, hold]
          properties:
            type: { const: hold }
            hold: { $ref: '/api/openapi.json#/paths/~1api~1hold/get/responses/200/content/application~1json/schema/properties/hold' }
      blocks:
        payload:
          type: object
          required: [type, blockId]
          properties:
            type: { const: blocks }
            blockId: { type: string, format: uuid }
      blockWarnings:
        payload:
          type: object
          required: [type, warnings]
          properties:
            type: { const: block_warnings }
            warnings: { $ref: '/api/openapi.json#/paths/~1api~1print-blocks/post/responses/201/content/application~1json/schema/properties/warnings' }
      onMyWay:
        payload:
          type: object
          required: [type, locationId, onMyWay]
          properties:
            type: { const: on_my_way }
            locationId: { type: string }
            onMyWay: { $ref: '/api/openapi.json#/paths/~1api~1visit/get/responses/200/content/application~1json/schema/properties/locations/items/properties/plan/properties/onMyWay' }
      visit:
        payload:
          type: object
          required: [type, locationId, visit]
          properties:
            type: { const: visit }
            locationId: { type: string }
            visit: { $ref: '/api/openapi.json#/paths/~1api~1visit/get/responses/200/content/application~1json/schema/properties/locations/items/properties/plan' }
      visits:
        payload:
          type: object
          required: [type, forecast]
          properties:
            type: { const: visits }
            forecast: { $ref: '/api/openapi.json#/paths/~1api~1visits~1forecast/get/responses/200/content/application~1json/schema' }
      notification:
        payload:
          type: object
          required: [type, notification]
          properties:
            type: { const: notification }
            notification:
              type: object
              required: [id, kind, printerId, printerName, reason, hold, bed, createdAt]
              properties:
                id: { type: string, format: uuid }
                kind:
                  enum: [print_finished, print_failed, print_cancelled, needs_check, printer_offline, printer_online, printer_warning, catalog_rate_limited, clearing_hold_set, clearing_hold_changed, clearing_hold_ended, print_block_set, print_block_changed, print_block_lifted]
                printerId: { type: [string, 'null'], format: uuid }
                printerName: { type: string }
                reason:
                  type: [string, 'null']
                  description: Why. For needs_check the reason for the check, such as first_connection; for printer_warning the condition, such as driver_overheated; token or anonymous for catalog_rate_limited; the block's note for the print_block_* kinds; null for other kinds.
                hold:
                  description: The clearing hold, for the clearing_hold_* kinds; null for other kinds.
                  oneOf:
                    - type: 'null'
                    - type: object
                      required: [by, note, endsAt]
                      properties:
                        by: { type: [string, 'null'] }
                        note: { type: string }
                        endsAt: { type: [string, 'null'], format: date-time }
                bed:
                  description: The bed numbers, for a printer_warning about a bed out of level; null for other kinds.
                  oneOf:
                    - type: 'null'
                    - type: object
                      required: [kind, deviationMm, limitMm]
                      properties:
                        kind: { enum: [quick, controlled] }
                        deviationMm: { type: number }
                        limitMm: { type: number }
                blockId:
                  type: [string, 'null']
                  format: uuid
                  description: The print block, for the print_block_* kinds; null for other kinds and for block notifications stored before it was recorded.
                createdAt: { type: string, format: date-time }
                closedAt: { type: [string, 'null'], format: date-time }
                closedReason: { type: [string, 'null'] }
      notificationClosed:
        payload:
          type: object
          required: [type, id, closedAt, closedReason]
          properties:
            type: { const: notification_closed }
            id: { type: string, format: uuid }
            closedAt: { type: string, format: date-time }
            closedReason:
              enum: [plate_cleared, print_started, checked, online, warning_cleared, hold_ended, block_ended, printer_removed, printer_archived]
      notificationRepeat:
        payload:
          type: object
          required: [type, notification, privateChatIds]
          properties:
            type: { const: notification_repeat }
            notification:
              description: The notification, the same shape as in the notification message.
              type: object
            privateChatIds:
              type: array
              items: { type: string, format: uuid }
      notificationsChanged:
        payload:
          type: object
          required: [type]
          properties:
            type: { const: notifications_changed }
      lightChanged:
        payload:
          type: object
          required: [type, lightId, printerIds]
          properties:
            type: { const: light.changed }
            lightId: { type: string }
            printerIds:
              type: array
              items: { type: string, format: uuid }
      cameraFeedsChanged:
        payload:
          type: object
          required: [type, printerId]
          properties:
            type: { const: camera_feeds.changed }
            printerId: { type: string, format: uuid }
      scheduler:
        payload:
          type: object
          required: [type, printerId, decision]
          properties:
            type: { const: scheduler }
            printerId: { type: string, format: uuid }
            decision:
              description: An entry of `decisions` in `GET /api/scheduler/decisions`, or null.
              oneOf:
                - type: object
                - type: 'null'
      meChanged:
        payload:
          type: object
          required: [type]
          properties:
            type: { const: me_changed }
operations:
  receiveEvents:
    action: receive
    channel: { $ref: '#/channels/events' }
```
