# Multi-tool spools on Klipper / Moonraker / Fluidd / Mainsail: research notes

Research date: 2026-10-31. Everything below was read from source at the revisions listed, plus
GitHub issues and PRs. Line numbers refer to those revisions.

| Project | Revision read | Date |
|---|---|---|
| Moonraker (`Arksine/moonraker`) | `b559b9a` (v0.11.0 + 4) | 2026-10-21; v0.11.0 released 2026-08-25 |
| Klipper (`Klipper3d/klipper`) | `0cee841` | 2026-10-28 |
| Fluidd (`fluidd-core/fluidd`) | `738ff93`, package version 1.37.7 | 2026-10-25 |
| Mainsail (`mainsail-crew/mainsail`) | `e49095e`, package version 2.19.0 | 2026-10-31 |
| Mainsail docs (`mainsail-crew/docs`) | HEAD | 2026-10-30 |
| Happy Hare (`moggieuk/Happy-Hare`), v4 | `70aa90f` | 2026-10-19 |
| AFC (`ArmoredTurtle/AFC-Klipper-Add-On`) | `5ea84ea` | 2026-08-23 |
| klipper-toolchanger (`viesturz/klipper-toolchanger`) | HEAD | 2026-04-07 |
| OrcaSlicer `MoonrakerPrinterAgent.cpp` | main | read 2026-10-31 |

---

## 1. Moonraker

### 1.1 Docs: `[spoolman]` configuration

- URL: https://moonraker.readthedocs.io/en/latest/configuration/#spoolman
  (source: `docs/configuration.md`, section `[spoolman]`)
- Options: `server` (Spoolman URL) and `sync_rate` (seconds between usage reports, default 5). Nothing
  about tools or extruders.
- Registers the Klipper remote method `spoolman_set_active_spool`. The docs give the canonical macros:
  `SET_ACTIVE_SPOOL ID=<n>` calls `action_call_remote_method("spoolman_set_active_spool", spool_id=id)`,
  and `CLEAR_ACTIVE_SPOOL` passes `spool_id=None`. Clearing "disables tracking".
- These two macros are not built in. The user must paste them into `printer.cfg`. Every multi-tool
  recipe in Fluidd, Mainsail and the community depends on them existing.

### 1.2 Docs: API

- URL: https://moonraker.readthedocs.io/en/latest/external_api/integrations/#spoolman
  (source `docs/external_api/integrations.md`)
- `server.spoolman.get_spool_id` / `GET /server/spoolman/spool_id` returns `{"spool_id": int|null}`.
- `server.spoolman.post_spool_id` / `POST /server/spoolman/spool_id` with `{"spool_id": n}` sets it;
  omitting `spool_id` clears it.
- `server.spoolman.status` returns `{spoolman_connected, pending_reports: [{spool_id, filament_used}], spool_id}`.
- `server.spoolman.proxy` proxies any `/v1/...` request to Spoolman (`use_v2_response: true` gives
  `{response, response_headers, error}`).
- Notifications: `notify_active_spool_set` with `{"spool_id": int|null}` and
  `notify_spoolman_status_changed` with `{"spoolman_connected": bool}`
  (`docs/external_api/jsonrpc_notifications.md`).
- None of these endpoints or notifications has a `tool` or `extruder` parameter.

### 1.3 Docs: job history

- URL: https://moonraker.readthedocs.io/en/latest/external_api/history/
- Each job carries an `auxiliary_data` entry `{provider: "spoolman", name: "spool_ids", value: [1, ...]}`.
- Implementation (`moonraker/common.py`, `CollectionTracker`): a de-duplicated list in first-seen order,
  capped at 100 entries. It starts with the spool active at job start, and every
  `set_active_spool` during the job appends the new id (including `null` when the spool is cleared).
  It records no tool index, no per-spool length and no timestamps.

### 1.4 Docs: changelog

