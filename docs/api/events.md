# Event stream

`GET /api/events` upgrades to a WebSocket. It authenticates like the REST API: the `pb_session` cookie
or an `Authorization: Bearer pb_…` header. Without either the upgrade is refused with HTTP 401.

A request with an `Origin` header (every browser sends one) must come from the server's own origin:
its host must equal the `Host` header. Otherwise the upgrade is refused with HTTP 403, so another
site cannot open a stream with the visitor's cookie. Behind a reverse proxy, pass the original
`Host` through.

The stream re-checks its session or token every 30 seconds. When the session has expired, the token
was revoked or the user was deleted, the server closes the socket with code `4401`. When the user's
permissions changed, the new permissions apply from that check on.

The server only sends; it ignores incoming messages. Every message is one JSON object with a `type`.

| `type` | Sent to | Payload |
|---|---|---|
| `printer` | principals with `printers.view` | `printer`: a `PrinterView`, the same shape as `GET /api/printers/{id}` |
| `visit` | principals with `printers.view` | `visit`: the next visit plan, the same shape as `GET /api/visit` |
| `notification` | principals with `notifications.view` | `notification`: `{ id, kind, printerId, printerName, createdAt }` |

On connect the server sends one `printer` message per printer, then one `visit` message. After that,
`printer` messages for one printer are throttled to at most one per 500 ms per client; when updates
arrive faster, the client gets the latest state at the end of each window.

A `visit` message follows a printer update that changes the plan: a printer joins or leaves a visit,
is renamed, or a visit or ready time moves to another minute. An estimate that drifts by seconds does
not send one. `visit` messages are throttled the same way, to one per 500 ms per client. The plan is
`{ next, after, toleranceMin }`, where `next` and `after` are each `null` or
`{ at, printers: [{ id, name, readyAt }] }`. `at` is when to come: the last ready time in the visit.
The server computes it with its own clock and `PB_VISIT_TOLERANCE_MIN`; clients show it as sent.

Notification kinds: `print_finished`, `print_failed`, `print_cancelled`, `needs_check`,
`printer_offline`, `printer_online`.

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
              required: [id, kind, printerId, printerName, createdAt]
              properties:
                id: { type: string, format: uuid }
                kind:
                  enum: [print_finished, print_failed, print_cancelled, needs_check, printer_offline, printer_online]
                printerId: { type: [string, 'null'], format: uuid }
                printerName: { type: string }
                createdAt: { type: string, format: date-time }
operations:
  receiveEvents:
    action: receive
    channel: { $ref: '#/channels/events' }
```
