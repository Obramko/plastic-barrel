# Bambu Lab ecosystem: self-hosted farm and fleet tools

*Competitive research for plastic-barrel. Snapshot taken on 2026-10-25.*

This document surveys farm-management tools that grew up around Bambu Lab printers.
We are building a Klipper/Moonraker-first farm manager, but the Bambu community has
put the most work into farm workflows over the last year: plate-clear gates, staggered
heating, filament-aware routing, and Telegram control. We want to learn from that work
without copying its coupling to one vendor.

Method: README, docs and changelog reading; shallow clones of `maziggy/bambuddy` and
`kainpl/bamdude` (source read only, nothing installed or run); GitHub API for stars,
commits and issues; vendor docs and forum threads. Star and commit counts are as of the
snapshot date.

---

## TL;DR

| Tool | Type | License | Activity | Printer access | Vendor-neutral? | Farm relevance |
|---|---|---|---|---|---|---|
| **Bambuddy** | Self-hosted web app (FastAPI + React/TS) | AGPL-3.0 | ★3.2k, ~4.6k commits, near-daily builds | LAN MQTT + FTPS, Developer Mode | No. Bambu-only by policy | Very high |
| **BamDude** ("bambdude") | Hard fork of Bambuddy | AGPL-3.0 | ★36, ~3.7k commits, releases weekly | Same as Bambuddy, plus a wider MQTT command set | No | Very high, farm-first |
| **SimplyPrint** | Commercial cloud SaaS | Proprietary | Active | Client app on a LAN machine (Bambu); also Klipper, OctoPrint, Prusa | Yes | High (AutoPrint/clear-bed) |
| **Printago** | Commercial cloud SaaS | Proprietary | Active | "Fuse" bridge app (Bambu LAN/Dev Mode); Klipper via Fuse; Prusa Link | Partly | Medium (commerce-centric) |
| **Bambu Farm Manager** | Official vendor tool (Go server + Electron client) | Proprietary, free | Active | Private "farm" protocol with signed commands | No | Medium |
| **TFyre/bambu-farm** | Self-hosted (Java/Quarkus/Vaadin) | Apache-2.0 | ★370, still maintained | LAN MQTT/FTPS/RTSP, or cloud MQTT | No | Medium (monitor + batch print) |
| ha-bambulab | Home Assistant integration | MIT | ★2.4k | LAN or cloud MQTT | No | Low (building block) |
| BambuBoard, neospektra/bambu-farm-monitor | Dashboards | MIT | Active | LAN MQTT + camera | No | Low (monitoring only) |
| davglass/bambu-farm, ellenhp/bambu-farm | Dashboards / cloud replacement | various | Archived / stale | Cloud login / custom slicer plugin | No | Historical lesson only |

Main conclusions:

1. **Bambuddy is the reference implementation for a self-hosted farm manager.** It has almost
   every feature on our list: plate-clear gate, staggered start, Telegram, energy per print,
   Spoolman, Ukrainian locale. Its maintainer has refused multi-vendor support several times.
   Users with mixed fleets are asking for Klipper support and building workarounds
   ([#298](https://github.com/maziggy/bambuddy/issues/298),
   [#2577](https://github.com/maziggy/bambuddy/issues/2577),
   [#2935](https://github.com/maziggy/bambuddy/issues/2935)). **That gap is our opportunity.**
2. **"bambdude" is almost certainly BamDude** (`kainpl/bamdude`). Confidence is about 90%;
   see the next section. It is a Ukrainian, farm-operator-driven hard fork that adds what our
   brief asks for: a full Telegram bot, Ukrainian as a first-class locale, and staggered
   heating per electrical phase. It is the closest existing match to plastic-barrel's vision,
   apart from being Bambu-only and written in Python.
3. **SimplyPrint's AutoPrint is the cleanest model of the plate-clear flow.** It treats "clear
   bed" as a pluggable *clearing method* (manual button, G-code ejector, plate swapper,
   API/webhook), optionally verified by an AI camera check, and it respects working hours.

---

## Identifying "bambdude"

The name was written from memory. We searched GitHub for `bamdude`, `bambdude`, `bambudude`
and `bambu-dude`. Only one project matches:

- **[kainpl/bamdude](https://github.com/kainpl/bamdude)**, "Self-hosted print archive and
  management system for Bambu Lab 3D printers". Website [bamdude.top](https://bamdude.top/),
  docs [docs.bamdude.top](https://docs.bamdude.top/). Companion repos:
  [bamdude-bridge](https://github.com/kainpl/bamdude-bridge) (Rust desktop bridge) and the
  docs and website repos.

**Confidence: high, about 90%.** Reasons:
- The spelling is one letter off ("bambdude" vs "BamDude"), and "BamDude" is a pun on Bambuddy.
  The two names are easy to blur, so the author probably heard of both.
- No other project or Reddit or forum post uses a similar name. Web searches for the
  misspellings return nothing.
- The project fits the author's context closely. It came out of
  [DrukArmy](https://drukarmy.org.ua/ua/about-us), a Ukrainian volunteer printing effort.
  Ukrainian is a strict first-class locale, the project has a Telegram community, and it runs
  a farm "around the clock". Its second-largest contributor (`UVCXanth`) filed the Bambuddy
  issue asking for staggered start because of **peak load on an inverter**
  ([#752](https://github.com/maziggy/bambuddy/issues/752)). That is the same power-aware
  start use case plastic-barrel has.

The remaining 10% covers the chance that the author meant Bambuddy itself and doubled it up
in memory. Both are covered below.

---

## 1. Bambuddy

- **Repo:** [maziggy/bambuddy](https://github.com/maziggy/bambuddy). Site
  [bambuddy.cool](http://bambuddy.cool/), wiki [wiki.bambuddy.cool](http://wiki.bambuddy.cool),
  live demo [demo.bambuddy.cool](https://demo.bambuddy.cool).
- **Maintainer:** Martin ("maziggy"). Created 2025-11-28. **About 4,060 of about 4,600 commits
  are his**, so the bus factor is effectively one, although there is a contributor long tail.
  Sponsored via GitHub Sponsors and Ko-fi, with one corporate sponsor.
- **Popularity:** ★3,170, 457 forks, 222 open issues. Covered by Hackaday, XDA, How-To Geek,
  It's FOSS and Igor's Lab ([press list](https://bambuddy.cool/press.html)).
- **Releases:** stable v1.2.5.7 (2026-10-02); daily betas (`v1.3.0b1-daily.20261024`).
  Docker (amd64 and arm64), a native Windows installer, Unraid and TrueNAS apps.
- **License:** AGPL-3.0.

### Tech stack
- Backend: Python 3.10+, FastAPI, SQLAlchemy 2 (async), SQLite by default or PostgreSQL;
  `paho-mqtt` and `aioftp` for printers, `pyftpdlib` for the virtual printer.
- Frontend: React 19, TypeScript, Vite, TanStack Query, i18next, Three.js, Recharts, dnd-kit.
- Optional sidecars: a headless slicer API (BambuStudio/OrcaSlicer CLI), an Obico ML server
  for failure detection, and SpoolBuddy (an NFC and scale filament station).
- Scale: about 436k lines of Python including tests. `bambu_mqtt.py` is about 8.5k lines and
  `print_scheduler.py` about 8.7k lines.

### How it talks to printers
- **Bambu-only, with no adapter layer.** The code talks directly to the printer's MQTT broker
  (TLS, port 8883, topics `device/{serial}/report|request`) and to FTPS (port 990) for files.
  Cameras use RTSPS or the proprietary JPEG stream, transcoded to MJPEG with FFmpeg.
  There is no printer-driver interface. Bambu specifics (AMS, HMS codes, `fun` bitfield,
  airduct modes) run through the scheduler.
- Requires **LAN Only Mode + Developer Mode**. In standard LAN mode it is "read-only
  monitoring" (README).
- **Runtime capability detection:** it reads Developer Mode from MQTT `fun` bit `0x20000000`.
  When that field is missing (A1/P1), it sends a harmless probe command and reads the reply
  (`mqtt message verify failed` means off). It also treats the `HMS_MQTT_VERIFY_FAILED` latch
  carefully ([#2732](https://github.com/maziggy/bambuddy/issues/2732)). See
  `backend/app/services/bambu_mqtt.py`.
- **Virtual Printer:** emulates a Bambu printer (SSDP, MQTT, FTPS) so Bambu Studio and
  OrcaSlicer can "print" to Bambuddy. Modes: archive, review, queue, or a TLS **proxy** to a real
  printer for remote printing.
- Maintainer policy on other vendors: "out of scope", repeatedly
  ([#298](https://github.com/maziggy/bambuddy/issues/298),
  [#2577](https://github.com/maziggy/bambuddy/issues/2577),
  [forum](https://forum.bambulab.com/t/bambuddy-stay-connected-to-your-prints/230168)).
  One farm with 20+ Bambu printers plus Klipper/Snapmaker U1 machines built an **external
  sidecar that emulates Bambu MQTT/FTPS in front of Moonraker**, so Klipper printers appear in
  Bambuddy's queue ([#2935](https://github.com/maziggy/bambuddy/issues/2935)).

### Feature list (condensed from the [README](https://github.com/maziggy/bambuddy#-features))
- **Monitoring:** WebSocket live status; printer cards in S/M/L/XL sizes; a "Cam Wall" grid
  with a cap on live tiles (snapshot polling for the rest, off-screen tiles paused) and a kiosk
  URL with a token; an OBS overlay; ETA progress in the browser tab title and favicon; heater
  history charts; HMS errors with the same action buttons Bambu Studio shows; bulk actions
  (select by state or location); search and filters; **Maintenance Mode** (the printer leaves
  dispatch, metrics and notifications but stays visible).
- **Queue and scheduling:** every print goes through one queue dispatcher. Queue, History and
  Gantt Timeline tabs; drag-and-drop; batches; target a model or class ("any X1C" or several
  models; the first free one wins) with location filters; filament validation and AMS mapping;
  "prefer lowest remaining spool"; scheduled date and time; **Shortest Job First with a
  starvation guard**; "Queue Only" staging; **batch orders** with a quantity per plate and
  "queue N remaining" after failures; review-before-print approvals; preheat and heat-soak
  before start; chamber "keep warm" between jobs; Home Assistant sensors can hold the queue
  (for example, door open).
- **Plate-clear flow:** a per-installation `require_plate_clear` setting. After FINISH or FAILED
  the printer sets an `awaiting_plate_clear` gate. **The gate is stored in the DB so it survives
  restarts and Auto-Off power cycles** ([#961](https://github.com/maziggy/bambuddy/issues/961)).
  It is broadcast over WebSocket ([#1128](https://github.com/maziggy/bambuddy/issues/1128)) and
  published to MQTT and notifications on edges only
  ([#2525](https://github.com/maziggy/bambuddy/issues/2525)). The gate is released from the
  printer card, `POST /printers/{id}/clear-plate`, or notification buttons, and the scheduler
  then dispatches the next eligible job. Optionally, clearing the plate can mark the print
  "Good". A release from a door-sensor trigger is proposed
  ([#2805](https://github.com/maziggy/bambuddy/issues/2805)). G-code injection supports
  auto-eject or plate-swap hardware (Farmloop, SwapMod, AutoClear, Printflow 3D).
- **Build-plate-empty detection:** a camera check against reference images with a region of
  interest; it pauses the print if objects are on the plate. Optional AI failure detection via
  self-hosted Obico.
- **Post-print outcome:** "How did it come out?" Good/Reject from the UI, ntfy, or Telegram
  buttons and reactions; an "outcome?" badge and filter for prints nobody has rated.
- **Archive and history:** automatic 3MF archiving with metadata, thumbnails and a G-code
  preview; duplicate detection by hash; full-text search; per-archive run history; a
  chronological Print Log; timelapse editor; reprint to any printer; projects with sub-projects.
- **Filament:** built-in spool inventory or [Spoolman](https://github.com/Donkie/Spoolman) sync;
  consumption from 3MF estimates with per-layer accuracy for failed prints; cost per spool;
  label printing with QR codes; AMS drying (manual, between queued jobs, on humidity, or while
  printing); K-profile management.
- **Cost and energy:** energy per print in kWh and cost via smart plugs (Tasmota, Home
  Assistant, MQTT/Zigbee2MQTT/Shelly, generic REST); energy statistics; auto power-on before a
  print and auto power-off after cooldown; a billing/cost-center/budget ledger for labs.
- **Power spikes:** "**Staggered batch start**": start printers in groups of N with an
  interval (`stagger_group_size`, default 2; `stagger_interval_minutes`, default 5). It is
  time-based, built for an inverter user ([#752](https://github.com/maziggy/bambuddy/issues/752)),
  and the maintainer could not test it himself.
- **Notifications:** Telegram (including forum topics), Discord, WhatsApp, email, Pushover,
  Bark, ntfy, the Notify! app (iOS Live Activities), Home Assistant, webhooks. Quiet hours,
  daily digest, templates, camera snapshots. **Telegram is mostly one-way.** Bambuddy polls
  `getUpdates` only to receive reactions and buttons for outcome confirmation, which needs no
  public URL (`services/telegram_reactions.py`).
- **Users and roles:** auth is optional. Groups with 100+ permissions; printer access per group
  or location; API keys owned by users; OIDC/SSO with group mapping; LDAP; TOTP and email 2FA;
  long-lived camera tokens with a 365-day cap.
- **Camera:** MJPEG fan-out (most Bambu printers allow one upstream connection), external
  cameras (RTSP, MJPEG, USB), layer-based timelapse.
- **i18n:** 15 locales including **Ukrainian** (added around 1.2.5.x, August 2026). A CI script
  checks that all locales have the same keys (`frontend/scripts/check-i18n-parity.mjs`).
- **Integrations:** MQTT publishing for Home Assistant and Node-RED, Prometheus metrics,
  MakerWorld import, server-side slicing and "slicer pipelines", Git backups of profiles,
  OAuth "connected apps", interactive API browser, in-app bug reporting through a relay.

### Strengths
- The most complete open-source Bambu farm toolkit, and responsive to farm users. Staggered
  start, printer-scoped access and batch orders all came from farm feature requests.
- Hard-won correctness details are written up in code comments with issue links. The
  plate-clear gate (persisted, edge-triggered, broadcast) is one example; another is
  "unified dispatch through the queue", so every print can be attributed and cancelled.
- Good onboarding: a 10-second sandbox demo, a Windows installer, a wiki, press coverage.

### Weaknesses and user complaints
- **Hard Bambu coupling.** No multi-vendor support, and the maintainer will not accept it.
- **Feature sprawl and god-files.** Billing, finance, MakerWorld, label design, slicing, Git
  backup and more sit in one Python monolith with 8k-line modules. Upgrades regress the core:
  all queued jobs stuck after an upgrade because migrations had not run
  ([#3249](https://github.com/maziggy/bambuddy/issues/3249)); the queue gave 14 "Any P2S" jobs to
  one printer and then stalled on filament, and AMS mapping was checked by type and not colour,
  so jobs went to the wrong printer ([#3271](https://github.com/maziggy/bambuddy/issues/3271)).
- **Plate-clear friction.** Releasing the gate needs a human at a screen. "A forgotten press
  idles a machine for hours" ([#2805](https://github.com/maziggy/bambuddy/issues/2805)).
- **The stagger feature first lived in the wrong place.** It was only reachable via Schedule →
  ASAP; the inverter user wanted it on the plain Print action
  ([#752](https://github.com/maziggy/bambuddy/issues/752)). It is purely time-based and does
  not use measured power.
- Most-commented bugs concern the Virtual Printer, cameras, and connection flapping. These
  follow from reverse-engineering a closed protocol.
- Needs Docker `network_mode: host` for SSDP discovery and cameras; Docker Desktop users must
  add printers by IP.
- H2/P2S prints sent with Bambu Studio's **Print** button go to internal storage that Bambuddy
  cannot read, so the archive has no thumbnail or cost (README banner).
- Independent reviewers point out the maintenance cost of self-hosting and the one-maintainer
  risk ([Igor's Lab](https://www.igorslab.de/en/bambuddy-the-silent-alternative-to-the-bamboo-cloud/);
  competitor take: [SimplyPrint vs Bambuddy](https://simplyprint.io/alternatives/bambuddy)).

---

## 2. BamDude (the "bambdude" from memory)

- **Repo:** [kainpl/bamdude](https://github.com/kainpl/bamdude), docs
  [docs.bamdude.top](https://docs.bamdude.top/), Docker `kainpl/bamdude`.
- **Maintainer:** `kainpl`, a Ukrainian developer and DrukArmy volunteer: about 3,660 of about
  3,740 commits. Second contributor `UVCXanth` (77). Created 2026-04-02. ★36, 9 forks. Issues
  and PRs are mostly in Ukrainian or English (86 total).
- **Releases:** v0.7.2 (2026-10-25); v0.7.0/0.7.1 in October 2026. Docker `latest` tracks the
  stable release and `dev` tracks beta.
- **License:** AGPL-3.0. Donations go to a Monobank jar and similar channels.
- **Lineage:** a *hard fork* of Bambuddy, first published as "Bambuddy-HE". Each upstream
  release is ported through a tracked audit, not merged blindly. **Since 0.6.0 it cannot import
  a Bambuddy database**: the schemas have diverged.

### Tech stack
Same base as Bambuddy (Python, FastAPI, SQLAlchemy; React 19, TypeScript, Tailwind 4), plus:
- **aiogram 3.x** Telegram bot with FSM scenes (17 handler modules).
- **zigpy + bellows**: BamDude drives a Zigbee USB or Ethernet dongle itself, with no Home
  Assistant or Zigbee2MQTT.
- An embedded PostgreSQL 18 option (`DATABASE_URL=embedded`); isolated worker processes for
  camera/FFmpeg and 3MF analysis; Open CASCADE for STEP thumbnails.
- Even bigger: about 710k lines of Python including tests; `bambu_mqtt.py` about 12k lines.
- Ships `CLAUDE.md` and `AGENTS.md` and publishes a code graph with each release, so it is
  openly developed with AI agents.

### How it talks to printers
Same as Bambuddy: LAN MQTT + FTPS, Developer Mode required, Bambu-only. Additions:
- A much wider MQTT command set, mirrored from Bambu Studio: extruder, steppers, air duct,
  every print option, AMS calibration, PA/flow calibration. **Every command waits for the
  printer's acknowledgement**, so "a refusal is reported as a refusal instead of as success".
- Speaks the newer printers' internal-storage file channel as well as FTP (X2D, P2S, H2).
  It decides "by asking the printer rather than by model name". This is runtime capability
  detection again.
- **Bulk firmware updates** across the farm: grouped by model, downloaded once, a concurrency
  cap, printing printers skipped, and one failure does not stop the batch.

### Farm features beyond Bambuddy ([README "What's different"](https://github.com/kainpl/bamdude#whats-different-from-bambuddy))
- **Two-tier queue:** a queue per printer, plus an **Auto-Queue** that routes unassigned work by
  filament type and colour, preferring idle printers without refusing busy ones. Waiting is an
  explicit, confirmed choice, never "an unexplained green button".
- **A queued file is an immutable, verified copy** (`data/queue-sources/`, content-addressed),
  so a deleted library file or a disconnected NAS cannot break a queued job.
- **One dispatch layer** for queued prints, printer-screen starts and slicer sends. It "claims
  the printer for the whole plate change", creates exactly one archive per physical print, and
  runs swap macros before the next job.
- **Run-bound plate answers.** After a print the printer card, web and Telegram offer **Clear
  plate** or **Repeat**, plus defect counts. Telegram buttons carry the archive id and a
  **gate token**, so "an old card cannot clear a newer plate"
  (`services/telegram_handlers/actions.py`, `services/plate_answers.py`). The waiting state is
  modelled as *(completed queue row) + (printer awaiting plate clear)*, not as a new status,
  and there is "deliberately no sweeper and no timeout". Printing all day and answering in the
  morning counts as a normal working day (`services/plate_hold.py`).
- **Staggered heating per electrical phase** (`services/stagger_groups.py`). A limit on how many
  printers heat at once, applied globally or **per group defined by printer tags (phases) and/or
  nested locations (rooms)**, each group with its own cap. A slot is freed when **the bed reaches
  its target ±1 °C** and an interval has passed (`stagger_wait_for_bed`, default on). Printers
  without a tag act as wildcards and count against every group. A real bug is documented in the
  code: dispatched printers still reported the *previous* job's FINISH state for 8–28 s, the
  slot was released early, and "**eleven beds came on at once on a farm configured for two**".
  The fix holds the slot for a settle window (180 s) until the printer has been seen RUNNING
  this job (`services/print_scheduler.py`, `_StaggerSlot.saw_active`).
- **Forecasts that account for operator hours.** ETAs ("Ready ≈", "free at") include staggered
  starts, plate-clear waits, upload and preheat, and **the operator's working hours**: a print
  that finishes at 03:00 waits for the morning shift (`services/farm_forecast.py`,
  `forecast_operator_hours.py`).
- **Unclean-shutdown safety:** after a crash, new farm starts pause until an operator confirms
  recovery. A **reconciliation sweep** compares believed state with reported state, and an
  archive retry service fills in missing 3MFs later.
- **Orders, products, customers, stock:** BOMs (printed and purchased parts), plates per printer
  model, a greedy "what to print next" plan that subtracts in-flight work, scrap counted against
  targets, a free-parts ledger, dispatch notes. This is an ERP-lite for volunteer and production
  batches.
- **Telegram as a full second interface:** status, control, camera snapshot **with controls
  under the photo**, skip objects (a numbered plate render), print from library, upload a file
  to the bot, queue management, maintenance, add a printer by IP. **Multi-chat with a
  permission group per chat**; printer scope, events, quiet hours and digest are set per chat;
  "Clear plate" and "Mark maintenance done" are buttons inside notifications.
- **Notification centre** in the app: an inbox per user that fills even with no channel
  configured. Signal is added via signal-cli.
- **Zigbee without a hub:** plugs and temperature/humidity sensors, reporting intervals,
  one month of power and climate history, threshold alarms.
- **i18n:** English and Ukrainian only. Both are strict: "a key missing from either fails CI".
- Swap Mode for A1-family plate swappers; G-code macros with ACK tracking; MQTT recording to a
  file for support.

### Strengths
- Built from real 24/7 farm operation by a Ukrainian team. Several pieces map directly to our
  brief (Telegram control, per-phase power caps, Ukrainian, plate-clear-then-continue).
- Very explicit about invariants and failure modes. The comments read like post-mortems,
  which makes them valuable to read even if we use none of the code.

### Weaknesses
- Bambu-only; Python; enormous code base; effectively one developer. It is a hard fork that
  now diverges from upstream, so long-term it carries the cost of porting upstream changes.
- Scope is even wider than Bambuddy's (ERP, Zigbee stack, calibration wizards).
- **Anonymous usage telemetry is on by default** (opt-out via `TELEMETRY_DISABLED=true`).
- The power cap uses **bed temperature as a proxy**, even though the project already records
  per-plug power history. It never uses measured watts to decide when the next printer may
  start.
- Low visibility: ★36, so few outside reports.

---

## 3. SimplyPrint (commercial SaaS, multi-vendor)

- [simplyprint.io](https://simplyprint.io/). Cloud platform. Bambu printers connect through a
  client app on an always-on LAN machine; it also supports OctoPrint, Klipper and Prusa.
- **AutoPrint** ([overview](https://help.simplyprint.io/en/article/autoprint-put-your-printers-on-autopilot-1hssb9u/),
  [clearing methods](https://help.simplyprint.io/en/article/autoprint-clearing-methods-every-way-to-clear-the-bed-607clg/)):
  a per-printer **clearing method** decides how the bed gets emptied, and the next matching
  queue item starts once the bed is marked clear.
  - *Manual:* the operator presses "Clear bed". This respects **working hours**, so no clear is
    expected overnight.
  - *G-code methods:* push-off, belt printers, AutoClear, AutoSwap, FarmLoop, swapmod, JobOx,
    Loop Mod, PrintFlow3D, 3DQue ejection, PlateCycler, and others.
  - *API/webhook:* a robot, PLC or vision system clears the plate and calls the API, or it
    receives a webhook when a clear is needed ([API mode](https://simplyprint.io/features/autoprint/api)).
  - Wait conditions: until the bed cools to a temperature, a fixed delay, or immediately.
  - *AI bed check (beta):* after an automatic clear, the camera confirms the bed is empty and
    pauses AutoPrint otherwise.
- **Clear-bed outcome** ([page](https://simplyprint.io/features/clear-bed)): when clearing, the
  operator rates the print. Good lets the next job start; bad re-queues the same item.
- AutoPrint requires the Pro plan or higher.
- How it handled Authorization Control: recommends a firmware downgrade, LAN Only + Developer
  Mode, or X1Plus; otherwise some functions are limited
  ([help article](https://feedback.simplyprint.io/help/articles/pjmcrt-bambu-lab-printer-stopped-working-after-firmware-upgrade-cant-start)).

**Takeaway:** the best conceptual model for our killer feature. Treat "clearing" as a
pluggable strategy, separate from the printer adapter, and tie the clear action to the outcome
rating.

---

## 4. Printago (commercial SaaS, commerce-centric)

- [printago.io](https://printago.io/). Cloud queue, cloud slicer, SKU/variant mapping,
  Shopify/Etsy order intake, parametric models, filament inventory, API.
- Printer access: **Printago Fuse** bridge app (Windows, macOS, Docker or Raspberry Pi) for Bambu
  printers in LAN/Developer Mode on newer firmware; Klipper via Fuse; Prusa via Prusa Link
  ([vs Bambu Farm Manager](https://printago.io/blog/bambu-farm-manager-vs-printago),
  [farm guide 2026](https://printago.io/blog/bambu-lab-print-farm-guide-2026)).
- Free tier: unlimited printers, **one concurrent print slot**; paid plans add slots.
- The plate-clear flow is not documented publicly. A case study pairs Printago with the JobOx
  plate swapper to keep beds clear ([Photon Print Farm](https://printago.io/customer-stories/photon-print-farm)).
- All sources are vendor marketing; we found no independent reviews.

**Takeaway:** "orders → SKUs → plates → printers" is a useful layer for later. Charging per
concurrent print slot shows what farms are willing to pay for. Not a core competitor for a
self-hosted tool.

---

## 5. Bambu Farm Manager (official)

- A free vendor tool: a server on the LAN plus a client (Electron) for several team members.
  It shows status across the farm and flags printers that need attention (waiting for
  collection, filament runout); jobs queue up and an idle printer can be started with one
  of them. Only single-plate files can be uploaded, and there is no remote access
  ([wiki](https://wiki.bambulab.com/en/software/bambu-farm-manager); the wiki blocks automated
  fetches, so this is from search summaries).
- **Protocol** (independent research, [OpenBambuFarmAPI](https://github.com/ATILLLLITA/OpenBambuFarmAPI)):
  in "farm" mode the *printer becomes an MQTT client* of the server's broker. Binding happens
  over TCP 3002 with a farm TLS chain, and secured printers require signed commands. A
  managed task shows a **firmware-native "Collected / Reprint / Cancel" screen** on the printer
  when it finishes. The operator confirms the plate is clear *on the printer itself*.
- User complaints ([forum](https://forum.bambulab.com/t/basic-farm-manager-questions/245638)):
  no automatic start of the next queued job, no enforcement of bed clearing in LAN mode,
  limited queueing behind a running job. A Bambu staffer acknowledged "queue flow,
  multi-user collaboration, and material sync & slicing" as areas to improve.

**Takeaway:** let the operator confirm "plate cleared" **at the printer**. For Klipper that
could be a KlipperScreen panel, a G-code macro button, or a physical button wired to the board.
The vendor tool lacks automatic continuation, which is exactly our killer feature.

---

## 6. TFyre/bambu-farm

- [TFyre/bambu-farm](https://github.com/TFyre/bambu-farm). Java 21, Quarkus, Vaadin, Apache
  Camel; Apache-2.0; ★370; created January 2024 and still pushed in October 2026.
- Monitor many printers (MQTT, FTPS, RTSP), upload to SD, print 3MF from SD, **batch print** (one
  plate to several printers, each with its own filament mapping), send custom G-code. Users and
  roles come from a static `.env` config.
- How it handled Authorization Control: the README opens with "Cannot print with latest
  firmware". It advises a downgrade or a **cloud MQTT mode** that needs the user's Bambu
  account token.

**Takeaway:** a simple, durable design (config file, one JAR). The cloud fallback means
handling user credentials and depends on the vendor, which we want to avoid.

---

## 7. Smaller and historical projects

- **[greghesp/ha-bambulab](https://github.com/greghesp/ha-bambulab)** (★2.4k, MIT): a Home
  Assistant integration over LAN or cloud MQTT. Not a farm manager, but HA automations
  (smart-plug off after cooldown, notifications) are how many hobby farms run.
  Bambuddy and BamDude both publish MQTT for HA instead of replacing it, and
  [hacs_bambuddy](https://github.com/Spegeli/hacs_bambuddy) exposes Bambuddy in HA.
- **[t0nyz0/BambuBoard](https://github.com/t0nyz0/BambuBoard)** (★97, MIT): streamer overlays,
  one printer per instance. Not relevant to farm management.
- **[neospektra/bambu-farm-monitor](https://github.com/neospektra/bambu-farm-monitor)** (★26,
  MIT): a multi-camera grid via go2rtc WebRTC with MQTT status. Monitoring only. It shows that
  **go2rtc** is a good off-the-shelf camera layer.
- **[davglass/bambu-farm](https://github.com/davglass/bambu-farm)** (★107, archived): "This repo
  is no longer usable", because it depended on logging into Bambu's website.
- **[ellenhp/bambu-farm](https://github.com/ellenhp/bambu-farm)** (★170, AGPL-3.0, stale since
  2024): a replacement for Bambu Studio's proprietary networking plugin, with gRPC to a server.
  Abandoned.
- Low-activity hobby projects:
  [AfterPacket/Bambu-Print-Farm](https://github.com/AfterPacket/Bambu-Print-Farm),
  [linchengyeyu/bambu-farm](https://github.com/linchengyeyu/bambu-farm),
  [nicglazkov/bambulab-queue](https://github.com/nicglazkov/bambulab-queue) (archived).

---

## How the tools coped with Bambu's 2025 "Authorization Control"

**What happened.** In January 2025 Bambu announced firmware (X1 01.08.03.00 beta first, then
the P1, A1 and H2D lines) that requires official authorization for "critical" operations:
starting prints over LAN or cloud, heating, motion, firmware updates and remote video. The
official path for third parties became **Bambu Connect** or a partner integration. As a
concession Bambu added an optional **Developer Mode** (LAN Only mode only), which "leaves the
MQTT channel, live stream, and FTP open" but disconnects the cloud and the Handy app
([Bambu blog, 2025-01-20](https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect),
[original announcement](https://blog.bambulab.com/firmware-update-introducing-new-authorization-control-system-2),
[enable Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode)).
Approximate first restricted versions: X1 01.08.03.00, P1 01.08.02.00, A1 01.05.00.00,
H2D 01.01.00.01
([SimplyPrint](https://feedback.simplyprint.io/help/articles/pjmcrt-bambu-lab-printer-stopped-working-after-firmware-upgrade-cant-start)).

**Responses:**

| Tool | Response |
|---|---|
| Bambuddy / BamDude | **Require LAN Only + Developer Mode.** Detect it at runtime (MQTT `fun` bit, plus a probe command when that field is missing). Without it they fall back to read-only monitoring. The Virtual Printer and Proxy Mode make up for losing cloud remote printing. |
| SimplyPrint | Downgrade, Developer Mode, or X1Plus custom firmware; otherwise reduced functionality. |
| Printago | Ships its own LAN bridge (Fuse) that talks to Developer-Mode printers and tunnels to the cloud. |
| TFyre/bambu-farm | README warning; downgrade, or switch to cloud MQTT with the user's account token. |
| davglass/bambu-farm | Archived after Bambu blocked the website login it relied on. |
| Bambu Farm Manager | The sanctioned path: a farm protocol with signed commands. |

**Lessons for plastic-barrel:**
- Klipper/Moonraker is open and has no such risk, which is a selling point for our core.
- A future Bambu adapter must assume **its capabilities can shrink at runtime** (for example,
  read-only when Developer Mode is off) and say so in the UI. It must not fail silently. That
  fits our "supports feature" model only if capabilities are **per printer and dynamic**, not
  fixed per adapter.
- Do not build on vendor clouds or stored user account tokens.

---

## Ideas worth borrowing

### Plate-cleared → next job (our killer feature)
1. **Make the plate-clear gate a persisted, printer-level flag**, not a job status. It must
   survive server restarts and printer power cycles (Bambuddy #961). Broadcast every change to
   UIs, and send notifications and MQTT only on real transitions (#1128, #2525).
2. **Bind each clear to the specific run.** A "Clear plate" button in Telegram or a stale
   browser tab carries the job/archive id and a gate generation token. A stale answer is
   rejected with a clear message (BamDude `plate_answers.py`). Serialise answers per printer
   with a lock.
3. **Offer two answers, Clear or Repeat, and capture the outcome** (Good / Reject / defect
   count) in the same step. A rejected print can be re-queued automatically (SimplyPrint clear
   bed, Bambuddy outcome confirmation, BamDude defects).
4. **Make "clearing method" a strategy separate from the printer adapter:** manual button
   (web, Telegram, printer screen or KlipperScreen, a physical button via a Klipper macro),
   **door or sensor trigger** (Bambuddy #2805), auto-eject or plate-swap G-code with a cycle
   limit, external API/webhook. Add an optional **camera "bed empty" check** before the next
   start (Bambuddy plate detection, SimplyPrint AI bed check).
5. **Never time out the gate.** Off overnight, answered in the morning is normal (BamDude).
   Instead, **model operator working hours** and use them in ETAs and forecasts.
6. **Optional `require_previous_success`:** do not auto-continue after a failed print until a
   human looks.

### Power-aware start
7. **Heating slots with caps per group.** Cap how many printers heat at once, globally and per
   *power group* (inverter, phase or room). Printers can sit in a nested location tree and
   carry tags (BamDude `stagger_groups.py`).
8. **Release a slot on a physical signal, with a settle window.** BamDude uses "bed reached
   target ±1 °C, then an interval". We should do better and use **measured power from a smart
   plug** (draw falls below a threshold or drops by X% from its peak), with bed temperature and
   a timer as fallbacks, depending on what each printer and plug supports. Copy BamDude's fix:
   **do not release a slot until the printer has been seen running *this* job**. Stale FINISH
   states after dispatch caused 11 simultaneous heat-ups.
9. **Expose the stagger option on the plain "Print" action and the queue,** not hidden in a
   scheduling sub-dialog (lesson from Bambuddy #752). Show the **wait reason** on every waiting
   job ("waiting for a heating slot in group *Inverter A*", "awaiting plate clear",
   "filament mismatch"). BamDude has `queue_wait_reason.py`.

### Queue and scheduling
10. **One dispatch path for everything** (queue, manual start, slicer upload), which claims the
    printer for the whole plate change, so every print is visible, attributable and cancellable.
11. **Two-tier queue:** jobs pinned to a printer, plus a farm-wide pool routed by capability,
    material and colour, and model or class ("any printer with a 0.4 nozzle and PETG loaded").
    Shortest-job-first with a starvation guard as an option.
12. **Freeze the job's input:** store an immutable, content-addressed copy of the G-code when a
    job is accepted, so library edits, deletions or NAS outages cannot break queued work
    (BamDude).
13. **Reconcile instead of trusting events:** periodically compare believed state with
    reported state. After an unclean shutdown, **pause new starts until an operator confirms
    recovery** (BamDude).
14. **Maintenance mode** (printer visible but out of dispatch) and **archive printer**
    (retired, history kept).
15. **Check the printer's reply to every command.** Report a refusal as a refusal (BamDude
    ACK listeners). In Moonraker terms, check JSON-RPC results and watch `print_stats.state`
    instead of assuming a POST worked.

### Overview, notifications and Telegram
16. **ETA everywhere:** finish time on each queue row, "free at" per printer, and an
    order-ready estimate that includes queue waits, heating slots, plate-clear waits and
    operator hours (BamDude `farm_forecast.py`).
17. **A full Telegram bot, not only notifications:** multi-chat with **a role per chat** and
    per-chat printer scope, quiet hours, digest. A camera snapshot **with action buttons
    underneath**, and inline buttons for "Clear plate" or "Repeat" in the finish notification.
    Long polling needs no public URL (both projects). In TypeScript, grammY or Telegraf with
    conversation scenes are the equivalent of aiogram FSM.
18. **An in-app notification centre** that works before any channel is configured (BamDude).
19. **A camera fan-out:** one upstream connection per camera, shared by many viewers, with a cap
    on live tiles and paused off-screen tiles (Bambuddy Cam Wall). go2rtc is a good existing
    component for this.

### Platform hygiene
20. **CI fails on missing i18n keys or broken placeholders** across locales (both projects).
    Ship `uk` and `en` with equal status from day one, as BamDude does.
21. **Runtime capability detection per printer** (Bambuddy's Developer Mode probe, BamDude's
    "ask the printer, not the model name"). Our "supports feature" flags should be the result
    of a probe, refreshed on reconnect.
22. **Energy per print** from smart plugs (Tasmota, Shelly, HA, MQTT, REST), with
    restart-resilient counters. Plug drivers are adapters as well.
23. **Publish state to MQTT and Prometheus** for Home Assistant and Grafana instead of rebuilding
    a home-automation hub.
24. A **virtual printer endpoint** for slicers. For Klipper this means emulating the
    OctoPrint/Moonraker upload API, so OrcaSlicer, PrusaSlicer or SuperSlicer can "upload and
    print" straight into our queue or library.

---

## Anti-patterns to avoid

1. **Hard-wiring one vendor into the core.** Both Bambuddy and BamDude spread Bambu concepts
   (AMS slots, HMS codes, `fun` bits, MQTT payloads) through 8–12k-line client and scheduler
   modules. Multi-vendor support is now "out of scope" and users build fake-Bambu sidecars to
   get Klipper printers in (#2935). Keep vendor concepts behind adapter interfaces and a
   normalised printer state model. Anything vendor-specific should be an optional,
   capability-gated extension.
2. **Unbounded scope in one monolith.** Billing, ERP, label design, slicing, Zigbee stacks and
   calibration wizards make upgrades fragile; the queue regressed after upgrades (#3249,
   #3271). Keep the core small: state, queue, dispatch, plate-clear, power, notifications.
   Everything else goes in plugins or integrations.
3. **Single-maintainer projects and hard forks.** Bambuddy is about 90% one author; BamDude
   forked and can no longer import Bambuddy data. Design for contributors: clear module
   boundaries, adapter SDKs, contribution docs. Keep modules small enough to review.
4. **A plate-clear that only a human at a screen can release.** It idles machines when someone
   forgets (#2805). Offer several release paths from day one (Telegram, printer-side button,
   sensors, auto-eject).
5. **Power limiting based only on time,** or on state readings that may describe the previous
   job. This caused 11 beds heating at once on a farm configured for 2. Use measured power
   where available, and confirm the new job has really started before reasoning about its
   heating.
6. **Matching filament by type only,** or computing AMS/tool mappings for one printer and then
   dispatching to another (#3271). Validate the full material, colour and nozzle tuple against
   the printer the job actually goes to, at dispatch time.
7. **Depending on vendor clouds or the user's account tokens** (davglass archived; TFyre's cloud
   fallback). Self-hosted means LAN-first, with no third-party cloud in the critical path.
8. **Telemetry on by default** (BamDude). For a self-hosted tool, make telemetry opt-in and
   say clearly what is sent.
9. **Requiring Docker host networking** just for discovery. Make manual add by address the
   main path and discovery (mDNS/SSDP) a convenience.
10. **Burying farm actions in scheduling dialogs** (Bambuddy stagger, #752). Farm operators
    work from the printer grid and their phone. The main flows (start, stagger, clear, repeat)
    need one or two taps.
11. **Fire-and-forget commands.** Publishing a command does not mean it was accepted. Always
    wait for a response or state change and show the failure.

---

## Sources

- Bambuddy: https://github.com/maziggy/bambuddy · wiki http://wiki.bambuddy.cool ·
  issues [#298](https://github.com/maziggy/bambuddy/issues/298),
  [#752](https://github.com/maziggy/bambuddy/issues/752),
  [#961](https://github.com/maziggy/bambuddy/issues/961),
  [#2577](https://github.com/maziggy/bambuddy/issues/2577),
  [#2805](https://github.com/maziggy/bambuddy/issues/2805),
  [#2935](https://github.com/maziggy/bambuddy/issues/2935),
  [#3249](https://github.com/maziggy/bambuddy/issues/3249),
  [#3271](https://github.com/maziggy/bambuddy/issues/3271) ·
  forum thread https://forum.bambulab.com/t/bambuddy-stay-connected-to-your-prints/230168 ·
  Igor's Lab review https://www.igorslab.de/en/bambuddy-the-silent-alternative-to-the-bamboo-cloud/ ·
  It's FOSS https://itsfoss.com/news/bambuddy-self-hosted-bambu-lab-alternative/
- BamDude: https://github.com/kainpl/bamdude · https://bamdude.top/ · https://docs.bamdude.top/ ·
  https://github.com/kainpl/bamdude-bridge · DrukArmy https://drukarmy.org.ua/ua/about-us
- SimplyPrint: https://help.simplyprint.io/en/article/autoprint-put-your-printers-on-autopilot-1hssb9u/ ·
  https://help.simplyprint.io/en/article/autoprint-clearing-methods-every-way-to-clear-the-bed-607clg/ ·
  https://simplyprint.io/features/clear-bed · https://simplyprint.io/features/autoprint/api ·
  https://feedback.simplyprint.io/help/articles/pjmcrt-bambu-lab-printer-stopped-working-after-firmware-upgrade-cant-start ·
  https://simplyprint.io/alternatives/bambuddy
- Printago: https://printago.io/blog/bambu-farm-manager-vs-printago ·
  https://printago.io/blog/bambu-lab-print-farm-guide-2026 ·
  https://printago.io/customer-stories/photon-print-farm
- Bambu Farm Manager: https://wiki.bambulab.com/en/software/bambu-farm-manager ·
  https://forum.bambulab.com/t/basic-farm-manager-questions/245638 ·
  https://github.com/ATILLLLITA/OpenBambuFarmAPI
- Authorization Control: https://blog.bambulab.com/firmware-update-introducing-new-authorization-control-system-2 ·
  https://blog.bambulab.com/updates-and-third-party-integration-with-bambu-connect ·
  https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode ·
  https://all3dp.com/4/bambu-lab-limits-third-party-printer-control-with-new-security-update/
- Others: https://github.com/TFyre/bambu-farm · https://github.com/greghesp/ha-bambulab ·
  https://github.com/t0nyz0/BambuBoard · https://github.com/neospektra/bambu-farm-monitor ·
  https://github.com/davglass/bambu-farm · https://github.com/ellenhp/bambu-farm ·
  https://github.com/Spegeli/hacs_bambuddy
