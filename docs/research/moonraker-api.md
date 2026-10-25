# Moonraker API research for the Klipper adapter

Status: research notes, October 2026.
Sources: the Moonraker documentation at <https://moonraker.readthedocs.io/en/latest/> and the
source of `Arksine/moonraker` at commit `b559b9a` (2026-10-21, after the v0.11.0 release).
Klipper behaviour was checked against `Klipper3d/klipper@master` (`klippy/extras/heaters.py`,
`klippy/webhooks.py`).
Moonraker reports API version **1.5.0** (`server.py: API_VERSION = (1, 5, 0)`).

Where this document says "source", it means behaviour read from the Python code, not the docs.
Those details are the most likely to change between releases.

---

## 0. TL;DR for the adapter

- Use **one WebSocket per printer** (`ws://host:7125/websocket`) for JSON-RPC requests and push
  notifications. Use **plain HTTP** for file upload and download. Moonraker also accepts
  JSON-RPC over HTTP (`POST /server/jsonrpc`) if we want a single request code path.
- Authenticate with the **API key** (`X-Api-Key` header for HTTP, `api_key` in
  `server.connection.identify` for the WebSocket). Fall back to a **dedicated Moonraker user plus JWT**
  when the operator does not want to share the API key. Do not rely on `trusted_clients`, except
  as the zero-config path used for onboarding.
- Sequence: connect, then `server.connection.identify` (which also authenticates), then `server.info`,
  then wait for `klippy_state == "ready"`, then `printer.objects.subscribe`.
  **Re-subscribe after every `notify_klippy_ready`.** Moonraker drops every client subscription
  when Klippy disconnects.
- Derive job state from `print_stats.state`. Derive progress from `virtual_sdcard.progress` or
  `display_status.progress`. Take the ETA from the slicer estimate in file metadata, blended with
  a progress-based estimate.
- **Keep our own queue.** Moonraker's `job_queue` is a simple in-memory FIFO. It is lost on restart,
  it is per printer, and it has no notion of farm-level scheduling.
- For the power-aware staggered start, subscribe to `heater_bed.power` / `target` / `temperature`
  and normalise `power` by `configfile.settings.heater_bed.max_power`. Average it **time-weighted**,
  because updates arrive only when a value changes. Moonraker never reports real watts. The
  only source of real watts is a metered smart plug, either through a Moonraker `[sensor]` of
  type MQTT or by talking to the plug directly.
- There is no well-maintained, permissively licensed TypeScript Moonraker client. **Write a thin
  client of our own**, roughly 500–800 LOC: JSON-RPC over WebSocket, an HTTP helper, and typed DTOs.

---

## 1. Transports

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/introduction/>

### 1.1 HTTP ("REST-ish")

- Default port `7125`. HTTPS is on `7130` only when a certificate exists at
  `<data_path>/certs/moonraker.cert`. `[server] route_prefix` can prefix every path, for example
  `/moonraker/printer1/server/info` when several instances sit behind one reverse proxy. The
  adapter therefore needs a configurable **base URL with an optional path prefix**.
- Arguments may come from the query string or from the body (JSON or form-data). Body arguments
  win on conflict. Query-string values are strings unless they carry a type hint
  (`?seconds:int=120&enabled:bool=true`, or `key:json=<percent-encoded>`). **Prefer JSON bodies.**
- Success responses are wrapped as `{"result": <data>}`. Errors return an HTTP error status with a
  JSON body that carries an error code and message.
- The general request body limit is 50 MiB (`MAX_BODY_SIZE` in `application.py`). Uploads are
  streamed and capped separately by `[server] max_upload_size`, which defaults to 1024 MiB.
- JSON-RPC over HTTP: `POST /server/jsonrpc` with a JSON-RPC envelope. A failed RPC still returns
  HTTP 200 with a JSON-RPC `error` object inside. Methods that only make sense on a persistent
  connection, such as `server.connection.identify` and subscriptions, are not available here.

### 1.2 WebSocket JSON-RPC 2.0 (primary)

- URL: `ws://host:port[/prefix]/websocket`.
- Requests take the usual form `{"jsonrpc":"2.0","method":"printer.info","params":{...},"id":N}`.
  Responses carry `result` or `error: {code, message}`.
- Notifications are messages with no `id`, and `params` is **always an array**, often a
  one-element array that wraps an object.
- Default limit: `max_websocket_connections` = 50 per instance.
- On Tornado 6.5 or newer, Moonraker sends WebSocket pings every 10 s (`websocket_ping_interval`).
  The Node `ws` library answers pings automatically. We should still run our own application-level
  liveness check, such as a periodic `server.info` call or a check that status updates are arriving.
- **Origin:** Tornado rejects cross-origin WebSocket handshakes unless the origin passes the
  CORS check. A Node.js client sends no `Origin` header by default, so this is not a problem for a
  farm server. Do not set an `Origin` header.

#### Identify connection

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/server/#identify-connection>

```json
{"jsonrpc":"2.0","id":1,"method":"server.connection.identify","params":{
  "client_name":"plastic-barrel","version":"0.1.0","type":"other",
  "url":"https://github.com/<org>/plastic-barrel",
  "api_key":"<key>"            // or "access_token": "<JWT>"
}}
```

- The response is `{"connection_id": <int>}`. Identify can be called only once per connection.
- `type` is one of `web`, `mobile`, `desktop`, `display`, `bot`, `agent`, `other`. Clients that
  identify as **`agent`** unlock `connection.send_event` and `connection.register_remote_method`,
  which lets Klipper G-code macros call into our server through `action_call_remote_method`.
  Only one agent per `client_name` may be connected at a time. See §5.10.
- Identify works without authentication (`auth_required=False` in source), and that is why it
  can carry credentials.

### 1.3 Bridge WebSocket (`/klippysocket`)

This is a near-raw passthrough to Klipper's own API server, meant for heavy diagnostic streams
such as `motion_report/dump_stepper` or ADXL dumps. A bridge connection cannot authenticate after
it connects, so it needs a **oneshot token** in the query string when auth is required. It closes
whenever Klippy restarts. The farm manager does not need it.

### 1.4 Unix domain socket

`<data_path>/comms/moonraker.sock` (typically `~/printer_data/comms/moonraker.sock`). It speaks the
same JSON-RPC as the WebSocket, with each message terminated by ETX (`0x03`), and needs **no
authentication**. It only matters if we ever ship an on-printer agent. The farm server will be
remote.

### 1.5 MQTT

When `[mqtt]` is configured with `enable_moonraker_api: True`, Moonraker also accepts JSON-RPC
requests on `{instance_name}/moonraker/api/request` and publishes responses to `.../api/response`.
It can also publish selected Klipper status objects (`status_objects`, rate-limited by
`status_interval`). This is a possible future transport for a farm that already runs a broker,
but it is not needed for v1.
Docs: <https://moonraker.readthedocs.io/en/latest/configuration/#mqtt>

### 1.6 Subscriptions and status notifications

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/printer/#subscribe-to-printer-object-status-updates>,
<https://moonraker.readthedocs.io/en/latest/external_api/jsonrpc_notifications/#subscription-updates>

```json
{"jsonrpc":"2.0","id":2,"method":"printer.objects.subscribe","params":{"objects":{
  "webhooks": null,
  "print_stats": null,
  "virtual_sdcard": ["progress","is_active","file_position","file_size"],
  "display_status": ["progress","message"],
  "heater_bed": ["temperature","target","power"],
  "extruder": ["temperature","target","power"],
  "pause_resume": ["is_paused"],
  "idle_timeout": ["state"]
}}}
```

- Each value is either `null` (all fields) or a list of field names.
- The response holds the **full current state** of the requested objects as
  `{eventtime, status}`. Use it to seed local state.
- Each connection has **exactly one subscription**. A new subscribe call *replaces* the previous one,
  and an empty `objects` cancels it. Moonraker subscribes Klipper to the superset of all clients'
  subscriptions and filters per connection.
- Objects or fields that do not exist are silently omitted, with no error. Use `printer.objects.list`
  to discover which objects exist (for example `heater_generic chamber` or `temperature_sensor ...`).
- Updates arrive as `notify_status_update` with `params: [ {<obj>: {<changed fields>}}, eventtime ]`.
  **Only changed fields are sent.** `eventtime` comes from Klipper's monotonic clock, not Unix time.