- URL: https://moonraker.readthedocs.io/en/latest/changelog/ (source `docs/changelog.md`)
- v0.11.0 (2026-08-25), Fixed: "spoolman: Fix filament tracking for MMU devices" (PR #1046, see 1.6).
- v0.9.0 (2024-07-25), the first tagged release after the code landed (June 2023), lists both "Added
  integration to the Spoolman filament manager" and "Report spool ids set during a print in history
  auxiliary data".
- The changelog never mentions per-tool spools.

### 1.5 Source: how the active spool is tracked

File: https://github.com/Arksine/moonraker/blob/master/moonraker/components/spoolman.py (427 lines).

- One integer, `self.spool_id`, persisted in the Moonraker database at namespace `moonraker`,
  key `spoolman.spool_id`. It survives restarts.
- On `klippy_ready` it subscribes to `toolhead: ["position", "extruder"]`.
- Usage accounting (`_handle_status_update`):
  - E is read as `toolhead.position[3]`. Klipper keeps the active extruder at index 3 (see 2.2).
  - It keeps an E "high-water mark". Only movement past the previous maximum counts, so retract and
    unretract are not double-counted.
  - **When `toolhead.extruder` changes, it only rebases the high-water mark to the new extruder's E
    (`_highest_epos = epos`). It does not switch spools.** Whatever spool is active keeps getting
    charged. The active spool does not follow the active extruder.
  - Usage is buffered per spool id in `pending_reports` and sent every `sync_rate` seconds as
    `PUT /api/v1/spool/{id}/use {"use_length": mm}`. On 404 (spool deleted) the active spool is cleared.
  - It counts all extrusion, in or out of a print: manual extrudes, purges and filament loads.
- `set_active_spool` (both the API and the remote method end here):
  - no-op if the id is unchanged;
  - otherwise updates the history tracker, persists the id, rebases the high-water mark to the
    last seen E (`_highest_epos = _last_epos`, added by PR #1046), and emits `notify_active_spool_set`.
- When Spoolman sends a websocket `deleted` event for the active spool, the active spool is cleared.

### 1.6 GitHub: PRs and issues

- **PR #1046 "Fix filament accounting with spoolman on mmu setups (happy hare, afc)"**, merged
  2026-01-06. https://github.com/Arksine/moonraker/pull/1046
  After an MMU swap, E could sit below the old peak. The first tens of mm on the new spool were then
  never counted (the PR measured about 45 mm missing after a 336 mm purge). Fix: rebase the
  high-water mark when the active spool changes. Shipped in v0.11.0.
- **Issue #1057 "Add per-tool spool tracking for multi-tool printers"**, open, 2026-03-16.
  https://github.com/Arksine/moonraker/issues/1057
  States the gap plainly: one `spool_id`, no tool index in the API, history is a flat list.
  Proposes a `{tool: spool_id}` map, a `tool` parameter on the endpoints and remote method, per-tool
  E tracking keyed on `toolhead.extruder`, and a per-tool map in history. A later comment (2026-04-07,
  from an NFC spool tool) adds that `print_stats.filament_used` is one total with no per-extruder split.
  For cancelled prints, no per-tool actual usage exists anywhere; only the slicer estimate
  `filament_weights` does.
- **PR #1059 "spoolman: add per-tool spool tracking for multi-tool printers"**, open, not merged.
  https://github.com/Arksine/moonraker/pull/1059
  Opened 2026-03-17; the last commit is a merge from master on 2026-10-18 with no functional change
  since March. It adds `_tool_spool_map`, a `tool` parameter, `tool_spool_map` in status and history,
  and a `tool` field in the notification. The maintainer's review (2026-03-17) blocked it on two
  points:
  1. Compatibility: `set_active_spool(id)` without a tool would only change tool 0. He suggested
     setting all tools when the tool is omitted.
  2. "Moonraker can't depend on APIs or printer objects that are not included in the official repo."
     Toolchanger and MMU objects come from out-of-tree Klipper modules, so Moonraker will not read
     them. He would reconsider "if MMU/Toolchanger support is merged in the official repo".
  He also raised the project's still-open policy on AI-generated code. Status today: stalled.
  Treat per-tool support in mainline Moonraker as not coming soon.
- **PR #1054** (closed 2026-03-01) and **PR #948** (closed 2025-01-31) tried to push Spoolman data into
  Klipper gcode macro variables. Both were declined; the maintainer said "GCode Macros are not stable
  APIs" and Moonraker should not rely on them. The same reasoning applies to the `variable_spool_id`
  convention below: it lives in the frontends, never in Moonraker.

---

## 2. Klipper

### 2.1 Multiple extruders and switching

- URL: https://www.klipper3d.org/G-Codes.html#activate_extruder and
  https://www.klipper3d.org/Config_Reference.html#extruder1
- Extra hotends are `[extruder1]`, `[extruder2]`, ... `ACTIVATE_EXTRUDER EXTRUDER=<name>` switches the
  active one. `T0`/`T1` are user macros, not built-ins.
- Source `klippy/kinematics/extruder.py` `cmd_ACTIVATE_EXTRUDER`: flushes step generation, calls
  `toolhead.set_extruder(self, self.last_position)` (E jumps to that extruder's own last position),
  then fires the `extruder:activate_extruder` event.
- `klippy/extras/print_stats.py` listens for that event only to rebase its own E. `filament_used` is
  a single number for the whole print.

### 2.2 Status: which extruder is active

- URL: https://www.klipper3d.org/Status_Reference.html#toolhead
- `toolhead.extruder`: "The name of the currently active extruder" (`"extruder"`, `"extruder1"`, ...).
- `toolhead.position` is a coordinate list. Since Nov 2025 (Klipper commits `67db551`, `c7b1e40`) the
  docs warn that "the ordering and number of components may change at run-time" because extra axes
  (for example a `manual_stepper` registered as an axis) can be added. They point to
  `toolhead.extra_axes` / `gcode_move.axis_map`. In `toolhead.py` the active extruder is always
  `extra_axes[0]` and is mapped to index 3. Index 3 is still E of the active extruder, but a safe
  client should read `toolhead.extra_axes[<extruder name>]`.
- `extruder` / `extruder_stepper` objects expose `motion_queue`, the name of the extruder this stepper
  is currently synced to. In IDEX copy or mirror mode it shows `extruder1` following `extruder`.

### 2.3 IDEX

- Source/config: https://github.com/Klipper3d/klipper/blob/master/config/sample-idex.cfg ;
  status: https://www.klipper3d.org/Status_Reference.html#dual_carriage
- `T0` = `ACTIVATE_EXTRUDER EXTRUDER=extruder` + `SET_DUAL_CARRIAGE CARRIAGE=0`; `T1` likewise with
  `extruder1` / carriage 1.
- Copy and mirror modes: `ACTIVATE_EXTRUDER EXTRUDER=extruder`, then
  `SET_DUAL_CARRIAGE CARRIAGE=1 MODE=COPY|MIRROR`, then
  `SYNC_EXTRUDER_MOTION EXTRUDER=extruder1 MOTION_QUEUE=extruder`.
  **Both nozzles extrude, but `toolhead.extruder` stays `"extruder"` and only one E appears in
  `toolhead.position`.**
- `dual_carriage.carriage_1` reports `"INACTIVE" | "PRIMARY" | "COPY" | "MIRROR"`. For
  `generic_cartesian`, read `dual_carriage.carriages["<name>"]` instead.

### 2.4 Toolchangers

- Mainline Klipper has no toolchanger object. The common module is the third-party
  klipper-toolchanger: https://github.com/viesturz/klipper-toolchanger (HEAD 2026-04-07). It is the
  "object not in the official repo" from the Moonraker review.
- Its `toolchanger` status has `tool`, `tool_number`, `tool_numbers`, `tool_names`.
  Each `tool <name>` object has `tool_number`, `extruder`, `extruder_stepper`, `active`.
  This gives a reliable tool-to-extruder map when present. It has no spool or Spoolman support.
- Other toolchanger stacks (for example KTCC) register different command names (`KTCC_Tn`). Fluidd
  issue #1269 notes this.

---

## 3. Fluidd

- Docs: https://docs.fluidd.xyz/features/multi-material/#toolchanger-support (source
  `docs/docs/features/multi-material.md`, revision 2026-10-25).
- Feature PR: https://github.com/fluidd-core/fluidd/pull/1324 "feat(spoolman): multi-tool support",
  merged 2024-02-03, from issue https://github.com/fluidd-core/fluidd/issues/1269. In that issue the
  maintainer proposed `variable_spool_id`, said it "needs to be standardized across the frontends",
  and Mainsail later adopted the same convention.

How it works (source):

- **Tool discovery** (`src/components/widgets/toolhead/ToolChangeCommands.vue`): any available gcode
  command matching `/^t\d+$/i` is a tool. From the macro's variables it reads `color` (hex without
  `#`), `active` (bool) and `spool_id` (number). Nothing links T1 to `extruder1`; the mapping is
  implicit in the user's macro.
- **Spool picker targets** (`SpoolmanCard.vue` `targetableMacros`): every `gcode_macro` that has a
  `spool_id` variable, not only `Tn`.
- **Assigning a spool to a tool** (`SpoolSelectionDialog.vue`):
  - `SET_GCODE_VARIABLE MACRO=<T> VARIABLE=spool_id VALUE=<id|None>`;
  - if `[save_variables]` is configured, also `SAVE_VARIABLE VARIABLE=<t>__spool_id VALUE=<id>`
    (lower-cased macro name + `__spool_id`);
  - **if the macro's `active` variable is truthy, it also calls `server.spoolman.post_spool_id`**, so
    Moonraker's active spool updates immediately for the active tool.
- The user's macro must call `SET_ACTIVE_SPOOL ID={ printer['gcode_macro T0'].spool_id }` on each tool
  change, and must maintain `variable_active` itself. The test macro in issue #1269 does this with
  `SET_GCODE_VARIABLE MACRO=T0 VARIABLE=active VALUE=True` and sets the others to False.
- Restore after restart: a documented `[delayed_gcode RESTORE_SELECTED_SPOOLS]` copies
  `save_variables` back into the macro variables.
- MMU: reads Happy Hare `printer.mmu.gate_spool_id[]` and edits the map with
  `MMU_GATE_MAP GATE= SPOOLID=`. AFC: reads `spool_id` on each lane object and edits with
  `SET_SPOOL_ID LANE=<lane> SPOOL_ID=<id>`.
- Issue https://github.com/fluidd-core/fluidd/issues/1577 (per-tool spool choice at print start) was
  closed 2026-06-23 with the advice to use Happy Hare or AFC instead. Fluidd does not plan more
  generic toolchanger spool work.
- Known bug class: issue #1690 / #1682 (2025), the macro name was lower-cased in
  `SET_GCODE_VARIABLE MACRO=t1`. Fixed, but it shows how fragile the convention is.

---

## 4. Mainsail

- Docs: https://docs.mainsail.xyz/features/spool-management/#toolchanger-support (source
  `mainsail-crew/docs`, `docs/features/spool-management.md`, revision 2026-10-30). Same recipe as
  Fluidd: `variable_spool_id: None` on `T<n>`, call `SET_ACTIVE_SPOOL` in the tool change macro, and
  the same `save_variables` key format and restore macro.
