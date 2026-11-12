# Design decisions log (working notes)

Running log of decisions made during the initial design interview.
It will be folded into the design spec and ADRs; until then this file is the source of truth.

## Product

- Self-hosted 3D-printer farm manager, open source. The author runs it via docker compose on a VPS.
- Motivation: no working farm manager for Klipper; FDM Monster lacks Moonraker auth
  (see `docs/research/fdm-monster.md`).
- Core features: farm overview (state, ETA), queues and scheduling, "plate cleared" → auto-start next job,
  bots, power-aware staggered start, "spool replaced" action (to be discussed).
- Anti-goal: must not look or read like yet another AI-slop tool (UI, copy, code).
- i18n: everything internal in English; Ukrainian translation from day one.

## Stack and infrastructure

- TypeScript on both frontend and backend.
- Database: Postgres or MySQL, ideally both if cheap to support (proposal pending).
- GitHub for code, issues, CI.

## Plugins

- Printer adapters are pluggable; each declares supported features (capability model).
  Klipper/Moonraker first.
- Bot/notification channels are pluggable too: Telegram and Google Chat first, more later.

## "Plate cleared"

- Not only a UI button: also from bots and from a Klipper macro on each printer
  (shown on the printer screen as a button or as a gcode file that runs the macro).
- Proposed mechanism: macro emits `RESPOND TYPE=command MSG="action:plate_cleared"`, adapter picks it up
  from `notify_gcode_response` (confirmed broadcast to all clients, see `docs/research/moonraker-api.md`).

## Queues and scheduling

- Q1: Multiple queues (per printer group, per customer, etc.). Jobs carry requirements
  (printer model/tags, material/colour, nozzle). With a single queue it behaves as one farm-wide queue.
- Q2: Printers and queues are many-to-many; queues have priority; within a queue jobs may have
  priority/deadline. No weighted fairness for now.
- Q2 addendum: scheduling must account for operator availability. The scheduler predicts when a print
  ends and whether an operator will be there to clear it. Example: shift ends 23:00, resumes 08:00;
  plate cleared at 20:00 → prefer a ~2 h job (even lower priority) so it can be cleared at 22:00 and a
  long overnight job started, instead of a long job that finishes at 23:15 and idles all night.