- Rate: Klipper's webhooks poll subscribed objects every **250 ms** (`SUBSCRIPTION_REFRESH_TIME = .25`
  in `klippy/webhooks.py`). Moonraker forwards each batch. The interval cannot be configured.
- Querying without a subscription uses `printer.objects.query` with the same `objects` shape, or
  `GET /printer/objects/query?print_stats&heater_bed=power,target`.

Other notifications relevant to us:

| Notification | Meaning |
| --- | --- |
| `notify_klippy_ready` | Klippy entered `ready`. Re-subscribe now. |
| `notify_klippy_shutdown` | Klippy entered `shutdown` (e-stop or MCU error). |
| `notify_klippy_disconnected` | The Moonraker–Klippy socket closed (restart, crash, service stopped). |
| `notify_gcode_response` | Console output, broadcast to all connections (`params: ["text"]`). |
| `notify_filelist_changed` | File created, deleted, moved, or modified in a root. Sent only after metadata processing. |
| `notify_history_changed` | A history job was `added` or `finished`. |
| `notify_job_queue_changed` | Moonraker job_queue changes. |
| `notify_power_changed` | A `[power]` device changed; params hold `{device, status, locked_while_printing, type}`. |
| `notify_sensor_update` | `[sensor]` values, for example smart-plug watts. |
| `notify_proc_stat_update` | Host CPU, memory, and network stats, about once per second. |
| `notify_cpu_throttled` | Raspberry Pi throttling flags. |
| `notify_webcams_changed` | Webcam list changed. |
| `notify_active_spool_set`, `notify_spoolman_status_changed` | Spoolman. |
| `notify_user_logged_out`, `notify_user_deleted` | Auth events. Our JWT may have just become invalid. |
| `notify_agent_event` | Events sent by agents. |

### 1.7 Klippy states and the reconnect state machine

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/server/#query-server-info>,
<https://moonraker.readthedocs.io/en/latest/external_api/introduction/#websocket-setup>

`server.info` returns `klippy_connected`, `klippy_state`, `components`, `failed_components`,
`registered_directories`, `warnings`, `websocket_count`, `moonraker_version`, `api_version`, and
`api_version_string`.

| `klippy_state` | Meaning | Adapter action |
| --- | --- | --- |
| `disconnected` | Moonraker is not connected to Klippy (not running, API server disabled, crashed). | Printer `offline (host up)`. Poll `server.info` every 2 s. |
| `startup` | Klippy is initialising. | Poll every 2 s. |
| `ready` | Ready for commands. | Subscribe, then mark the printer `online`. |
| `error` | Config or startup error. | Mark `error`. Show `printer.info.state_message`. Offer `printer.firmware_restart`. |
| `shutdown` | Emergency stop or runtime MCU error. | Mark `error/shutdown`. Requires `FIRMWARE_RESTART`. |

Recommended connection state machine:

1. Connect the WebSocket with exponential backoff (1 s, doubling up to 30 s). A failure here means
   *Moonraker unreachable*.
2. Call `server.connection.identify` with credentials. A 401 means *auth failed*, and the adapter
   should stop retrying until the user fixes the credentials.
3. Call `server.info`. If the state is not `ready`, poll every 2 s. `notify_klippy_ready` also ends
   the wait.
4. Call `printer.objects.list` to discover heaters and sensors, then do a one-off query of
   `configfile: ["settings"]` for heater `max_power` and `control`. The `configfile` object is large,
   so do not subscribe to it.
5. Call `printer.objects.subscribe`.
6. On `notify_klippy_disconnected` or `notify_klippy_shutdown`, go back to step 3. **All subscriptions
   are gone.** In source, `klippy_connection._on_connection_closed()` clears `self.subscriptions`, and
   pending Klippy requests fail with a 503 "Klippy Disconnected" error.
7. If the WebSocket itself closes, go back to step 1. Moonraker may have restarted. Klipper keeps
   printing while Moonraker restarts, so **do not** treat this as a failed job.