- Feature PR: https://github.com/mainsail-crew/mainsail/pull/1946 "feat(spoolman): add multi tool
  support", merged 2024-12-01.

Source (`v2.19.0`):

- Tools = printer objects matching `/^gcode_macro T\d+$/i` that have a `spool_id` key
  (`SpoolmanPanel.vue`). The tool panel also reads `active` and `color`/`colour`
  (`ExtruderControlPanelToolsItem.vue`).
- Assigning a spool to a tool (`SpoolmanChangeSpoolDialog.vue`):
  - `SET_GCODE_VARIABLE MACRO=<T> VARIABLE=spool_id VALUE=<id>`, plus `SAVE_VARIABLE <t>__spool_id`
    when `[save_variables]` exists;
  - writes Moonraker DB namespace `lane_data`, key `T<n>`, value
    `{lane: "<n>", color, material, bed_temp, nozzle_temp}` for OrcaSlicer;
  - **does not call `post_spool_id`**, unlike Fluidd. The active spool changes only on the next tool
    change macro run.
- Issue https://github.com/mainsail-crew/mainsail/issues/2459 (native per-tool API), closed
  2026-06-29. The Mainsail maintainer wrote that the macro approach already lets Moonraker track
  each tool, and then: "IDEX is a complete new information here! the current system would not work
  for mirror/duplicate print, because moonraker has only 1 active spool." The requester said the
  Moonraker side got pushback and closed it "until moonraker supports it". Mainsail will follow if
  Moonraker ships a per-tool API.

