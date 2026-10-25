# Farm-tools landscape for Klipper (and prior art for the wishlist)

Research date: 2026-10-25. FDM Monster is covered separately in [`fdm-monster.md`](fdm-monster.md) and appears here only in comparisons. Moonraker API details are in [`moonraker-api.md`](moonraker-api.md).

Method: vendor docs, GitHub repos and the GitHub REST API (stars and last-push dates as of the research date), forums, and shallow read-only clones of three repos to check specific claims (Mainsail's farm view, `joeltelling/print-farm-manager`, PrintStash). Much of the comparison material on the web comes from SimplyPrint's "alternatives" pages. They are competitor marketing, and this document says so wherever it relies on them.

## TL;DR

- **No self-hosted, open-source tool covers the whole wishlist for Klipper.** The closest open-source projects are all new in 2026: `print-farm-manager` (operator "Set Ready" gate, but no Moonraker auth, no notifications, no i18n), PrintStash (Moonraker API keys, fleet queue, Telegram, but no bed-clear gate) and O.D.I.N. (BSL-licensed, so not open source).
- **The "plate cleared → next job" flow exists in hosted SaaS**: SimplyPrint "Clear bed", Prusa Connect "Set Ready", and AutoPrint/AutoFarm3D with ejection hardware. Prusa Connect's version has a long-running duplicate-print bug, which is a useful warning.
- **SimplyPrint and Printago already ship power-aware staggered start**, but both release the next printer on *temperature*, not on measured power. Nobody releases on falling bed-heater PWM duty or on real wattage from a smart plug, and nobody targets inverter or generator budgets. That is an open gap, and the Klipper `heater_bed.power` field makes it cheap to fill.
- **Moonraker auth is a known weak spot.** Mainsail's farm view opens remote websockets with no credentials at all (checked in source). `print-farm-manager` states that it needs no auth on the LAN. SimplyPrint avoids the problem by running *inside* Moonraker as a component with an outbound websocket.
- **OctoFarm is effectively dead.** The last default-branch commit was in Oct 2022, the last (pre-)release in Dec 2022, the last push in May 2023, and it never supported Klipper natively.
- **Ukrainian UI**: Mainsail, Fluidd and KlipperScreen ship `uk` locales. None of the farm-level tools do, apart from SimplyPrint's localized marketing site.

---

## 1. Tool-by-tool

### 1.1 OctoFarm

- **What**: Node.js dashboard aggregating many **OctoPrint** instances. AGPL-3.0. <https://github.com/OctoFarm/OctoFarm>
- **Status**: **Dead in practice.** GitHub API: last commit on the default branch was 2022-10-07, the last release was the pre-release `v1.8.0-beta.11` (2022-12-28), and the last push to any branch was 2023-05-19. 358 stars, not archived. The README still shows a "Maintained? yes" badge and says V2.0 "is held on a private repository", but V2 never appeared. SimplyPrint (a competitor) says the project asked for new maintainers in 2023 and that its website no longer resolves: <https://simplyprint.io/alternatives/octofarm>.
- **Klipper**: none native. It reaches Klipper only through OctoPrint + OctoKlipper. FDM Monster was forked from it in Sept 2021 and is the living descendant.
- **Wishlist fit**: farm overview with ETA (yes, for OctoPrint); no cross-printer scheduler, no bed-clear gate, no power awareness.
- **Takeaway**: avoid its architecture of one heavy UI polling N OctoPrints with no adapter abstraction, and avoid its single-maintainer bus factor.

### 1.2 Mainsail (multi-printer / farm view)

- **What**: the main Klipper web UI. Vue, GPL-3.0, ~2.2k stars, very active (push 2026-10-22). <https://github.com/mainsail-crew/mainsail>
- **Multi-printer**: you add remote printers by host, port and path under *Settings → Printers*. A **Farm** page then shows one panel per printer: status, progress, an **ETA** field, the file thumbnail and a webcam switcher. The printer list is stored in the browser, in Moonraker's DB, or in `config.json` (`instancesDB: json`), and the docs recommend the JSON mode for farms. <https://docs.mainsail.xyz/settings/printers/>, <https://docs.mainsail.xyz/configuration/config-json/>
- **Moonraker auth**: **the farm view does not authenticate.** In `src/store/farm/printer/actions.ts` it opens `new WebSocket(getSocketUrl)` and goes straight to `printer.objects.subscribe`, with no oneshot token, API key or `server.connection.identify` credentials (source: <https://github.com/mainsail-crew/mainsail/tree/develop/src/store/farm/printer>). Remote printers therefore have to trust the client's IP (`trusted_clients`) and list it in `cors_domains`. This is the same pain the author has with FDM Monster.
- **Missing**: no shared queue, no scheduling, no bed-clear concept beyond the per-printer Moonraker job queue, no notifications, no power logic. It is a status hub and switcher, not a farm manager.
- **Strength**: rich per-printer UI and a `uk` locale (`src/locales/uk.json`).

### 1.3 Fluidd

- **What**: the other mainstream Klipper UI. Vue, GPL-3.0, ~1.8k stars, active (push 2026-10-24). <https://github.com/fluidd-core/fluidd>
- **Multi-printer**: you can register several Moonraker URLs, but **only one is active at a time**. Switching "fully reinitializes" Fluidd and loads that printer's settings, state and **authentication** from its own Moonraker. There is no aggregated farm view. <https://docs.fluidd.xyz/features/multiple-printers/>
- **Job queue UI**: the best front end for Moonraker's per-printer `[job_queue]`. You can drag to reorder, multiply jobs, see totals and an ETA for the whole queue, and pause or resume. By default the queue pauses after each job. <https://docs.fluidd.xyz/features/job-queue/>
- **i18n**: ships `uk.yaml`.
- **Takeaway**: Fluidd handles per-printer auth correctly and has a good per-printer queue UX, but it has no farm layer.

### 1.4 Moonraker-native `[job_queue]` (and related components)

- **What**: per-printer FIFO queue inside Moonraker. <https://moonraker.readthedocs.io/en/latest/external_api/job_queue/>
- **Config** (<https://moonraker.readthedocs.io/en/latest/configuration/>): `load_on_startup`, `automatic_transition` (default **False**, so the queue *pauses after every job*), `job_transition_delay`, `job_transition_gcode`. `[file_manager] queue_gcode_uploads` turns uploads into enqueues.
- **API**: `GET /server/job_queue/status`, `POST/DELETE /server/job_queue/job`, `POST /server/job_queue/pause|start|jump`. States are `ready | loading | starting | paused`.
- **Relevance**: with the default `automatic_transition: False`, this is already a **per-printer "plate cleared → start next" primitive**. The operator, or a farm manager on the operator's behalf, calls `POST /server/job_queue/start`. A popular community pattern sets `automatic_transition: True` with a `job_transition_gcode: CLEAR_BED` push-off macro (for example 3DJake's guide: <https://www.3djake.ch/en-CH/info/guide/fully-automate-your-3d-printer-auto-ejection-queues-and-loops>).
- **Limits**: one queue per printer, FIFO, no notion of "bed occupied", and no cross-printer awareness. If a farm manager keeps its own queue *and* printers also use Moonraker queues, you get two sources of truth (see Anti-patterns).
- **Other Moonraker pieces that matter**:
  - `[power]` devices (gpio, klipper_device, tplink_smartplug, tasmota, shelly, homeassistant, mqtt, http, …) with `on_when_job_queued`, `locked_while_printing`, `restart_klipper_when_powered`, `bound_services`. They report **on/off state only, not watts**.
  - `[sensor]` (type `mqtt`) can ingest a smart plug's `power`/`energy` readings and record per-job energy in history (`history_field_*` with `strategy: delta|accumulate`). The docs include a Shelly example. This is the cleanest standard way to bring **real wattage** into Moonraker.
  - `[notifier]` (Apprise: Telegram, Discord, …) on `started|complete|error|cancelled|paused|resumed`.
  - `[spoolman]`, `[simplyprint]`, `[mqtt]` (with an optional MQTT API transport).
  - Auth: API key (`X-Api-Key`), JWT login with refresh, **oneshot tokens** (5 s, for websockets and downloads from a browser), `trusted_clients`, `force_logins`. <https://moonraker.readthedocs.io/en/latest/external_api/authorization/>

### 1.5 Obico (self-hosted)

- **What**: AI failure detection ("The Spaghetti Detective") with remote access, notifications and a mobile app. Server is AGPL-3.0, ~1.9k stars, active (push 2026-10-21). <https://github.com/TheSpaghettiDetective/obico-server>. The Klipper agent `moonraker-obico` runs on the printer host and talks to the local Moonraker, so in practice it is a trusted client.
- **Pricing (cloud)**: Free (1 printer, 10 AI-hours/month); AI Premium $6.99/mo billed annually, +$2/mo per extra printer. **Self-hosted is free with unlimited printers and AI-hours**, but needs Docker on Linux and a reasonably strong box. <https://www.obico.io/blog/is-obico-free-pricing-guide/>
- **Klipper features**: remote start/pause/cancel, webcam streaming, heater controls, failure detection, notifications (email, Telegram, Discord, Pushbullet…). <https://www.obico.io/blog/obico-for-klipper-1-0-launched/>
- **Farm features**: **no print queue, no dispatch, no bed-clear flow.** It is monitoring plus AI.
- **Prior art for bed-clear detection**: Obico exposes a **Bed Readiness API**, documented for Elegoo partners. You POST a JPEG, a 5-point `bed_polygon` and a `sensitivity` from 1 to 10, plus an optional stored reference image of the clean bed, and get back a `score` in 0..1 for "something is on the bed". Thresholding is left to the caller. As documented it is cloud-hosted, and the page does not tie it to the open-source server. <https://www.obico.io/docs/elegoo-apis/elegoo-obico-bed-readiness-api/>
- **Takeaway**: integrate with Obico, don't compete with it. A failure webhook from Obico could block the next job, and Obico's ML API could serve as an optional "is the bed empty?" check. Printago already reuses the open-source Obico ML API for self-hosted detection.

### 1.6 SimplyPrint (SaaS)

- **What**: the most feature-complete hosted farm platform. Closed source and cloud-hosted; on-prem only on request at Enterprise level (per its own comparison pages).
- **Pricing** (<https://simplyprint.io/pricing>): Free (2 printers, no queue); Basic $5.99/mo (3); Pro $9.99/mo (5 printers, scales to 10, includes queue, API and 1 AutoPrint licence); **Print Farm $39.99/mo (10 printers)**; Enterprise $299/mo. Annual billing saves about 15%.
- **Klipper integration**: built into upstream Moonraker as the `[simplyprint]` component. It is an in-process `APITransport` that keeps an **outbound** websocket to `wss://ws.simplyprint.io/...` and handles "demands" such as `start_print`, `file`, `gcode`, `psu_on/off` and `webcam_snapshot` (source: <https://github.com/Arksine/moonraker/blob/master/moonraker/components/simplyprint.py>). **Moonraker auth never comes up** because the code runs inside Moonraker. Some vendor-modified builds (Qidi, Elegoo Neptune 4, Makerbase) strip the component, and a script restores it. <https://simplyprint.io/integrations/moonraker>
- **Wishlist features it already has**:
  - **Clear bed** (all plans): a finished printer stays "finished" and gets **no new jobs until the bed is cleared**, with no timeout. While clearing you **rate the result**: a bad result marks the job failed and **re-queues the item**. Auto-starting the next job needs Pro or higher ("1-Click print"). Bulk "mark all beds clear" is Pro or higher. <https://simplyprint.io/features/clear-bed>
  - **AutoPrint** clearing methods: manual button, many G-code methods (push-off, belt printers, Bambu AutoClear/AutoSwap, FarmLoop, swapmod, 3DQue kit…), a generic API ("signals back when the bed is ready") and a webhook. Manual mode **respects working hours**, so it won't expect a clear overnight. There is also a one-shot "test bed clearing" run. <https://help.simplyprint.io/en/article/autoprint-clearing-methods-every-way-to-clear-the-bed-607clg/>
  - **AI bed check** (open beta, likely a paid add-on later): after clearing, a camera frame is checked for "empty and plate seated correctly". It returns one of four results and pauses the queue if the bed is not clear. Timing-related false positives are a known support topic. <https://simplyprint.io/features/autoprint/ai-bed-check>
  - **Staggered Start** (Print Farm/Enterprise/School): see §2.2. This is the closest prior art to the power-aware wish.
- **Weaknesses for this author**: SaaS (cloud dependency during blackouts and internet outages is a real issue in Ukraine), per-tier feature gating, closed source, and nothing grounded in measured power.

### 1.7 Printago (SaaS)

- **What**: cloud farm platform with cloud slicing and order-to-job routing. Closed source; self-hosting is listed as an "Enterprise option".
- **Pricing**: billed per **concurrent production slot** (jobs running at once), not per printer. Unlimited printers and one slot are free. The pricing page shows only a slot selector (1/10/25/50), and annual billing saves 10%. SimplyPrint's comparison quotes about $4 per slot. <https://www.printago.io/pricing>, <https://simplyprint.io/alternatives/printago>
- **Klipper**: via **Printago Fuse**, a LAN bridge you run on a PC or in Docker. It talks to Moonraker on 7125 and **accepts a Moonraker API key** (no username/password login mentioned). <https://docs.printago.io/docs/connecting-printers/klipper-integration>. An older docs URL still says "Coming Soon", so Klipper support is recent.
- **Features**: shared queue with material-aware routing ("Gutenbed"), plate merging, notifications to Discord/Slack/**Telegram**/Pushover/webhooks, self-hosted AI detection through the Obico ML API, and **FabMatic** continuous printing. FabMatic relies on clearing in **end G-code** and starts the next job when the print completes; its docs admit the clearing is timing-based and promise temperature-based release scripts. <https://docs.printago.io/docs/features/fabmatic-continuous-printing>
- **Staggered start**: yes. See §2.2. <https://printago.io/features/staggered-start>
- **Weakness**: cloud-first, Fuse is one more thing to keep running, Klipper support is young, and there is no manual "plate cleared" step separate from G-code clearing.

### 1.8 3DQue (AutoFarm3D, Quinly, VAAPR)

- **What**: hardware plus software for **auto-ejection farms**. VAAPR is a bed surface that releases parts. Ejection kits use toolhead push-off, and there is a door opener for Bambu (about $129). AutoFarm3D is the hub software, with QuinlyVision AI failure detection. Coverage: <https://www.tomshardware.com/3d-printing/new-auto-ejection-tool-for-bambu-lab-print-farms-automatically-ejects-finished-3d-prints-from-the-machine-usd129-kit-includes-auto-door-opener-and-special-bed-surface-for-frictionless-part-ejection>, <https://all3dp.com/4/3dque-vaapr-print-bed-automated-3d-printing-available-independently/>
- **Pricing** (<https://www.3dque.com/pricing>): Free (3 printers, 100 automation-hours/month), Lite $9.99/mo (10-printer dashboard, auto-eject $29 per printer), AF3D $29.99/mo per printer, Pro $40/mo (25 printers), Enterprise custom.
- **Klipper**: **effectively none.** The product targets Marlin 2 and Bambu, plus Marlin-family Prusa and Creality. SimplyPrint's comparison says 3DQue's own docs exclude Klipper. One third-party roundup mentions an "AutoFarm3D for Klipper" **beta**, which 3DQue's own pages do not confirm. <https://simplyprint.io/alternatives/3dque-autofarm3d>, <https://www.printstash.org/en/blog/self-hosted-print-farm-klipper/>
- **Takeaway**: proves the "infinite queue + ejection" business model. **Bed-clear verification is mechanical, not visual**: they have no AI bed check, by SimplyPrint's account.

### 1.9 OctoEverywhere (SaaS)

- **What**: remote-access tunnel, notifications and "Gadget" AI failure detection for OctoPrint, **Klipper/Moonraker** (Mainsail/Fluidd through the tunnel) and Bambu. Plugin source on GitHub, very active (release 5.4.1 on 2026-10-24): <https://github.com/QuinnDamerell/OctoPrint-OctoEverywhere>, <https://octoeverywhere.com/klipper>
- **Pricing**: free tier for up to 3 printers. Supporter tiers ($3.99 base / $9.99 elite at last published change) include 5 printers, then $1 per printer per month. <https://blog.octoeverywhere.com/service-pricing-changes/>
- **Farm fit**: per-printer monitoring and notifications (push, **Telegram**, Discord). **No queue, no scheduling, no bed-clear flow.** It is a useful *transport* reference: it solves remote access for printers behind NAT.

### 1.10 Repetier-Server

- **What**: commercial host software for Windows/Linux/Pi. **Pro €59.99 one-time** (unlimited printers, 5 installations), Lite €29.99, free up to 2 printers. <https://repetier-server.com/>, <https://www.repetier-server.com/?p=4314>
- **Klipper**: talks to **Klipper's own API socket, not Moonraker**, so the server must run on the Klipper host. Klipper API support arrived in 1.4.14 (Nov 2023). It can also install and manage Klipper. <https://forum.repetier.com/discussion/comment/19604/>, <https://mac.softpedia.com/progChangelog/Repetier-Server-Changelog-141974.html>
- **Farm features**: send a G-code project to several printers at once, shared G-code folders for identical printers, cost calculation, and the "Repetier-Server Monitor" desktop app that merges several servers. No farm-wide bed-clear gate that I could find.
- **Power**: a user asked for "start max 2 jobs per minute" to avoid tripping breakers, which is demand evidence for staggered start. <https://forum2.repetier.com/discussion/comment/38544>

### 1.11 Prusa Connect

- **What**: Prusa's free cloud service for Prusa printers (MK4/S, Core One, XL, MINI, and MK3 via PrusaLink). Teams, a per-printer queue and history, remote start. Prusa hardware only. <https://connect.prusa3d.com/>
- **"Set Ready" is the canonical "plate cleared" UX in the market.** When a print finishes the printer sits in *Finished*. The operator clears the bed and presses **Set Ready**, in Connect or on the printer's menu, and the next queued job starts. A `setready.g` file on the printer can trigger it from a macro, but there is "no official API" for it according to the forum. <https://forum.prusa3d.com/forum/introcuctions-instrutctions/what-is-set-ready-and-when-should-it-be-used>, <https://forum.prusa3d.com/forum/general-discussion-user-experience-ideas/python-script-to-start-print/>
- **What goes wrong**: a long thread (MK4 FW 6.0 → 6.2.x, XL, Core One, 2024–2026) reports **finished jobs staying in the queue, so the next "Set Ready" prints the same job again**. Some users saw it on about 50% of prints, called the queue "unusable", and worked around it with "Print Now". The suspected causes include state split between printer and cloud, renamed job identities, and a printer status message lost during start. <https://forum.prusa3d.com/forum/bugs-errors/job-printed-but-remains-in-the-queue/>, <https://forum.prusa3d.com/forum/bugs-errors/using-setready-g-starts-the-next-job-but-leaves-it-at-the-top-of-the-queue>
- **Demand signal**: users ask for **a physical button to mark the printer ready**. <https://forum.prusa3d.com/forum/general-discussion-user-experience-ideas/a-physical-button-to-mark-as-ready>

### 1.12 OctoPrint-Continuous-Print (OctoPrint plugin)

- **What**: queue plugin for OctoPrint with *sets/jobs* (print a box ×3 and a lid ×3 as a unit), **LAN queues shared between several OctoPrint instances**, an event/script system and failure recovery via Spaghetti Detective. <https://github.com/smartin015/continuousprint>
- **Status**: **dormant.** Last release 2.4.1 (2024-04-27), last commit the same day, 57 open issues.
- **Klipper**: only indirectly, via OctoPrint + OctoKlipper, and that combination is not documented.
- **Bed-clear concepts worth stealing** (<https://smartin015.github.io/continuousprint/gcode-scripting/>):
  - Named **events** (*Print Success*, *Queue Finished*, *Queue Deactivated*, …), each running an ordered list of **scripts**. A default "Bed Clearing" script hangs off Print Success.
  - `@pause` inside a script gives **manual clearing**: the queue pauses until a human resumes it.
  - `@BEDREADY` chains into OctoPrint-BedReady's camera check (below).
  - **Preprocessors**: small sandboxed expressions (ASTEVAL) that decide per event whether a script runs, using the current file, its metadata, print history and external data POSTed to `/automation/external`. Example from the docs: switch to manual removal when a part is too small to push off.
  - The plugin page warns in bold that a misconfigured clearing script can damage the printer. <https://plugins.octoprint.org/plugins/continuousprint/>

### 1.13 Moonraker-Telegram-Bot

- **What**: Telegram bot for **one Moonraker instance per bot process**. CC0, 331 stars. Last release v2.1.0 (2025-01-19), last commit Jan 2025: slow but alive. <https://github.com/nlef/moonraker-telegram-bot>
- **Features** (<https://github.com/nlef/moonraker-telegram-bot/wiki/Sample-config>): status message, progress notifications by percent, height or time, photos, video and timelapse, custom **macro buttons**, `require_confirmation` for dangerous commands, and power and light devices. Moonraker auth through `user`/`password` (stored in plain text) or `api_token`, plus a `[secrets]` file.
- **Farm angle**: `[progress_notification] groups` (with thread IDs) **funnels several bots into one group chat**, and `group_only` mutes direct chats. There is no single bot for N printers, no queue control and no "plate cleared" command. A custom macro button could fake one per printer.
- **Takeaway**: proves Telegram is the de facto channel. The UX to copy: inline buttons, confirmation for destructive commands, and topic threads per printer or group.

### 1.14 Spoolman

- **What**: self-hosted filament inventory. Python/React, MIT, ~2.9k stars, very active. <https://github.com/Donkie/Spoolman>
- **Klipper**: first-class through Moonraker's `[spoolman]` component. The active spool is set by macro or the `spoolman_set_active_spool` remote method, Moonraker reports usage, and Mainsail, Fluidd and KlipperScreen show it. One Spoolman instance can serve the whole farm.
- **Takeaway**: integrate, don't rebuild. A scheduler can match a job's material and colour to each printer's active spool from Moonraker/Spoolman, which is what Printago and O.D.I.N. do in their own systems.

### 1.15 Home Assistant Moonraker integration

- **What**: HA custom component, MIT, ~500 stars. The README says **"Currently unmaintained"**, yet a new contributor has been committing (Oct 2026) and the latest release is 1.13.4 (2026-07-13). <https://github.com/marcolivierarsenault/moonraker-home-assistant>
- **Entities**: print state, progress, time left, **Print ETA**, layers, and **per-heater `…_power` sensors (the Klipper PWM duty)**. It also exposes the **job-queue** sensors, Spoolman sensors, camera and thumbnail, macro buttons, emergency stop and a `send_gcode` service. Optional Moonraker API key. One config entry per printer. (Source: `custom_components/moonraker/sensor.py`.)
- **Relevance**: HA can already see `heater_bed_power` and smart-plug watts, so a DIY power-aware stagger is *possible* in HA automations. I found **no published blueprint or automation that does it**. A farm manager could offer HA/MQTT as an optional *power input* adapter.

### 1.16 KlipperScreen

- **What**: touchscreen UI on the printer. Python/GTK, AGPL-3.0, active, ships a `uk` locale. <https://github.com/KlipperScreen/KlipperScreen>
- **Multi-printer**: `[printer NAME]` sections with `moonraker_host/port/ssl/path` and **`moonraker_api_key`** (required when the client isn't trusted), plus `power_devices` for a "Power on" button. <https://klipperscreen.github.io/KlipperScreen/Configuration/>
- **Relevance**: this is the *operator at the machine* surface. A "plate cleared" action belongs **at the printer**, either as a KlipperScreen macro button or a Klipper `[gcode_button]` that calls a Moonraker remote method or a farm-manager webhook. That beats walking to a dashboard.

### 1.17 Others worth knowing

| Tool | What | Notes |
|---|---|---|
| **print-farm-manager** (`joeltelling`) | Node/Express + SQLite + React, MIT, 215 stars, created 2026-03-30, active. Prusa, Bambu, Elegoo, **Klipper** and OctoPrint drivers. <https://github.com/joeltelling/print-farm-manager> | **Closest OSS prior art for the killer feature.** A finished printer is *held*. `POST /api/printers/:id/set-ready` (with an optional `confirmed_qty` of good parts) releases it and dispatches the next job. It also has a **bulk "Set Ready (N)"**, and it **rejects a confirmation if the printer's job changed since the page loaded (HTTP 409)**. It handles the "server was down when the print finished" case. Dispatch runs in **waves capped by `dispatch_batch_size`**, but each wave waits for upload and print start, not for power. Weaknesses checked in source: the Klipper driver polls HTTP every 15 s with **no Moonraker auth** ("no auth required on LAN"), the app itself has **no authentication**, notifications live **in memory** only (no Telegram), and there is no i18n. |
| **PrintStash** (`xiao-villamor`) | Python + TS, AGPL-3.0, 230 stars, created 2026-05-21, active. Model library, G-code revisions and a **Moonraker fleet queue** (manual, default-printer or least-busy routing). <https://github.com/xiao-villamor/PrintStash> | **Does Moonraker API keys correctly** (the `X-Api-Key` header, and `api_key` in `server.connection.identify` on the websocket), encrypts stored secrets, and has **capability gating per provider**. Notifications go to webhook, Discord, **Telegram** and ntfy. i18n covers en and es. No bed-clear gate, no power logic. Its own docs say the provider code is checked only against mocks and emulators. |
| **O.D.I.N.** (`HughKantsime/runsodin`) | FastAPI + React, "MES meets SCADA", Klipper/Prusa/Bambu/Elegoo, color-match scheduling, ONNX failure detection, Telegram and many other channels, RBAC and SSO. <https://github.com/HughKantsime/runsodin> | **BSL 1.1** (not open source: free for 5 printers and 1 user non-commercially, converts to Apache 2.0 in 2029). 4 stars. No bed-clear or power features listed. |
| **klipper-auto-eject** (`ahmedbebars`) | Klipper macros, GPL-3.0, created Oct 2026. <https://github.com/ahmedbebars/klipper-auto-eject> | Cools the bed, then pushes parts off at **reduced motor current**. It then **re-probes each spot where a part was**, retries lower and harder, and **stops the Moonraker queue if something is still there**. This is the first Klipper-native "verify the bed is empty" approach I found that needs no camera. |
| **Mobileraker** | Flutter mobile app for Klipper, multi-printer, push notifications, uses Moonraker's job queue. <https://github.com/Clon1998/mobileraker> | Active (Oct 2026). A good *mobile* reference, not a farm scheduler. |
| **Bambu foreign-object detection** | H2D/H2S/X2D camera check for objects on the plate before each print. <https://wiki.bambulab.com/en/h2/manual/h2s-visual-detection> | Users report real catches (a scraper, a rag) but also **false alarms every 1–3 prints** and ask for an off switch. <https://forum.bambulab.com/t/has-anyone-tested-foreign-object-detection-does-it-actually-work-as-intended/249907> |
| **OctoPrint-BedReady** | OpenCV comparison of a snapshot against a **reference image of the empty bed**, triggered by `@BEDREADY` in start G-code. Pauses the print below a match threshold. <https://github.com/jneilliii/OctoPrint-BedReady> | Lighting, camera movement and filament the same colour as the bed hurt accuracy, and the head must park out of view. |
| **OctoPrint-BedCheckAI** (printpal) | Camera, then a hosted ML API (API key), then clear / object present, with object location and size; can pause or cancel. <https://github.com/printpal-io/OctoPrint-BedCheckAI> | OctoPrint only. |

---

## 2. Prior art for the two signature features

### 2.1 "Plate cleared → start the next job" and "never print on an occupied bed"

**Explicit human confirmation (the dominant pattern):**

| Implementation | Gate | Auto-start after confirm | Extras |
|---|---|---|---|
| Prusa Connect "Set Ready" | Printer stays *Finished* until Set Ready (web, printer menu, or `setready.g`) | Yes, from the per-printer queue | Duplicate-print bug (§1.11) |
| SimplyPrint "Clear bed" | Printer stays *finished*, gets no jobs, no timeout | Pro+ (1-Click print / AutoPrint) | **Rate on clear**: bad → job failed + item re-queued; bulk clear; working-hours awareness |
| print-farm-manager "Set Ready" | Printer *held* after finish | Yes, the scheduler dispatches | Good-part count, bulk, **409 on stale UI**, missed-finish recovery |
| Moonraker `[job_queue]` (default) | Queue *pauses* after each job | Yes, on `POST /server/job_queue/start` | Per-printer only; no "bed occupied" state |
| Continuous Print `@pause` | Script pauses the queue | Yes, on resume | Event/script/preprocessor model |

**Automatic clearing (hardware or G-code):** push-off macros through Moonraker `job_transition_gcode`, 3DQue kits and VAAPR, Bambu AutoClear/AutoSwap, swapmod, FarmLoop, belt printers. SimplyPrint integrates about 15 of these as named "clearing methods" with a generic API and a webhook for anything else. Printago FabMatic does it in end G-code with timing-based release.

**Verification that the bed is actually empty:**
1. **Probe re-touch** at each part location (klipper-auto-eject). It is cheap, deterministic, needs no camera and suits Klipper well, but it only checks the spots it knows parts were in, so it needs the part positions (Klipper `exclude_object` data provides them).
2. **Reference-image diff** (OctoPrint-BedReady). It is simple but fragile under lighting changes.
3. **ML classification** (SimplyPrint AI bed check, Obico Bed Readiness API, printpal BedCheckAI, Bambu foreign-object detection). Best coverage, but a cloud or GPU dependency, and false positives are the top complaint for both Bambu and SimplyPrint.

**Lesson:** treat detection as *advisory evidence* that can **block** a start but should never *replace* the human confirmation unless the operator opts into full auto-eject mode. Always provide an override.

### 2.2 Power-aware and staggered start

**Shipping products:**

- **SimplyPrint Staggered Start** (Print Farm plan and up): stagger groups (one per circuit), each with a **"max heating at once"** limit and an optional "max downloading at once". A heating slot frees when the **tool and bed reach release temperatures** (full target, a chosen minimum, or skip per heater) or when the print ends. Waiting prints have no timeout. Start requests retry with backoff for up to 30 minutes, and the reservation is **never discarded, to avoid a duplicate start**. A print paused for more than 30 minutes releases its slot unless a heater is still ramping. It applies to every start path (UI, queue, AutoPrint, API) and includes a "heating limit calculator" based on region, breaker rating and printer size. The docs say outright that **no smart plugs or metering** are used. <https://simplyprint.io/features/staggered-start>, <https://help.simplyprint.io/en/article/the-staggered-start-feature-fqxz9o>
- **Printago Staggered Start**: groups of printers that share a power constraint, a **concurrency** limit (1 means strictly one after another), and bed and nozzle rules of *fixed temperature*, *first-layer temperature read from the sliced G-code*, or *disabled*. A **fallback timeout** releases the slot if the temperature rule never fires, and there is a manual release in an "Active holds" view. With Fuse the release fires on the temperature crossing in real time, with periodic polling as a backstop. <https://printago.io/features/staggered-start>
- **print-farm-manager** `dispatch_batch_size`: a concurrency cap on *upload or print start*, not on heating. It is a useful pattern but not power-aware.

**Klipper/Moonraker building blocks:**

- `heater_bed.power` / `extruder.power` = **current PWM duty from 0.0 to 1.0**, in Moonraker status subscriptions. <https://www.klipper3d.org/Status_Reference.html>. Combined with a per-printer **rated heater wattage** (from config, or learned from a smart plug), `Σ duty × rated_W` gives a live estimate of the farm's heater load **with no extra hardware**. A bed at temperature drops from about 100% duty to about 20–40%, which is exactly the "power starts dropping" signal the author describes.
- `[heater_bed] max_power` caps duty per printer statically. That is the only power lever Klipper ships today, and it is the forum's "last resort" for breaker trips. A Klipper RFC PR, **#6837 "Cooperative Heaters predictive control"** (opened 2025-02-25, still open), would allow arbitrary control over the summed power of all heaters. <https://github.com/Klipper3d/klipper/pull/6837>
- Moonraker `[sensor]` (MQTT) ingests **real watts and kWh** from Shelly, Tasmota or similar plugs and records per-job energy. Moonraker `[power]` gives on/off control. Together they form a complete *measured* power loop.
- HA integration exposes `heater_bed_power` and can pair it with smart-plug watts, but nobody has published a stagger automation for it.

**The real-world problem:**

- Start-up surges are about 3× steady-state: P2S ~350 W printing vs ~1000 W at start; H2C peaks ~1.8 kW at 220 V; H2D bed heating ~1.65 kW. <https://forum.bambulab.com/t/p2s-draws-3x-the-current/213330?page=3>, <https://forum.bambulab.com/t/h2d-preheat-power-limits/172272>
- Users size inverters and power stations (EcoFlow Delta, etc.) on peak, not average, and ask for "low-power mode" toggles. <https://forum.bambulab.com/t/anyone-using-ecoflow-delta-with-bambu-printers/246598>
- A Pi host on an inverter needs pure sine output and fast transfer, or Klipper drops on a brownout. Generators add a different constraint (step-load tolerance) than breakers (continuous amps).
- Bambu has a patent on staggering heater switching *within one printer*: <https://www.fabbaloo.com/?p=237257>. That is a different layer, but the same idea.

**Gap:** every shipping implementation uses temperature as a *proxy* for power and a static "N at once" limit. Nobody does the following:
- release on **falling bed duty** or on a **measured watt budget**;
- give a **budget in watts** instead of a printer count, so mixed fleets work (one 1 kW bed counts as more than one 200 W bed);
- **change the budget at runtime** (grid → inverter → generator, battery state of charge), for example from an HA/MQTT input when the grid drops;
- **shed or pause load** when the budget shrinks mid-print, for example by refusing new heat-ups while keeping running prints alive;
- account for **chamber heaters and nozzle** separately from beds.

---

## 3. Comparison table (tools × wishlist)

Legend: ✅ yes · 🟡 partial / with caveats · ❌ no · ? unclear. "Klipper" means native Moonraker support.

| Tool | Self-hosted OSS | Active (2026) | Klipper | Moonraker auth (API key / login) | Farm overview + ETA | Cross-printer queue / scheduling | Plate-cleared → auto-start | Occupied-bed guard (camera / probe) | Power-aware stagger | Telegram | Ukrainian UI | Pluggable adapters w/ capabilities |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| OctoFarm | ✅ AGPL | ❌ (dead since 2022–23) | ❌ (via OctoPrint) | n/a | ✅ (OctoPrint) | 🟡 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| FDM Monster (see separate doc) | ✅ AGPL | ✅ | ✅ | ❌ (author's complaint) | ✅ | 🟡 batch print | ❌ | ❌ | ❌ | ? | ? | 🟡 |
| Mainsail farm view | ✅ GPL | ✅ | ✅ | ❌ farm sockets unauthenticated | ✅ | ❌ | 🟡 per-printer job_queue | ❌ | ❌ | ❌ | ✅ | ❌ |
| Fluidd | ✅ GPL | ✅ | ✅ | ✅ (per active printer) | ❌ one at a time | ❌ | 🟡 per-printer job_queue | ❌ | ❌ | ❌ | ✅ | ❌ |
| Moonraker `[job_queue]` | ✅ GPL | ✅ | ✅ | ✅ | ❌ | ❌ (per printer FIFO) | 🟡 pause-after-job + `start` | ❌ | ❌ | 🟡 `[notifier]` | n/a | n/a |
| Obico (self-hosted) | ✅ AGPL | ✅ | ✅ (agent on host) | ✅ (local agent) | 🟡 monitoring | ❌ | ❌ | 🟡 Bed Readiness API (cloud, Elegoo) | ❌ | ✅ | ? | ❌ |
| SimplyPrint | ❌ SaaS | ✅ | ✅ (in-Moonraker component) | ✅ sidestepped (outbound WS) | ✅ | ✅ | ✅ Clear bed (+auto on Pro+) | ✅ AI bed check (beta) | 🟡 temp-based, N-at-once | ? | 🟡 site localized | n/a |
| Printago | ❌ SaaS (+Fuse LAN bridge) | ✅ | 🟡 new, via Fuse | ✅ API key | ✅ | ✅ | 🟡 G-code clearing only | 🟡 Obico ML for failures | 🟡 temp-based, concurrency | ✅ | ? | n/a |
| 3DQue AutoFarm3D | ❌ SaaS/hub | ✅ | ❌ (beta claim unverified) | n/a | ✅ | ✅ | ✅ via ejection HW | 🟡 mechanical, no AI bed check | ❌ | ? | ❌ | n/a |
| OctoEverywhere | 🟡 plugin OSS, service SaaS | ✅ | ✅ | ✅ (local plugin) | 🟡 | ❌ | ❌ | ❌ | ❌ | ✅ | ? | n/a |
| Repetier-Server | ❌ commercial | ✅ | 🟡 Klipper API socket, same host | n/a | ✅ | 🟡 multi-send | ❌ | ❌ | ❌ (requested) | ? | ? | ❌ |
| Prusa Connect | ❌ SaaS, Prusa only | ✅ | ❌ | n/a | ✅ | 🟡 per-printer queues | ✅ Set Ready (buggy) | ❌ | ❌ | ❌ | ? | n/a |
| Continuous Print | ✅ AGPL | ❌ (2024) | ❌ (OctoPrint) | n/a | ❌ | 🟡 LAN queues | ✅ scripts / `@pause` | 🟡 via BedReady | ❌ | ❌ | ❌ | ❌ |
| Moonraker-Telegram-Bot | ✅ CC0 | 🟡 slow | ✅ | ✅ user/pass or token | ❌ | ❌ | 🟡 via custom macro button | ❌ | ❌ | ✅ | ? | ❌ |
| HA Moonraker integration | ✅ MIT | 🟡 "unmaintained" but commits | ✅ | ✅ API key | 🟡 via HA dashboards | ❌ | 🟡 via automations | ❌ | 🟡 DIY (has heater power) | via HA | ✅ (HA) | ❌ |
| print-farm-manager | ✅ MIT | ✅ (new) | ✅ HTTP poll | ❌ | ✅ | ✅ | ✅ Set Ready (+bulk, 409 guard) | ❌ | ❌ (upload waves only) | ❌ | ❌ | 🟡 driver interface |
| PrintStash | ✅ AGPL | ✅ (new) | ✅ | ✅ | ✅ | ✅ least-busy | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ capability gating |
| O.D.I.N. | ❌ BSL | ✅ | ✅ | ? | ✅ | ✅ color-match | ? | 🟡 failure AI | ❌ | ✅ | ? | 🟡 |
| **Target project** | ✅ | — | ✅ first | ✅ | ✅ | ✅ | ✅ | 🟡 pluggable | ✅ watt-budget | ✅ | ✅ | ✅ |

---

## 4. Gaps nobody fills

1. **Self-hosted, open-source, Klipper-first farm manager that authenticates to Moonraker properly** (API key, JWT login with refresh, oneshot tokens for browser streams) *and* has a human "plate cleared" gate. Each existing OSS tool covers only one of the two: PrintStash has the auth, print-farm-manager has the gate.
2. **Measured, watt-budget power scheduling.** Existing staggers are temperature-proxied "N printers at once". Nobody uses `heater_bed.power` duty × rated watts, or smart-plug watts through Moonraker `[sensor]`/MQTT/HA. Nobody exposes a **runtime-switchable budget** (grid/inverter/generator, battery state of charge), and nobody sheds load when the budget drops. The blackout and inverter use case is unaddressed.
3. **Offline-first operation.** The capable products (SimplyPrint, Printago, Prusa Connect, 3DQue, OctoEverywhere) depend on the cloud. During outages, internet is often the first thing to go. A LAN-only farm manager with an optional outbound bot is rare.
4. **Plate-cleared at the machine.** Nobody ties a Klipper `[gcode_button]` or KlipperScreen button to a farm-level "cleared" event. Prusa users ask for exactly this.
5. **Farm-wide Telegram bot.** Moonraker-Telegram-Bot is one process per printer. No tool offers a single bot with per-printer topics, inline "✅ plate cleared / ❌ failed, requeue" buttons and power-state messages.
6. **Ukrainian localization at farm level.** It exists only in the single-printer UIs (Mainsail, Fluidd, KlipperScreen).
7. **Capability-declaring adapters as a first-class, documented contract.** PrintStash comes closest with capability gating. Nobody publishes an adapter SDK where third parties add printers, power meters, bed-check detectors or notifiers.
8. **A unified "occupied bed" evidence model** that combines operator confirmation, probe re-touch, camera ML score and "the printer reported a fresh start" into one state with explicit override and audit.

## 5. Ideas worth borrowing

- **Rate-on-clear** (SimplyPrint): the "plate cleared" tap doubles as a quality verdict. *Good* frees the printer. *Bad* marks the job failed and **re-queues it automatically**. Add print-farm-manager's **"good parts count"** for multi-part plates.
- **Stale-UI guard** (print-farm-manager): the clear or confirm request carries the job ID the operator saw, and the server returns **409** if the printer has moved on. This makes the button idempotent and safe against double taps.
- **Bulk clear** ("Set Ready (N)", "mark all beds clear") for the morning walk-through, feeding the power scheduler instead of starting everything at once.
- **Missed-finish recovery**: if the manager was down when a print ended, the next confirmation resolves it explicitly instead of guessing.
- **Working-hours awareness** (SimplyPrint): don't count waiting-for-clear time overnight as an alert. Schedule long jobs to finish when someone will be there.
- **Stagger groups per circuit**, **release rules per heater** (fixed / first-layer temperature from G-code / disabled), **fallback timeout**, **manual release** and an **"Active holds" view** (Printago and SimplyPrint), but driven by **power**: release when the measured or estimated group load falls below budget minus the next printer's expected peak.
- **Never discard a reservation after the start command was sent** (SimplyPrint): retry with backoff and require manual resolution, so a lost status message can't cause a duplicate start.
- **Separate download concurrency from heating concurrency** (SimplyPrint, print-farm-manager). Uploading G-code to 20 Pis at once on weak Wi-Fi is its own bottleneck.
- **Events → ordered scripts → preprocessors** (Continuous Print): a small rule layer, for example "if the part is shorter than 5 mm, require manual clearing" or "if Obico flagged a failure, block auto-start".
- **Probe re-touch verification** (klipper-auto-eject) using Klipper `exclude_object` positions. It needs no camera and is deterministic, so offer it as one "bed check" adapter.
- **Reference-image + ML score as optional evidence** (Obico Bed Readiness API shape: image, bed polygon, sensitivity, optional clean reference, score 0..1). Keep the threshold in the farm manager.
- **In-Moonraker component transport** (SimplyPrint): an optional `[farm_agent]` Moonraker component, or a tiny agent on each host, that dials *out* to the manager. This avoids auth configuration, NAT and CORS entirely. Keep direct Moonraker client mode with API key or JWT as the default.
- **Moonraker `[sensor]` MQTT energy tracking**: reuse it for per-job kWh and cost, and as the measured-power input.
- **Telegram UX** from Moonraker-Telegram-Bot: confirmation for dangerous commands, group and topic routing, snapshots attached to "finished" messages. Moonraker's `[notifier]` already supports Apprise if you want zero-code notifications.
- **Spoolman as the material source of truth**, used for material-aware dispatch.

## 6. Anti-patterns to avoid

- **Two queues of truth.** Prusa Connect's duplicate-print bug comes from state split between the printer and the cloud, with job identity lost during start. If the farm manager owns the queue, leave each Moonraker `[job_queue]` empty, or use it only as a one-slot staging area that the manager fully controls. Reconcile from `print_stats` and Moonraker history, not from optimistic local state.
- **Unauthenticated Moonraker access as the only mode** (Mainsail farm view, print-farm-manager, the author's FDM Monster complaint). "Trusted LAN" turns into "anyone on the Wi-Fi can heat 20 beds."
- **Serving printer API keys to the browser** (print-farm-manager's own README warns about this). Proxy everything through the backend, store keys encrypted, and use oneshot tokens for streams.
- **An auth-less farm manager.** It will be put on a port-forward eventually. Ship login from day one.
- **Timing-based clearing and release** (FabMatic's admitted "fuzzy timing and timeouts"). Use state and measurements, with a timeout only as a fallback.
- **Auto-starting on detector output alone.** Camera checks have real false-positive *and* false-negative rates (Bambu users report alarms every 1–3 prints). Detection should block, and only humans or verified ejection hardware should release.
- **Static "N printers at once" limits for mixed fleets.** Budget in watts per group, and learn each printer's peak.
- **In-memory notifications and state** (print-farm-manager's notification store is lost on restart). Persist the event log, because it is also your audit trail for "who cleared which bed".
- **Per-printer bot processes.** One bot per printer means N tokens, N configs and N chats. Use one bot with routing.
- **HTTP polling every 15 s as the main status path.** Moonraker websockets with `printer.objects.subscribe` give push updates, and the power scheduler needs about 1 s resolution on heater duty.
- **Single maintainer with a private "V2" branch** (OctoFarm). Develop in the open, keep the adapter contract stable and documented so contributors can add printers without touching the core.
- **Feature-gating safety** (SimplyPrint puts bulk clear and AutoPrint behind tiers). In an OSS tool, safety features such as the occupied-bed guard and power limits must be on by default.

---

## Sources (consolidated)

- OctoFarm: <https://github.com/OctoFarm/OctoFarm>, <https://simplyprint.io/alternatives/octofarm>
- Mainsail: <https://docs.mainsail.xyz/settings/printers/>, <https://docs.mainsail.xyz/configuration/config-json/>, <https://github.com/mainsail-crew/mainsail/tree/develop/src/store/farm/printer>
- Fluidd: <https://docs.fluidd.xyz/features/multiple-printers/>, <https://docs.fluidd.xyz/features/job-queue/>, <https://github.com/fluidd-core/fluidd>
- Moonraker: <https://moonraker.readthedocs.io/en/latest/configuration/>, <https://moonraker.readthedocs.io/en/latest/external_api/job_queue/>, <https://moonraker.readthedocs.io/en/latest/external_api/authorization/>, <https://github.com/Arksine/moonraker/blob/master/moonraker/components/simplyprint.py>
- Klipper: <https://www.klipper3d.org/Status_Reference.html>, <https://github.com/Klipper3d/klipper/pull/6837>, <https://klipper.discourse.group/t/prevent-ac-bed-from-tripping-breaker/25851>
- Obico: <https://github.com/TheSpaghettiDetective/obico-server>, <https://www.obico.io/blog/is-obico-free-pricing-guide/>, <https://www.obico.io/blog/obico-for-klipper-1-0-launched/>, <https://www.obico.io/docs/elegoo-apis/elegoo-obico-bed-readiness-api/>
- SimplyPrint: <https://simplyprint.io/pricing>, <https://simplyprint.io/features/clear-bed>, <https://simplyprint.io/features/staggered-start>, <https://help.simplyprint.io/en/article/the-staggered-start-feature-fqxz9o>, <https://simplyprint.io/features/autoprint/ai-bed-check>, <https://help.simplyprint.io/en/article/autoprint-clearing-methods-every-way-to-clear-the-bed-607clg/>, <https://simplyprint.io/integrations/moonraker>
- Printago: <https://www.printago.io/pricing>, <https://www.printago.io/alternatives/simplyprint>, <https://printago.io/features/staggered-start>, <https://docs.printago.io/docs/connecting-printers/klipper-integration>, <https://docs.printago.io/docs/features/fabmatic-continuous-printing>, <https://simplyprint.io/alternatives/printago>
- 3DQue: <https://www.3dque.com/pricing>, <https://www.tomshardware.com/3d-printing/new-auto-ejection-tool-for-bambu-lab-print-farms-automatically-ejects-finished-3d-prints-from-the-machine-usd129-kit-includes-auto-door-opener-and-special-bed-surface-for-frictionless-part-ejection>, <https://all3dp.com/4/3dque-vaapr-print-bed-automated-3d-printing-available-independently/>, <https://simplyprint.io/alternatives/3dque-autofarm3d>
- OctoEverywhere: <https://octoeverywhere.com/klipper>, <https://blog.octoeverywhere.com/service-pricing-changes/>, <https://github.com/QuinnDamerell/OctoPrint-OctoEverywhere>
- Repetier: <https://repetier-server.com/>, <https://www.repetier-server.com/?p=4314>, <https://forum.repetier.com/discussion/comment/19604/>, <https://mac.softpedia.com/progChangelog/Repetier-Server-Changelog-141974.html>, <https://forum2.repetier.com/discussion/comment/38544>
- Prusa Connect: <https://connect.prusa3d.com/>, <https://forum.prusa3d.com/forum/introcuctions-instrutctions/what-is-set-ready-and-when-should-it-be-used>, <https://forum.prusa3d.com/forum/bugs-errors/job-printed-but-remains-in-the-queue/>, <https://forum.prusa3d.com/forum/bugs-errors/using-setready-g-starts-the-next-job-but-leaves-it-at-the-top-of-the-queue>, <https://forum.prusa3d.com/forum/general-discussion-user-experience-ideas/a-physical-button-to-mark-as-ready>, <https://forum.prusa3d.com/forum/general-discussion-user-experience-ideas/python-script-to-start-print/>
- Continuous Print: <https://github.com/smartin015/continuousprint>, <https://smartin015.github.io/continuousprint/gcode-scripting/>, <https://plugins.octoprint.org/plugins/continuousprint/>
- Bed checks: <https://github.com/jneilliii/OctoPrint-BedReady>, <https://github.com/printpal-io/OctoPrint-BedCheckAI>, <https://github.com/ahmedbebars/klipper-auto-eject>, <https://wiki.bambulab.com/en/h2/manual/h2s-visual-detection>, <https://forum.bambulab.com/t/has-anyone-tested-foreign-object-detection-does-it-actually-work-as-intended/249907>, <https://forum.bambulab.com/t/feature-request-part-detection-on-build-plate-before-next-print/41285>
- Telegram bot: <https://github.com/nlef/moonraker-telegram-bot>, <https://github.com/nlef/moonraker-telegram-bot/wiki/Sample-config>
- Spoolman: <https://github.com/Donkie/Spoolman>
- Home Assistant: <https://github.com/marcolivierarsenault/moonraker-home-assistant>
- KlipperScreen: <https://github.com/KlipperScreen/KlipperScreen>, <https://klipperscreen.github.io/KlipperScreen/Configuration/>
- New OSS farm tools: <https://github.com/topics/print-farm>, <https://github.com/joeltelling/print-farm-manager>, <https://github.com/xiao-villamor/PrintStash>, <https://github.com/HughKantsime/runsodin>, <https://www.printstash.org/en/blog/self-hosted-print-farm-klipper/>
- Mobileraker: <https://github.com/Clon1998/mobileraker>
- Power draw: <https://forum.bambulab.com/t/p2s-draws-3x-the-current/213330?page=3>, <https://forum.bambulab.com/t/h2d-preheat-power-limits/172272>, <https://forum.bambulab.com/t/anyone-using-ecoflow-delta-with-bambu-printers/246598>, <https://www.fabbaloo.com/?p=237257>, <https://www.3djake.ch/en-CH/info/guide/fully-automate-your-3d-printer-auto-ejection-queues-and-loops>