Moonraker warns that the `webhooks` object should not be used to catch the asynchronous
`startup → ready` transition. Use `notify_klippy_ready` and `server.info` instead
(<https://moonraker.readthedocs.io/en/latest/printer_objects/#webhooks>).

---

## 2. Authentication

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/authorization/>,
<https://moonraker.readthedocs.io/en/latest/configuration/#authorization>.
Source: `moonraker/components/authorization.py`.

### 2.1 Mechanisms and evaluation order

`Authorization.authenticate_request()` checks credentials in this order, and the first match wins:

1. **JWT.** Read from `Authorization: Bearer <jwt>`, else the `X-Access-Token` header, else the
   `?access_token=` query parameter. If a token is present but invalid or expired, the result is
   **HTTP 401 immediately**, with no fallback to the other methods.
2. **Oneshot token** in `?token=<base32>`.
3. **API key** in `X-Api-Key`. If the API key is enabled and the value is wrong, the result is
   **401** and Moonraker does *not* fall back to trusted-client auth. This behaviour arrived in
   v0.11.0. If `enable_api_key: False`, the header is ignored and the check falls through to the
   next step. The unreleased changelog notes this "revert" for the disabled case.
4. **`force_logins`.** If enabled and at least one user exists, trusted-client auth is skipped and
   the result is 401.
5. **Trusted clients.** The request IP is matched against `trusted_clients`, which accepts exact IPs,
   CIDR ranges (IPv4 and IPv6), and FQDNs. FQDNs require reverse DNS through `socket.getfqdn` with a
   5 s timeout; the docs advise against them. A trusted IP is cached for one hour after its last use.
   When a request comes through a proxy (`use_xheaders: True`, the default), **both** the forwarded IP
   and the proxy IP must be trusted (also since v0.11.0).

Which request needs which credential:

- Credentials supplied via JWT or API key are honoured even when `force_logins` is on.
- Endpoints that work without auth: `/access/login`, `/access/refresh_jwt`, `/access/info`,
  `server.connection.identify`, and a zeroconf endpoint.
- Credentials are compared in constant time (`hmac.compare_digest`) since v0.11.0.
- `[authorization] max_login_attempts` locks an IP out after repeated failed **logins**. The lockout
  resets when Moonraker restarts.

### 2.2 Trusted clients and CIDR

```ini
[authorization]
trusted_clients:
  192.168.1.0/24
  10.0.0.5
```

A trusted client acts as the internal `_TRUSTED_USER_` and has full API access, including
`GET /access/api_key`. Most home installs (MainsailOS, KIAUH) ship with LAN ranges already trusted.
That makes trusted-client auth the zero-config path, but it is fragile:

- Docker NAT, VPNs, and reverse proxies change the source IP.
- `force_logins` disables it.
- Sending a wrong API key or JWT on a WebSocket now **revokes** trusted status for that connection
  (v0.11.0: "Failed JWT and API Key authentication attempts will now revoke trusted client
  authorization if present").

### 2.3 API key

- A single system-wide key, a 32-character hex string, stored in Moonraker's database. It is enabled
  by default (`enable_api_key: True`).
- **Obtain:** `GET /access/api_key` (`access.get_api_key`) from any already-authorised context
  (trusted IP, JWT user, or the existing key). On the host, `scripts/fetch-apikey.sh` reads it from
  the SQL database. `fetch-apikey.sh -g` generates a new key and requires a Moonraker restart.
- **Rotate:** `POST /access/api_key` (`access.post_api_key`) returns the new key and applies it
  immediately. WebSockets already authenticated with the old key **stay authenticated** until they
  disconnect. HTTP requests with the old key get 401 at once.
- The key belongs to the internal `_API_KEY_USER_`. History entries for jobs started with it record
  that user, not a human name.
- HTTP use: the `X-Api-Key: <key>` header. WebSocket use: `api_key` in `server.connection.identify`.
  Alternatively, the HTTP upgrade request itself may carry `X-Api-Key`, because the WebSocket handler
  runs `authenticate_request` on the upgrade. The Node `ws` library can set headers, which browsers
  cannot.

### 2.4 Users, JWT access tokens, refresh tokens

- `POST /access/login` `{username, password, source?}` returns `{username, token, refresh_token,
  action: "user_logged_in", source}`.
  - `token` is the **access JWT**, signed EdDSA/Ed25519 with a per-user key. It expires after **1 hour**
    (`JWT_EXP_TIME`).
  - `refresh_token` expires after `login_timeout` days (default **90**). Per the docs, logging in
    again without logging out does not extend that period.
- `POST /access/refresh_jwt` `{refresh_token}` returns a new `token` and needs no other auth. A 401
  means the refresh token is invalid, and the client has to log in again.
- `POST /access/logout` deletes the user's JWT signing key. **Every** access and refresh token of
  that user, in every session, becomes invalid at once. WebSockets authenticated as that user lose
  their auth (`need_auth`), and `notify_user_logged_out` is broadcast.
  **Implication: the farm server must use its own dedicated user**, never a human's account.
  Otherwise the human logging out of Mainsail logs the farm server out too.
- User management: `GET/POST/DELETE /access/user`, `GET /access/users/list`,
  `POST /access/user/password`. Creating a user requires an authorised caller.
- `GET /access/info` returns `{default_source, available_sources, login_required, trusted}`. Call it
  during onboarding to pick an auth strategy automatically.
- **`force_logins: True`** makes a login required once at least one user exists. The trusted IP check
  is skipped. JWT and API key still work.
- **LDAP:** `source: "ldap"` on login, plus an `[ldap]` section (`ldap_host`, `base_dn`, `bind_dn`,
  `group_dn`, `is_active_directory`, `user_filter`, and others). Tokens and expiry behave the same as
  for local users. For our purposes it is just another login source.
  Docs: <https://moonraker.readthedocs.io/en/latest/configuration/#ldap>.

### 2.5 Oneshot tokens

`GET /access/oneshot_token` (`access.oneshot_token`) returns a base32 string. The token is valid for
**5 seconds**, works **once**, and is **bound to the requesting IP**: a token used from a different
IP is rejected. Pass it as `?token=...`. It exists for browser cases where headers cannot be set,
such as opening a WebSocket, `<img>` thumbnails, or download links. A Node server does not need it,
except for the bridge socket or for proxying a browser download. A token obtained by the server is
**useless in the user's browser** because of the IP binding.

### 2.6 WebSocket authentication semantics

- The upgrade request is authenticated if it carries headers, a `?token=` oneshot token, or
  `?access_token=`. Otherwise, or if that check fails, the socket is **still accepted** but flagged
  `need_auth`.
- While `need_auth` is set, every `auth_required` method returns 401, and **the connection receives
  no notifications** (`websockets.py` skips `need_auth` clients when broadcasting).
- To authenticate after connecting, either call `server.connection.identify` with `access_token` or
  `api_key`, or call `access.login` over the socket.
- Once authenticated, the WebSocket **stays authenticated for its lifetime**, even after the JWT
  expires. Only a logout of that user or closing the socket ends it. A long-lived socket does not
  need its token refreshed. HTTP calls do.

### 2.7 Recommendation for plastic-barrel

Auth strategy per printer, in order of preference:

1. **API key** (recommended default). The user pastes it, or onboarding fetches it automatically
   while on a trusted network through `GET /access/api_key`, and we store it encrypted. It never
   expires, needs no refresh logic, and survives `force_logins`. Weakness: one key for everything.
   Rotating it breaks every other integration (Obico, Mobileraker, slicer uploads, and so on).
2. **Dedicated user plus JWT**, for installs with `force_logins` or where the operator refuses to hand
   out the system key. Store the refresh token. Keep the access token in memory. Before each HTTP
   request, check `exp`; if it is under about 5 minutes away, refresh. On a 401, try one refresh,
   then re-login if a stored password exists, else raise "reauth required". For the WebSocket, use
   the current access token in `identify`. Afterwards the socket stays authenticated. On reconnect,
   refresh first. Handle `notify_user_logged_out` and `notify_user_deleted` for our user by setting
   the printer to "reauth required". Refresh tokens expire after `login_timeout` days, which means
   periodic re-login. Surface that clearly in the UI.
3. **Trusted client**, with no credentials. Support it but warn about it, because it depends on network
   topology and is silently disabled by `force_logins`.

Never send a stale API key "just in case" on a trusted network. Since v0.11.0 that produces a 401
instead of falling back to trusted-client auth.

---

## 3. Print control and job state

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/printer/>,
<https://moonraker.readthedocs.io/en/latest/printer_objects/>,
Klipper status reference <https://www.klipper3d.org/Status_Reference.html>.

### 3.1 Control endpoints

| Action | JSON-RPC | HTTP | Implementation (source `klippy_apis.py`) |
| --- | --- | --- | --- |
| Start print | `printer.print.start {filename}` | `POST /printer/print/start` | Runs the G-code `SDCARD_PRINT_FILE FILENAME="<path>"`. The filename is relative to the `gcodes` root, and a leading `/` is stripped. |
| Pause | `printer.print.pause` | `POST /printer/print/pause` | Klipper endpoint `pause_resume/pause`, which runs the user's `PAUSE` macro if one is overridden. |
| Resume | `printer.print.resume` | `POST /printer/print/resume` | `pause_resume/resume` |
| Cancel | `printer.print.cancel` | `POST /printer/print/cancel` | `pause_resume/cancel`, which runs `CANCEL_PRINT` |
| Emergency stop | `printer.emergency_stop` | `POST /printer/emergency_stop` | Immediate halt, out of band. Klippy goes to `shutdown`. |
| Host restart | `printer.restart` | `POST /printer/restart` | `RESTART`: reloads config, MCUs keep running. |
| Firmware restart | `printer.firmware_restart` | `POST /printer/firmware_restart` | `FIRMWARE_RESTART`: resets MCUs. Needed after `shutdown`. |
| Run G-code | `printer.gcode.script {script}` | `POST /printer/gcode/script` | Several commands may be separated by `\n`. |
| G-code help | `printer.gcode.help` | `GET /printer/gcode/help` | Use it to detect the macros the printer offers. |

All of these return `"ok"`.

Points to know:

- `printer.gcode.script` returns **only when the script finishes**. `G28`, `M190`, or a heat-soak macro
  can take minutes, and Moonraker applies no timeout to requests (removed in v0.1). Use long
  client-side timeouts, or skip awaiting long-running commands. Klipper processes G-code serially,
  so a script sent during a print waits for the G-code mutex.
- `M112` sent through `gcode.script` is queued like any other command. Always use
  `printer.emergency_stop` for an e-stop button.
- Starting a print while one is active fails inside Klipper with an error ("SD busy"). The
  JSON-RPC call then returns an error.
- `printer.print.start` returns quickly. The slicer's start G-code (`PRINT_START`) runs as part of
  the file, so heating happens **after** the call returns and while `print_stats.state == "printing"`.
  This matters for staggered start (§6).
- Pause, resume, and cancel behave according to the user's macros (Mainsail and Fluidd ship
  `PAUSE`/`RESUME`/`CANCEL_PRINT` macros). Cancel requires `[pause_resume]` in `printer.cfg`.
  Feature-detect it by checking for `pause_resume` in `printer.objects.list`.

### 3.2 Detecting state

Use `print_stats.state` as the job state:

| `print_stats.state` | Meaning |
| --- | --- |
| `standby` | No job loaded |
| `printing` | Printing. This includes the heating phase of the start G-code. |
| `paused` | Paused |
| `complete` | The last job finished successfully |
| `cancelled` | The last job was cancelled |
| `error` | The last job exited with an error. Details in `print_stats.message`. |

- After a job ends, all `print_stats` and `virtual_sdcard` values **persist** until
  `SDCARD_RESET_FILE` or the next start. A printer showing `complete` is idle and ready for a new job
  once the bed has been cleared. The "bed cleared" confirmation is a farm-level concept that we track
  ourselves.
- Overall printer readiness is the combination of `webhooks.state` (Klippy state) and `print_stats.state`.
- Do **not** use `idle_timeout.state` to detect printing. It reports `Printing` for any activity,
  manual moves included. It is still useful to tell that the printer is busy with manual commands
  and should not be started.
- `pause_resume.is_paused` is also available.
- `print_stats.info.{current_layer,total_layer}` is only populated when the slicer emits
  `SET_PRINT_STATS_INFO`. It is optional.

### 3.3 Progress and ETA

Progress sources:

- `virtual_sdcard.progress` (0..1) is **byte-based**: `file_position / file_size`. It includes the
  slicer header and thumbnails, so it is slightly off at the start and end. Mainsail's "file
  relative" progress corrects this using the metadata fields `gcode_start_byte` and `gcode_end_byte`:
  `(file_position - start) / (end - start)`.
- `display_status.progress` (0..1) is driven by `M73 P..` when the slicer emits it, and otherwise falls
  back to `virtual_sdcard.progress`. M73 values time out after 5 s without a new M73. It requires
  `[display]` or `[display_status]` in `printer.cfg`, so feature-detect it.
- `print_stats.filament_used` (mm) divided by metadata `filament_total` (mm) gives a filament-based
  progress figure, which is often the most linear in time.

ETA approaches (from the Moonraker intro tutorial and Mainsail and Fluidd practice):

1. **Slicer estimate:** `eta = metadata.estimated_time - print_stats.print_duration`, clamped at 0 or
   above. `print_duration` excludes pauses. This works from second zero but carries slicer bias,
   which is often 5–20% off for Klipper printers.
2. **Progress extrapolation:** `total = print_duration / progress; eta = total - print_duration`. It
   is unusable for the first few percent and affected by non-linear file density, but it self-corrects.
3. **Klipper Estimator:** with the optional `[analysis]` component
   (<https://moonraker.readthedocs.io/en/latest/configuration/#analysis>), `estimated_time` can be
   rewritten with a much more accurate simulated value (`enable_auto_analysis`). Detect it through
   `metadata.file_processors` containing `"klipper_estimator"`. There is also an on-demand
   `POST /server/analysis/estimate`.

Recommendation: blend. Use (1) as the prior. Shift the weight towards (2) as progress grows, for
example `w = clamp((progress - 0.05) / 0.3, 0, 1)`. Learn a per-printer correction factor from
history (`actual / estimated`). Note that the heating time before the first layer counts in
`print_duration`.

### 3.4 Filament used

- Live: `print_stats.filament_used` in mm of extruded filament for the current job.
- Planned: metadata `filament_total` (mm), `filament_weight_total` (g), and per-tool
  `filament_weights`.
- After a job: the history entry's `filament_used`, and `job_totals.total_filament_used`.
- Converting mm to grams needs diameter and density. The ratio
  `filament_weight_total / filament_total` from the metadata gives g/mm for the sliced material.

---

## 4. Files

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/file_manager/>

Roots: `gcodes` (read and write), `config` (read and write unless `enable_config_write_access: False`),
and the read-only `logs`, `config_examples`, `docs`. `GET /server/files/roots` lists them.

| Operation | API | Notes |
| --- | --- | --- |
| Upload | `POST /server/files/upload` (multipart, **HTTP only**) | Form fields: `file` (required), `root` (default `gcodes`), `path` (subfolder, created if missing), `checksum` (SHA-256 hex; a mismatch returns **422**), `print` (`"true"` starts the print after upload). Returns **201** with a `Location` header and `{item:{path,root,modified,size,permissions}, print_started, print_queued, action:"create_file"}`. |
| Upload and print | the same, with `print=true` | `print_started: false` means Klippy refused (busy, not ready). Moonraker **swallows** the start error, so check the flag. If `[file_manager] queue_gcode_uploads: True`, a failed start enqueues the file in Moonraker's job_queue (`print_queued: true`). |
| Download | `GET /server/files/{root}/{path}` | HTTP only. Streams in 64 KiB chunks. |
| List (recursive) | `server.files.list {root}`, `GET /server/files/list?root=gcodes` | An array of `{path, modified, size, permissions}`. For `gcodes`, only files with valid G-code extensions. |
| Directory | `server.files.get_directory {path:"gcodes/sub", extended}`, `GET /server/files/directory` | Non-recursive. `extended: true` includes metadata. Preferred over `list` for big libraries. |
| Make dir | `server.files.post_directory {path}` / `POST /server/files/directory` | |
| Delete dir | `server.files.delete_directory {path, force}` / `DELETE /server/files/directory` | `force` deletes contents. |
| Delete file | `server.files.delete_file {path:"gcodes/x.gcode"}` / `DELETE /server/files/gcodes/x.gcode` | |
| Move / copy | `server.files.move {source, dest}`, `server.files.copy` | |
| Zip | `server.files.zip` | |
| Metadata | `server.files.metadata {filename}` / `GET /server/files/metadata?filename=` | The filename is relative to `gcodes`. Returns an error if extraction failed. |
| Re-scan metadata | `server.files.metascan {filename}` | Forces re-extraction. |
| Thumbnails | `server.files.thumbnails {filename}` | Returns `{width,height,size,thumbnail_path}` with the path relative to the `gcodes` root. Download via `/server/files/gcodes/<thumbnail_path>`. |

Metadata fields (all optional, depending on the slicer): `size`, `modified`, `uuid`,
`file_processors`, `slicer`, `slicer_version`, `gcode_start_byte`, `gcode_end_byte`,
`object_height`, `estimated_time` (s), `nozzle_diameter`, `layer_height`, `first_layer_height`,
`first_layer_extr_temp`, `first_layer_bed_temp`, `chamber_temp`, `filament_name`, `filament_type`,
`filament_colors`, `extruder_colors`, `filament_temps`, `filament_total` (mm),
`filament_weight_total` (g), `filament_weights`, `filament_change_count`, `printer_vendor`,
`printer_model`, `printer_variant`, `profile_version` (PrusaSlicer derivatives, added in v0.11),
`mmu_print`, `referenced_tools`, `thumbnails[] {width,height,size,relative_path}`, `job_id`,
`print_start_time`, `filename`.

- **Typing gotcha:** since v0.10.0, `filament_name` and `filament_type` are **arrays** when a file
  holds more than one value, so type them as `string | string[]`.
- `relative_path` in the metadata thumbnails is relative to the G-code file's folder. `thumbnail_path`
  from the thumbnails endpoint is relative to the `gcodes` root.
- Supported slicers include PrusaSlicer and its forks (SuperSlicer, OrcaSlicer, Bambu Studio and
  others are auto-detected), Cura, Simplify3D, IdeaMaker, KISSlicer and more. Unknown slicers yield
  only `size` and `modified`.
- Metadata is parsed **before** the upload request returns, and before `notify_filelist_changed` is
  sent. The metadata is therefore available as soon as the 201 response arrives. On a Pi with a
  100 MB file this can take a while, so allow generous timeouts.
- **Uploading over, or deleting, the file currently printing or paused returns 403** ("File is loaded,
  upload not permitted" / "File currently in use"). Use unique filenames per job, for example
  `plastic-barrel/<jobId>/<name>.gcode`.
- `.ufp` uploads to `gcodes` are unpacked to `.gcode`.
- `notify_filelist_changed` actions: `create_file`, `create_dir`, `delete_file`, `delete_dir`,
  `move_file`, `move_dir`, `modify_file`, `root_update`.

Upload from Node: use streaming multipart, for example undici `FormData` with a `Blob` or
`File` built from `fs.openAsBlob()` (Node 20+), or the `form-data` package with a read stream.
Compute the SHA-256 up front, since `checksum` is a form field, or skip it for very large files.
Moonraker reads all form fields only after the whole body has been parsed, so field order should
not matter in principle. Still, sending `root`, `path`, `checksum`, and `print` before the `file`
part is the common convention and the safer choice. This was not verified against every Moonraker
version.

---

## 5. Other components

### 5.1 History (`[history]`)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/history/>

- `server.history.list {limit=50, start, since, before, order}` returns `{count, jobs[]}`.
- `server.history.get_job {uid}`, `server.history.delete_job {uid | all}`.
- `server.history.totals` and `server.history.reset_totals`.
- Job entry fields: `job_id` (hex string), `user`, `filename`, `exists`, `status`, `start_time`,
  `end_time`, `print_duration`, `total_duration`, `filament_used`, `metadata` (snapshot),
  `auxiliary_data[]`. Auxiliary data comes from sensors, for example energy in kWh per job via
  `history_field_*`, and from Spoolman (spool IDs used).
- Statuses: `in_progress`, `completed`, `cancelled`, `error`, `klippy_shutdown`, `klippy_disconnect`,
  `interrupted`. In source, `interrupted` is applied at Moonraker startup to every row still marked
  `in_progress`. **If Moonraker restarts mid-print, history marks the job interrupted even though
  Klipper keeps printing.**
- Use: a good secondary source for reconciliation (what ran while the farm server was down) and
  for per-printer ETA correction. The farm server should still keep its own authoritative job record.

### 5.2 Job queue (`[job_queue]`, a core component)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/job_queue/>,
config <https://moonraker.readthedocs.io/en/latest/configuration/#job_queue>.

- A FIFO of filenames, where the same file may appear several times. Endpoints:
  `server.job_queue.status`, `post_job {filenames[], reset}`, `delete_job {job_ids[] | all}`,
  `pause`, `start`, `jump {job_id}`. The notification is `notify_job_queue_changed`.
- Queue states: `ready`, `loading`, `starting`, `paused`.
- Semantics from source:
  - With `automatic_transition: False` (the default), the queue pauses after each loaded job, and a
    human has to resume it.
  - With `True`, it waits `job_transition_delay`, runs `job_transition_gcode`, and loads the next
    job. That suits belt printers and auto-ejecting machines.
  - `load_on_startup` loads the next job when Klippy becomes ready. Combined with
    `[power] on_when_job_queued` and `queue_gcode_uploads`, this gives "upload while off, power on,
    start".
  - An aborted job (cancelled, error) pauses the queue. Klippy shutdown pauses the queue.
  - Before loading, it checks that `print_stats.state` is not `printing` or `paused`.
  - **The queue is held in memory only** (`self.queued_jobs` dict, with no database use). It is lost
    when Moonraker restarts.
- **Recommendation: do not use it as our queue.** Our scheduler needs cross-printer assignment, power
  budgeting, bed-clear confirmation, priorities, and persistence. Moonraker's queue provides none of
  that, and a second queue on the printer would make it ambiguous who starts what. Detect it, so we
  can warn when it holds jobs or has `automatic_transition` enabled
  (`server.config` → `config.job_queue`), and otherwise leave it alone. Expose it at most as an
  optional "printer-local auto-continue" feature for belt printers.

### 5.3 Announcements (`[announcements]`, core)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/announcements/>

These are RSS-backed news feeds from the Moonlight repository: Klipper and Moonraker breaking-change
notices, plus feeds for subscribed clients. Endpoints: `server.announcements.list`, `update`,
`dismiss {entry_id, wake_time}`, `feeds`, `post_feed`, `delete_feed`. Useful to surface "this
printer's software has an important announcement" in the farm UI, which would be a low-priority
feature. `enable_moonlight: False` disables fetching on offline installs.

### 5.4 Notifier (`[notifier <name>]`, optional)

Docs: <https://moonraker.readthedocs.io/en/latest/configuration/#notifier>,
<https://moonraker.readthedocs.io/en/latest/external_api/integrations/#apprise-notifier>

Apprise-based push notifications, configured only in `moonraker.conf`. Events are `started`,
`complete`, `error`, `cancelled`, `paused`, `resumed`, plus `remote` triggers from G-code. The API
is read-only: `server.notifiers.list`, and a debug test endpoint. **Not useful for us.** The farm
server should do its own notifications from the state it observes. At most we could list notifiers
to warn about duplicate notifications.

### 5.5 Webcams (`[webcam]` plus database, core)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/webcams/>

- `server.webcams.list` returns `webcams[]` with `{name, uid, location, service, enabled, icon,
  target_fps, target_fps_idle, stream_url, snapshot_url, flip_horizontal, flip_vertical, rotation,
  aspect_ratio, extra_data, source: "config"|"database"}`.
- Also `server.webcams.get_item {uid}`, `post_item` (add or update), `delete_item`, and
  `server.webcams.test {uid}`, which returns the resolved absolute URLs and `snapshot_reachable`.
  The notification is `notify_webcams_changed`.
- `service` values: `mjpegstreamer`, `mjpegstreamer-adaptive`, `uv4l-mjpeg`, `ipstream`,
  `webrtc-camerastreamer`, `webrtc-go2rtc`, `webrtc-mediamtx`, `webrtc-janus`, `hlsstream`,
  `jmuxer-stream`, `iframe`.
- URLs are often **relative** (`/webcam/?action=snapshot`) and relative to port 80 of the printer
  host, not Moonraker's port. Resolve them with `server.webcams.test`, or with our own logic.
  Moonraker does **not** proxy the streams. For a farm grid, fetch `snapshot_url` periodically on
  the server side.

### 5.6 Spoolman (`[spoolman]`, optional)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/integrations/#spoolman>,
config <https://moonraker.readthedocs.io/en/latest/configuration/#spoolman>

- Moonraker tracks the **active spool ID** and reports filament usage to Spoolman every `sync_rate`
  seconds (default 5), queuing reports while Spoolman is offline.
- Endpoints: `server.spoolman.status` returns `{spoolman_connected, pending_reports[], spool_id}`.
  `server.spoolman.post_spool_id {spool_id|null}` and `get_spool_id`. `server.spoolman.proxy
  {request_method, path, query, body, use_v2_response: true}` forwards a request to Spoolman's REST
  API. The v1 response format is deprecated, so always send `use_v2_response`.
- G-code can set the spool through the remote method `spoolman_set_active_spool`, for example from
  a `SET_ACTIVE_SPOOL ID=` macro.
- Spool IDs used during a job are written to history `auxiliary_data`.
- **Use:** if a farm already runs Spoolman, the farm server can set the active spool on each printer
  before starting a job and read consumption back. Spoolman itself is multi-printer, so the farm
  server could also talk to Spoolman directly.

### 5.7 Power devices (`[power <name>]`, optional)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/devices/#power-endpoints>,
config <https://moonraker.readthedocs.io/en/latest/configuration/#power>

- Device types: `gpio`, `klipper_device` (`output_pin` or `gcode_macro`; cannot power the printer
  itself, because Klipper must be ready), `rf`, `tplink_smartplug` (Kasa), `tasmota`, `shelly`
  (**Gen1/V1 HTTP API only**; Gen2+ through `http` or `mqtt`), `homeseer`, `homeassistant` (via the
  HA REST API), `loxonev1`, `smartthings`, `mqtt`, `hue` (lights and groups), `http` (generic, with
  Jinja templates; the docs include a Domoticz example), and `uhubctl` (USB port power). Third-party
  extensions may register their own types.
- Endpoints: `machine.device_power.devices` returns `devices[] {device, status: on|off|init|error,
  locked_while_printing, type}`. Also `get_device {device}`, `post_device {device, action:
  on|off|toggle}`, `status` (batch), `on` and `off` (batch). The notification is
  `notify_power_changed`.
- Useful options: `off_when_shutdown`, `on_when_job_queued`, `locked_while_printing` (refuses
  toggling while printing), `restart_klipper_when_powered`, `bound_services`, `initial_state`,
  `poll_interval` (for HTTP-family, TPLink, and uhubctl devices, so external toggles are noticed), and
  `restrict_action_processing`.
- **Power devices only switch.** Moonraker never reads wattage from Tasmota, Shelly, or HA through
  `[power]`; there is no energy code in `power.py`. Metering requires `[sensor]`, described next.

### 5.8 Sensors (`[sensor <name>]`, optional)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/devices/#sensor-endpoints>,
config <https://moonraker.readthedocs.io/en/latest/configuration/#sensor>

- The **only type is `mqtt`**. It subscribes to `state_topic` and parses the payload with a Jinja
  `state_response_template` that calls `set_result(name, value)`. The docs ship examples for a
  **Shelly Pro 1PM (Gen2)** (`apower`, `voltage`, `current`, `aenergy`) and for **Tasmota**
  (`ENERGY.Power`, `Total`, and others; `TelePeriod` should be lowered, 10 s at minimum).
- Endpoints: `server.sensors.list {extended}`, `server.sensors.info {sensor}`,
  `server.sensors.measurements {sensor?}` (history). Push updates arrive as `notify_sensor_update`
  `{<sensor>: {<param>: value}}`.
- `parameter_<name>: units=W` describes units. `history_field_*` adds per-job aggregates (`delta`
  energy, `average` or `maximum` power) to history `auxiliary_data`.
- **This is how real watts can reach us through Moonraker**, but only if the user runs an MQTT broker
  and metered plugs, and configured all of it. Detect it by looking for sensors with a parameter whose
  `units` is `W`.

### 5.9 Machine and system info

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/machine/>

- `machine.system_info` returns `cpu_info` (model, cores, memory), `sd_info`, `distribution`,
  `available_services`, `instance_ids`, `service_state`, `virtualization`, `python`, `network`
  (interfaces, MACs, IPs), and `canbus`.
- `machine.proc_stats` returns Moonraker process stats, CPU temperature, `throttled_state`, network
  stats, `system_cpu_usage`, `system_memory`, and `websocket_connections`.
- `printer.info` returns the Klipper version, paths, `state`, and `state_message`.
- `server.config` returns the parsed Moonraker configuration. Use it to detect `job_queue`, `power`,
  and auth settings. `server.info.components` lists the loaded components.
- Service control: `machine.services.restart|stop|start {service}`, limited to an allow-list.
  OS control: `machine.reboot` and `machine.shutdown`.
- Peripherals: `machine.peripherals.usb|serial|video|canbus`.
- The update manager (`machine.update.status`, `refresh`, `upgrade` (new in API 1.5.0), `rollback`,
  `recover`) is out of scope for v1. It could later power fleet-wide updates.

### 5.10 Extensions and agents (optional, interesting)

Docs: <https://moonraker.readthedocs.io/en/latest/external_api/extensions/>

If the farm server identifies as `type: "agent"`, it can:

- call `connection.register_remote_method {method_name}`, after which Klipper macros can run
  `{action_call_remote_method("pb_bed_ready")}` and the call reaches us as a JSON-RPC notification;
- call `connection.send_event`, which broadcasts `notify_agent_event` to all clients so that Mainsail
  can see farm events.

Remote methods are fire-and-forget: Klipper cannot wait for a reply. They do allow precise
**milestone signals** from the user's `PRINT_START` macro, such as "bed reached temperature" or
"heat soak done", if the user opts in by editing macros. Only one agent per `client_name` may be
connected per Moonraker instance.

### 5.11 Database

`server.database.list|get_item|post_item|delete_item {namespace, key, value}` gives persistent
key-value storage in Moonraker's SQLite database. Namespaces belonging to Moonraker and the frontends
are protected. We could tag printers, for example with a `plastic-barrel` namespace holding a farm ID
to detect printers that moved between farms. Optional.

---

## 6. Heater telemetry for power-aware staggered start

### 6.1 What is available

| Data | Where | Notes |
| --- | --- | --- |
| Bed temperature, target, and **PWM duty** | `heater_bed.{temperature,target,power}` | `power` is `last_pwm_value`, a float in **0..`max_power`**. It is *not* always 0..1: when `max_power` < 1 in `printer.cfg`, "full power" is `max_power`. |
| Extruder(s) | `extruder`, `extruder1`, ... `.{temperature,target,power}` | Hotends are typically 40–80 W. Usually negligible next to the bed, but they add up. |
| Other heaters | `heater_generic <name>` (chamber heaters!) | Enumerate them via `heaters.available_heaters`. |
| Heater config | `configfile.settings.heater_bed.{max_power, control, max_delta, pwm_cycle_time}` | Query once at ready. `control` is `pid`, `watermark` (bang-bang), or `mpc` (Kalico or forks). |
| 1 Hz history | `server.temperature_store {include_monitors}` | Per sensor `{temperatures[], targets[], powers[]}`, **1 sample per second**, last 1200 samples (about 20 minutes, configurable through `[data_store] temperature_store_size`). Ideal for backfilling after a reconnect. |
| Real watts | Not in Klipper or Moonraker natively | Only through a `[sensor]` (MQTT) with a `W` parameter, or by talking to the plug directly from the farm server. |

Update cadence:

- Temperature sensors report every 300 ms (`REPORT_TIME = 0.300` in `adc_temperature.py`).
- The control loop updates the PWM on each reading. Klipper suppresses a PWM change that is smaller
  than `0.05 × max_power` (`MIN_PWM_CHANGE_RATIO`) unless a refresh is due.
- Subscriptions are pushed every 250 ms, with **changed fields only**. In practice, `temperature` and
  `power` arrive about 3–4 times per second while the heater is under PID control.
- **If `power` sits at exactly `max_power` during heat-up, no new `power` value is sent**, because it
  has not changed. Only `temperature` keeps arriving. The consumer must **sample and hold** values.

Control algorithms:

- PID (`control: pid`) saturates at `max_power` while far below target, then settles to a
  steady-state duty. For a bed at 60 °C that is typically 15–40%; for 100–110 °C it is often
  40–70%. It depends heavily on bed size, insulation, and enclosure.
- Bang-bang (`control: watermark`) switches between `0` and `max_power` around `target ± max_delta`
  (default 2 °C). The instantaneous `power` is meaningless, and only the time average matters.

Converting duty to watts: for a resistive heater on a constant supply,
`P ≈ duty_norm × P_rated`, where `duty_norm = power / max_power` gives the fraction of the heater's
own maximum, and `P_rated` is the heater's full-power draw, about `V² / R`. The approximation holds
for DC beds (MOSFET PWM) and for AC beds through an SSR, provided `pwm_cycle_time` is much shorter
than the averaging window. `P_rated` has to come from the operator (for example "750 W AC bed") or
from calibration against a metered plug.

### 6.2 Proposed robust detection: "bed no longer drawing near-full power"

Per printer, maintain a heater tracker for `heater_bed` (and optionally every heater in
`heaters.available_heaters`):

1. **Time-weighted sampling.** Keep `(eventtime, value)` for each field with sample-and-hold. Compute
   the duty average over a window `W` as `∫ duty dt / W`, using Klipper's `eventtime` from
   `notify_status_update` (monotonic, immune to wall-clock jumps). Do not average message samples
   naively: messages are not evenly spaced, and a saturated heater sends no `power` updates at all.
2. **Normalise:** `duty = power / max_power`.
3. **State machine:**

   ```
   OFF        target == 0
   HEATING    target > 0 && (temperature < target - Tband || avgDuty(10s) >= Dhigh)
   SETTLING   temperature >= target - Tband && avgDuty(Wsettle) in (Dlow, Dhigh)
   STEADY     temperature >= target - Tband          for >= Hold seconds
              && avgDuty(Wsteady) <= Dlow             (PID)
              || (control == watermark && avgDuty(Wsteady_long) <= Dlow)
   ```

   Suggested defaults: `Tband = 2 °C` (watermark: `max_delta + 1`), `Dhigh = 0.85`, `Dlow = 0.6`,
   `Wsteady = 30 s` (PID) or `60–90 s` (bang-bang, so that several on/off cycles are covered),
   `Hold = 15 s`.
4. **The release signal** for the next printer in the stagger queue is the transition into `STEADY`.
   Re-arm on:
   - a target increase of more than 3 °C, for example when the first-layer bed temperature differs
     from later layers, or a heat-soak macro raises it;
   - `notify_klippy_disconnected`, a cancel, or an error. These release the power budget immediately.
5. **Guards:**
   - *Stale telemetry.* While `target > 0`, temperature updates are expected several times a second.
     If nothing arrives for more than 5 s, treat the heater as **full power**, which fails safe.
   - *Max wait.* After for example 15 minutes in `HEATING`, alert and release, or keep holding,
     according to policy.
   - *Reconnect.* Backfill the window from `server.temperature_store` (1 Hz `powers[]` and
     `temperatures[]`) instead of waiting another `W` seconds.
   - *Start-G-code ordering.* Heating starts inside the job after `printer.print.start` returns, often
     after `G28` or bed meshing. The "start" slot is therefore claimed when we send the start command,
     not when `target` first goes above 0. Treat the window between start and the first `target > 0`
     as "pending, counts as full power".
6. **Budget model (generalisation).** Instead of strictly "one printer heating at a time", keep a
   farm or circuit power budget. Estimated draw is
   `Σ_heaters duty_norm × P_rated + P_idle(printer)`. Start the next job only when
   `budget − currentEstimate ≥ P_peak(next printer)`, where `P_peak` is the bed and hotend rated
   power plus idle. Use the 30 s average for the estimate and the instantaneous `max_power`
   assumption for printers in `HEATING`. A strict stagger is the special case where the budget
   allows one heating printer.
7. **Metered ground truth (optional).** When a printer's plug is metered, through a Moonraker
   `[sensor]` with `units=W` or our own Shelly, Tasmota, or HA integration:
   - use `measured − P_idle` as the actual heater draw;
   - calibrate `P_rated ≈ (P_measured − P_idle) / duty_norm` during heat-up, when duty is about 1 and
     the readings are reliable;
   - add a circuit-level meter, if one exists, as the final safety cap.

   Note the latency: Shelly Gen2 MQTT pushes on change, typically under 1 s; Tasmota telemetry
   arrives every `TelePeriod` seconds (10 s or more). Never use a slow meter as the only signal.

---

## 7. Versions, breaking changes, and client libraries

### 7.1 Recent Moonraker releases (changelog: <https://moonraker.readthedocs.io/en/latest/changelog/>)

- **v0.11.0 (2026-08-25):**
  - An invalid API key returns 401 instead of falling through to trusted-client auth.
  - A failed JWT or API-key auth on a WebSocket revokes trusted status.
  - Trusted-client checks validate both the forwarded IP and the proxy IP.
  - New `use_xheaders` option. Constant-time credential comparison.
  - PrusaSlicer-fork metadata auto-detection, plus `printer_vendor`, `printer_model`,
    `printer_variant`, and `profile_version`.
  - `enable_moonlight` added. Packaging dropped Python 3.7–3.9; running from source is unaffected.
  - *Unreleased on master:* when the API key is **disabled**, an `X-Api-Key` header falls back to
    trusted auth again.
- **v0.10.0 (2026-01-21):**
  - API **1.5.0**. `POST /machine/update/upgrade` replaces the `full`, `client`, `moonraker`,
    `klipper`, and `system` update endpoints, which are deprecated but kept.
  - Metadata `filament_name` and `filament_type` become **arrays** when there are several values.
  - `[analysis]` (Klipper Estimator) added.
  - `[power] poll_interval` and `restrict_action_processing` added.
  - Multi-line G-code is stored as one entry in the G-code store.
  - Spoolman MMU fix. LDAP filter-injection fix.
- **v0.9.x (2024):**
  - Database moved from LMDB to SQLite. History is stored in SQL tables.
  - History gained `interrupted` status, the `user` field, and `auxiliary_data`.
  - Spoolman integration added. Webcams addressable by `uid`. `route_prefix` added. Agents can
    register Klipper remote methods. The `http` power type added.
- **Older but relevant** (<https://moonraker.readthedocs.io/en/latest/api_changes/>):
  - `server.websocket.id` deprecated in favour of `server.connection.identify` (API 1.0.1).
  - File-manager item paths no longer carry the root prefix (API 1.2.1).
  - Subscription interval fixed at 250 ms.
- Spoolman proxy: the v1 response is deprecated; send `use_v2_response: true`.

Compatibility policy for the adapter:

- Read `server.info.api_version`. Require at least `[1, 0, 0]` for `identify`, and treat about 1.3
  or newer as the tested baseline.
- Feature-detect from `server.info.components` and `printer.objects.list` instead of relying on
  version numbers.
- Treat every metadata field as optional, and type list fields as `T | T[]`.

### 7.2 Existing TypeScript and JavaScript clients

Searched October 2026 on the npm registry and GitHub:

| Project | Notes | Verdict |
| --- | --- | --- |
| [`moonraker-client`](https://github.com/rajivsarvepalli/moonraker-client) (npm 1.0.2) | Small TS client by the author of `homebridge-moonraker`. Last push April 2024, 1 star, MIT. | Unmaintained, minimal. Do not depend on it. |
| [FDM Monster](https://github.com/fdm-monster/fdm-monster) (`@fdm-monster/server`) | An actively maintained bulk OctoPrint, Klipper, PrusaLink, and Bambu farm manager in TypeScript (about 195 stars, pushed October 2026). It has a full Moonraker service with DTOs (`src/services/moonraker/**`). **AGPL-3.0.** | The best **reference implementation and prior art**, and the closest competitor to our project. Read it, but do not copy code unless our license is AGPL-compatible. |
| [`@filamind-app/core`](https://github.com/filamind-app/filamind-core) | A new (2026) "Moonraker client plus reactive printer state" package. 4 stars, GPL-3.0. | Too young, and the license is copyleft. |
| `@jerrens/drax` | A JS Moonraker library at version 0.0.0. | Not usable. |
| `iobroker.klipper-moonraker`, `node-red-contrib-moonnode` | Home-automation adapters. | Not reusable as libraries. |
| Mainsail and Fluidd (Vue, GPL-3.0) | The canonical client behaviour: connection flow, ETA maths, file-relative progress. | Reference for behaviour only. |
| [`moonraker-api`](https://pypi.org/project/moonraker-api/) (Python), MoonrakerSharpWebApi (C#), Mobileraker (Dart) | Other languages. | Reference only. |

**Recommendation: write our own thin client.** The protocol is small and stable:

- a JSON-RPC 2.0 multiplexer over `ws` (id → promise map, per-request timeout overridable for long
  G-code, a notification event emitter);
- an HTTP helper (`undici` fetch) for upload, download, and JSON-RPC over HTTP;
- a reconnect and Klippy-state machine (§1.7);
- an auth provider interface (`apiKey | jwt | trusted`) with JWT refresh (§2.7);
- hand-written DTO types and a few validators (zod or similar) for the fields we consume.

This avoids GPL or AGPL contamination and stale dependencies, and keeps the adapter testable
against a fake Moonraker. A fake is easy to build: a WebSocket server replaying recorded
notifications.

---

## 8. Gotchas

- **CORS** only matters if a *browser* talks to Moonraker directly (`[authorization] cors_domains`;
  trusted IPs also pass CORS). The farm server talks server-to-server, so CORS is not involved.
  Proxy all browser access (thumbnails, snapshots, downloads) through the farm server rather than
  asking users to edit `cors_domains`.
- **Large uploads:** the default `max_upload_size` is 1024 MiB. Uploads stream to a temp file and
  are then moved, and metadata parsing finishes before the response. Expect seconds to minutes on
  a Pi for big files, so set generous timeouts (for example 10 minutes or more, scaled by file size).
  Use `checksum`, which returns 422 on mismatch. Overwriting the file that is currently printing
  returns 403, so use unique names. When the user points us at an nginx front (port 80), nginx's
  `client_max_body_size` may also limit uploads. Prefer Moonraker's port 7125 directly, or let the
  user configure the URL.
- **Status update rate:** 4 Hz per printer, changed fields only. 50 printers × 4 Hz is about
  200 messages per second, which is fine. Subscribe with explicit field lists, never `null` for big
  objects such as `configfile`, `bed_mesh`, or `exclude_object`. Rate-limit what we forward to UIs,
  for example to 1 Hz.
- **Sample and hold:** a field that has not changed is not resent. A missing `power` update means the
  value is unchanged, not zero.
- **Multiple clients:** Mainsail, KlipperScreen, Obico, Mobileraker, and slicers may all be connected.
  - Anyone can start, pause, or cancel at any time. Always derive state from `print_stats` and never
    from our own commands.
  - Jobs not started by us show up as `printing` with an unknown filename. Model them as "external
    job" and keep the printer reserved.
  - G-code console output is broadcast to everyone, so filter our own responses by context, not by
    connection.
  - `websocket_count` and `max_websocket_connections` (50) matter on busy installs. Use exactly one
    WebSocket per printer.
- **Klipper restarts mid-print:** `RESTART`, `FIRMWARE_RESTART`, a Klippy crash, or an MCU error
  aborts the job. Klipper has no power-loss recovery. History records `klippy_shutdown` or
  `klippy_disconnect`. Subscriptions are dropped, and we must re-subscribe on ready. In-flight
  requests fail with 503.
- **Moonraker restarts mid-print:** Klipper **keeps printing**. Our WebSocket drops; on reconnect,
  re-identify, re-subscribe, and reconcile from `print_stats`. Moonraker's history marks the
  in-progress row `interrupted`, so do not trust history in that case. The in-memory job_queue is
  lost.
- **Host power loss:** history shows `interrupted`. The printer needs manual recovery.
- **The `complete` state persists:** a printer in `complete` or `cancelled` is not "busy". The
  bed-clear confirmation belongs to the farm server's own logic.
- **Long G-code calls block:** see §3.1. Do not hold a global lock while awaiting `gcode.script`.
- **`webhooks` state:** do not rely on its subscription for startup transitions.
- **Filenames:** paths are relative to `gcodes`, and slashes denote subfolders. Moonraker escapes
  double quotes in `SDCARD_PRINT_FILE`. Avoid exotic characters anyway, and keep names under about
  200 characters.
- **Trusted-client surprise:** the same printer may work from one network and fail with 401 from
  another, for example the farm server in Docker with NAT. `GET /access/info` → `trusted` explains why.
- **Time bases:** `eventtime` uses Klipper's monotonic clock in seconds. History, files, and metadata
  use Unix time. Never mix them.

---

## 9. Feature capability map

Proposed `supports(feature)` keys for the Moonraker adapter. "Detect" says how the adapter decides at
runtime whether this particular printer supports the feature.

| Feature key | Moonraker mechanism | Detect | Notes and limitations |
| --- | --- | --- | --- |
| `connection.realtime` | WebSocket `/websocket`, `printer.objects.subscribe`, `notify_status_update` | always | 250 ms push, changed fields only. Re-subscribe on `notify_klippy_ready`. |
| `auth.apiKey` | `X-Api-Key` header / `identify.api_key` | `access.info` | Never expires. Rotation (`POST /access/api_key`) breaks other integrations. |
| `auth.userLogin` | `access.login` → JWT (1 h) + refresh (`login_timeout`, 90 d) | `access.info.available_sources` | Use a dedicated user, because logout kills all of that user's tokens. Also covers LDAP (`source: "ldap"`). |
| `auth.trustedNetwork` | `[authorization] trusted_clients` | `access.info.trusted` | Fragile with NAT and proxies. Disabled by `force_logins`. |
| `printer.state` | `server.info.klippy_state`, `webhooks`, `printer.info.state_message` | always | States: ready, startup, shutdown, error, disconnected. |
| `job.start` | `printer.print.start {filename}` | always | Returns before heating. Errors if busy. |
| `job.pause` / `job.resume` | `printer.print.pause` / `resume` | `pause_resume` in objects list | Behaviour depends on user macros. |
| `job.cancel` | `printer.print.cancel` | `pause_resume` present | Runs `CANCEL_PRINT`. |
| `job.cancelObject` | `EXCLUDE_OBJECT NAME=` via `gcode.script`; `exclude_object` object | `exclude_object` in objects list | Needs a slicer label or `enable_object_processing`. |
| `printer.emergencyStop` | `printer.emergency_stop` | always | Immediate. Recover with firmware restart. |
| `printer.firmwareRestart` / `printer.hostRestart` | `printer.firmware_restart` / `printer.restart` | always | Aborts any running print. |
| `gcode.send` | `printer.gcode.script` | always | Blocks until done, with no server timeout. |
| `gcode.console` | `notify_gcode_response`, `server.gcode_store` | always | Broadcast to all clients. Store holds the last 1000 lines. |
| `job.state` | `print_stats.state` | always | standby, printing, paused, complete, cancelled, error. Values persist after the end. |
| `job.progress` | `virtual_sdcard.progress` (bytes), `display_status.progress` (M73) | `display_status` optional | Correct with `gcode_start_byte` / `gcode_end_byte`. |
| `job.layers` | `print_stats.info.current_layer/total_layer` | non-null values | Only with `SET_PRINT_STATS_INFO` in the slicer's G-code. |
| `job.eta.slicer` | metadata `estimated_time` − `print_duration` | `estimated_time` present | Slicer bias. Better with `[analysis]` (Klipper Estimator). |
| `job.eta.computed` | `print_duration / progress` | always | Poor before about 5% progress. |
| `job.filamentUsed` | `print_stats.filament_used` (mm); history `filament_used` | always | Grams via the metadata ratio `filament_weight_total / filament_total`. |
| `files.upload` | `POST /server/files/upload` (multipart, HTTP) | always | `checksum` (422 on mismatch). 1 GiB default cap. 403 when overwriting the active file. |
| `files.uploadAndStart` | upload with `print=true` | always | Check `print_started`. May be queued instead (`queue_gcode_uploads`). |
| `files.list` / `files.directories` | `server.files.list`, `server.files.get_directory`, `post_directory`, `delete_directory`, `move`, `copy` | always | Paths are relative to the root. |
| `files.delete` | `server.files.delete_file` | always | 403 if the file is printing. |
| `files.download` | `GET /server/files/{root}/{path}` | always | HTTP only. |
| `files.metadata` | `server.files.metadata`, `metascan` | always | All fields optional. `filament_*` may be arrays. |
| `files.thumbnails` | `server.files.thumbnails` plus download | `thumbnails` present | Slicer must embed them. |
| `files.changeEvents` | `notify_filelist_changed` | always | Sent after metadata is ready. |
| `history.jobs` | `server.history.list/get_job/totals` | `history` in `components` | `interrupted` is unreliable when Moonraker restarts mid-print. |
| `queue.native` | `server.job_queue.*` | always (core) | In-memory, FIFO, per printer. **Do not use as the farm queue.** At most optional auto-continue. |
| `telemetry.temperatures` | `extruder*`, `heater_bed`, `heater_generic *`, `temperature_sensor *` | objects list | About 3–4 Hz while changing. |
| `telemetry.heaterPower` | `<heater>.power` (0..`max_power`) plus `configfile.settings.<heater>.max_power` | always for PWM heaters | Duty cycle only. Sample and hold; time-weighted averaging. |
| `telemetry.temperatureHistory` | `server.temperature_store` | always | 1 Hz, about 20 minutes, includes `powers`. |
| `telemetry.fans` | `fan`, `heater_fan *`, `temperature_fan *` (`speed`, `rpm`) | objects list | |
| `telemetry.hostStats` | `machine.proc_stats`, `notify_proc_stat_update`, `notify_cpu_throttled` | always | |
| `power.switch` | `machine.device_power.*`, `notify_power_changed` | `power` in `components` | gpio, klipper_device, rf, tplink_smartplug, tasmota, shelly (Gen1), homeseer, homeassistant, loxonev1, smartthings, mqtt, hue, http, uhubctl. `locked_while_printing` may refuse. |
| `power.metering` | `[sensor]` (type `mqtt`) with a `units=W` parameter; `notify_sensor_update` | `sensor` component plus `parameter_info.units == "W"` | Requires MQTT and user config. Latency depends on the plug. Otherwise integrate plugs directly. |
| `sensors.generic` | `server.sensors.*` | `sensor` component | MQTT only. |
| `webcams` | `server.webcams.list/test` | non-empty list | URLs may be relative to port 80. Moonraker does not proxy streams. |
| `spoolman` | `server.spoolman.*`, `notify_active_spool_set` | `spoolman` in `components` | Set the active spool per printer. Proxy with `use_v2_response`. |
| `notifications.native` | `[notifier]` (Apprise) | `notifier` in `components` | Config-only, read-only API. Not used by us. |
| `announcements` | `server.announcements.*` | always (core) | Low priority. |
| `system.info` | `machine.system_info`, `printer.info`, `server.info`, `server.config` | always | |
| `system.services` / `system.reboot` | `machine.services.*`, `machine.reboot/shutdown` | always | Allow-listed services only. Dangerous, so gate behind admin. |
| `system.updates` | `machine.update.*` (`upgrade` in API 1.5.0) | `update_manager` in `components` | Out of scope for v1. |
| `printer.macros` | `printer.gcode.help`, `gcode_macro *` objects | always | Detect `PRINT_START`, `SET_ACTIVE_SPOOL`, and similar. |
| `bedMesh` | `bed_mesh` object | objects list | Large payload. Query on demand only. |
| `remoteMethods` (agent) | identify `type:"agent"` + `connection.register_remote_method` | always (API ≥ 1.x with agent support) | One agent per `client_name`. Fire-and-forget calls from macros. |
| `kvStore` | `server.database.*` | always | Could tag a printer with a farm ID. |
| `transport.mqtt` | `[mqtt] enable_moonraker_api` | `mqtt` in `components` | Future alternative transport. |
| `multiInstance` | `[server] route_prefix` | config | The adapter must support a base path. |