---

## 5. Happy Hare (v4)

- Repo: https://github.com/moggieuk/Happy-Hare (v4 on main, 2026-10-19). Docs:
  https://moggieuk.github.io/Happy-Hare-Doc/ . v3 lives on the `v3` branch with the old wiki. v4 has
  a "modular multi-unit architecture", including "machines with multiple toolheads"
  (`mmu_unit.py` takes `extruder_name` per unit).
- Printer object `mmu` (`extras/mmu/mmu_controller.py` `get_status`, `mmu_gate_maps.py`):
  - `tool` (selected tool), `gate` (selected gate), `unit`, `num_gates`, `ttg_map` (tool-to-gate
    list), `filament` (`"Loaded"`/`"Unloaded"`/`"Unknown"`), `filament_pos`, `active_filament`,
    `last_tool`, `next_tool`, `num_toolchanges`, `print_state`, `spoolman_support`, `pending_spool_id`;
  - per gate: `gate_status`, `gate_spool_id` (−1 = none), `gate_material`, `gate_color`,
    `gate_filament_name`, `gate_vendor`, `gate_temperature`, `gate_spool_rfid`, ...;
  - `slicer_tool_map`.
  - So spool for tool `t` = `gate_spool_id[ttg_map[t]]`. Persisted in `save_variables` as
    `mmu_state_gate_spool_id`.
