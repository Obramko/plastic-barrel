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
| `notification` | principals with `notifications.view` | `notification`: `{ id, kind, printerId, printerName, createdAt }` |

On connect the server sends one `printer` message per printer. After that, `printer` messages for one
printer are throttled to at most one per 500 ms per client; when updates arrive faster, the client
gets the latest state at the end of each window.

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
