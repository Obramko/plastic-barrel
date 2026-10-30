# Event stream

`GET /api/events` upgrades to a WebSocket. It authenticates like the REST API: the `pb_session` cookie
or an `Authorization: Bearer pb_…` header. Without either the upgrade is refused with HTTP 401.

A request with an `Origin` header (every browser sends one) must come from the server's own origin:
its host must equal the `Host` header. Otherwise the upgrade is refused with HTTP 403, so another
site cannot open a stream with the visitor's cookie. Behind a reverse proxy, pass the original
`Host` through.

The stream re-checks its session or token every 30 seconds, and at once whenever a user, role or
token is changed or deleted through the API. When the session has expired, the token was revoked or
the user was deleted, the server closes the socket with code `4401`. When the user's roles or
permissions changed, the new permissions apply from that check on and the stream sends `me_changed`;
printer updates and visits still held back by the throttle are dropped when `printers.view` went.

The server only sends; it ignores incoming messages. Every message is one JSON object with a `type`.

| `type` | Sent to | Payload |
|---|---|---|
| `printer` | principals with `printers.view` | `printer`: a `PrinterView`, the same shape as `GET /api/printers/{id}` |
| `printer_removed` | principals with `printers.view` | `printerId`: the id of a printer that was deleted |
| `hold` | principals with `printers.view` | `hold`: the clearing hold in force or `null`, the same shape as `GET /api/hold` |
| `on_my_way` | principals with `printers.view` | `onMyWay`: who answered "I'm going" or `null`, the same shape as `onMyWay` in `GET /api/visit` |
| `visit` | principals with `printers.view` | `visit`: the next visit plan, the same shape as `GET /api/visit` |
| `notification` | principals with `notifications.view` | `notification`: `{ id, kind, printerId, printerName, reason, hold, bed, createdAt }` |
| `notifications_changed` | principals with `notifications.view` | none |
| `me_changed` | every principal | none |

On connect the server sends one `printer` message per printer, one `hold` message, one `on_my_way`
message, then one `visit` message. After that, `printer` messages for one printer are throttled to at most one per 500 ms per
client; when updates arrive faster, the client gets the latest state at the end of each window.

A `hold` message follows every time a clearing hold is set, changed or ended, by hand or at its end
time; `hold: null` means the hold is over. Hold messages are not throttled.

An `on_my_way` message follows every time someone answers "I'm going" (spec 4.8.6a) and every time
that ends: a visit was recorded, they took it back, their time ran out or someone else answered.
`onMyWay` is `{ userId, username, since, until }`, or `null` when nobody is on the way. These
messages are not throttled, and each one is followed by a new `visit`.

`printer_removed` says that a printer is gone; the client drops it from its list. No `printer` message
for that printer follows, not even one held back by the throttle. A `visit` message follows when the
removal changes the client's plan. A printer deleted while a client was disconnected sends nothing, so
a client fetches `GET /api/printers` again after every reconnect.

Each client gets the plan made with its user's effective settings (`visitToleranceMin`,
`visitIntervalMin` and `visitIdleAllowance`; a token uses its owner's), so two people can see different
visits. A `visit` message follows a printer update or a settings change that changes that client's plan:
a printer joins or leaves a visit, is renamed, a can-go, should-go or ready time moves to another
minute, a check is confirmed, a plate is cleared, or the tolerance, interval or idle allowance changes.
An estimate that drifts by seconds does not send one. `visit` messages are throttled the same way, to
one per 500 ms per client. The plan is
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
printer in service (`POST /api/printers/needs-check/clear`, `POST /api/printers/plate-cleared`), or
`null` before the first one; work on an out-of-service printer is no visit. The server computes the
plan with its own clock; clients show it as sent.

`notifications_changed` says that what the client knows about notifications is out of date in a way
no `notification` message shows, so it should fetch them again. Read state is per person: when
someone marks notifications read, only streams of that person (sessions and their owner's tokens)
get the message. When notifications are deleted, every stream with `notifications.view` gets it.

`me_changed` says that the roles or permissions of the user behind the stream changed. A client
fetches `GET /api/auth/me` again and refetches whatever it shows, since what the user may see has
changed.

Notification kinds: `print_finished`, `print_failed`, `print_cancelled`, `needs_check`,
`printer_offline`, `printer_online`, `printer_warning`, `catalog_rate_limited` for an import from a
printer database that the source's rate limit stopped, and for the clearing hold `clearing_hold_set`,
`clearing_hold_changed` and `clearing_hold_ended`. The last four are about the farm: `printerId` is
`null` and `printerName` is empty. A hold notification has `hold` set to `{ by, note, endsAt }`, where
`by` is who set, changed or ended the hold, or `null` when it ran out at its end time. Every other
kind has `hold: null`.

A `printer_warning` about a bed that deviates too much from level has `bed` set to
`{ kind, deviationMm, limitMm }`: `kind` is `quick` or `controlled`, the kind of measurement that found
it, `deviationMm` is how far the bed deviates and `limitMm` is the limit that kind is judged against,
both in millimetres. Every other notification has `bed: null`.

`reason` says why for three kinds. For `needs_check` it is the reason for the check, such as
`first_connection` or `emergency_stop`. For `catalog_rate_limited` it is `token` or `anonymous`, for
whether the refused requests carried a GitHub token. For `printer_warning` it is the condition the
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
      onMyWay:
        payload:
          type: object
          required: [type, onMyWay]
          properties:
            type: { const: on_my_way }
            onMyWay: { $ref: '/api/openapi.json#/paths/~1api~1visit/get/responses/200/content/application~1json/schema/properties/onMyWay' }
      visit:
        payload:
          type: object
          required: [type, visit]
          properties:
            type: { const: visit }
            visit: { $ref: '/api/openapi.json#/paths/~1api~1visit/get/responses/200/content/application~1json/schema' }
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
                  enum: [print_finished, print_failed, print_cancelled, needs_check, printer_offline, printer_online, printer_warning, catalog_rate_limited, clearing_hold_set, clearing_hold_changed, clearing_hold_ended]
                printerId: { type: [string, 'null'], format: uuid }
                printerName: { type: string }
                reason:
                  type: [string, 'null']
                  description: Why. For needs_check the reason for the check, such as first_connection; for printer_warning the condition, such as driver_overheated; token or anonymous for catalog_rate_limited; null for other kinds.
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
                createdAt: { type: string, format: date-time }
      notificationsChanged:
        payload:
          type: object
          required: [type]
          properties:
            type: { const: notifications_changed }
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