- Spoolman modes (`spoolman_support`): `off`, `readonly` (pull filament attributes only), `push`
  (the local gate map is the source of truth and is written to Spoolman), `pull` (Spoolman is the
  source of truth).
- Its Moonraker component `components/mmu_server.py` adds Spoolman extra fields on spools:
  `printer_name` ("Printer Name") and `mmu_gate_map` ("MMU Gate"). In push/pull modes the
  spool-to-printer/gate location therefore lives in Spoolman itself. It also registers its own
  remote methods (`spoolman_push_gate_map`, `spoolman_pull_gate_map`, `spoolman_set_spool_gate`, ...)
  and pushes `lane_data` (keys `lane<gate>`, fields include `spool_id`, `lane`) for OrcaSlicer.
- Usage accounting: it does not report usage itself. On load it calls Moonraker's
  `spoolman_set_active_spool` with the gate's spool (`mmu_filament_movement.py` ~2606), and on unload
  it clears it (~2718). Moonraker's single active spool works for a single-nozzle MMU, because only
  one gate feeds the nozzle at a time. PR #1046 fixed the undercount right after a swap.

## 6. AFC (Armored Turtle)

- Repo: https://github.com/ArmoredTurtle/AFC-Klipper-Add-On (2026-08-23). Docs:
  https://www.armoredturtle.xyz/docs/afc-klipper-add-on/