- Q3: Priority wins by default; a lower-priority job may jump ahead only if it saves at least N hours of
  idle time (N configurable per printer group, default ~2 h). One-step lookahead ("short job now, long
  overnight job next"). The UI explains why a job was chosen or skipped. Selection hidden behind a
  strategy interface so a smarter optimiser can replace it later.

## Power-aware start

- Simple unit-based budget ("parrots"), no watts required. A power source (e.g. an inverter) has a
  capacity in units; each printer has a start cost in units.
  Example: source A — 6 printers × 1 unit, capacity 4; source B — printers 1 + 1 + 4, capacity 8.
- A printer holds its units while heating up and releases them once bed-heater power starts dropping
  (signal from `heater_bed.power`, see moonraker research), with a timeout fallback. Release only after
  the new job is confirmed running (lesson from BamDude, see bambu research).
- Real watt metering (smart plugs) may come later as an optional capability.

## Operator availability

- Q4: Weekly schedule per location (site/farm) + date exceptions (holidays, vacations).
  Quick overrides from bots and UI: "leaving now", "staying until 01:00", "nobody tomorrow",
  "tomorrow I'll be here from H to M" (possibly as free-text in chat). Configurable clearing slack
  (e.g. 15 min). Schedule belongs to the location; printers, power sources and schedule hang off it.
  No check-in/check-out for now (easy to add later as another override source).
- Breaks (owner, 12 November 2026). A weekly schedule, a person's or the staffed hours', holds a list
  of breaks such as lunch every weekday 12:40 to 13:40, so a new lunch time is one edit instead of
  seven. A break cuts only the weekly stretches: a day added by hand keeps its hours, and an announced
  change wins over it. It is a pause inside the shift, so "leaving now" before lunch ends the whole
  day and "staying until 20:00" keeps the lunch. A one-off break ("lunch, back at 14:00") is
  `not_coming` from now to that time, said with "Break until…" in the web app or `/break 14:00` in
  the bot. Scheduler spec 4.1b and 4.2.

## Products, parts, plates (in discussion)

- A product (e.g. a "cat wand toy") is a kit of parts with a BOM (handle ×1 + feather clip A ×1 + feather clip B ×1).
- Proposed model: product → parts; plate = printer-profile-specific gcode that yields a set of parts;
  order = N × product (or loose parts) expanding into part demand; print run = one plate on one printer;
  on clearing, the operator reports good/bad per part, rejects go back into demand.
- Q5: Overproduction is fine (cheap parts, surplus is used later): surplus goes into a per-part stock
  counter and is consumed by the next batch. Each BOM line may carry a spare margin
  (e.g. 110 of each clip per 100-kit batch) so single rejects do not need reprinting.
  Balanced kit completion inside a batch (do not print all clips before any handle) — my call.
  Out of scope: finished-goods inventory, assembly, shipping (no ERP).

## Operator rounds (requirement)

- The operator does not run to each printer separately; they do other work and come in rounds.
  They need to know roughly when to come, and ideally clear all ready printers in one visit.
  Today this is achieved manually by printing identical parts or files with similar durations.

## Order quantities (requirement)

- An order carries two numbers: total quantity and batch size. Example: a cat wand toy — 100 kits fit in one box,
  while the total order may be several thousand. Batches are the natural unit of completion/delivery.
- Q6: Rounds are dynamic, formed by the scheduler, with per-location settings (minimum interval between
  rounds, tolerance window). No fixed round times; instead the location's opening/closing times for the
  given day act as anchors (first and last round of the day).

## "Plate cleared" flow

- Q7:
  1. After a print ends (or is cancelled / errors) the printer goes to "awaiting clear"; nothing starts
     without a clear. If someone starts a print externally (e.g. from Mainsail), the farm manager must
     detect it and adopt the situation: treat the plate as cleared and the new print as a manual run.
  2. "Plate cleared" = operator asserts the bed is empty; the next plate starts immediately, possibly
     waiting for a power slot.
  3. All parts are good by default; rejects can be marked now or later. Klipper `exclude_object`:
     objects excluded during the print count as rejects (needs a plate object → part mapping).
     A cancelled print marks the whole plate as rejected.
  4. The reply shows what starts next with an ETA and a cancel option. Klipper cannot cancel
     `TEMPERATURE_WAIT`, so the farm manager runs pre-heating itself (non-blocking heater commands via a
     custom macro) before sending the print. Cancelling or switching to another plate during heat-up is
     then handled on our side and the printer never knows. This also puts power-slot control during
     heat-up fully in our hands.
  5. Every clear token is bound to one print run; stale buttons and repeated macro calls are rejected.
  6. Per-printer auto-continue switch.
  7. Automatic bed checks (camera/AI) later, as a plugin or sidecar; they can only block a start.

## Printer status (requirement)

- Printers need human-managed statuses (broken, maintenance, etc.). The scheduler must never start a
  print on a printer that is broken or under maintenance: a print on a printer with the hotend or bed
  removed can physically damage it.

## Sidecars and hooks (requirement)

- A system of sidecar services and hooks. Communication channels can be sidecars; later an AI chat bot
  could plug into communication; camera CV/AI as a sidecar subscribing to events.
- If a sidecar is not running, the core keeps working as before; only that sidecar's function is missing.
- Q8: Two independent dimensions: technical state (from the adapter: offline, idle, heating, printing,
  paused, awaiting clear, error) and a human-set mode: auto / manual / out of service (single state, no
  separate maintenance vs broken; reason optional). The scheduler only dispatches to auto + idle.
  Safety latch: after any Klipper error, emergency stop, firmware restart, first connection or leaving
  out-of-service, the printer goes to "needs check" and only an explicit human action returns it to auto.
  The maintenance log is NOT core: it is an optional plugin built on mode-change events. Backlog, not MVP.

## Backlog (not MVP)

- Maintenance log plugin.
- Customer portal (doubtful it is needed at all).
- Per-location permission scoping.
- OIDC login.
- A screen to correct stock counts to what is on the shelf. Nothing records kits that leave the farm, so
  the farm's stock only grows (owner, 12 November 2026).

## Extensions architecture

- Q9: Two tiers. Printer adapters run in-process (TS packages implementing `PrinterAdapter`, declaring
  capabilities). Everything else (channels, AI bot, CV, maintenance log) uses only the public API
  (event stream + commands, scoped API tokens); built-in extensions use the same API as third-party ones
  and can be moved out of process or not run at all. Two hook kinds: async events and synchronous guards
  with timeouts and a per-guard fail-closed/fail-open policy.
- API design principle: design every public API as if we did not know who will use it. Tasks are phrased
  by capability ("API to check plate state via a camera"), never by the intended consumer ("for the AI
  plugin"). Extend the API only when an implementation proves something is missing.
- Internal hooks use `tapable` (webpack's hook library, v2.3.x, ships its own typings): the core exposes
  tapable hooks; a thin bridge module taps them and translates to/from the remote (HTTP/WebSocket) API.
  Disabling the remote API removes only the bridge; the core behaves exactly the same.
  Natural mapping: events → `AsyncParallelHook`, guards → `AsyncSeriesBailHook` (first veto wins),
  candidate filtering/ranking → waterfall hooks. Timeouts must be added by us (tapable has none).

## Users and access

- Q10: Drupal-style RBAC: actions require permissions; roles are named sets of permissions; admins can
  create roles and grant permissions; users may have several roles. A few default roles are bundled
  (e.g. admin, operator, viewer). Local accounts (argon2) in MVP; OIDC later.
  My calls: plugins/extensions declare their own permissions; API tokens are scoped by the same
  permissions (a token gets a subset of its owner's); bots link a chat to an account via a one-time code
  and ignore unknown chats; permissions are global in MVP (per-location scoping → backlog).

## Stack

- Q11: PostgreSQL only; data access via Kysely (typed query builder, dialects for pg/mysql/sqlite) to keep
  the door open. A second database, if ever, is more likely SQLite (single-container installs) than
  MySQL → backlog. Postgres features we may rely on: LISTEN/NOTIFY, advisory locks (single scheduler
  leader), jsonb (plugin settings), timestamptz (schedules, rounds).
- Q12: Node.js (current LTS); Fastify for HTTP/WebSocket (streaming multipart uploads, schema validation);
  no NestJS (its DI/decorators duplicate the tapable core). Public API contract: OpenAPI 3.1 generated
  from schemas in code (TypeBox or zod); typed client generated from it and used by our frontend and
  extensions alike (no tRPC). Event stream over WebSocket, documented with AsyncAPI.
  pnpm workspaces monorepo (packages like core, api, adapter-moonraker, ext-telegram, web, sdk).
- Q13: React + Vite SPA served by Fastify (no Next/SSR); TanStack Query + Router (WebSocket events feed
  the same cache); React Aria Components (headless) instead of shadcn defaults; Tailwind v4 with our own
  design tokens, default palette banned by lint; operator mobile UI is first-class (PWA, big
  clear/reject buttons); Lingui with ICU messages (Ukrainian plural forms), extraction and CI failing on
  missing `uk` translations. Design MCP and visual language decided later, starting from mockups.

## Filament and spools

- Two extreme runout strategies, both with downsides:
  1. Never start a print that the spool cannot finish → leftover spool stubs pile up and must be eaten
     later (some farms feed them to an MMU/AMS printer).
  2. Plan so that spool changes fall at convenient times → operator changes empty spools when convenient,
     no stubs.
  The author balances in between: if the spool would run out ~30 min after everyone leaves, change it now
  and leave a stub (otherwise 10 h idle); if it runs out at 03:00–04:00 and someone arrives at 08:00,
  leave it (no stub). Weekends: try to make sure spools last; people there have better things to do →
  the schedule can mark days on which spool runouts should be avoided.
- Loaded filament comes from the printer when available (Moonraker ↔ Spoolman integration). Spool binding
  is itself a plugin point: via Moonraker for Klipper, farm-side for printers with other APIs.
- "Spool replaced": pick from Spoolman an identical spool (same filament, full). Trap: Moonraker/Spoolman
  only write `last_used` when the printer starts printing, so when spools are changed on several printers
  at once, the farm manager must track its own reservations and never hand out a spool ID already
  assigned to another printer that has not reported yet.
- Consumption tracking depends on the adapter. Klipper/Moonraker reports extruder usage to Spoolman
  itself; gcode-metadata estimates are only a fallback for printers that cannot report usage live.
- Spoolman is inherently inaccurate, and that is fine: on a 3000 g spool it typically reports
  3100–3300 g used. If Spoolman says 0 g but the filament sensor sees filament, filament is still there,
  amount unknown. Treat remaining weight as an uncertain estimate; the filament sensor is authoritative
  for presence.
- Backlog: analyse Spoolman drift and correct filament density so it counts more accurately. Calibrate
  from history per printer and spool type: a 3 kg spool of one brand may count 3100 to 3200 g used on
  one printer (owner, 12 November 2026).
- Q15: Runout is the same idle model as Q3 with a different stop reason (runout sensor pauses the print;
  operator swaps the spool and resumes, no stub). At each round the system advises per printer
  ("runs out ~23:30, you leave at 23:00 → ~8.5 h idle, change now" / "runs out ~04:00, someone arrives at
  08:00 → leave it"); the operator decides, nothing is blocked. Configurable max acceptable idle after
  runout. Schedule days can be marked "avoid runouts" → advise changing beforehand. Prediction is a range;
  Spoolman says 0 g + sensor sees filament → "remaining unknown", not "empty". Manual correction factor
  until calibration exists. Picking plates to use up a spool → later, via the ranking waterfall hook.

## Files

- Q16: The farm manager stores every uploaded file (content-addressed volume; S3 adapter later) and is
  the source of truth, BUT printers also get copies: the manager must help, not lock users in.
  - Configurable path templates for files on printers, e.g. `{customer}/{product}/{plate}.gcode`, so
    operators can quickly pick CUSTOMER/PRODUCT/FILE.gcode on the printer screen.
  - A "distribute files to printers" action: push plates to every printer that can print them.
  - Ingest: UI drag-and-drop, an OctoPrint-compatible upload endpoint (slicers upload directly), API.
  - Analysis on upload: slicer metadata (time, filament, material, temps, nozzle, thumbnails) fills plate
    requirements; `EXCLUDE_OBJECT_DEFINE` objects feed the object → part mapping. 3MF later.
  - Files passing through the farm may be modified: inject a marker at the start that the print emits to
    the console, so the manager recognises which plate is running even when started from the printer
    screen. Implementation cautions: the marker must not break Moonraker's slicer/metadata detection
    (header parsing) and must be harmless on printers without our macros (verify `RESPOND`/`M118`
    availability); keep hashes of both the original and the modified file.
  - Prints we did not start: recognise by marker, then hash/metadata; unknown → "external print", no part
    accounting. Never touch printer files outside the configured farm paths.
  - Optional: the manager pushes service files to printers, e.g. a root-level "Plate cleared.gcode"
    (localised name) that triggers the clear action, so the operator can tap it on the printer screen.
    Caution: to Klipper/Moonraker this is a print job; the manager must recognise service-file runs and
    must not treat them as an external print (Q7.1) or record them as prints in history. A service-file
    trigger acts on the printer's current "awaiting clear" run (physical presence at the printer).

## Testing

- Q17: Pure core logic with an injected clock (no `Date.now()` in domain code), vitest; a Moonraker
  simulator package (heater physics, accelerated print progress, runouts, errors, Klipper restarts,
  exclude_object, macro gcode responses) used by integration tests and the dev compose ("farm of 20
  virtual printers", also the demo for README); contract tests on recorded real traffic, scrubbed before
  commit (names → cats, API keys removed; rule goes into AGENTS.md); scheduler quality simulation
  (a typical week → idle hours, rounds, stubs) with regression thresholds in CI; Playwright E2E against
  the stack with the simulator; Postgres as a CI service container.
  Real Klipper/Moonraker (with a simulated MCU, e.g. simulavr) runs in CI for long release test passes,
  not for everyday development. Agents may also run a real Klipper/Moonraker locally to explore the API
  and capture traffic.
- Scheduler simulation can replay the author's real print history (exported from their printers).
  That data is private: it stays in a gitignored local directory and never gets committed; only
  scrubbed/synthetic derivatives may enter the repo.

## Distribution

- Q18: One multi-arch image (amd64 + arm64) on GHCR. One process per container: the same image runs
  different processes via different commands (core/API, each built-in extension) as separate compose
  services. Ready-made `docker-compose.yml` (app, Postgres, optional extensions). Auto migrations on
  start under an advisory lock. Bootstrap config via env (DB URL, encryption secret, port); everything
  else in UI/DB; printer secrets encrypted at rest. Semver + release-please + generated changelog, image
  tags `x.y.z`/`x.y`/`latest`. Backups documented (`pg_dump` + files volume).
  Backlog: built-in backup button, Helm chart, Unraid template, Home Assistant add-on.
- Private data protection: raw private data in a gitignored dir; a local gitignored `.private-terms`
  denylist checked by a pre-commit hook against staged changes; gitleaks in pre-commit and CI.

## MVP

- Q19: Three milestones, each usable on the real farm:
  - M1 "See the farm": Moonraker adapter (API key) + simulator, farm overview with live state, ETA and
    shelf grid, camera embed (MJPEG), in-app notification centre,
    printer modes + "needs check" latch, local accounts + RBAC, Telegram notifications, en + uk.
  - M2 "Queue and clear": products/parts/plates, orders with batches, margin and stock, queues with
    priority, files (upload, slicer endpoint, distribute, marker), plate cleared from UI/bot/macro/service
    file, rejects incl. exclude_object, farm-side pre-heating.
  - M3 "Smart scheduler": locations and schedules with overrides, rounds, idle-vs-priority rule, power
    budget in units, spools via Spoolman ("spool replaced", runout advice), simulation on real history.
  - After MVP: Google Chat, camera and CV guard, maintenance log, OIDC, SQLite, 3MF, Bambu/OctoPrint/
    Prusa adapters, smart-plug watts, backup button, Helm.

## Research review (ideas adopted from competitors)

- Adopted: physical shelf grid on the overview (M1); wait reason on every printer/job; in-app
  notification centre (M1); "Repeat" as a second answer on clear (M2); failed/cancelled print → "needs
  check", no auto-continue; reconcile believed vs reported state, pause new starts after an unclean
  farm shutdown until an operator confirms; verify every printer command by reply/state change, never
  silently roll back a sent start; separate concurrency limit for file uploads; no telemetry at all;
  one Telegram bot for the whole farm with routing (chats/topics per printer group, quiet hours).
- Power source capacity is changeable at runtime via the API (grid / inverter / generator), so a sidecar
  reading inverter state can switch the budget. The sidecar itself → backlog.
- Not now: queue starvation guard (deadlines should cover it; revisit in practice).
- Dropped: probe re-touch bed check (unclear value).
- Backlog: kWh/cost per print from smart plugs; MQTT/Prometheus export (`/metrics` may land early);
  YAML config export/import; Moonraker-component / dial-out agent transport.
- Cameras: first iteration simply embeds the printer's MJPEG stream/snapshot (URLs from Moonraker's
  webcams API); no WebRTC/go2rtc proxy for now. Server-side snapshot fetch for bot notifications.

## Networking and outages

- How the manager reaches printers is the user's business: VPN, cloudflared tunnel, LAN, whatever.
  The manager only needs a reachable Moonraker URL plus credentials. Document the options, do not
  build networking into the product.
- Manager down or connection lost for a while: people may have cleared plates and started new prints
  meanwhile. On reconnect the manager must reconstruct what happened (Moonraker job history since the
  last seen state, markers in files), close the runs that finished, adopt what is printing now (Q7.1).
  My call: parts from runs reconstructed this way count as good by default (same default as Q7.3) but
  are flagged "recovered after downtime — check rejects".