- Objects: `AFC` (`current_load`, `current_lane`, `lanes`, `units`, `spoolman`, ...); per lane
  (`AFC_stepper <lane>` / `AFC_lane <lane>`): `name`, `unit`, `extruder`, `map` (the T command, e.g.
  `"T0"`), `spool_id`, `material`, `color`, `weight`, `status`; per tool `AFC_extruder <name>`:
  `lane_loaded`, `lanes`, `on_shuttle`, `status`.
- Spool for tool `Tn` = the lane whose `map == "Tn"` (or `AFC_extruder.lane_loaded`), then that lane's
  `spool_id`. Set with `SET_SPOOL_ID LANE=<lane> SPOOL_ID=<id>`; `SET_NEXT_SPOOL_ID` stages one for the
  next lane loaded.
- It has a toolchanger unit type (`AFC_Toolchanger.py`, derived from klipper-toolchanger), so one AFC
  can feed several tools.
- Like Happy Hare it calls `spoolman_set_active_spool` on load or tool select
  (`AFC.py:1553`, `AFC_lane.py:1527`, `AFC_functions.py:616`) and clears it on unload.
- It writes `lane_data` keyed by lane name with `{color, material, bed_temp, nozzle_temp, lane,
  extruder_index, spool_id, weight, td, scan_time}`.

## 7. Spoolman

- Issue https://github.com/Donkie/Spoolman/issues/239 "Toolchanger/MMU support", closed 2023-12-31.
  The maintainer's reply: Spoolman already has what it needs; the work belongs in Moonraker and the
  frontends. Spoolman has no "active spool" or printer concept. Location is the free-text `location`
  field or `extra` fields, which is how Happy Hare stores printer and gate.

## 8. Side channel: `lane_data` namespace

OrcaSlicer (`src/slic3r/Utils/MoonrakerPrinterAgent.cpp`) reads `/server/database/item?namespace=lane_data`
and also queries `printer.objects.query?mmu` for Happy Hare. AFC, Happy Hare and Mainsail all write
`lane_data`, but with different keys (`<lane name>`, `lane<gate>`, `T<n>`) and slightly different
fields. Only AFC and Happy Hare include `spool_id`; Mainsail's entry does not. It is a de-facto
convention for slicer filament sync, not a spool map you can trust.

---

## Conclusions

### (a) Most reliable way today for an external client to read "spool per tool"

No single source exists. Read in this order and record which source answered:

1. **Happy Hare present** (`mmu` object, `mmu.enabled`): `gate_spool_id[ttg_map[tool]]`. The selected
   tool is `mmu.tool` and the gate is `mmu.gate`; −1 means none. Owned by a stable, documented
   printer object.
2. **AFC present** (`AFC` object): for each `AFC_stepper|AFC_lane <lane>`, `map` → `spool_id`;
   the loaded lane per tool is in `AFC_extruder <name>.lane_loaded`.
3. **Plain toolchanger or IDEX**: the `printer["gcode_macro T<n>"].spool_id` convention used by both
   Fluidd and Mainsail. It is user-configured, untyped (it may be `None`, an int or a string) and can
   be missing. Map T<n> to an extruder with klipper-toolchanger's `tool <name>.extruder` when that
   module exists. Otherwise assume `T<n>` → `extruder` / `extruder<n>` and let the user confirm.
4. **Always**: `server.spoolman.get_spool_id` plus `notify_active_spool_set` give the one spool
   Moonraker is charging right now. If it disagrees with the map for the active tool, flag it.

Subscribe to these objects over the websocket (`printer.objects.subscribe`) rather than polling. Our
own manager can also own the map: store tool → spool on our side and write it out with
`SET_GCODE_VARIABLE` (plus `SAVE_VARIABLE`) so Fluidd and Mainsail show the same thing.

### (b) Which tool is printing right now

- `toolhead.extruder` (subscribe to `toolhead: ["extruder", "position", "extra_axes"]`). It changes on
  `ACTIVATE_EXTRUDER`.
- Map extruder → tool via `tool <name>.extruder` (klipper-toolchanger), `toolchanger.tool_number`,
  `mmu.tool` (Happy Hare: one extruder, many tools), or the AFC lane `map` and `extruder` fields.
- For IDEX, also subscribe to `dual_carriage` and to `extruder1.motion_queue`. When `carriage_1` is
  `COPY`/`MIRROR` (or `extruder1.motion_queue == "extruder"`), both tools are printing even though
  `toolhead.extruder` names only one.
- The macro `active` variable (Fluidd/Mainsail convention) is a hint only; the user's macro has to
  maintain it.

### (c) Gaps and risks

- Moonraker charges one spool. Correct per-tool accounting depends on every tool change macro
  calling `SET_ACTIVE_SPOOL`. Any purge or prime between `ACTIVATE_EXTRUDER` and `SET_ACTIVE_SPOOL`
  goes to the previous tool's spool. A macro without the call charges every tool to one spool.
- Usage counts all extrusion (manual extrudes, loads, purges) and is based on the commanded
  `toolhead.position`, not on measured filament.
- History `spool_ids` is a set of ids with no tool, no length and no order guarantee beyond first seen.
  It cannot tell which tool used which spool or how much. Per-tool actual usage is not exposed
  anywhere. `print_stats.filament_used` is one total; file metadata `filament_weights` /
  `referenced_tools` are slicer estimates.
- Upstream per-tool support (Moonraker PR #1059) is blocked by maintainer policy: no dependence on
  out-of-tree Klipper objects, no reliance on macros, and AI-code questions. Assume nothing changes
  in 2026. If it does land, the proposed API adds an optional `tool` parameter, so design our model so
  that it can switch over.
- `variable_spool_id` and `variable_active` are a frontend convention, not an API. The macro names
  (`T<n>` vs `KTCC_T<n>`), case handling and value types vary between setups. The variables are lost
  on restart unless `save_variables` plus a restore macro are set up.
- Three different maps (macro variables, Happy Hare gate map, AFC lanes) plus a fourth, inconsistent
  `lane_data` namespace. Happy Hare in push/pull mode also writes spool location into Spoolman extra
  fields. Several writers can disagree, so a manager that also writes must pick one owner per printer.
- Klipper's `toolhead.position` layout may now change at run time (extra axes). Index 3 is E today;
  use `toolhead.extra_axes` to be safe.
- Spool deleted in Spoolman: Moonraker clears its active spool, but nothing clears the macro variables
  or gate maps that still point at the dead id.

### (d) What a one-active-spool-per-printer manager gets wrong on IDEX

- **Inventory**: it can show only one loaded spool, while two are physically loaded. The second spool
  looks free and can be offered to another printer.
- **Attribution**: if the T0/T1 macros do not call `SET_ACTIVE_SPOOL`, all extrusion from both nozzles
  goes to one spool. With the macros, it switches correctly on normal tool changes, but our record
  ("this print used spool X") still loses the per-tool split and only sees a list of ids.
- **Copy/mirror (duplicate) mode**: both nozzles extrude the same length at once, but Moonraker sees one
  extruder and one E axis. The second spool is never charged, so its usage is undercounted by up to
  50% of the job. Even per-tool tracking keyed on `toolhead.extruder` (PR #1059) does not fix this. It
  needs `dual_carriage` mode or `motion_queue` awareness to charge both spools.
- **Pre-print checks**: material, colour and remaining-length checks run against one spool. A print
  that uses T1 (`referenced_tools: [0, 1]`) cannot be checked against T1's spool, so we would start
  prints with the wrong or empty filament in the second head.
- **Mid-print spool changes**: a swap on T1 while T0 prints changes the macro variable but not
  Moonraker's active spool until the next T1 select. Mainsail never calls `post_spool_id` on assign;
  Fluidd only does when the tool's `active` flag is set. A one-spool model cannot record "T1 switched
  from spool A to spool B at layer N".
- **History**: per-job records would say "spool X" (whichever was active at start or end) instead of
  "T0: spool X, T1: spools Y then Z".
